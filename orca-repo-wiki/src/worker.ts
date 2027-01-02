import { execFile } from 'node:child_process'
import { cp, mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { homedir } from 'node:os'
import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import { pageContentFits } from './protocol'
import type { RecentChange } from './protocol'
import type {
  CardContent,
  CardsViewResult,
  HomeScope,
  HomeScopeMode,
  HomeView,
  WikiGenerating,
  WikiPageContent,
  WikiPageMeta,
  WikiState,
  WikiTreeResult
} from './protocol'
import { buildWikiTree as _buildWikiTree } from './paths'
import { discoverRepos, expandHomePath, findReposUnder, readHeadBranch, scanRepo } from './scan'
import type { RepoSummary } from './scan'
import type { Domain, DomainStatus, Operation } from './status'
import type { GitRunner } from './scan'
import {
  collectChangedFiles,
  hashText,
  pageTitle,
  parseNameOnly,
  parsePorcelainPaths
} from './wiki-core'
import { buildGenerationGuide, buildGenerationPrompt, buildPageRegenerationPrompt, guidePath } from './prompt'
import { deriveLegacyStatus, errorCopy, legacyToDomain, STATUS_LABEL } from './status'
import { exchangeDir, importPackage, teamAction, zipExport } from './exchange'
import { IndexStore, keyOf, splitRunId, syncKv } from './index-store'
import type { EffectCount } from './index-store'
import { RunManager } from './run-manager'
import type { RunKey } from './run-manager'
import { detectQoder } from './cli'
import type { CliInfo } from './cli'
import type { RunView } from './status'
import type { WikiNode } from './paths'
import { buildWikiTree } from './paths'
import { detectTemplate, parseWikiPlan } from './wiki-plan'
import { CARD_CATEGORY_NAMES, categoryName, parseCategoryAnchor, readCardsDomain } from './repowiki-cards'
import { knowledgeFilePath, pageFilePath, readRepowikiMeta, repowikiRoot } from './repowiki-fs'

interface WorkspaceInfo {
  id: string
  name: string
  branch: string | null
  path: string
}

interface PluginSettings {
  agent: string
  language: string
  template: string
  /** qoder wiki CLI 路径；留空表示只用 Agent 兜底 */
  wikiCliCommand: string
  fallbackToAgent: boolean
  /** 定时复查 HEAD 是否前移（只提示，不自动生成） */
  autoCheck: boolean
  checkIntervalMinutes: number
  uploadAfterGenerate: boolean
}

interface Snapshot {
  head: string | null
  pageHashes: Record<string, string>
  edited: string[]
  /** 面板"编辑此页"写入前的原文，键为 backup:<nodeId> */
  backups?: Record<string, string>
  lastGeneratedAt: number | null
  generating: WikiGenerating | null
  /** 最近一次观察到的页面级变化（口径：本地快照差异） */
  recent?: RecentChange[]
}

interface ScannedPage {
  path: string
  title: string
  content: string
  hash: string
  bytes: number
  modifiedAt: number
}

interface WikiScan {
  hasWiki: boolean
  template: string | null
  languages: string[]
  language: string
  pages: ScannedPage[]
}

interface GitInfo {
  head: string | null
  changedFiles: string[]
}

const SNAPSHOT_PREFIX = 'snapshot:'
const MAX_PAGE_BODY = 400_000
const STATUS_BAR_ID = 'repo-wiki-status'
const GENERATION_GRACE_MS = 15000
const AGENT_POLL_MS = 300
const AGENT_READY_TIMEOUT_MS = 60000
const PROMPT_START_TIMEOUT_MS = 8000

function pluginError(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string }
  error.code = code
  return error
}

function logError(orca: OrcaWorkerApi, label: string, error: unknown): void {
  orca.log(`${label}: ${error instanceof Error ? error.message : String(error)}`)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isDirectory()
  } catch {
    return false
  }
}

async function readText(target: string): Promise<string | null> {
  try {
    return await readFile(target, 'utf8')
  } catch {
    return null
  }
}

function git(cwd: string, args: string[]): Promise<string | null> {
  return new Promise((resolvePromise) => {
    execFile(
      'git',
      args,
      { cwd, timeout: 5000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        resolvePromise(error ? null : String(stdout))
      }
    )
  })
}

async function readGit(root: string, snapshotHead: string | null): Promise<GitInfo> {
  const topOutput = await git(root, ['rev-parse', '--show-toplevel'])
  if (!topOutput) return { head: null, changedFiles: [] }
  const top = await realpath(topOutput.trim()).catch(() => topOutput.trim())
  const rootReal = await realpath(root).catch(() => root)
  if (top.replace(/\\/g, '/') !== rootReal.replace(/\\/g, '/')) {
    return { head: null, changedFiles: [] }
  }
  const headOutput = await git(root, ['rev-parse', 'HEAD'])
  const head = headOutput ? headOutput.trim() || null : null
  const lists: string[][] = []
  const porcelain = await git(root, ['status', '--porcelain', '--untracked-files=all'])
  if (porcelain) lists.push(parsePorcelainPaths(porcelain))
  if (snapshotHead && head && snapshotHead !== head) {
    const diff = await git(root, ['diff', '--name-only', `${snapshotHead}..HEAD`])
    if (diff) lists.push(parseNameOnly(diff))
  }
  return { head, changedFiles: collectChangedFiles(lists) }
}

function asRecord(value: JsonValue | null | undefined): Record<string, JsonValue> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value
}

function asSnapshot(raw: JsonValue | null): Snapshot | null {
  const record = asRecord(raw)
  if (!record) return null
  const pageHashes: Record<string, string> = {}
  const hashes = asRecord(record.pageHashes)
  if (hashes) {
    for (const [key, value] of Object.entries(hashes)) {
      if (typeof value === 'string') pageHashes[key] = value
    }
  }
  const edited = Array.isArray(record.edited)
    ? record.edited.filter((item): item is string => typeof item === 'string')
    : []
  const backups: Record<string, string> = {}
  const rawBackups = asRecord(record.backups)
  if (rawBackups) {
    for (const [key, value] of Object.entries(rawBackups)) {
      if (key.startsWith('backup:') && typeof value === 'string') backups[key] = value
    }
  }
  let generating: WikiGenerating | null = null
  const rawGenerating = asRecord(record.generating)
  if (
    rawGenerating &&
    typeof rawGenerating.terminalId === 'string' &&
    typeof rawGenerating.startedAt === 'number'
  ) {
    generating = {
      terminalId: rawGenerating.terminalId,
      startedAt: rawGenerating.startedAt,
      kind: rawGenerating.kind === 'stale' ? 'stale' : 'full',
      submittedAt: typeof rawGenerating.submittedAt === 'number' ? rawGenerating.submittedAt : null,
      workingAt: typeof rawGenerating.workingAt === 'number' ? rawGenerating.workingAt : null
    }
  }
  return {
    head: typeof record.head === 'string' ? record.head : null,
    pageHashes,
    edited,
    backups,
    lastGeneratedAt: typeof record.lastGeneratedAt === 'number' ? record.lastGeneratedAt : null,
    generating
  }
}

function snapshotKey(workspaceId: string): string {
  return `${SNAPSHOT_PREFIX}${workspaceId}`
}

async function loadSnapshot(orca: OrcaWorkerApi, workspaceId: string): Promise<Snapshot | null> {
  const raw = await orca.storage.get(snapshotKey(workspaceId))
  return asSnapshot(raw)
}

async function saveSnapshot(orca: OrcaWorkerApi, workspaceId: string, snapshot: Snapshot): Promise<void> {
  await orca.storage.set(snapshotKey(workspaceId), snapshot as unknown as JsonValue)
}

const INTERVAL_FLOOR = 5
const INTERVAL_CEIL = 1440

/** 间隔夹到 5–1440 分钟：填 0 或 1 秒会把宿主打成筛子 */
function clampInterval(value: JsonValue | undefined): number {
  const num = typeof value === 'number' ? value : Number(value ?? NaN)
  if (!Number.isFinite(num)) return 30
  return Math.min(INTERVAL_CEIL, Math.max(INTERVAL_FLOOR, Math.round(num)))
}

async function readSettings(orca: OrcaWorkerApi): Promise<PluginSettings> {
  let raw: Record<string, JsonValue> = {}
  try {
    raw = await orca.settings.get()
  } catch (error) {
    logError(orca, 'settings.get', error)
  }
  const pick = (key: string, fallback: string): string => {
    const value = raw[key]
    return typeof value === 'string' && value.length > 0 ? value : fallback
  }
  const flag = (key: string, fallback: boolean): boolean => {
    const value = raw[key]
    return typeof value === 'boolean' ? value : fallback
  }
  return {
    agent: pick('agent', 'qoder'),
    language: pick('language', 'zh'),
    template: pick('template', 'architecture'),
    wikiCliCommand: pick('wikiCliCommand', ''),
    fallbackToAgent: flag('fallbackToAgent', true),
    autoCheck: flag('autoCheck', true),
    checkIntervalMinutes: clampInterval(raw['checkIntervalMinutes']),
    uploadAfterGenerate: flag('uploadAfterGenerate', true)
  }
}

async function findWorkspace(orca: OrcaWorkerApi, workspaceId: string): Promise<WorkspaceInfo | null> {
  const result = await orca.host.call('workspace.list', { includeStatus: false })
  const workspace = result.workspaces.find((item) => item.id === workspaceId)
  if (!workspace) return null
  return {
    id: workspace.id,
    name: workspace.name,
    branch: workspace.branch,
    path: workspace.path
  }
}

async function resolveWorkspace(orca: OrcaWorkerApi): Promise<WorkspaceInfo | null> {
  const context = await orca.host.call('workspace.readContext', {})
  if (!context?.workspaceId) return null
  const workspace = await findWorkspace(orca, context.workspaceId)
  if (!workspace) return null
  return {
    ...workspace,
    name: workspace.name || context.displayName,
    branch: workspace.branch ?? context.branch ?? null
  }
}

async function collectMarkdown(dir: string, out: string[]): Promise<void> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      await collectMarkdown(full, out)
    } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
      out.push(full)
    }
  }
}

function normalizeComparablePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '')
}

async function syncWikiFromMainWorktree(root: string): Promise<void> {
  const target = join(root, '.qoder', 'repowiki')
  if (await pathExists(target)) return
  const topOutput = await git(root, ['rev-parse', '--show-toplevel'])
  if (!topOutput) return
  const top = normalizeComparablePath(await realpath(topOutput.trim()).catch(() => topOutput.trim()))
  const rootReal = normalizeComparablePath(await realpath(root).catch(() => root))
  if (top !== rootReal) return
  const worktrees = await git(root, ['worktree', 'list', '--porcelain'])
  if (!worktrees) return
  const mainLine = worktrees.split('\n').find((line) => line.startsWith('worktree '))
  if (!mainLine) return
  const mainRoot = normalizeComparablePath(mainLine.slice('worktree '.length).trim())
  if (mainRoot === rootReal) return
  const source = join(mainRoot, '.qoder', 'repowiki')
  if (!(await isDirectory(source))) return
  try {
    await mkdir(join(root, '.qoder'), { recursive: true })
    await cp(source, target, { recursive: true, force: false, errorOnExist: true })
  } catch {
    // A concurrent scan or a partially created wiki is picked up on the next refresh.
  }
}

