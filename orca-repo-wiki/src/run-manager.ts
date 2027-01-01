// 运行编排：同一 path#branch#lang#domain 只允许一个活动运行（内存锁 + 落盘），
// 事件按 400ms 窗口合并推送（对齐宿主 ≤200 次/10s 的限制），重启后按 pid 判定孤儿运行。
// 运行态一律走 index-store 的 `runs` 注册表片，界面与 worker 读同一份。

import { kill as signalPid } from 'node:process'
import { eventToRunView, startWikiRun } from './cli'
import type { RunningChild, WikiCliEvent } from './cli'
import { keyOf, splitRunId } from './index-store'
import type { IndexStore } from './index-store'
import { errorCopy } from './status'
import type { RunView } from './status'

export interface RunKey {
  path: string
  branch: string | null
  lang: string
  domain: 'wiki' | 'cards'
}

export type StartFailure = 'conflict' | 'no-cli' | 'bad-args'
export type RunOperation = 'generate' | 'update' | 'regenerate'

export interface RunHandlers {
  onEvent: (event: WikiCliEvent) => void
  onError: (message: string) => void
  onExit: (code: number | null) => void
}

export type SpawnRun = (argv: readonly string[], handlers: RunHandlers) => RunningChild

export interface RunManagerDeps {
  store: IndexStore
  onPatch: (id: string, run: RunView | null) => void
  cli: { available: boolean; command: string }
  spawnRun?: SpawnRun
  isAlive?: (pid: number) => boolean
}

const PATCH_WINDOW = 400
const LIVE_STATES: RunView['state'][] = ['queued', 'running', 'cancelling']

export function runKeyOf(key: RunKey): string {
  return `${keyOf(key.path, key.branch, key.lang)}#${key.domain}`
}

function defaultAlive(pid: number): boolean {
  try {
    signalPid(pid, 0)
    return true
  } catch (error) {
    // EPERM 说明进程在、只是没权限探它
    return (error as { code?: string }).code === 'EPERM'
  }
}

interface LiveRun {
  run: RunView
  child: RunningChild
}

export class RunManager {
  private readonly live = new Map<string, LiveRun>()
  private readonly pending = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly spawnRun: SpawnRun
  private readonly isAlive: (pid: number) => boolean

  constructor(private readonly deps: RunManagerDeps) {
    this.spawnRun = deps.spawnRun ?? startWikiRun
    this.isAlive = deps.isAlive ?? defaultAlive
  }

  activeKeys(): string[] {
    return [...this.live.keys()]
  }

  view(key: RunKey): RunView | null {
    const entry = this.live.get(runKeyOf(key))
    if (entry) return entry.run
    return this.deps.store.run(keyOf(key.path, key.branch, key.lang), key.domain)
  }

  start(key: RunKey, operation: RunOperation, extraArgs: readonly string[] = []): { ok: true } | { ok: false; reason: StartFailure } {
    const id = runKeyOf(key)
    if (!key.path || !key.lang) return { ok: false, reason: 'bad-args' }
    for (const arg of extraArgs) {
      if (typeof arg !== 'string' || arg.trim() === '' || arg.startsWith('-')) return { ok: false, reason: 'bad-args' }
    }
    if (!this.deps.cli.available) return { ok: false, reason: 'no-cli' }
    if (this.live.has(id)) return { ok: false, reason: 'conflict' }

    const argv = [
      this.deps.cli.command,
      'wiki',
      operation === 'update' ? 'update' : 'generate',
      '--repo',
      key.path,
      '--lang',
      key.lang,
      ...(operation === 'regenerate' ? ['--force'] : []),
      ...(key.domain === 'cards' ? ['--cards'] : []),
      ...extraArgs
    ]

    let run: RunView = {
      state: 'queued',
      operation,
      domain: key.domain,
      stage: 'initializing',
      done: 0,
      total: null,
      percent: null,
      errorCode: null,
      retriable: false,
      startedAt: Date.now(),
      message: null
    }

    const child = this.spawnRun(argv, {
      onEvent: (event) => {
        const entry = this.live.get(id)
        if (!entry) return
        run = eventToRunView(event, run)
        entry.run = run
        this.publish(id, run, run.state === 'failed')
      },
      onError: (message) => {
        const entry = this.live.get(id)
        if (!entry) return
        run = {
          ...run,
          state: 'failed',
          message,
          errorCode: run.errorCode ?? 'daemonUnavailable',
          retriable: run.retriable || isRetriable(run.errorCode)
        }
        entry.run = run
        this.publish(id, run, true)
      },
      onExit: (code) => this.finish(id, code)
    })

    run = { ...run, pid: child.pid ?? null }
    this.live.set(id, { run, child })
    // 立刻落盘：进程若在首次推送前就崩了，重启时还能按 pid 判成 interrupted
    this.publish(id, run, true)
    return { ok: true }
  }

