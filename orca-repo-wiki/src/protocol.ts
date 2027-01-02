// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
// 视图类型一律 re-export 自契约/索引/扫描层，面板与 worker 不可能读到两套字段面。
export {}

import type { CliInfo } from './cli'
import type { EffectCount } from './index-store'
import type { CardItem, CardModule, CardsDomain, CardRelation } from './repowiki-cards'
import type { HomeScope, HomeScopeMode, RepoSummary } from './scan'
import type { Domain, DomainStatus, Operation, RunView } from './status'

export type { CliInfo } from './cli'
export type { CardItem, CardModule, CardRelation } from './repowiki-cards'
export type { DomainSummary, HomeScope, HomeScopeMode, RepoSummary } from './scan'
export type {
  Domain,
  DomainStatus,
  ErrorCopy,
  LegacyStatus,
  Operation,
  RunStage,
  RunState,
  RunView
} from './status'
export { CARD_CATEGORY_NAMES, RELATION_KINDS } from './card-taxonomy'
export { ERROR_CODES, STATUS_LABEL, errorCopy, stageLabel, worseStatus } from './status'
export { availableActions } from './actions'
export type { ActionItem, ActionsSettings } from './actions'

export type WikiStatus = 'missing' | 'ready' | 'stale' | 'generating'

export interface WikiPageMeta {
  /** Path relative to the language directory, e.g. "content/architecture.md". */
  path: string
  title: string
  edited: boolean
  bytes: number
  modifiedAt: number
}

export interface WikiGenerating {
  terminalId: string
  startedAt: number
  kind: 'full' | 'stale'
  /** When the submit key was sent to the agent terminal. */
  submittedAt?: number | null
  /** When the agent was first observed running the prompt. */
  workingAt?: number | null
}

export interface WikiState {
  workspace: { id: string; name: string; branch: string | null; path: string } | null
  status: WikiStatus
  language: string
  languages: string[]
  template: string | null
  pages: WikiPageMeta[]
  changedFiles: string[]
  head: string | null
  generating: WikiGenerating | null
  lastGeneratedAt: number | null
  /** 官方文件层的单仓摘要；旧字段留给旧面板，新视角一律读这里 */
  summary: RepoSummary | null
  /** 当前分区的运行态（CLI 或 Agent 兜底登记的那条） */
  run?: RunView | null
  domains?: Record<Domain, DomainStatus> | null
  /** 口径：与上一次落盘的页面哈希基线相比的差异，最多留 20 条 */
  recent?: RecentChange[] | null
  /** 当前分区的本地作用计数，键为 `page:<relPath>` / `card:<cardId>`；只是插件自己的观测 */
  effects?: Record<string, EffectCount> | null
}

export interface RecentChange {
  path: string
  kind: 'added' | 'updated' | 'removed'
  at: number
}

export interface WikiPageContent {
  /** 页面相对路径（相对 `<repo>/.qoder/repowiki/<lang>/`）；纯目录节点为空串 */
  path: string
  title: string
  content: string
  edited: boolean
  /** 超过面板预算时为 true，content 是截断后的正文 */
  truncated: boolean
  dependentFiles: string[]
  stale: boolean
  nonStandard: boolean
  nodeId?: string | null
  updatedAt?: number | null
  /** 目录节点自身没有正文：正文区提示"该节点只有子页面" */
  emptyDir?: boolean
}

/** 面板要的目录树节点：只留渲染必需字段，WikiNode 的序号等不外泄 */
export interface WikiTreeNode {
  id: string
  parentId: string | null
  title: string
  relPath: string | null
  depth: number
  dependentFiles: string[]
  stale: boolean
  hasChildren: boolean
}

export interface WikiTreeResult {
  nodes: WikiTreeNode[]
  total: number
  /** 命中 MAX_TREE_ITEMS，只回了前 2000 项 */
  truncated: boolean
  nonStandard: boolean
  language: string
}

export interface CardContent {
  id: string
  title: string
  cardType: string
  categoryLabel: string
  body: string
  truncated: boolean
  modulePath: string | null
  parents: string[]
  children: string[]
  relations: CardRelation[]
}