async function scanWiki(root: string, preferredLanguage: string): Promise<WikiScan> {
  await syncWikiFromMainWorktree(root)
  const wikiRoot = join(root, '.qoder', 'repowiki')
  const planText = await readText(join(wikiRoot, 'wiki_plan.yaml'))

  const languages: string[] = []
  try {
    const entries = await readdir(wikiRoot, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const languageDir = join(wikiRoot, entry.name)
      if (
        (await isDirectory(join(languageDir, 'content'))) ||
        (await isDirectory(join(languageDir, 'meta')))
      ) {
        languages.push(entry.name)
      }
    }
  } catch {
    // No wiki directory yet.
  }
  languages.sort()

  const language = languages.includes(preferredLanguage)
    ? preferredLanguage
    : languages[0] ?? preferredLanguage
  const languageDir = join(wikiRoot, language)

  const files: string[] = []
  await collectMarkdown(join(languageDir, 'content'), files)
  files.sort()

  const pages: ScannedPage[] = []
  for (const file of files) {
    const content = await readText(file)
    if (content === null) continue
    let bytes = content.length
    let modifiedAt = 0
    try {
      const info = await stat(file)
      bytes = info.size
      modifiedAt = Math.round(info.mtimeMs)
    } catch {
      // Keep the text-based estimate.
    }
    const pagePath = relative(languageDir, file).replace(/\\/g, '/')
    pages.push({
      path: pagePath,
      title: pageTitle(content, pagePath),
      content,
      hash: hashText(content),
      bytes,
      modifiedAt
    })
  }

  const hasMetadata = await pathExists(join(languageDir, 'meta', 'repowiki-metadata.json'))
  return {
    hasWiki: planText !== null || pages.length > 0 || hasMetadata,
    template: planText !== null ? detectTemplate(planText) : null,
    languages,
    language,
    pages
  }
}

function emptyState(language: string): WikiState {
  return {
    workspace: null,
    status: 'missing',
    language,
    languages: [],
    template: null,
    pages: [],
    changedFiles: [],
    head: null,
    generating: null,
    lastGeneratedAt: null,
    summary: null
  }
}

type AgentState = 'working' | 'blocked' | 'waiting' | 'done'

interface AgentRecord {
  terminalId?: string
  agent?: string
  state?: AgentState
}

async function listWorkspaceAgents(orca: OrcaWorkerApi, workspaceId: string): Promise<AgentRecord[]> {
  const result = await orca.host.call('agents.list', { workspaceId })
  return (result.agents ?? []) as AgentRecord[]
}

function findAgentIn(agents: readonly AgentRecord[], terminalId: string): { state: AgentState } | null {
  const agent = agents.find((item) => item.terminalId === terminalId)
  return agent?.state ? { state: agent.state } : null
}

async function findTerminalAgent(
  orca: OrcaWorkerApi,
  workspaceId: string,
  terminalId: string
): Promise<{ state: AgentState } | null> {
  return findAgentIn(await listWorkspaceAgents(orca, workspaceId), terminalId)
}

function formatSeconds(ms: number): string {
  return `${Number((ms / 1000).toFixed(1))}s`
}

function describeAgentState(agents: readonly AgentRecord[], terminalId: string): string {
  if (agents.length === 0) return `terminal ${terminalId} is not registered (no agent sessions in this workspace)`
  const parts = agents.map(
    (item) => `${item.agent ?? 'agent'}[${item.terminalId ?? 'unknown'}]=${item.state ?? 'unknown'}`
  )
  return `terminal ${terminalId} is not registered; workspace agents: ${parts.join(', ')}`
}

async function closeAgentTerminal(orca: OrcaWorkerApi, terminalId: string): Promise<boolean> {
  if (!orca.host.has('terminal.close')) return false
  try {
    await orca.host.call('terminal.close', { terminalId })
    return true
  } catch (error) {
    logError(orca, 'terminal.close', error)
    return false
  }
}

async function sendSubmitKey(orca: OrcaWorkerApi, terminalId: string): Promise<number> {
  try {
    const result = await orca.host.call('terminal.sendText', {
      terminalId,
      text: '\r',
      enter: false
    })
    if (!result.accepted) {
      throw pluginError('action_failed', 'The agent terminal did not accept the submit key')
    }
  } catch (error) {
    const code = (error as { code?: string } | null)?.code
    const message = error instanceof Error ? error.message : String(error)
    if (code === 'capability_denied') {
      throw pluginError('action_failed', 'Repo Wiki needs the terminal:send capability to submit the agent prompt')
    }
    if (/outside the active worktree/i.test(message)) {
      throw pluginError('action_failed', 'The workspace focus changed while the agent was starting; keep it focused and retry')
    }
    throw error
  }
  return Date.now()
}

export async function submitPromptWhenReady(
  orca: OrcaWorkerApi,
  workspaceId: string,
  terminalId: string,
  agentName: string,
  timing: { readyTimeoutMs?: number; pollMs?: number } = {}
): Promise<{ submittedAt: number; workingAt: number }> {
  const readyTimeoutMs = timing.readyTimeoutMs ?? AGENT_READY_TIMEOUT_MS
  const pollMs = timing.pollMs ?? AGENT_POLL_MS
  const readyDeadline = Date.now() + readyTimeoutMs
  let agents = await listWorkspaceAgents(orca, workspaceId)
  let agent = findAgentIn(agents, terminalId)
  while (!agent && Date.now() < readyDeadline) {
    await sleep(pollMs)
    agents = await listWorkspaceAgents(orca, workspaceId)
    agent = findAgentIn(agents, terminalId)
  }
  if (!agent) {
    const closed = await closeAgentTerminal(orca, terminalId)
    const closeNote = closed
      ? `terminal ${terminalId} was closed`
      : `terminal ${terminalId} could not be closed`
    throw pluginError(
      'action_failed',
      `The ${agentName} agent terminal did not become ready within ${formatSeconds(readyTimeoutMs)} (${closeNote}). Agent state: ${describeAgentState(agents, terminalId)}`
    )
  }

  if (agent.state === 'working' || agent.state === 'blocked' || agent.state === 'waiting') {
    const now = Date.now()
    return { submittedAt: now, workingAt: now }
  }

  const submittedAt = await sendSubmitKey(orca, terminalId)
  const startDeadline = submittedAt + PROMPT_START_TIMEOUT_MS
  while (Date.now() < startDeadline) {
    await sleep(pollMs)
    const current = await findTerminalAgent(orca, workspaceId, terminalId)
    if (current && current.state !== 'done') {
      return { submittedAt, workingAt: Date.now() }
    }
  }
  throw pluginError('action_failed', 'The agent accepted the prompt but did not start working')
}

async function isGenerationDone(
  orca: OrcaWorkerApi,
  workspaceId: string,
  generating: WikiGenerating,
  explicitDoneAt?: number
): Promise<boolean> {
  if (generating.workingAt == null) return false
  if (explicitDoneAt !== undefined) return explicitDoneAt >= generating.workingAt
  if (Date.now() - generating.startedAt < GENERATION_GRACE_MS) return false
  try {
    const agent = await findTerminalAgent(orca, workspaceId, generating.terminalId)
    return !agent || agent.state === 'done'
  } catch {
    return false
  }
}

const gitRunner: GitRunner = (args, cwd) => git(cwd, [...args])

let homeScanning = false

const HOME_BATCH = 3

type HomeEntry = { path: string; branch: string | null }

/** 还没详扫的仓：只给占位摘要，scanAt 为 0 让首页显式标"待扫描" */
function pendingSummary(entry: HomeEntry, language: string, pinned: boolean): RepoSummary {
  const idle = {
    status: 'missing' as DomainStatus,
    baselineCommit: null,
    pageCount: 0,
    changedFiles: [] as string[],
    run: null,
    nonStandard: false
  }
  return {
    path: entry.path,
    name: entry.path.split('/').filter(Boolean).pop() ?? entry.path,
    branch: entry.branch,
    gitAvailable: false,
    languages: [language],
    wiki: idle,
    cards: { ...idle },
    cardTypes: {},
    cardModuleCount: 0,
    cardCount: 0,
    updatedAt: null,
    scanAt: 0,
    scanError: null,
    pinned
  }
}

function sortRepos(repos: RepoSummary[]): RepoSummary[] {
  return [...repos].sort(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      Number(b.scanAt > 0) - Number(a.scanAt > 0) ||
      a.name.localeCompare(b.name, 'zh')
  )
}

let homeRepos: RepoSummary[] = []
let homeScopeShown: HomeScope = { mode: 'cwd', root: null }
/** 本次范围的候选集；后台队列里在飞的仓扫完也要按它挡，否则旧范围的仓会回填进新墙 */
let homeScopeKeep: Set<string> | null = null
let homePending: HomeEntry[] = []
let homeDrain: Promise<void> | null = null
let homeSig = ''

/** 只在内容真的变了时推送，且一次事件带一批（严禁每仓一事件撞宿主 post 限速） */
function postHome(orca: OrcaWorkerApi, scanning: boolean): RepoSummary[] {
  const list = sortRepos(homeRepos)
  const sig =
    `${scanning}|` +
    list
      .map((item) => `${item.path}#${item.scanAt}#${item.wiki.status}#${item.cards.status}#${item.pinned ? 1 : 0}#${item.scanError ?? ''}`)
      .join(';') +
    `|${homeScopeShown.mode}#${homeScopeShown.root ?? ''}#${homeScopeShown.note ?? ''}`
  if (sig !== homeSig) {
    homeSig = sig
    // 推送体也要满足 HomeView：漏掉 cli 会把面板里的 home.cli 变成 undefined，整页渲染直接崩
    orca.panels.post('wiki.home', {
      repos: list,
      scanning,
      cli: cliCache?.info ?? UNKNOWN_CLI,
      scope: homeScopeShown
    })
  }
  return list
}

function upsertHomeRepo(summary: RepoSummary): void {
  if (homeScopeKeep && !homeScopeKeep.has(summary.path)) return
  const at = homeRepos.findIndex((item) => item.path === summary.path)
  if (at >= 0) homeRepos[at] = summary
  else homeRepos.push(summary)
}

function markHomeError(path: string, message: string): void {
  const at = homeRepos.findIndex((item) => item.path === path)
  if (at >= 0 && homeRepos[at].scanAt === 0) homeRepos[at] = { ...homeRepos[at], scanError: message }
}

