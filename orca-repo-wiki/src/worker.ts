import { execFile } from 'node:child_process'
import { cp, mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import type { WikiGenerating, WikiPageContent, WikiPageMeta, WikiState } from './protocol'
import {
  collectChangedFiles,
  hashText,
  pageTitle,
  parseNameOnly,
  parsePorcelainPaths
} from './wiki-core'
import { buildGenerationGuide, buildGenerationPrompt, guidePath } from './prompt'
import { deriveLegacyStatus } from './status'
import { buildWikiTree } from './paths'
import { detectTemplate, parseWikiPlan } from './wiki-plan'
import { readRepowikiMeta, repowikiRoot } from './repowiki-fs'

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
}

interface Snapshot {
  head: string | null
  pageHashes: Record<string, string>
  edited: string[]
  lastGeneratedAt: number | null
  generating: WikiGenerating | null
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
const STATUS_BAR_ID = 'repo-wiki-status'
const GENERATION_GRACE_MS = 15000
const AGENT_POLL_MS = 300
const AGENT_READY_TIMEOUT_MS = 12000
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
  return {
    agent: pick('agent', 'qoder'),
    language: pick('language', 'zh'),
    template: pick('template', 'architecture')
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
    lastGeneratedAt: null
  }
}

type AgentState = 'working' | 'blocked' | 'waiting' | 'done'

async function findTerminalAgent(
  orca: OrcaWorkerApi,
  workspaceId: string,
  terminalId: string
): Promise<{ state: AgentState } | null> {
  const result = await orca.host.call('agents.list', { workspaceId })
  const agent = result.agents.find((item) => item.terminalId === terminalId)
  return agent ? { state: agent.state } : null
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

async function submitPromptWhenReady(
  orca: OrcaWorkerApi,
  workspaceId: string,
  terminalId: string
): Promise<{ submittedAt: number; workingAt: number }> {
  const readyDeadline = Date.now() + AGENT_READY_TIMEOUT_MS
  let agent = await findTerminalAgent(orca, workspaceId, terminalId)
  while (!agent && Date.now() < readyDeadline) {
    await sleep(AGENT_POLL_MS)
    agent = await findTerminalAgent(orca, workspaceId, terminalId)
  }
  if (!agent) {
    throw pluginError('action_failed', 'The agent terminal did not become ready in time')
  }

  if (agent.state === 'working' || agent.state === 'blocked' || agent.state === 'waiting') {
    const now = Date.now()
    return { submittedAt: now, workingAt: now }
  }

  const submittedAt = await sendSubmitKey(orca, terminalId)
  const startDeadline = submittedAt + PROMPT_START_TIMEOUT_MS
  while (Date.now() < startDeadline) {
    await sleep(AGENT_POLL_MS)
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

async function computeState(
  orca: OrcaWorkerApi,
  explicitDone?: { terminalId: string; at: number }
): Promise<{ state: WikiState; finished: boolean }> {
  const workspace = await resolveWorkspace(orca)
  const settings = await readSettings(orca)
  if (!workspace) return { state: emptyState(settings.language), finished: false }

  const scan = await scanWiki(workspace.path, settings.language)
  const previous = await loadSnapshot(orca, workspace.id)
  const gitInfo = await readGit(workspace.path, previous?.head ?? null)

  const hashes: Record<string, string> = {}
  for (const page of scan.pages) hashes[page.path] = page.hash
  const existing = new Set(scan.pages.map((page) => page.path))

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

  if (!previous || JSON.stringify(previous) !== JSON.stringify(snapshot)) {
    await saveSnapshot(orca, workspace.id, snapshot)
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
        active: snapshot.generating !== null
      }),
      language: scan.language,
      languages: scan.languages,
      template: scan.template,
      pages,
      changedFiles: gitInfo.changedFiles,
      head: gitInfo.head,
      generating: snapshot.generating,
      lastGeneratedAt: snapshot.lastGeneratedAt
    },
    finished
  }
}

