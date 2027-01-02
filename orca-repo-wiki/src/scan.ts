// 多仓发现与摘要扫描。视图模型由 scan.ts 产出，index-store.ts 负责落盘。
// 缓存判定只看产物 stamp（metadata.json 与 knowledge/<lang>/_index.yaml 的 mtime+size）：
// stamp 不变就不跑 git —— git 是这里最慢的一步，且首页要一次扫多个仓。

import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { buildWikiTree } from './paths'
import { fileStamp, keyOf, isFresh } from './index-store'
import type { IndexStore, Stamp } from './index-store'
import { isCardsProduced, readCardsDomain } from './repowiki-cards'
import type { CardsDomain } from './repowiki-cards'
import { isWikiProduced, metadataPath, readRepowikiMeta, repowikiRoot } from './repowiki-fs'
import { deriveDomainStatus } from './status'
import type { DomainStatus, RunView } from './status'
import { collectChangedFiles } from './wiki-core'

export type GitRunner = (args: readonly string[], cwd: string) => Promise<string | null>

export interface DomainSummary {
  status: DomainStatus
  baselineCommit: string | null
  pageCount: number
  changedFiles: string[]
  run: RunView | null
  /** 产物存在但字段面不是 Qoder 官方形状（旧插件或手写目录） */
  nonStandard: boolean
}

export interface RepoSummary {
  path: string
  name: string
  branch: string | null
  gitAvailable: boolean
  languages: string[]
  wiki: DomainSummary
  cards: DomainSummary
  cardModuleCount: number
  cardCount: number
  /** 卡片按 cardType 计数，概览页的"知识卡片构成"表直接用这份，不再回读文件层 */
  cardTypes: Record<string, number>
  updatedAt: number | null
  scanAt: number
  scanError: string | null
  pinned: boolean
  /** 缓存判据：产物 stamp + 本次扫描用的分支/语言，命中时不重跑 git */
  cache?: { branch: string | null; lang: string; meta: Stamp | null; cards: Stamp | null }
}

function normalizePath(path: string): string {
  return String(path ?? '').replace(/\\/g, '/').replace(/\/+$/, '')
}

export function discoverRepos(
  lists: Array<Array<{ path: string; branch?: string | null }>>
): Array<{ path: string; branch: string | null }> {
  const seen = new Map<string, string | null>()
  for (const list of lists) {
    for (const entry of list ?? []) {
      const path = normalizePath(entry.path)
      if (!path || seen.has(path)) continue
      seen.set(path, entry.branch ?? null)
    }
  }
  return [...seen].map(([path, branch]) => ({ path, branch }))
}

export type HomeScopeMode = 'cwd' | 'all' | 'dir'

export interface HomeScope {
  mode: HomeScopeMode
  /** 实际生效的绝对路径；cwd 档由 worker 填聚焦仓所在目录，没有聚焦仓时为 null */
  root: string | null
  /** 存的目录失效被降级时的说明，面板原样显示；正常情况不带 */
  note?: string | null
}