async function drainHome(orca: OrcaWorkerApi, store: IndexStore, lang: string, batched: boolean): Promise<void> {
  let dirty = 0
  while (homePending.length > 0) {
    const entry = homePending.shift() as HomeEntry
    try {
      upsertHomeRepo(
        await scanRepo(entry.path, { branch: entry.branch, git: gitRunner, store, lang })
      )
      dirty += 1
    } catch (error) {
      logError(orca, 'wiki.home.queue', error)
      markHomeError(entry.path, '扫描失败')
    }
    if (batched && dirty >= HOME_BATCH) {
      postHome(orca, true)
      dirty = 0
    }
  }
  if (dirty > 0 || !batched) postHome(orca, homePending.length > 0)
}

function ensureHomeDrain(orca: OrcaWorkerApi, store: IndexStore, lang: string): Promise<void> | null {
  if (homeDrain) return homeDrain
  if (homePending.length === 0) return null
  const run = drainHome(orca, store, lang, true)
  homeDrain = run
  const release = () => {
    if (homeDrain === run) homeDrain = null
  }
  void run.then(release, release)
  return run
}

/** 首页候选由范围决定：all 用 Orca 注册表，cwd/dir 扫目录；固定仓跨范围保留 */
async function resolveHomeEntries(
  store: IndexStore,
  scope: HomeScope,
  focused: WorkspaceInfo | null,
  lists: { workspaces?: Array<{ path: string; branch: string | null }> } | null
): Promise<HomeEntry[]> {
  const registered = lists?.workspaces ?? []
  const branchByPath = new Map(registered.map((item) => [normalizePath(item.path), item.branch ?? null]))
  const focus = focused ? [{ path: focused.path, branch: focused.branch ?? null }] : []
  const found =
    scope.mode === 'all'
      ? focus.concat(registered.map((item) => ({ path: item.path, branch: item.branch ?? null })))
      : focus.concat((await findReposUnder(scope.root ?? '')).map((path) => ({ path })))
  // 固定仓跨范围保留：三档都补在最后，否则钉住但不在本范围/注册表里的仓会在切档时消失
  return Promise.all(
    discoverRepos([found, store.pinned().map((path) => ({ path }))]).map(async (entry): Promise<HomeEntry> => {
      const path = normalizePath(entry.path)
      // 注册表不知道的候选要现读 HEAD：branch 给 null 在 scanRepo 里是「吃缓存」的通配，
      // 缓存里的旧分支会被当成现状，卡片与 run 键都会对到别的分支上
      const known = entry.branch || branchByPath.get(path) || null
      return { path, branch: known || (await readHeadBranch(path)) || null }
    })
  )
}

/** 生效范围：没存过就按聚焦仓所在目录；dir 档存的 root 若已失效则退回当前目录并说明原因 */
async function storedScope(store: IndexStore, focused: WorkspaceInfo | null): Promise<HomeScope> {
  const cwd = (): HomeScope => ({ mode: 'cwd', root: focused ? normalizePath(dirname(focused.path)) : null })
  const saved = store.scope()
  if (saved?.mode === 'all') return { mode: 'all', root: null }
  if (saved?.mode === 'dir' && saved.root) {
    const info = await stat(saved.root).catch(() => null)
    if (info?.isDirectory()) return { mode: 'dir', root: saved.root }
    return { ...cwd(), note: `扫描目录不存在，已退回当前目录：${saved.root}` }
  }
  return cwd()
}

/** 扫描目录必须存在且是目录；无效时抛错，旧范围保持不变 */
async function normalizeScopeRoot(raw: string): Promise<string> {
  const path = expandHomePath(raw, homedir())
  if (!path) throw pluginError('invalid_params', '扫描目录不能为空')
  const info = await stat(path).catch(() => null)
  if (!info) throw pluginError('invalid_params', `扫描目录不存在：${path}`)
  if (!info.isDirectory()) throw pluginError('invalid_params', `扫描目录不是目录：${path}`)
  return path
}

/** 面板切范围：校验并落盘后立刻按新范围重出首页 */
async function switchHomeScope(
  orca: OrcaWorkerApi,
  input: { mode?: string; root?: string } | undefined
): Promise<HomeView> {
  const store = await runStore(orca)
  const focused = await resolveWorkspace(orca)
  const mode: HomeScopeMode = input?.mode === 'all' || input?.mode === 'dir' ? input.mode : 'cwd'
  const scope: HomeScope =
    mode === 'all'
      ? { mode, root: null }
      : mode === 'dir'
        ? { mode, root: await normalizeScopeRoot(input?.root ?? '') }
        : { mode, root: focused ? normalizePath(dirname(focused.path)) : null }
  store.setScope(scope)
  return homeNow(orca)
}

interface HomeOptions {
  /** 等队列扫完再返回（重新扫描 / 单仓重试） */
  wait?: boolean
  /** 忽略索引缓存全量重扫 */
  force?: boolean
  /** 只详扫这一个仓（卡片墙上的"重试"按钮） */
  only?: string | null
}

/**
 * 首页多仓视图：首屏只同步详扫聚焦仓，其余用索引缓存兜住或先给占位，
 * 未扫的排进共享队列按 HOME_BATCH 分批推送；重复请求不会把同一个仓排两次。
 */
async function homeNow(orca: OrcaWorkerApi, opts: HomeOptions = {}): Promise<HomeView> {
  if (opts.wait && homeDrain) await homeDrain.catch(() => null)
  const settings = await readSettings(orca)
  const store = await runStore(orca)
  const cli = await ensureCli(orca, settings)
  const focused = await resolveWorkspace(orca)
  const lists = await orca.host.call('workspace.list', { includeStatus: false }).catch(() => null)
  const scope = await storedScope(store, focused)
  homeScopeShown = scope
  const found = await resolveHomeEntries(store, scope, focused, lists)
  // 范围变窄后，旧范围排队还没扫的仓不能再回填卡片墙；留下的条目要换成新算出的分支
  const fresh = new Map(found.map((entry) => [entry.path, entry]))
  homeScopeKeep = new Set(fresh.keys())
  homePending = homePending.flatMap((entry) => {
    const next = fresh.get(entry.path)
    return next ? [next] : []
  })
  const pinnedSet = new Set(store.pinned())
  const cache = store.repos()
  const previous = new Map(homeRepos.map((item) => [item.path, item]))
  const focusPath = focused ? normalizePath(focused.path) : null
  const only = opts.only ? normalizePath(opts.only) : null
  const repos: RepoSummary[] = []
  const queue: HomeEntry[] = []
  const scanOne = async (entry: HomeEntry, fallback: RepoSummary): Promise<RepoSummary> => {
    try {
      return await scanRepo(entry.path, { branch: entry.branch, git: gitRunner, store, lang: settings.language })
    } catch (error) {
      logError(orca, 'wiki.home.scan', error)
      return { ...fallback, scanError: '扫描失败' }
    }
  }
  for (const entry of found) {
    const cached = cache[entry.path] ?? previous.get(entry.path) ?? null
    const pinned = pinnedSet.has(entry.path)
    const base = cached && cached.scanAt > 0 ? { ...cached, pinned } : pendingSummary(entry, settings.language, pinned)
    const stale = base.scanAt === 0
    const targeted = entry.path === only
    if (targeted || (stale && entry.path === focusPath && !opts.force)) {
      repos.push(await scanOne(entry, base))
      continue
    }
    repos.push(base)
    if (stale || (opts.force && only === null)) queue.push(entry)
  }
  homeRepos = repos
  const queued = new Set(homePending.map((item) => item.path))
  for (const entry of queue) {
    if (!queued.has(entry.path)) homePending.push(entry)
  }
  if (homeDrain) await ensureHomeDrain(orca, store, settings.language).catch(() => null)
  else if (opts.wait) await drainHome(orca, store, settings.language, false)
  else ensureHomeDrain(orca, store, settings.language)
  const list = opts.wait ? postHome(orca, homePending.length > 0) : sortRepos(homeRepos)
  return { repos: list, scanning: homePending.length > 0, cli, scope }
}
async function pinRepo(orca: OrcaWorkerApi, path: string, pinned: boolean): Promise<HomeView> {
  const store = await runStore(orca)
  const wanted = normalizePath(path)
  const ids = store.pinned().filter((item) => normalizePath(item) !== wanted)
  if (pinned) ids.push(wanted)
  store.setPinned(ids)
  const summary = store.repos()[wanted]
  if (summary) store.putRepo({ ...summary, pinned })
  return homeNow(orca)
}

/** 语言参数只接受 BCP-47 短码，其余一律回落设置值，避免拼进磁盘路径 */
function safeLang(value: unknown, fallback: string): string {
  const raw = String(value ?? '')
  return /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,4})?$/.test(raw) ? raw : fallback
}

/** 卡片视角：状态沿用 scanRepo 的口径，正文数据一律现读文件层（缓存里的 relPath 不可信） */
async function loadCards(orca: OrcaWorkerApi, repoPath?: string, lang?: string): Promise<CardsViewResult> {
  const workspace = repoPath ? await workspaceForPath(orca, repoPath) : await resolveWorkspace(orca)
  if (!workspace) throw pluginError('invalid_params', 'No focused workspace')
  const settings = await readSettings(orca)
  const language = safeLang(lang, settings.language)
  const store = await runStore(orca)
  const summary = await scanRepo(workspace.path, {
    branch: workspace.branch ?? null,
    git: gitRunner,
    store,
    lang: language
  })
  const domain = await readCardsDomain(workspace.path, language)
  if (!domain) {
    return {
      language,
      status: 'missing',
      commit: null,
      modules: [],
      cards: [],
      repoCards: [],
      relations: [],
      scanErrors: [],
      nonStandard: summary.cards.nonStandard
    }
  }
  return {
    language,
    status: summary.cards.status,
    commit: domain.commit,
    modules: domain.modules,
    cards: domain.cards,
    repoCards: domain.repoCards,
    relations: domain.relations,
    scanErrors: domain.scanErrors,
    nonStandard: summary.cards.nonStandard
  }
}

/** 类别锚点（`## 标题 <!-- category:slug -->`）是元数据，不进正文 */
function stripCategoryAnchors(text: string): { body: string; anchors: string[] } {
  const anchors: string[] = []
  let hit = false
  const body = text
    .split('\n')
    .map((line) => {
      const slug = parseCategoryAnchor(line)
      if (!slug) return line
      hit = true
      anchors.push(slug)
      return line.replace(/\s*<!--\s*category:[^>]*-->\s*$/, '')
    })
    .join('\n')
  return { body: hit ? body : text, anchors }
}