function statusBarView(state: WikiState): {
  text: string
  tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
  tooltip: string
} {
  switch (state.status) {
    case 'generating':
      return {
        text: 'Wiki: generating',
        tone: 'accent',
        tooltip: 'Repo Wiki is being generated by an agent'
      }
    case 'stale':
      return {
        text: `Wiki: stale (${state.changedFiles.length})`,
        tone: 'warning',
        tooltip: `${state.changedFiles.length} files changed since the wiki was last generated`
      }
    case 'missing':
      return {
        text: 'Wiki: missing',
        tone: 'neutral',
        tooltip: 'No Repo Wiki found for the focused workspace'
      }
    default:
      return {
        text: 'Wiki: ready',
        tone: 'success',
        tooltip: 'Repo Wiki is up to date'
      }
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
  explicitDone?: { terminalId: string; at: number }
): Promise<WikiState> {
  const { state, finished } = await computeState(orca, explicitDone)
  if (finished) await notifyUpdated(orca, state)
  orca.panels.post('wiki.state', state)
  await updateStatusBar(orca, state)
  return state
}

function refresh(
  orca: OrcaWorkerApi,
  explicitDone?: { terminalId: string; at: number }
): Promise<WikiState> {
  return serialized(() => refreshNow(orca, explicitDone))
}

function startGeneration(
  orca: OrcaWorkerApi,
  kindInput?: 'full' | 'stale'
): Promise<{ terminalId: string; state: WikiState }> {
  return serialized(() => startGenerationNow(orca, kindInput))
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
  kindInput?: 'full' | 'stale'
): Promise<{ terminalId: string; state: WikiState }> {
  const workspace = await resolveWorkspace(orca)
  if (!workspace) throw pluginError('invalid_params', 'No focused workspace')
  const settings = await readSettings(orca)
  const before = await computeState(orca)
  if (before.state.generating) {
    throw pluginError('conflict', 'Repo Wiki generation is already running')
  }
  const kind = kindInput ?? (before.state.status === 'stale' ? 'stale' : 'full')
  const language = before.state.language || settings.language
  const prompt = await buildFallbackPrompt(workspace.path, language, {
    kind: kind === 'stale' ? 'update' : 'full',
    changedFiles: before.state.changedFiles,
    pages: before.state.pages,
    template: before.state.template ?? settings.template
  })
  const launched = await orca.host.call('agent.launch', {
    workspaceId: workspace.id,
    agent: settings.agent,
    prompt
  })
  const snapshot: Snapshot = (await loadSnapshot(orca, workspace.id)) ?? {
    head: before.state.head,
    pageHashes: {},
    edited: before.state.pages.filter((page) => page.edited).map((page) => page.path),
    lastGeneratedAt: before.state.lastGeneratedAt,
    generating: null
  }
  snapshot.generating = {
    terminalId: launched.terminalId,
    startedAt: Date.now(),
    kind,
    submittedAt: null,
    workingAt: null
  }
  await saveSnapshot(orca, workspace.id, snapshot)
  let delivery: { submittedAt: number; workingAt: number }
  try {
    delivery = await submitPromptWhenReady(orca, workspace.id, launched.terminalId)
  } catch (error) {
    snapshot.generating = null
    await saveSnapshot(orca, workspace.id, snapshot)
    await refreshNow(orca).catch((refreshError) => logError(orca, 'wiki.generate.rollback', refreshError))
    throw error
  }
  snapshot.generating = { ...snapshot.generating, ...delivery }
  await saveSnapshot(orca, workspace.id, snapshot)
  const state = await refreshNow(orca)
  return { terminalId: launched.terminalId, state }
}

function safePagePath(pagePath: string): string | null {
  if (!pagePath || pagePath.includes('\\') || pagePath.startsWith('/')) return null
  if (pagePath.split('/').includes('..')) return null
  if (!/^content\/.+\.md$/i.test(pagePath)) return null
  return pagePath
}

async function readPage(orca: OrcaWorkerApi, pagePath: string): Promise<WikiPageContent> {
  const relativePath = safePagePath(pagePath)
  if (!relativePath) throw pluginError('invalid_params', 'Invalid wiki page path')
  const workspace = await resolveWorkspace(orca)
  if (!workspace) throw pluginError('invalid_params', 'No focused workspace')
  const settings = await readSettings(orca)
  const scan = await scanWiki(workspace.path, settings.language)
  const page = scan.pages.find((item) => item.path === relativePath)
  if (!page) throw pluginError('action_failed', `Wiki page not found: ${relativePath}`)
  const snapshot = await loadSnapshot(orca, workspace.id)
  return {
    path: page.path,
    title: page.title,
    content: page.content,
    edited: snapshot?.edited.includes(page.path) ?? false
  }
}

async function openPageInEditor(orca: OrcaWorkerApi, pagePath: string): Promise<{ opened: boolean }> {
  const relativePath = safePagePath(pagePath)
  if (!relativePath) throw pluginError('invalid_params', 'Invalid wiki page path')
  const workspace = await resolveWorkspace(orca)
  if (!workspace) throw pluginError('invalid_params', 'No focused workspace')
  const settings = await readSettings(orca)
  const scan = await scanWiki(workspace.path, settings.language)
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

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('wiki.state', async () => refresh(orca))
  orca.panels.handle('wiki.refresh', async () => refresh(orca))
  orca.panels.handle('wiki.page', async (input) => readPage(orca, input.path))
  orca.panels.handle('wiki.generate', async (input) => startGeneration(orca, input?.kind))
  orca.panels.handle('wiki.openPage', async (input) => openPageInEditor(orca, input.path))

  orca.commands.register('repo-wiki.generate', async () => {
    const result = await startGeneration(orca)
    return `Repo Wiki generation started in terminal ${result.terminalId}`
  })
  orca.commands.register('repo-wiki.refresh', async () => {
    const state = await refresh(orca)
    const suffix =
      state.changedFiles.length > 0 ? ` (${state.changedFiles.length} changed files)` : ''
    return `Repo Wiki: ${state.status}${suffix}`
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

  void refresh(orca).catch((error) => logError(orca, 'activate', error))
}