  cancel(key: RunKey): { ok: boolean } {
    const id = runKeyOf(key)
    const entry = this.live.get(id)
    if (!entry) return { ok: false }
    entry.run = { ...entry.run, state: 'cancelling', message: '正在取消…' }
    // 真进程退出要等一两秒，先把"正在取消"推给界面，别让人以为按钮没生效
    this.publish(id, entry.run, true)
    entry.child.kill()
    return { ok: true }
  }

  /** worker 卸载时收掉子进程，并把运行态落成已取消，别让下一次启动看到"正在生成" */
  dispose(): void {
    for (const timer of this.pending.values()) clearTimeout(timer)
    this.pending.clear()
    const entries = [...this.live.entries()]
    this.live.clear()
    for (const [id, entry] of entries) {
      const run: RunView = {
        ...entry.run,
        state: 'cancelled',
        stage: null,
        message: '插件已重载，本次生成已中止'
      }
      this.publish(id, run, true)
      entry.child.kill()
    }
  }

  recover(): RunView[] {
    const recovered: RunView[] = []
    for (const [id, stored] of Object.entries(this.deps.store.runs())) {
      if (!stored || !LIVE_STATES.includes(stored.state)) continue
      const pid = stored.pid ?? null
      if (pid !== null && this.isAlive(pid) && !this.live.has(id)) continue
      const run: RunView = {
        ...stored,
        state: 'interrupted',
        stage: null,
        message: '生成进程已中断，可重试或重新生成',
        retriable: true
      }
      const split = splitRunId(id)
      if (!split) continue
      this.publish(id, run, true)
      recovered.push(run)
    }
    return recovered
  }

  private finish(id: string, code: number | null): void {
    const entry = this.live.get(id)
    if (!entry) return
    this.live.delete(id)
    const cancelling = entry.run.state === 'cancelling'
    const failed = entry.run.state === 'failed'
    let run: RunView = { ...entry.run, stage: null }
    if (cancelling) {
      run = { ...run, state: 'cancelled', message: '已取消，已写出的文件保留' }
    } else if (failed) {
      run = { ...run, state: 'failed' }
    } else if (code === 0) {
      run = { ...run, state: 'idle', percent: 100, message: null, errorCode: null }
    } else {
      run = {
        ...run,
        state: 'failed',
        errorCode: run.errorCode ?? 'daemonUnavailable',
        retriable: true,
        message: run.message ?? `生产者进程退出码 ${code ?? 'unknown'}`
      }
    }
    this.publish(id, run, true)
  }

  private publish(id: string, run: RunView, terminal: boolean): void {
    const split = splitRunId(id)
    if (split) this.deps.store.putRun(split.key, split.domain, run)
    const scheduled = this.pending.get(id)
    if (scheduled) clearTimeout(scheduled)
    if (terminal) {
      this.pending.delete(id)
      this.deps.onPatch(id, run)
      return
    }
    this.pending.set(
      id,
      setTimeout(() => {
        this.pending.delete(id)
        this.deps.onPatch(id, run)
      }, PATCH_WINDOW)
    )
  }
}

// 有文案可给、且文案建议的动作不是"没办法"，才算可重试
function isRetriable(code: string | null): boolean {
  const copy = errorCopy(code)
  return copy !== null && copy.action !== 'none'
}