async function loadCard(orca: OrcaWorkerApi, repoPath: string, lang: string, cardId: string): Promise<CardContent> {
  const workspace = repoPath ? await workspaceForPath(orca, repoPath) : await resolveWorkspace(orca)
  if (!workspace) throw pluginError('invalid_params', 'No focused workspace')
  const settings = await readSettings(orca)
  const language = safeLang(lang, settings.language)
  const domain = await readCardsDomain(workspace.path, language)
  const card =
    domain?.cards.find((item) => item.id === cardId) ??
    domain?.repoCards.find((item) => item.id === cardId) ??
    null
  if (!domain || !card) throw pluginError('invalid_params', `Knowledge card not found: ${cardId}`)

  bump(orca, keyOf(workspace.path, workspace.branch ?? null, language), `card:${cardId}`, 'views')
  const file = card.relPath ? knowledgeFilePath(workspace.path, language, card.relPath) : null
  const raw = file === null ? null : await readText(file)
  const stripped = stripCategoryAnchors(raw ?? '')
  const fitted = pageContentFits(stripped.body)
  const custom = stripped.anchors.filter((slug) => !(slug in CARD_CATEGORY_NAMES))
  const label = [categoryName(card.cardType, language), ...custom]
    .filter((item, index, all) => all.indexOf(item) === index)
    .join(' · ')

  const modulePath = card.modulePath
  const known = new Set(domain.modules.map((item) => item.path))
  const upstream: string[] = []
  const downstream: string[] = []
  const push = (list: string[], value: string) => {
    if (value && value !== modulePath && !list.includes(value)) list.push(value)
  }
  if (modulePath) {
    const parent = domain.modules.find((item) => item.path === modulePath)?.parentPath
    if (parent) push(upstream, parent)
    for (const relation of domain.relations) {
      if (relation.kind !== 'depends_on' && relation.kind !== 'version_of') continue
      if (relation.from === modulePath && known.has(relation.to)) push(upstream, relation.to)
      if (relation.to === modulePath && known.has(relation.from)) push(downstream, relation.from)
    }
    for (const item of domain.modules) {
      if (item.parentPath === modulePath) push(downstream, item.path)
    }
  }

  return {
    id: card.id,
    title: card.title,
    cardType: card.cardType,
    categoryLabel: label,
    body: fitted.body,
    truncated: fitted.truncated,
    modulePath,
    parents: upstream,
    children: downstream,
    relations: modulePath
      ? domain.relations.filter((relation) => relation.from === modulePath || relation.to === modulePath)
      : []
  }
}

async function hasLiveRun(
  orca: OrcaWorkerApi,
  workspace: WorkspaceInfo,
  lang: string
): Promise<boolean> {
  const store = await runStore(orca)
  const key = keyOf(workspace.path, workspace.branch ?? null, lang)
  return isLive(store.run(key, 'wiki')) || isLive(store.run(key, 'cards'))
}

const RECENT_LIMIT = 20

// 只比路径与哈希，不猜"为什么变"——变没变由文件层说了算，界面只负责展示
function diffRecent(
  baseline: Record<string, string>,
  current: Record<string, string>,
  modifiedAt: Record<string, number>
): RecentChange[] {
  const now = Date.now()
  const out: RecentChange[] = []
  for (const [path, hash] of Object.entries(current)) {
    const known = baseline[path]
    if (known === undefined) out.push({ path, kind: 'added', at: modifiedAt[path] ?? now })
    else if (known !== hash) out.push({ path, kind: 'updated', at: modifiedAt[path] ?? now })
  }
  for (const path of Object.keys(baseline)) {
    if (current[path] === undefined) out.push({ path, kind: 'removed', at: now })
  }
  return out
}

function mergeRecent(fresh: RecentChange[], prior: RecentChange[]): RecentChange[] {
  const merged: RecentChange[] = []
  const seen = new Set<string>()
  for (const item of [...fresh, ...prior]) {
    if (seen.has(item.path)) continue
    seen.add(item.path)
    merged.push(item)
    if (merged.length >= RECENT_LIMIT) break
  }
  return merged
}

async function computeState(
  orca: OrcaWorkerApi,
  explicitDone?: { terminalId: string; at: number },
  repoPath?: string,
  lang?: string
): Promise<{ state: WikiState; finished: boolean }> {
  const workspace = repoPath ? await workspaceForPath(orca, repoPath) : await resolveWorkspace(orca)
  const settings = await readSettings(orca)
  // 面板可以临时切语言，设置里的 language 只是默认值
  const language = typeof lang === 'string' && lang ? lang : settings.language
  if (!workspace) return { state: emptyState(language), finished: false }

  const scan = await scanWiki(workspace.path, language)
  const previous = await loadSnapshot(orca, workspace.id)
  const gitInfo = await readGit(workspace.path, previous?.head ?? null)

  const hashes: Record<string, string> = {}
  for (const page of scan.pages) hashes[page.path] = page.hash
  const existing = new Set(scan.pages.map((page) => page.path))
  const modifiedAt: Record<string, number> = {}
  for (const page of scan.pages) modifiedAt[page.path] = page.modifiedAt
  // 首轮扫描没有基线，别把整个 wiki 都报成"新增"
  const recent = mergeRecent(
    previous ? diffRecent(previous.pageHashes, hashes, modifiedAt) : [],
    previous?.recent ?? []
  )

  let snapshot = previous
  let baselineUpdated = false
  let finished = false

  const generating = previous?.generating ?? null
  if (previous && generating) {
    if (
      generating.submittedAt == null &&
      generating.workingAt == null &&
      Date.now() - generating.startedAt > GENERATION_GRACE_MS
    ) {
      snapshot = { ...previous, generating: null }
      baselineUpdated = true
    } else {
      const done = await isGenerationDone(
        orca,
        workspace.id,
        generating,
        explicitDone && explicitDone.terminalId === generating.terminalId
          ? explicitDone.at
          : undefined
      )
      if (done) {
        snapshot = {
          head: gitInfo.head ?? previous.head,
          pageHashes: hashes,
          edited: previous.edited.filter((page) => existing.has(page)),
          lastGeneratedAt: Date.now(),
          generating: null
        }
        baselineUpdated = true
        finished = true
      }
    }
  }

  if (!snapshot) {
    snapshot = {
      head: gitInfo.head,
      pageHashes: hashes,
      edited: [],
      lastGeneratedAt:
        scan.pages.length > 0 ? Math.max(...scan.pages.map((page) => page.modifiedAt)) : null,
      generating: null
    }
    baselineUpdated = true
  } else if (!baselineUpdated) {
    const edited = new Set(snapshot.edited.filter((page) => existing.has(page)))
    for (const page of scan.pages) {
      const known = snapshot.pageHashes[page.path]
      if (known !== undefined && known !== page.hash) edited.add(page.path)
    }
    snapshot = {
      ...snapshot,
      pageHashes: { ...snapshot.pageHashes, ...hashes },
      edited: [...edited].sort()
    }
  }

  snapshot = { ...snapshot, recent }

  if (!previous || JSON.stringify(previous) !== JSON.stringify(snapshot)) {
    await saveSnapshot(orca, workspace.id, snapshot)
  }

  // 官方文件层的摘要（含运行态）；失败不影响旧面板字段
  let summary: RepoSummary | null = null
  try {
    const store = await runStore(orca)
    summary = await scanRepo(workspace.path, {
      branch: workspace.branch ?? null,
      git: gitRunner,
      store,
      lang: scan.language
    })
  } catch (error) {
    logError(orca, 'wiki.summary.scan', error)
  }

  // 作用计数只是插件观测，读失败不能让状态面板空掉
  const effectsKey = keyOf(workspace.path, workspace.branch ?? null, scan.language)
  let effects: Record<string, EffectCount> = {}
  try {
    const { store, prime } = await ensureStore(orca)
    await prime(`effects:${effectsKey}`)
    effects = foldEffects(store.effects(effectsKey), effectsKey)
  } catch (error) {
    logError(orca, 'wiki.effects.read', error)
  }

  const editedSet = new Set(snapshot.edited)
  const pages: WikiPageMeta[] = scan.pages.map((page) => ({
    path: page.path,
    title: page.title,
    edited: editedSet.has(page.path),
    bytes: page.bytes,
    modifiedAt: page.modifiedAt
  }))

  return {
    state: {
      workspace: {
        id: workspace.id,
        name: workspace.name,
        branch: workspace.branch,
        path: workspace.path
      },
      status: deriveLegacyStatus({
        produced: scan.hasWiki,
        changedCount: gitInfo.changedFiles.length,
        active: snapshot.generating !== null || (await hasLiveRun(orca, workspace, scan.language))
      }),
      language: scan.language,
      languages: scan.languages,
      template: scan.template,
      pages,
      changedFiles: gitInfo.changedFiles,
      head: gitInfo.head,
      generating: snapshot.generating,
      lastGeneratedAt: snapshot.lastGeneratedAt,
      summary,
      run: summary?.wiki.run ?? null,
      domains: summary ? { wiki: summary.wiki.status, cards: summary.cards.status } : null,
      recent,
      effects
    },
    finished
  }
}

function statusBarView(state: WikiState): {
  text: string
  tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
  tooltip: string
} {
  const wiki: DomainStatus = state.domains?.wiki ?? legacyToDomain(state.status)
  const cards: DomainStatus | null = state.domains?.cards ?? null
  const tone = wiki === 'ready' ? 'success' : wiki === 'generating' ? 'accent' : wiki === 'stale' || wiki === 'partial' ? 'warning' : wiki === 'failed' || wiki === 'unreadable' ? 'danger' : 'neutral'
  const changed = state.changedFiles.length
  const label = wiki === 'stale' && changed > 0 ? `${STATUS_LABEL[wiki]}(${changed})` : STATUS_LABEL[wiki]
  return {
    text: cards && cards !== wiki && cards !== 'missing' ? `Wiki: ${label} · ${STATUS_LABEL[cards]}` : `Wiki: ${label}`,
    tone,
    tooltip:
      wiki === 'stale'
        ? `${changed} 个文件在上次生成后变更，点击刷新状态`
        : wiki === 'generating'
          ? 'Repo Wiki 正在生成，点击刷新状态'
          : `Repo Wiki：${STATUS_LABEL[wiki]}`
  }
}

async function updateStatusBar(orca: OrcaWorkerApi, state: WikiState): Promise<void> {
  const view = statusBarView(state)
  try {
    await orca.host.call('statusBar.update', {
      id: STATUS_BAR_ID,
      text: view.text,
      icon: 'book',
      tone: view.tone,
      tooltip: view.tooltip,
      visible: true
    })
  } catch (error) {
    logError(orca, 'statusBar.update', error)
  }
}

async function notifyUpdated(orca: OrcaWorkerApi, state: WikiState): Promise<void> {
  const name = state.workspace?.name
  try {
    await orca.host.call('notifications.show', {
      title: 'Repo Wiki updated',
      body: name ? `Wiki pages refreshed in ${name}` : 'Wiki pages refreshed'
    })
  } catch (error) {
    logError(orca, 'notifications.show', error)
  }
}