/** 读当前分支名（worktree 的 .git 是 gitdir 指针文件）；游离 HEAD、没有 git 目录或读不到都给 null */
export async function readHeadBranch(path: string): Promise<string | null> {
  const dot = join(path, '.git')
  const info = await stat(dot).catch(() => null)
  if (!info) return null
  let gitdir = dot
  if (info.isFile()) {
    const pointer = (await readFile(dot, 'utf8').catch(() => '')).match(/^gitdir:\s*(.+)$/m)?.[1]?.trim()
    if (!pointer) return null
    gitdir = resolve(path, pointer)
  }
  const head = (await readFile(join(gitdir, 'HEAD'), 'utf8').catch(() => '')).trim()
  return head.match(/^ref:\s*refs\/heads\/(.+)$/)?.[1]?.trim() || null
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

// worktree 的 .git 是 gitdir 文件而不是目录，只能判存在
async function isRepoDir(path: string): Promise<boolean> {
  return (await exists(join(path, '.git'))) || (await exists(join(path, '.qoder', 'repowiki')))
}

/** 目录本身 + 一层子目录里的仓库，按名排序；max 兜住用户把范围填成 ~ 这类大目录 */
export async function findReposUnder(root: string, opts: { max?: number } = {}): Promise<string[]> {
  const base = normalizePath(root)
  if (!base || !(await isDirectory(base))) return []
  const max = opts.max ?? 200
  const found = (await isRepoDir(base)) ? [base] : []
  for (const name of (await listDir(base)).filter((entry) => !entry.startsWith('.')).sort()) {
    if (found.length >= max) break
    const child = join(base, name)
    if (!(await isDirectory(child))) continue
    if (await isRepoDir(child)) found.push(child)
  }
  return found
}

/** 用户手打的扫描目录：展 ~（不猜 ~user）、按当前目录补成绝对路径、去尾斜杠 */
export function expandHomePath(raw: string, home: string): string {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  const expanded = text === '~' ? home : text.startsWith('~/') ? join(home, text.slice(2)) : text
  return normalizePath(resolve(expanded))
}

function lines(raw: string | null): string[] {
  if (!raw) return []
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

function porcelainPaths(raw: string | null): string[] {
  const out: string[] = []
  for (const line of lines(raw)) {
    const body = line.slice(2)
    const renamed = body.includes(' -> ') ? body.split(' -> ')[1] : body
    out.push(renamed.trim().replace(/^"|"$/g, ''))
  }
  return out
}

async function listDir(path: string): Promise<string[]> {
  try {
    return await readdir(path)
  } catch {
    return []
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

/** 语言目录 = <lang>/meta 或 <lang>/content 存在；knowledge/<lang> 也算一份语言 */
async function listLanguages(repoPath: string): Promise<string[]> {
  const root = repowikiRoot(repoPath)
  const found = new Set<string>()
  for (const entry of await listDir(root)) {
    if (entry === 'knowledge' || entry.startsWith('.')) continue
    if (await isDirectory(join(root, entry, 'meta'))) found.add(entry)
    else if (await isDirectory(join(root, entry, 'content'))) found.add(entry)
  }
  for (const entry of await listDir(join(root, 'knowledge'))) {
    if (await isDirectory(join(root, 'knowledge', entry))) found.add(entry)
  }
  return [...found].sort()
}

async function branchOf(git: GitRunner, repoPath: string): Promise<string | null> {
  const raw = await git(['rev-parse', '--abbrev-ref', 'HEAD'], repoPath)
  const value = raw ? raw.trim() : ''
  // 游离 HEAD 上没有可读分支名，Qoder 也把它当成"无分支"
  return value && value !== 'HEAD' ? value : null
}

function firstStamp(...stamps: (Stamp | null)[]): Stamp | null {
  for (const stamp of stamps) if (stamp) return stamp
  return null
}

function countCardTypes(cardsDomain: CardsDomain | null): Record<string, number> {
  const counts: Record<string, number> = {}
  if (!cardsDomain) return counts
  for (const card of [...cardsDomain.cards, ...cardsDomain.repoCards]) {
    counts[card.cardType] = (counts[card.cardType] ?? 0) + 1
  }
  return counts
}

export async function scanRepo(
  repoPath: string,
  opts: { branch: string | null; git: GitRunner; store: IndexStore; lang: string }
): Promise<RepoSummary> {
  const path = normalizePath(repoPath)
  const store = opts.store
  const lang = opts.lang
  const metaFile = metadataPath(path, lang)
  const cardsFile = join(repowikiRoot(path), 'knowledge', lang, '_index.yaml')
  const metaStamp = fileStamp(metaFile)
  const cardsStamp = fileStamp(cardsFile)
  const cached = store.repos()[path]
  const cache = cached?.cache

  if (cached && cache && cache.lang === lang && isFresh(metaStamp, cache.meta) && isFresh(cardsStamp, cache.cards)) {
    if (opts.branch === null || opts.branch === cache.branch) {
      const branch = opts.branch ?? cache.branch
      const key = keyOf(path, branch, lang)
      return {
        ...cached,
        path,
        branch,
        wiki: { ...cached.wiki, run: store.run(key, 'wiki') },
        cards: { ...cached.cards, run: store.run(key, 'cards') },
        pinned: store.pinned().includes(path),
        scanAt: Date.now(),
        cache: { ...cache, branch }
      }
    }
  }

  const headRaw = await opts.git(['rev-parse', 'HEAD'], path)
  const gitAvailable = headRaw !== null
  const head = headRaw && headRaw.trim() ? headRaw.trim() : null
  const branch = opts.branch ?? (await branchOf(opts.git, path))

  const meta = await readRepowikiMeta(path, lang)
  const produced = await isWikiProduced(path, lang)
  const baselineCommit = meta ? meta.baselineCommit : null
  const nodes = meta ? buildWikiTree(meta.catalogs).nodes.filter((node) => node.relPath) : []

  const lists: string[][] = []
  if (gitAvailable) {
    lists.push(porcelainPaths(await opts.git(['status', '--porcelain', '--untracked-files=all'], path)))
    if (baselineCommit && head && baselineCommit !== head) {
      lists.push(lines(await opts.git(['diff', '--name-only', `${baselineCommit}..HEAD`], path)))
    }
  }
  const changedFiles = collectChangedFiles(lists)

  const key = keyOf(path, branch, lang)
  const wikiRun = store.run(key, 'wiki')
  const cardsDomain: CardsDomain | null = await readCardsDomain(path, lang)
  const cardsProduced = cardsDomain !== null && (await isCardsProduced(path, lang))
  const cardsRun = store.run(key, 'cards')
  let scanError: string | null = null
  if (produced && meta === null) scanError = `${lang}/meta/repowiki-metadata.json 无法解析或不是 Qoder 形状`

  const summary: RepoSummary = {
    path,
    name: basename(path) || path,
    branch,
    gitAvailable,
    languages: await listLanguages(path),
    wiki: {
      status: deriveDomainStatus({
        produced,
        baselineCommit: produced ? baselineCommit : null,
        head,
        changedCount: changedFiles.length,
        run: wikiRun,
        failedCount: 0
      }),
      baselineCommit,
      pageCount: nodes.length,
      changedFiles,
      run: wikiRun,
      nonStandard: meta ? meta.nonStandard : produced
    },
    cards: {
      status: deriveDomainStatus({
        produced: cardsProduced,
        baselineCommit: cardsProduced ? cardsDomain?.commit ?? null : null,
        head,
        changedCount: changedFiles.length,
        run: cardsRun,
        failedCount: cardsDomain?.scanErrors.length ?? 0
      }),
      baselineCommit: cardsDomain ? cardsDomain.commit : null,
      pageCount: cardsDomain ? cardsDomain.modules.length : 0,
      changedFiles,
      run: cardsRun,
      nonStandard: false
    },
    cardTypes: countCardTypes(cardsDomain),
    cardModuleCount: cardsDomain ? cardsDomain.modules.length : 0,
    cardCount: cardsDomain ? cardsDomain.cards.length + cardsDomain.repoCards.length : 0,
    updatedAt: firstStamp(metaStamp, cardsStamp)?.mtime ?? null,
    scanAt: Date.now(),
    scanError,
    pinned: store.pinned().includes(path),
    cache: { branch, lang, meta: metaStamp, cards: cardsStamp }
  }

  store.putRepo(summary)
  if (nodes.length > 0) store.putTree(key, nodes)
  if (cardsDomain) store.putCards(key, cardsDomain)
  return summary
}
