// qoder CLI 生产者通道：探测（只跑 --version）、spawn、NDJSON 事件流。
// 实测说明：qodercli 1.2.9 的字符串面里没有 wiki 子命令（repowiki 只作为代码统计字段出现），
// 所以 available 常态为 false，上层要按 no-cli 走 Agent 兜底；这里的解析保持宽容——
// 一旦哪天 CLI 补上 wiki 子命令，噪声行/未知字段都不会把运行态打崩。

import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { errorCopy } from './status'
import type { RunStage, RunView } from './status'

export interface CliInfo {
  available: boolean
  command: string
  version: string | null
  checkedAt: number
}

export interface WikiCliEvent {
  level: 'info' | 'step' | 'success' | 'warning' | 'error'
  category: string
  message: string
  data: Record<string, unknown>
}

export interface RunHandlers {
  onEvent: (event: WikiCliEvent) => void
  onError: (message: string) => void
  onExit: (code: number | null) => void
}

export interface RunningChild {
  pid: number | null
  kill: () => void
}

const LEVELS: WikiCliEvent['level'][] = ['info', 'step', 'success', 'warning', 'error']
const STAGES: RunStage[] = [
  'initializing',
  'catalogue',
  'content',
  'ancestors',
  'relations',
  'repository_cards',
  'finalizing'
]
const VERSION_TIMEOUT = 5000
const FORCE_KILL_DELAY = 1500
const STDERR_TAIL = 2000

function text(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function num(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())) return Number(value.trim())
  return null
}

export function parseWikiEvent(line: string): WikiCliEvent | null {
  const raw = String(line ?? '').trim()
  if (!raw.startsWith('{')) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const record = parsed as Record<string, unknown>
  const level = text(record.level) as WikiCliEvent['level']
  if (!LEVELS.includes(level)) return null
  const data = record.data && typeof record.data === 'object' ? (record.data as Record<string, unknown>) : {}
  const message = text(record.message) || text(record.msg) || text(record.type)
  return { level, category: text(record.category), message, data }
}

function stageOf(event: WikiCliEvent, base: RunView): RunStage | null {
  const stage = text(event.data.stage) as RunStage
  return STAGES.includes(stage) ? stage : base.stage
}

export function eventToRunView(event: WikiCliEvent, base: RunView): RunView {
  const index = num(event.data.index) ?? num(event.data.done)
  // 进度分母只在事件里给一次；界面继续显示已知 total，但 percent 只按本次事件的口径算
  const reported = num(event.data.total)
  const total = reported ?? base.total
  const done = index !== null ? Math.max(base.done, index) : event.level === 'step' ? base.done + 1 : base.done
  const counted = index ?? done
  const percent = reported !== null && reported > 0 ? Math.min(100, Math.max(0, Math.round((counted / reported) * 100))) : null

  const next: RunView = {
    ...base,
    stage: stageOf(event, base),
    done,
    total,
    percent,
    message: event.message || base.message
  }

  if (event.level === 'error') {
    const code = text(event.data.errorCode) || text(event.data.code) || text(event.data.status) || text(event.category)
    const copy = errorCopy(code)
    next.state = 'failed'
    next.errorCode = code || null
    next.retriable = copy !== null && copy.action !== 'none'
    return next
  }
  if (event.level === 'success') {
    next.state = 'idle'
    next.percent = 100
    next.errorCode = null
    return next
  }
  if (next.state === 'idle') next.state = 'running'
  return next
}

function versionOf(output: string): string | null {
  const match = output.match(/\d+\.\d+[^\s]*/)
  return match ? match[0] : null
}

/** 只做 --version 探测：任何 wiki 子命令都可能真的开跑生成，代价不由探测承担 */
export function detectQoder(command: string): Promise<CliInfo> {
  return new Promise((resolve) => {
    const checkedAt = Date.now()
    const unavailable = (): CliInfo => ({ available: false, command, version: null, checkedAt: Date.now() })
    let child: ChildProcess
    try {
      child = spawn(command, ['--version'], { windowsHide: true })
    } catch {
      resolve(unavailable())
      return
    }
    let output = ''
    let settled = false
    const finish = (info: CliInfo): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        child.kill('SIGKILL')
      } catch {
        // 已经退出了
      }
      resolve(info)
    }
    const timer = setTimeout(() => finish(unavailable()), VERSION_TIMEOUT)
    child.stdout?.on('data', (chunk) => {
      output += String(chunk)
    })
    child.on('error', () => finish(unavailable()))
    child.on('close', (code) => {
      const version = versionOf(output)
      finish({ available: code === 0 && version !== null, command, version, checkedAt: Date.now() })
    })
  })
}

export function startWikiRun(argv: readonly string[], handlers: RunHandlers): RunningChild {
  const [file, ...args] = argv
  let child: ChildProcess
  try {
    child = spawn(file, args, { windowsHide: true })
  } catch (error) {
    handlers.onError(error instanceof Error ? error.message : String(error))
    handlers.onExit(null)
    return { pid: null, kill: () => {} }
  }

  let stdoutTail = ''
  let stderrTail = ''
  let cancelled = false
  let delivered = false

  const deliver = (line: string): void => {
    const event = parseWikiEvent(line)
    if (event) handlers.onEvent(event)
  }
  const drain = (buffer: string, flush: boolean): string => {
    let rest = buffer
    let index = rest.indexOf('\n')
    while (index >= 0) {
      deliver(rest.slice(0, index))
      rest = rest.slice(index + 1)
      index = rest.indexOf('\n')
    }
    if (flush && rest.trim()) deliver(rest)
    return rest
  }

  child.stdout?.on('data', (chunk) => {
    stdoutTail = drain(stdoutTail + String(chunk), false)
  })
  child.stderr?.on('data', (chunk) => {
    stderrTail = (stderrTail + String(chunk)).slice(-STDERR_TAIL)
  })
  child.on('error', (error) => {
    handlers.onError(
      error.code === 'ENOENT' ? `找不到命令 ${file}` : error.message || String(error)
    )
  })
  child.on('close', (code) => {
    if (delivered) return
    delivered = true
    if (stdoutTail.trim()) drain(stdoutTail, true)
    if (code !== 0 && !cancelled) {
      const last = stderrTail.trim().split('\n').filter((line) => line.trim()).pop()
      if (last) handlers.onError(last)
    }
    handlers.onExit(code)
  })

  return {
    pid: child.pid ?? null,
    kill: () => {
      cancelled = true
      try {
        child.kill('SIGTERM')
      } catch {
        // 已经退出了
      }
      const force = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // 已经退出了
        }
      }, FORCE_KILL_DELAY) as unknown as { unref?: () => void }
      force.unref?.()
    }
  }
}