let queue: Promise<unknown> = Promise.resolve()

function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task)
  queue = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

async function refreshNow(
  orca: OrcaWorkerApi,
  explicitDone?: { terminalId: string; at: number },
  repoPath?: string,
  lang?: string
): Promise<WikiState> {
  const { state, finished } = await computeState(orca, explicitDone, repoPath, lang)
  if (finished) await notifyUpdated(orca, state)
  orca.panels.post('wiki.state', state)
  await updateStatusBar(orca, state)
  return state
}

function refresh(
  orca: OrcaWorkerApi,
  explicitDone?: { terminalId: string; at: number },
  repoPath?: string,
  lang?: string
): Promise<WikiState> {
  return serialized(() => refreshNow(orca, explicitDone, repoPath, lang))
}

function startGeneration(
  orca: OrcaWorkerApi,
  kindInput?: 'full' | 'stale',
  repoPath?: string
): Promise<{ terminalId: string | null; state: WikiState }> {
  return serialized(() => startGenerationNow(orca, kindInput, repoPath))
}

// ---- 生产者通道：qoder wiki CLI 优先，Agent 只做兜底 ----
// RunManager 的 cli 在构造时注入且只读，这里传一个可变引用、探测完改写，
// 不为一个字段去动已经测过的编排层。
const LIVE_STATES: RunView['state'][] = ['queued', 'running', 'cancelling']

let api: OrcaWorkerApi | null = null
let storeHandle: {
  orca: OrcaWorkerApi
  store: IndexStore
  prime: (key: string) => Promise<void>
} | null = null
let managerHandle: RunManager | null = null
let cliCache: { command: string; info: CliInfo } | null = null
const UNKNOWN_CLI: CliInfo = { available: false, command: 'qoder', version: null, checkedAt: 0 }
const cliRef = { available: false, command: 'qoder' }

function isLive(run: RunView | null): boolean {
  return run !== null && LIVE_STATES.includes(run.state)
}

function normalizePath(value: string): string {
  return String(value ?? '').replace(/\\/g, '/').replace(/\/+$/, '')
}

async function ensureStore(orca: OrcaWorkerApi): Promise<{
  store: IndexStore
  prime: (key: string) => Promise<void>
}> {
  if (!storeHandle || storeHandle.orca !== orca) {
    const bridge = syncKv({
      get: async (key) => await orca.storage.get(key),
      set: async (key, value) => {
        await orca.storage.set(key, value as JsonValue)
      }
    })
    // 运行态是界面与恢复逻辑唯一的共享面，先把它读进内存
    await bridge.prime('runs')
    storeHandle = { orca, store: new IndexStore(bridge.kv), prime: bridge.prime }
    managerHandle = null
  }
  return storeHandle
}

async function runStore(orca: OrcaWorkerApi): Promise<IndexStore> {
  return (await ensureStore(orca)).store
}

// ---- 本地作用计数 ----
// 服务端的效果评估口径拿不到，这里只记插件自己的观测：读正文/卡片算一次查看，
// 单页重生成真的派发出去才算"被用作上下文"。攒 5 s 合并落盘，避免每次点页面都写 storage。
const EFFECT_FLUSH_MS = 5000
type EffectField = keyof Omit<EffectCount, 'lastAt'>
let effectPending = new Map<string, Map<string, EffectCount>>()
let effectTimer: ReturnType<typeof setTimeout> | null = null

function emptyCount(): EffectCount {
  return { views: 0, usedInPrompt: 0, lastAt: 0 }
}

function bump(orca: OrcaWorkerApi, storeKey: string, entryKey: string, field: EffectField): void {
  let entries = effectPending.get(storeKey)
  if (!entries) {
    entries = new Map()
    effectPending.set(storeKey, entries)
  }
  const current = entries.get(entryKey) ?? emptyCount()
  entries.set(entryKey, { ...current, [field]: current[field] + 1, lastAt: Date.now() })
  if (effectTimer === null) {
    effectTimer = setTimeout(() => {
      effectTimer = null
      void flushEffects(orca)
    }, EFFECT_FLUSH_MS)
  }
}

function foldEffects(stored: Record<string, EffectCount>, storeKey: string): Record<string, EffectCount> {
  const out: Record<string, EffectCount> = { ...stored }
  for (const [entryKey, count] of effectPending.get(storeKey) ?? []) {
    const current = out[entryKey] ?? emptyCount()
    out[entryKey] = {
      views: current.views + count.views,
      usedInPrompt: current.usedInPrompt + count.usedInPrompt,
      lastAt: Math.max(current.lastAt, count.lastAt)
    }
  }
  return out
}

async function flushEffects(orca: OrcaWorkerApi): Promise<void> {
  if (effectTimer !== null) {
    clearTimeout(effectTimer)
    effectTimer = null
  }
  if (effectPending.size === 0) return
  const pending = [...effectPending]
  effectPending = new Map()
  try {
    const { store, prime } = await ensureStore(orca)
    for (const [storeKey, entries] of pending) {
      await prime(`effects:${storeKey}`)
      const merged = store.effects(storeKey)
      for (const [entryKey, count] of entries) {
        const current = merged[entryKey] ?? emptyCount()
        merged[entryKey] = {
          views: current.views + count.views,
          usedInPrompt: current.usedInPrompt + count.usedInPrompt,
          lastAt: Math.max(current.lastAt, count.lastAt)
        }
      }
      store.putEffects(storeKey, merged)
    }
  } catch (error) {
    logError(orca, 'wiki.effects.flush', error)
  }
}

async function runManager(orca: OrcaWorkerApi): Promise<RunManager> {
  const store = await runStore(orca)
  if (!managerHandle) {
    managerHandle = new RunManager({
      store,
      cli: cliRef,
      // 运行态一变就重扫：状态与进度都从 RunView 推导，不再另存一份
      onPatch: () => {
        void refresh(orca).catch((error) => logError(orca, 'wiki.run.patch', error))
      }
    })
  }
  return managerHandle
}

async function ensureCli(orca: OrcaWorkerApi, settings: PluginSettings): Promise<CliInfo> {
  const command = settings.wikiCliCommand.trim()
  if (!command) {
    cliRef.available = false
    cliRef.command = 'qoder'
    cliCache = null
    return { available: false, command, version: null, checkedAt: Date.now() }
  }
  if (!cliCache || cliCache.command !== command) {
    cliCache = { command, info: await detectQoder(command) }
  }
  cliRef.available = cliCache.info.available
  cliRef.command = command
  return cliCache.info
}

async function workspaceForPath(orca: OrcaWorkerApi, path: string): Promise<WorkspaceInfo | null> {
  const focused = await resolveWorkspace(orca)
  if (focused && normalizePath(focused.path) === normalizePath(path)) return focused
  const result = await orca.host.call('workspace.list', { includeStatus: false })
  const wanted = normalizePath(path)
  const hit = result.workspaces.find((item) => normalizePath(item.path) === wanted)
  if (!hit) return null
  return { id: hit.id, name: hit.name, branch: hit.branch, path: hit.path }
}

/** Agent 派发：终端起来还要等它就绪再补一次回车，这段是原 startGeneration 的派发部分 */
export async function dispatchAgent(args: {
  path: string
  prompt: string
  kind?: 'full' | 'stale'
}): Promise<{ terminalId: string | null }> {
  const orca = api
  if (!orca) throw pluginError('action_failed', 'Repo Wiki worker is not running')
  const workspace = await workspaceForPath(orca, args.path)
  if (!workspace) throw pluginError('invalid_params', 'No workspace for this repository')
  const settings = await readSettings(orca)
  const launched = await orca.host.call('agent.launch', {
    workspaceId: workspace.id,
    agent: settings.agent,
    prompt: args.prompt
  })
  const snapshot: Snapshot = (await loadSnapshot(orca, workspace.id)) ?? {
    head: null,
    pageHashes: {},
    edited: [],
    lastGeneratedAt: null,
    generating: null
  }
  snapshot.generating = {
    terminalId: launched.terminalId,
    startedAt: Date.now(),
    kind: args.kind ?? 'full',
    submittedAt: null,
    workingAt: null
  }
  await saveSnapshot(orca, workspace.id, snapshot)
  try {
    const delivery = await submitPromptWhenReady(
      orca,
      workspace.id,
      launched.terminalId,
      settings.agent
    )
    snapshot.generating = { ...snapshot.generating, ...delivery }
  } catch (error) {
    snapshot.generating = null
    await saveSnapshot(orca, workspace.id, snapshot)
    await refreshNow(orca).catch((refreshError) => logError(orca, 'wiki.generate.rollback', refreshError))
    throw error
  }
  await saveSnapshot(orca, workspace.id, snapshot)
  return { terminalId: launched.terminalId }
}

/** Qoder SingleItemRegeneration 的等价物：只喂该节点的依赖文件与现有正文 */
export async function regeneratePage(args: {
  path: string
  lang: string
  node: WikiNode
  current: string
}): Promise<{ dispatched: boolean; reason: string | null }> {
  const orca = api
  if (!orca) return { dispatched: false, reason: 'Repo Wiki worker is not running' }
  if (!args.node || !args.node.relPath) return { dispatched: false, reason: '缺少要重生成的页面路径' }
  const workspace = await workspaceForPath(orca, args.path)
  if (!workspace) return { dispatched: false, reason: 'No workspace for this repository' }
  const settings = await readSettings(orca)
  const store = await runStore(orca)
  const key = keyOf(workspace.path, workspace.branch ?? null, args.lang)
  if (isLive(store.run(key, 'wiki'))) return { dispatched: false, reason: '该仓库已有生成任务在跑' }
  await ensureCli(orca, settings)
  // CLI 没有单页重生成 flag（Task 11 实测），这条路径只能走 Agent
  if (!settings.fallbackToAgent) {
    return { dispatched: false, reason: errorCopy('cliNotDetected')?.text ?? '未检测到 qoder wiki CLI' }
  }
  const prompt = buildPageRegenerationPrompt({ language: args.lang, node: args.node, current: args.current })
  const run: RunView = {
    state: 'running',
    operation: 'generate',
    domain: 'wiki',
    stage: 'content',
    done: 0,
    total: null,
    percent: null,
    errorCode: null,
    retriable: false,
    startedAt: Date.now(),
    message: `单页重生成：${args.node.title || args.node.relPath}`,
    pid: null
  }
  store.putRun(key, 'wiki', run)
  try {
    await dispatchAgent({ path: workspace.path, prompt })
  } catch (error) {
    store.putRun(key, 'wiki', null)
    return { dispatched: false, reason: error instanceof Error ? error.message : String(error) }
  }
  await refresh(orca).catch((refreshError) => logError(orca, 'wiki.regeneratePage', refreshError))
  return { dispatched: true, reason: null }
}

