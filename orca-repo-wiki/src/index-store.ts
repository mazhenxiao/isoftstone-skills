// 插件侧 JSON 索引：只信文件层（.qoder/repowiki/），这里的任何东西丢了都能重扫出来。
// 宿主 storage 只有一个 storage.json，所以大切片要按 900 KiB 分片落盘（键加 :N，读时按 N 升序合并），
// 写入一律整片覆盖，不做增量 patch —— 避免"索引和文件对不上"这种最难查的状态。

import { statSync } from 'node:fs'
import type { CardsDomain } from './repowiki-cards'
import type { WikiNode } from './paths'
import type { HomeScope, RepoSummary } from './scan'
import type { Domain, RunView } from './status'

export interface Stamp {
  mtime: number
  size: number
}

/** 本地知识作用计数：查看次数、被用作上下文的次数、最后一次发生时间 */
export interface EffectCount {
  views: number
  usedInPrompt: number
  lastAt: number
}

export interface Kv {
  get<T>(key: string): T | undefined
  set(key: string, value: unknown): void
}

const SHARD_LIMIT = 900 * 1024

/** 单片存 text，多片存 parts 个 `key:N`；parts=0 表示这块已经被清掉 */
interface Blob {
  parts: number
  text?: string
}

function utf8Size(char: string): number {
  const code = char.codePointAt(0) ?? 0
  if (code < 0x80) return 1
  if (code < 0x800) return 2
  return code < 0x10000 ? 3 : 4
}

// 不依赖 TextEncoder：宿主类型面里没有它，且这里只需要"不超过片上限"这个判断
function byteLength(text: string): number {
  let bytes = 0
  for (const char of text) bytes += utf8Size(char)
  return bytes
}

function chunkText(text: string, limit: number): string[] {
  const out: string[] = []
  let current = ''
  let bytes = 0
  for (const char of text) {
    const size = utf8Size(char)
    if (bytes + size > limit && current !== '') {
      out.push(current)
      current = ''
      bytes = 0
    }
    current += char
    bytes += size
  }
  if (current !== '') out.push(current)
  return out
}

function writeBlob(kv: Kv, key: string, text: string | null): void {
  const head = kv.get<Blob>(key)
  const previous = head && typeof head.parts === 'number' ? head.parts : 0
  const chunks = text !== null && byteLength(text) > SHARD_LIMIT ? chunkText(text, SHARD_LIMIT) : []
  if (text === null) kv.set(key, { parts: 0 })
  else if (chunks.length === 0) kv.set(key, { parts: 1, text })
  else {
    kv.set(key, { parts: chunks.length })
    chunks.forEach((chunk, index) => kv.set(`${key}:${index}`, chunk))
  }
  // 片数变少时把多余的旧片清掉，storage.json 不会无限膨胀
  for (let index = chunks.length; index < previous; index += 1) {
    if (kv.get<string>(`${key}:${index}`) !== undefined) kv.set(`${key}:${index}`, null)
  }
}

function readBlob(kv: Kv, key: string): string | null {
  const head = kv.get<Blob>(key)
  if (!head || typeof head.parts !== 'number' || head.parts === 0) return null
  if (head.parts === 1) return head.text ?? null
  let text = ''
  for (let index = 0; index < head.parts; index += 1) {
    const part = kv.get<string>(`${key}:${index}`)
    if (typeof part === 'string') text += part
  }
  return text
}

function parse<T>(kv: Kv, key: string, fallback: T): T {
  const text = readBlob(kv, key)
  if (text === null) return fallback
  try {
    const value = JSON.parse(text) as T
    return value ?? fallback
  } catch {
    return fallback
  }
}