/** 知识卡片视角一次拉取的文件层快照：模块、卡片、仓库级卡片与关系 */
export interface CardsViewResult {
  language: string
  status: DomainStatus
  commit: string | null
  modules: CardModule[]
  cards: CardItem[]
  repoCards: CardItem[]
  relations: CardRelation[]
  /** 读坏的模块目录，视角里以附注呈现而不是报错 */
  scanErrors: string[]
  nonStandard: boolean
}

/** 面板一次能吃的正文上限（宿主对单次 event/post 有体积限制，超了先截断并标注） */
export const PAGE_LIMIT = 65536

export function pageContentFits(text: string): { body: string; truncated: boolean } {
  const body = typeof text === 'string' ? text : ''
  if (body.length <= PAGE_LIMIT) return { body, truncated: false }
  let cut = PAGE_LIMIT
  const tail = body.charCodeAt(cut - 1)
  // 高位代理正好压在上限时，切在这里会留下半个 emoji
  if (tail >= 0xd800 && tail <= 0xdbff) cut -= 1
  return { body: body.slice(0, cut), truncated: true }
}

export interface HomeView {
  repos: RepoSummary[]
  scanning: boolean
  cli: CliInfo
  /** 本次首页实际用的扫描范围；root 是生效后的绝对路径 */
  scope: HomeScope
}

declare module 'orca' {
  interface PluginRequests {
    /** 首页多仓卡片墙 */
    'wiki.home': { output: HomeView }
    /** 旧名保留：形状改为单仓详情，path 省略时用聚焦工作区 */
    'wiki.state': { input: { path?: string; lang?: string } | undefined; output: WikiState }
    'wiki.refresh': { input: { path?: string; lang?: string } | undefined; output: WikiState }
    'wiki.rescan': { input: { path?: string } | undefined; output: HomeView }
    /** 切首页扫描范围：all = Orca 注册表，cwd = 聚焦仓所在目录，dir = 指定目录 */
    'wiki.homeScope': { input: { mode: HomeScopeMode; root?: string }; output: HomeView }
    'wiki.pin': { input: { path: string; pinned: boolean }; output: HomeView }
    'wiki.page': {
      /** path 是页面相对路径；给 nodeId 时可省略 path，由元数据解析；repo 省略时用聚焦工作区 */
      input: { path?: string; repo?: string; lang?: string; nodeId?: string }
      output: WikiPageContent
    }
    'wiki.tree': {
      input: { path?: string; lang?: string } | undefined
      output: WikiTreeResult
    }
    'wiki.openFile': {
      input: { file: string; repo?: string }
      output: { opened: boolean }
    }
    'wiki.cards': {
      input: { path?: string; lang?: string } | undefined
      output: CardsViewResult
    }
    'wiki.card': { input: { path: string; lang: string; cardId: string }; output: CardContent }
    'wiki.run': {
      input: { path?: string; op: Operation; domain: Domain }
      output: { started: boolean; reason: string | null; state: WikiState | null }
    }
    'wiki.cancel': { input: { path?: string; domain: Domain }; output: { cancelled: boolean } }
    'wiki.exchange': {
      input: {
        path?: string
        action: 'export' | 'import' | 'upload' | 'download'
        source?: string
        /** 团队上传会改共享空间，只有面板确认按钮会带 true */
        confirmed?: boolean
      }
      output: { ok: boolean; message: string }
    }
    'wiki.generate': {
      input: { kind?: 'full' | 'stale'; path?: string } | undefined
      output: { terminalId: string | null; state: WikiState }
    }
    'wiki.regeneratePage': {
      input: { path: string; lang: string; nodeId: string }
      output: { dispatched: boolean; reason: string | null }
    }
    /** 旧调用只给页面路径（聚焦仓）；新调用给仓路径 + relPath */
    'wiki.savePage': {
      input: { path: string; content: string; repo?: string; lang?: string; nodeId?: string | null }
      output: { saved: boolean; message: string }
    }
    'wiki.openPage': {
      input: { path: string; relPath?: string; lang?: string; repo?: string }
      output: { opened: boolean }
    },
    /** 操作区"打开产物目录"：在终端里列出 .qoder/repowiki/{lang} */
    'wiki.openDir': {
      input: { path?: string; lang?: string } | undefined
      output: { opened: boolean; dir: string }
    }
  }
  interface PluginPanelEvents {
    'wiki.state': WikiState
    'wiki.home': HomeView
    'wiki.run': { key: string; run: RunView | null }
  }
}