async function buildFallbackPrompt(
  repoPath: string,
  language: string,
  input: { kind: 'full' | 'update'; changedFiles: readonly string[]; pages: WikiPageMeta[]; template: string }
): Promise<string> {
  const meta = await readRepowikiMeta(repoPath, language)
  const planText = await readText(join(repowikiRoot(repoPath), 'wiki_plan.yaml'))
  const guideFile = guidePath(repoPath)
  await mkdir(guideFile.slice(0, guideFile.lastIndexOf('/')), { recursive: true })
  await writeFile(guideFile, buildGenerationGuide({ language, template: input.template }), 'utf8')
  const plan = planText !== null ? parseWikiPlan(planText) : null
  return buildGenerationPrompt({
    language,
    template: input.template,
    kind: input.kind,
    changedFiles: input.changedFiles,
    nodes: meta ? buildWikiTree(meta.catalogs).nodes : [],
    editedPages: input.pages.filter((page) => page.edited).map((page) => page.path),
    cardNotes: (plan?.cardNotes ?? []).map((note) => note.text)
  })
}

async function startGenerationNow(
  orca: OrcaWorkerApi,
  kindInput?: 'full' | 'stale',
  repoPath?: string
): Promise<{ terminalId: string | null; state: WikiState }> {
  const workspace = repoPath ? await workspaceForPath(orca, repoPath) : await resolveWorkspace(orca)
  if (!workspace) throw pluginError('invalid_params', 'No focused workspace')
  const settings = await readSettings(orca)
  const before = await computeState(orca, undefined, repoPath)
  if (before.state.generating) {
    throw pluginError('conflict', 'Repo Wiki generation is already running')
  }
  const kind = kindInput ?? (before.state.status === 'stale' ? 'stale' : 'full')
  const language = before.state.language || settings.language
  const manager = await runManager(orca)
  await ensureCli(orca, settings)
  const runKey: RunKey = {
    path: workspace.path,
    branch: workspace.branch ?? null,
    lang: language,
    domain: 'wiki'
  }
  const started = manager.start(runKey, kind === 'stale' ? 'update' : 'generate')
  if (started.ok) {
    return { terminalId: null, state: await refreshNow(orca, undefined, repoPath) }
  }
  if (started.reason === 'conflict') throw pluginError('conflict', 'Repo Wiki generation is already running')
  if (started.reason === 'bad-args') throw pluginError('invalid_params', '生成参数不完整')
  if (!settings.fallbackToAgent) {
    throw pluginError('action_failed', errorCopy('cliNotDetected')?.text ?? '未检测到 qoder wiki CLI')
  }
  const prompt = await buildFallbackPrompt(workspace.path, language, {
    kind: kind === 'stale' ? 'update' : 'full',
    changedFiles: before.state.changedFiles,
    pages: before.state.pages,
    template: before.state.template ?? settings.template
  })
  const dispatched = await dispatchAgent({ path: workspace.path, prompt, kind })
  return { terminalId: dispatched.terminalId, state: await refreshNow(orca, undefined, repoPath) }
}

interface TreeContext {
  workspace: WorkspaceInfo
  language: string
  store: IndexStore
  nodes: WikiNode[]
  truncated: boolean
  nonStandard: boolean
  changed: Set<string>
}

/** 目录树以官方元数据为准；索引缓存只在本进程内复用（tree 键不落盘）。 */
async function treeContext(
  orca: OrcaWorkerApi,
  repoPath?: string,
  lang?: string
): Promise<TreeContext> {
  const workspace = repoPath ? await workspaceForPath(orca, repoPath) : await resolveWorkspace(orca)
  if (!workspace) throw pluginError('invalid_params', 'No focused workspace')
  const settings = await readSettings(orca)
  const language = lang && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,4})?$/.test(lang) ? lang : settings.language
  const store = await runStore(orca)
  // 目录树只认官方元数据：索引缓存里的 relPath 不是可信输入，建树成本低，不缓存
  const meta = await readRepowikiMeta(workspace.path, language)
  const built = meta ? buildWikiTree(meta.catalogs) : { nodes: [] as WikiNode[], truncated: false }
  const summary = store.repos()[normalizePath(workspace.path)]
  return {
    workspace,
    language,
    store,
    nodes: built.nodes,
    truncated: built.truncated,
    nonStandard: meta ? meta.nonStandard : summary?.wiki.nonStandard ?? true,
    changed: new Set(summary?.wiki.changedFiles ?? [])
  }
}

async function loadTree(orca: OrcaWorkerApi, repoPath?: string, lang?: string): Promise<WikiTreeResult> {
  const ctx = await treeContext(orca, repoPath, lang)
  return {
    nodes: ctx.nodes.map((node) => ({
      id: node.id,
      parentId: node.parentId,
      title: node.title,
      relPath: node.relPath,
      depth: node.depth,
      dependentFiles: [...node.dependentFiles],
      stale: node.dependentFiles.some((file) => ctx.changed.has(file)),
      hasChildren: node.hasChildren
    })),
    total: ctx.nodes.length,
    truncated: ctx.truncated,
    nonStandard: ctx.nonStandard,
    language: ctx.language
  }
}

/** 目录节点或正文尚未生成的段落返回空页（emptyDir），而不是报错。 */
async function readNodePage(
  orca: OrcaWorkerApi,
  nodeId: string,
  repoPath?: string,
  lang?: string
): Promise<WikiPageContent> {
  const ctx = await treeContext(orca, repoPath, lang)
  const node = ctx.nodes.find((item) => item.id === nodeId)
  if (!node) throw pluginError('invalid_params', `Wiki node not found: ${nodeId}`)
  const file = node.relPath ? pageFilePath(ctx.workspace.path, ctx.language, node.relPath) : null
  const body = file === null ? null : await readText(file)
  if (node.relPath === null || file === null || body === null) {
    return {
      path: node.relPath ?? '',
      title: node.title,
      content: '',
      edited: false,
      truncated: false,
      dependentFiles: [...node.dependentFiles],
      stale: node.dependentFiles.some((item) => ctx.changed.has(item)),
      nonStandard: ctx.nonStandard,
      nodeId: node.id,
      emptyDir: true
    }
  }
  return readPage(orca, node.relPath, ctx.workspace.path, ctx.language, node.id)
}

/** 引用文件跳源码：路径必须落在仓库内，越界一律报错。 */
async function openSourceFile(
  orca: OrcaWorkerApi,
  file: string,
  repoPath?: string
): Promise<{ opened: boolean }> {
  const workspace = repoPath ? await workspaceForPath(orca, repoPath) : await resolveWorkspace(orca)
  if (!workspace) {
    throw pluginError(
      'invalid_params',
      repoPath ? `${repoPath} 不是 Orca 工作区，无法在编辑器中打开` : 'No focused workspace'
    )
  }
  const root = resolve(workspace.path)
  const target = resolve(root, String(file ?? '').replace(/\\/g, '/'))
  if (target === root || !target.startsWith(`${root}/`)) {
    throw pluginError('invalid_params', `Source file outside the repo: ${file}`)
  }
  try {
    await stat(target)
  } catch {
    // 让面板自己报"这个仓里没有这个文件"，而不是等宿主弹 ENOENT
    throw pluginError('not_found', `${relative(root, target)} 不在 ${workspace.path} 中，可能来自另一个仓库`)
  }
  await orca.host.call('editor.open', { workspaceId: workspace.id, path: relative(root, target) })
  return { opened: true }
}

/**
 * 面板可写的正文路径：只放过当前语言 content 目录下的 Markdown 文件。
 * 传入可以是页面相对路径（`content/x.md`）或带语言前缀的（`zh/content/x.md`），
 * 语言前缀必须等于当前语言；`wiki_plan.yaml`、`meta/*.json`、别的语言一律拒绝。
 */
export function assertEditableRelPath(relPath: string, lang: string): string | null {
  const clean = String(relPath ?? '').replace(/\\/g, '/')
  if (!clean || clean.startsWith('/') || clean.includes('\u0000')) return null
  const parts = clean.split('/')
  if (parts.includes('..') || parts.includes('')) return null
  const locale = String(lang ?? '').trim()
  const rel = locale && parts[0] === locale ? parts.slice(1) : parts
  if (rel.length < 2 || rel[0] !== 'content') return null
  if (!/\.md$/i.test(rel[rel.length - 1])) return null
  return rel.join('/')
}

function safePagePath(pagePath: string): string | null {
  if (!pagePath || pagePath.includes('\\') || pagePath.startsWith('/')) return null
  if (pagePath.split('/').includes('..')) return null
  if (!/^content\/.+\.md$/i.test(pagePath)) return null
  return pagePath
}

async function readPage(
  orca: OrcaWorkerApi,
  pagePath: string,
  repoPath?: string,
  lang?: string,
  nodeId?: string | null
): Promise<WikiPageContent> {
  const relativePath = safePagePath(pagePath)
  if (!relativePath) throw pluginError('invalid_params', 'Invalid wiki page path')
  const workspace = repoPath ? await workspaceForPath(orca, repoPath) : await resolveWorkspace(orca)
  if (!workspace) throw pluginError('invalid_params', 'No focused workspace')
  const settings = await readSettings(orca)
  const scan = await scanWiki(workspace.path, lang || settings.language)
  // 二次校验：路径必须先 resolve 再断言落在 <lang>/content/ 内
  const file = pageFilePath(workspace.path, scan.language, relativePath)
  if (!file) throw pluginError('invalid_params', 'Invalid wiki page path')
  const page = scan.pages.find((item) => item.path === relativePath)
  if (!page) throw pluginError('action_failed', `Wiki page not found: ${relativePath}`)
  const snapshot = await loadSnapshot(orca, workspace.id)
  const store = await runStore(orca)
  const meta = await readRepowikiMeta(workspace.path, scan.language)
  const node = meta
    ? buildWikiTree(meta.catalogs).nodes.find((item) => item.relPath === relativePath)
    : null
  const fitted = pageContentFits((await readText(file)) ?? page.content)
  bump(orca, keyOf(workspace.path, workspace.branch ?? null, scan.language), `page:${relativePath}`, 'views')
  const changed = new Set(store.repos()[normalizePath(workspace.path)]?.wiki.changedFiles ?? [])
  const dependentFiles = node?.dependentFiles ?? []
  return {
    path: page.path,
    title: page.title,
    content: fitted.body,
    edited: snapshot?.edited.includes(page.path) ?? false,
    truncated: fitted.truncated,
    dependentFiles,
    stale: dependentFiles.some((file) => changed.has(file)),
    nonStandard: meta ? meta.nonStandard : true,
    nodeId: nodeId ?? node?.id ?? null,
    updatedAt: page.modifiedAt,
    emptyDir: false
  }
}