export function keyOf(path: string, branch: string | null, lang: string): string {
  const normalized = String(path ?? '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
  return `${normalized}#${branch ?? ''}#${lang}`
}

export function fileStamp(filePath: string): Stamp | null {
  try {
    const info = statSync(filePath)
    return { mtime: Math.round(info.mtimeMs), size: info.size }
  } catch {
    return null
  }
}

export function isFresh(stamp: Stamp | null, cached: Stamp | null): boolean {
  if (!stamp || !cached) return false
  return stamp.mtime === cached.mtime && stamp.size === cached.size
}

export class IndexStore {
  constructor(private readonly kv: Kv) {}

  repos(): Record<string, RepoSummary> {
    return parse<Record<string, RepoSummary>>(this.kv, 'repos', {})
  }

  putRepo(summary: RepoSummary): void {
    const repos = this.repos()
    repos[summary.path] = summary
    writeBlob(this.kv, 'repos', JSON.stringify(repos))
  }

  tree(key: string): WikiNode[] | null {
    return parse<WikiNode[] | null>(this.kv, `tree:${key}`, null)
  }

  putTree(key: string, nodes: WikiNode[]): void {
    writeBlob(this.kv, `tree:${key}`, JSON.stringify(nodes))
  }

  cards(key: string): CardsDomain | null {
    return parse<CardsDomain | null>(this.kv, `cards:${key}`, null)
  }

  putCards(key: string, cards: CardsDomain): void {
    writeBlob(this.kv, `cards:${key}`, JSON.stringify(cards))
  }

  hashes(key: string): Record<string, string> {
    return parse<Record<string, string>>(this.kv, `snapshot:${key}`, {})
  }

  putHashes(key: string, hashes: Record<string, string>): void {
    writeBlob(this.kv, `snapshot:${key}`, JSON.stringify(hashes))
  }

  /** storage 不能枚举键，所以运行态集中存一片 `runs`，键为 `path#branch#lang#domain` */
  runs(): Record<string, RunView> {
    return parse<Record<string, RunView>>(this.kv, 'runs', {})
  }

  run(key: string, domain: Domain): RunView | null {
    return this.runs()[`${key}#${domain}`] ?? null
  }

  putRun(key: string, domain: Domain, run: RunView | null): void {
    const runs = this.runs()
    const id = `${key}#${domain}`
    if (run === null) delete runs[id]
    else runs[id] = run
    writeBlob(this.kv, 'runs', JSON.stringify(runs))
  }

  /** 作用计数按仓库分片，键为 `page:<relPath>` / `card:<cardId>`；计数丢了不影响产物 */
  effects(key: string): Record<string, EffectCount> {
    return parse<Record<string, EffectCount>>(this.kv, `effects:${key}`, {})
  }

  putEffects(key: string, effects: Record<string, EffectCount>): void {
    writeBlob(this.kv, `effects:${key}`, JSON.stringify(effects))
  }

  pinned(): string[] {
    return parse<string[]>(this.kv, 'pinned', [])
  }

  setPinned(ids: string[]): void {
    writeBlob(this.kv, 'pinned', JSON.stringify(ids))
  }

  scope(): HomeScope | null {
    return parse<HomeScope | null>(this.kv, 'homeScope', null)
  }

  setScope(scope: HomeScope): void {
    writeBlob(this.kv, 'homeScope', JSON.stringify(scope))
  }
}

export interface AsyncKv {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
}

/** 宿主 storage 是异步的、IndexStore 是同步读的：这层把整片预取进内存，写入先落内存再异步刷盘 */
export function syncKv(source: AsyncKv): { kv: Kv; prime: (key: string) => Promise<void> } {
  const mem = new Map<string, unknown>()
  const loading = new Map<string, Promise<void>>()
  const once = (key: string): Promise<void> => {
    if (mem.has(key)) return Promise.resolve()
    let task = loading.get(key)
    if (!task) {
      task = source
        .get(key)
        .then((value) => {
          if (value !== undefined && value !== null) mem.set(key, value)
        })
        .catch(() => {
          // 读不到就当没有，下一次扫描会重建
        })
      loading.set(key, task)
    }
    return task
  }
  return {
    prime: async (key: string): Promise<void> => {
      await once(key)
      const head = mem.get(key) as Blob | undefined
      // parts=1 时正文就在 head 里，没有分片
      const parts = head && typeof head.parts === 'number' ? Math.max(0, head.parts - 1) : 0
      for (let index = 0; index < parts; index += 1) await once(`${key}:${index}`)
    },
    kv: {
      get<T>(key: string): T | undefined {
        return mem.get(key) as T | undefined
      },
      set(key: string, value: unknown): void {
        if (value === undefined || value === null) mem.delete(key)
        else mem.set(key, value)
        void source
          .set(key, value ?? null)
          .catch(() => {
            // 索引丢了能重扫，不让落盘失败冒泡到界面
          })
      }
    }
  }
}

/** 运行键 `path#branch#lang#domain`：domain 恒在最后一段，前面的都归属缓存键 */
export function splitRunId(id: string): { key: string; domain: Domain } | null {
  const parts = String(id ?? '').split('#')
  if (parts.length < 4) return null
  const domain = parts[parts.length - 1]
  if (domain !== 'wiki' && domain !== 'cards') return null
  return { key: parts.slice(0, parts.length - 1).join('#'), domain }
}