async function openPageInEditor(
  orca: OrcaWorkerApi,
  pagePath: string,
  repoPath?: string,
  lang?: string
): Promise<{ opened: boolean }> {
  const relativePath = safePagePath(pagePath)
  if (!relativePath) throw pluginError('invalid_params', 'Invalid wiki page path')
  const workspace = repoPath ? await workspaceForPath(orca, repoPath) : await resolveWorkspace(orca)
  if (!workspace) throw pluginError('invalid_params', 'No focused workspace')
  const settings = await readSettings(orca)
  const scan = await scanWiki(workspace.path, lang || settings.language)
  if (!scan.pages.some((item) => item.path === relativePath)) {
    throw pluginError('action_failed', `Wiki page not found: ${relativePath}`)
  }
  const relativePathInWorkspace = ['.qoder', 'repowiki', scan.language, relativePath].join('/')
  await orca.host.call('editor.open', {
    workspaceId: workspace.id,
    path: relativePathInWorkspace
  })
  return { opened: true }
}

/** 面板内保存正文：先留原文快照，再落盘，最后刷新让 edited 徽标立刻生效 */
async function savePage(
  orca: OrcaWorkerApi,
  input: { path: string; content: string; repo?: string; lang?: string; nodeId?: string | null }
): Promise<{ saved: boolean; message: string }> {
  const body = typeof input.content === 'string' ? input.content : ''
  if (body.length > MAX_PAGE_BODY) {
    throw pluginError('invalid_params', `正文超过 ${MAX_PAGE_BODY} 字符，请改用编辑器`)
  }
  const settings = await readSettings(orca)
  const workspace = input.repo ? await workspaceForPath(orca, input.repo) : await resolveWorkspace(orca)
  if (!workspace) throw pluginError('invalid_params', '没有聚焦的工作区')
  const scan = await scanWiki(workspace.path, input.lang || settings.language)
  const rel = assertEditableRelPath(input.path, scan.language)
  if (!rel) throw pluginError('invalid_params', '只能保存当前语言 content 目录下的 Markdown 正文')
  const file = pageFilePath(workspace.path, scan.language, rel)
  if (!file) throw pluginError('invalid_params', 'Invalid wiki page path')
  const page = scan.pages.find((item) => item.path === rel)
  if (!page) throw pluginError('action_failed', `Wiki page not found: ${rel}`)
  const snapshot = await loadSnapshot(orca, workspace.id)
  const nodeId = String(input.nodeId ?? '').trim()
  const before = await readText(file)
  const backups = { ...(snapshot?.backups ?? {}) }
  if (nodeId && before !== null) backups[`backup:${nodeId}`] = before
  await writeFile(file, body, 'utf8')
  if (snapshot) await saveSnapshot(orca, workspace.id, { ...snapshot, backups })
  await refresh(orca, undefined, workspace.path, scan.language)
  return { saved: true, message: `已保存 ${rel}` }
}

function markGenerationWorking(
  orca: OrcaWorkerApi,
  workspaceId: string,
  terminalId: string,
  at: number
): Promise<void> {
  return serialized(() => markGenerationWorkingNow(orca, workspaceId, terminalId, at))
}

async function markGenerationWorkingNow(
  orca: OrcaWorkerApi,
  workspaceId: string,
  terminalId: string,
  at: number
): Promise<void> {
  const snapshot = await loadSnapshot(orca, workspaceId)
  const generating = snapshot?.generating
  if (!snapshot || !generating || generating.terminalId !== terminalId) return
  if (generating.workingAt != null) return
  snapshot.generating = {
    ...generating,
    submittedAt: generating.submittedAt ?? at,
    workingAt: at
  }
  await saveSnapshot(orca, workspaceId, snapshot)
}

function finishGenerationForWorkspace(
  orca: OrcaWorkerApi,
  workspaceId: string,
  terminalId: string,
  doneAt: number
): Promise<void> {
  return serialized(() => finishGenerationForWorkspaceNow(orca, workspaceId, terminalId, doneAt))
}

async function finishGenerationForWorkspaceNow(
  orca: OrcaWorkerApi,
  workspaceId: string,
  terminalId: string,
  doneAt: number
): Promise<void> {
  const snapshot = await loadSnapshot(orca, workspaceId)
  const generating = snapshot?.generating
  if (!snapshot || !generating || generating.terminalId !== terminalId) return
  if (generating.workingAt == null || doneAt < generating.workingAt) return
  const context = await orca.host.call('workspace.readContext', {})
  if (context?.workspaceId === workspaceId) {
    await refreshNow(orca, { terminalId, at: doneAt })
    return
  }
  const workspace = await findWorkspace(orca, workspaceId)
  if (!workspace) return
  const settings = await readSettings(orca)
  const scan = await scanWiki(workspace.path, settings.language)
  const gitInfo = await readGit(workspace.path, snapshot.head)
  const hashes: Record<string, string> = {}
  for (const page of scan.pages) hashes[page.path] = page.hash
  const existing = new Set(scan.pages.map((page) => page.path))
  const updated: Snapshot = {
    head: gitInfo.head ?? snapshot.head,
    pageHashes: hashes,
    edited: snapshot.edited.filter((page) => existing.has(page)),
    lastGeneratedAt: Date.now(),
    generating: null
  }
  await saveSnapshot(orca, workspaceId, updated)
  const store = await runStore(orca)
  const prefix = `${normalizePath(workspace.path)}#`
  for (const [id, run] of Object.entries(store.runs())) {
    // 只清 Agent 兜底登记的那条（pid 为空）；CLI 运行由 run-manager 自己收尾
    if (!run || run.pid || !id.startsWith(prefix)) continue
    const split = splitRunId(id)
    if (split) store.putRun(split.key, split.domain, null)
  }
  await notifyUpdated(orca, {
    ...emptyState(settings.language),
    workspace: {
      id: workspace.id,
      name: workspace.name,
      branch: workspace.branch,
      path: workspace.path
    }
  })
}

const START_FAILURES: Record<string, string> = {
  conflict: '已有生成任务在跑，先取消或等它结束',
  'no-cli': '未检测到 qoder wiki CLI',
  'bad-args': '生成参数不合法'
}

function runKeyFor(workspace: WorkspaceInfo, settings: PluginSettings, domain: Domain): RunKey {
  return {
    path: normalizePath(workspace.path),
    branch: workspace.branch ?? null,
    lang: settings.language,
    domain
  }
}

async function targetWorkspace(orca: OrcaWorkerApi, path?: string): Promise<WorkspaceInfo | null> {
  return path ? await workspaceForPath(orca, path) : await resolveWorkspace(orca)
}

/** 操作区/命令共用的写入口：CLI 可用走 CLI，不可用才考虑 Agent 兜底 */
async function runRequested(
  orca: OrcaWorkerApi,
  input: { path?: string; op: Operation; domain: Domain }
): Promise<{ started: boolean; reason: string | null; state: WikiState | null }> {
  const settings = await readSettings(orca)
  const workspace = await targetWorkspace(orca, input.path)
  if (!workspace) return { started: false, reason: '没有聚焦的工作区', state: null }
  const cli = await ensureCli(orca, settings)
  if (cli.available) {
    const manager = await runManager(orca)
    const result = manager.start(runKeyFor(workspace, settings, input.domain), input.op)
    if (!result.ok) {
      return { started: false, reason: START_FAILURES[result.reason] ?? String(result.reason), state: null }
    }
    return {
      started: true,
      reason: null,
      state: await refresh(orca, undefined, workspace.path, settings.language)
    }
  }
  if (input.domain === 'cards') {
    return { started: false, reason: '知识卡片只能由 qoder wiki CLI 生成', state: null }
  }
  if (!settings.fallbackToAgent) {
    return { started: false, reason: '未检测到 qoder wiki CLI，且设置里关闭了 Agent 兜底', state: null }
  }
  const dispatched = await startGeneration(orca, input.op === 'generate' ? 'full' : 'stale', workspace.path)
  return {
    started: dispatched.terminalId !== null,
    reason: dispatched.terminalId === null ? 'Agent 终端未能启动' : null,
    state: dispatched.state
  }
}

async function cancelRequested(
  orca: OrcaWorkerApi,
  input: { path?: string; domain: Domain }
): Promise<{ cancelled: boolean }> {
  const settings = await readSettings(orca)
  const workspace = await targetWorkspace(orca, input.path)
  if (!workspace) return { cancelled: false }
  const manager = await runManager(orca)
  if (manager.cancel(runKeyFor(workspace, settings, input.domain)).ok) {
    await refresh(orca, undefined, workspace.path, settings.language)
    return { cancelled: true }
  }
  // Agent 兜底的运行不在 run store 里，只能关掉它的终端并清快照
  const snapshot = await loadSnapshot(orca, workspace.id)
  const terminalId = snapshot?.generating?.terminalId
  if (!terminalId) return { cancelled: false }
  if (!orca.host.has('terminal.close')) return { cancelled: false }
  try {
    await orca.host.call('terminal.close', { terminalId })
  } catch (error) {
    logError(orca, 'terminal.close', error)
    return { cancelled: false }
  }
  await saveSnapshot(orca, workspace.id, { ...snapshot, generating: null })
  await refresh(orca, undefined, workspace.path, settings.language)
  return { cancelled: true }
}

const LANGUAGE_TOKEN = /^[a-z0-9-]{1,16}$/i

/** "打开产物目录"：宿主没有 reveal 方法，起一个终端列出 .qoder/repowiki/{lang} */
async function openArtifactDir(
  orca: OrcaWorkerApi,
  path?: string,
  lang?: string
): Promise<{ opened: boolean; dir: string }> {
  const settings = await readSettings(orca)
  const workspace = await targetWorkspace(orca, path)
  if (!workspace) throw pluginError('invalid_params', '没有聚焦的工作区')
  const raw = String(lang ?? settings.language ?? 'zh').trim()
  const language = LANGUAGE_TOKEN.test(raw) ? raw : 'zh'
  const dir = `.qoder/repowiki/${language}`
  await orca.host.call('terminal.create', {
    workspaceId: workspace.id,
    title: 'Repo Wiki 产物',
    command: `ls -la ${dir}`
  })
  return { opened: true, dir }
}

/** 交换包动作：导出＝只打文件层的包，导入＝并回文件层，团队动作＝经 CLI 同步共享空间 */
async function exchangeRequested(
  orca: OrcaWorkerApi,
  input: {
    path?: string
    action: 'export' | 'import' | 'upload' | 'download'
    source?: string
    confirmed?: boolean
  }
): Promise<{ ok: boolean; message: string }> {
  if (input.action === 'upload' || input.action === 'download') {
    return teamExchange(orca, input.action, input.path, input.confirmed)
  }
  const settings = await readSettings(orca)
  const workspace = await targetWorkspace(orca, input.path)
  if (!workspace) return { ok: false, message: '没有聚焦的工作区' }
  const raw = String(settings.language ?? 'zh').trim()
  const lang = LANGUAGE_TOKEN.test(raw) ? raw : 'zh'
  if (input.action === 'export') {
    // 只打文件层的包：不调用 `qoder wiki sync --export`——那属于要用户先点头的 CLI 动作
    const zip = await zipExport(
      workspace.path,
      join(exchangeDir(), `${basename(workspace.path)}-${lang}.zip`)
    )
    return { ok: zip.ok, message: zip.message }
  }
  const result = await importPackage(workspace.path, lang, input.source)
  if (result.ok) await refresh(orca)
  return { ok: result.ok, message: result.message }
}

/** 团队同步：真的起了 `qoder wiki sync` 才重扫该仓，下载回来的产物要立刻反映到界面 */
async function teamExchange(
  orca: OrcaWorkerApi,
  action: 'upload' | 'download',
  path?: string,
  confirmed?: boolean
): Promise<{ ok: boolean; message: string }> {
  const settings = await readSettings(orca)
  const workspace = await targetWorkspace(orca, path)
  if (!workspace) return { ok: false, message: '没有聚焦的工作区' }
  const raw = String(settings.language ?? 'zh').trim()
  const lang = LANGUAGE_TOKEN.test(raw) ? raw : 'zh'
  const cli = await ensureCli(orca, settings)
  const result = await teamAction(cli, workspace.path, action, workspace.branch ?? null, lang, {
    confirmed,
    uploadAfterGenerate: settings.uploadAfterGenerate
  })
  if (!result.ok) return { ok: false, message: result.message }
  await homeNow(orca, { wait: true, only: workspace.path })
  await refresh(orca, undefined, workspace.path, lang)
  return { ok: true, message: result.message }
}

let checkTimer: ReturnType<typeof setInterval> | null = null

/** 自动检查：只把状态刷成 stale 并提示一次，绝不启动生成（消耗 Credits 的动作必须人来点） */
async function checkUpstream(orca: OrcaWorkerApi): Promise<{ stale: boolean; notified: boolean }> {
  const settings = await readSettings(orca)
  if (!settings.autoCheck) return { stale: false, notified: false }
  const state = await refresh(orca)
  if (state.status !== 'stale' || !state.workspace) return { stale: false, notified: false }
  const key = `notified:${normalizePath(state.workspace.path)}#${state.head ?? 'unknown'}`
  if ((await orca.storage.get(key)) === true) return { stale: true, notified: false }
  await orca.storage.set(key, true)
  try {
    await orca.host.call('notifications.show', {
      title: 'Repo Wiki 有可用更新',
      body: `${state.workspace.name} 自上次生成后有 ${state.changedFiles.length} 个文件变更`
    })
  } catch (error) {
    logError(orca, 'autoCheck.notify', error)
  }
  return { stale: true, notified: true }
}

/** 供命令与测试手动跑一次上游检查（定时器回调也走这里） */
export async function runAutoCheck(): Promise<{ stale: boolean; notified: boolean }> {
  const orca = api
  if (!orca) throw pluginError('action_failed', 'Repo Wiki worker is not running')
  return checkUpstream(orca)
}

async function startAutoCheck(orca: OrcaWorkerApi): Promise<void> {
  if (checkTimer) return
  const settings = await readSettings(orca)
  if (!settings.autoCheck) return
  const minutes = settings.checkIntervalMinutes
  checkTimer = setInterval(() => {
    void checkUpstream(orca).catch((error) => logError(orca, 'autoCheck', error))
  }, minutes * 60_000)
  checkTimer.unref?.()
}

export default function activate(orca: OrcaWorkerApi): void {
  api = orca
  orca.panels.handle('wiki.state', async (input) => refresh(orca, undefined, input?.path, input?.lang))
  orca.panels.handle('wiki.refresh', async (input) => refresh(orca, undefined, input?.path, input?.lang))
  orca.panels.handle('wiki.home', async () => homeNow(orca))
  orca.panels.handle('wiki.homeScope', async (input) => switchHomeScope(orca, input))
  orca.panels.handle('wiki.rescan', async (input) =>
    homeNow(orca, input?.path ? { wait: true, only: input.path } : { wait: true, force: true })
  )
  orca.panels.handle('wiki.pin', async (input) => pinRepo(orca, input.path, input.pinned))
  orca.panels.handle('wiki.page', async (input) =>
    input.nodeId && !input.path
      ? readNodePage(orca, input.nodeId, input.repo, input.lang)
      : readPage(orca, String(input.path ?? ''), input.repo, input.lang, input.nodeId ?? null)
  )
  orca.panels.handle('wiki.tree', async (input) => loadTree(orca, input?.path, input?.lang))
  orca.panels.handle('wiki.openFile', async (input) => openSourceFile(orca, input.file, input.repo))
  orca.panels.handle('wiki.generate', async (input) => startGeneration(orca, input?.kind, input?.path))
  orca.panels.handle('wiki.regeneratePage', async (input) => {
    const ctx = await treeContext(orca, input.path, input.lang)
    const node = ctx.nodes.find((item) => item.id === input.nodeId)
    if (!node || !node.relPath) return { dispatched: false, reason: '找不到该页面' }
    const file = pageFilePath(ctx.workspace.path, ctx.language, node.relPath)
    if (!file) return { dispatched: false, reason: '页面路径不在 content/ 下' }
    const current = (await readText(file)) ?? ''
    const result = await regeneratePage({ path: ctx.workspace.path, lang: ctx.language, node, current })
    if (result.dispatched) {
      bump(
        orca,
        keyOf(ctx.workspace.path, ctx.workspace.branch ?? null, ctx.language),
        `page:${node.relPath}`,
        'usedInPrompt'
      )
    }
    return result
  })
  orca.panels.handle('wiki.cards', async (input) => loadCards(orca, input?.path, input?.lang))
  orca.panels.handle('wiki.card', async (input) =>
    loadCard(orca, input.path, input.lang, input.cardId)
  )
  orca.panels.handle('wiki.run', async (input) => runRequested(orca, input))
  orca.panels.handle('wiki.cancel', async (input) => cancelRequested(orca, input))
  orca.panels.handle('wiki.openDir', async (input) => openArtifactDir(orca, input?.path, input?.lang))
  orca.panels.handle('wiki.exchange', async (input) => exchangeRequested(orca, input))
  orca.panels.handle('wiki.savePage', async (input) => savePage(orca, input))
  orca.panels.handle('wiki.openPage', async (input) =>
    // 旧调用只传页面路径；新调用传仓库路径 + relPath
    openPageInEditor(orca, input.relPath ?? input.path, input.relPath ? input.path : undefined, input.lang)
  )

  const runCommand = (op: Operation, domain: Domain) => async () => {
    const result = await runRequested(orca, { op, domain })
    if (!result.started) return `Repo Wiki：${result.reason ?? '未能开始'}`
    return op === 'generate' && domain === 'cards'
      ? 'Repo Wiki：知识卡片生成已开始'
      : `Repo Wiki：${op === 'regenerate' ? '重新生成' : op === 'update' ? '增量更新' : '生成'}已开始`
  }
  orca.commands.register('repo-wiki.generate', runCommand('generate', 'wiki'))
  orca.commands.register('repo-wiki.update', runCommand('update', 'wiki'))
  orca.commands.register('repo-wiki.regenerate', runCommand('regenerate', 'wiki'))
  orca.commands.register('repo-wiki.cancel', async () => {
    const result = await cancelRequested(orca, { domain: 'wiki' })
    return result.cancelled ? 'Repo Wiki：已取消生成' : 'Repo Wiki：当前没有可取消的生成'
  })
  orca.commands.register('repo-wiki.openDir', async () => {
    const result = await openArtifactDir(orca)
    return `Repo Wiki：已在终端进入 ${result.dir}`
  })
  // 命令面板与操作区共用同一条入口；团队动作的确认也只在面板按钮上给
  for (const action of ['export', 'import', 'pull', 'upload'] as const) {
    orca.commands.register(`repo-wiki.${action}`, async () => {
      const result = await exchangeRequested(orca, {
        action: action === 'pull' ? 'download' : action
      })
      return `Repo Wiki：${result.message}`
    })
  }
  orca.commands.register('repo-wiki.refresh', async () => {
    const state = await refresh(orca)
    const suffix = state.changedFiles.length > 0 ? `（${state.changedFiles.length} 个文件变更）` : ''
    return `Repo Wiki：${STATUS_LABEL[state.domains?.wiki ?? legacyToDomain(state.status)]}${suffix}`
  })
  orca.commands.register('repo-wiki.check', async () => {
    const result = await checkUpstream(orca)
    return result.stale ? 'Repo Wiki：检测到上游变更，可更新' : 'Repo Wiki：没有需要更新的变更'
  })

  orca.events.on('workspace.changed', async () => {
    try {
      await refresh(orca)
    } catch (error) {
      logError(orca, 'workspace.changed', error)
    }
  })

  orca.events.on('agent.status.changed', async (payload) => {
    if (!payload.terminalId) return
    const workspaceId = payload.workspaceListId ?? payload.workspaceId
    if (!workspaceId) return
    const at = payload.receivedAt ?? Date.now()
    try {
      if (payload.state === 'working') {
        await markGenerationWorking(orca, workspaceId, payload.terminalId, at)
      } else if (payload.state === 'done') {
        await finishGenerationForWorkspace(orca, workspaceId, payload.terminalId, at)
      }
    } catch (error) {
      logError(orca, 'agent.status.changed', error)
    }
  })

  void recoverRuns(orca).catch((error) => logError(orca, 'activate.recover', error))
  void startAutoCheck(orca).catch((error) => logError(orca, 'activate.autoCheck', error))
  void refresh(orca).catch((error) => logError(orca, 'activate', error))
}

/** 上次 worker 被杀掉时留下的运行态：按 pid 判活，别让它一直显示"正在生成" */
async function recoverRuns(orca: OrcaWorkerApi): Promise<void> {
  const manager = await runManager(orca)
  const recovered = manager.recover()
  if (recovered.length > 0) await refresh(orca)
}

export function deactivate(): void {
  if (api) void flushEffects(api)
  if (checkTimer) clearInterval(checkTimer)
  checkTimer = null
  if (managerHandle) managerHandle.dispose()
  managerHandle = null
  storeHandle = null
  // 首页的模块级状态属于上一次激活，留着会让重启后的第一屏拿到旧范围/旧队列
  homeRepos = []
  homePending = []
  homeDrain = null
  homeScopeKeep = null
  homeScopeShown = { mode: 'cwd', root: null }
  homeSig = ''
  cliCache = null
  cliRef.available = false
  api = null
}
