// 分域状态机：wiki 与 cards 各跑一份，输入只有"产物事实 + 运行态"。
// 优先级照 Qoder：活动中的运行 > 部分完成 > 未生成 > 读取失败 > 有可用更新 > 已是最新。
// errorCopy 覆盖生产者（qoder wiki CLI / 兜底 Agent）会上报的码，未知码返回 null 让界面退回通用文案。

export type DomainStatus = 'missing' | 'ready' | 'stale' | 'partial' | 'failed' | 'unreadable' | 'generating'
export type RunState = 'idle' | 'queued' | 'running' | 'cancelling' | 'cancelled' | 'failed' | 'interrupted'
export type RunStage =
  | 'initializing'
  | 'catalogue'
  | 'content'
  | 'ancestors'
  | 'relations'
  | 'repository_cards'
  | 'finalizing'
export type Operation = 'generate' | 'update' | 'regenerate' | 'export' | 'import' | 'upload' | 'download'

/** 协议升级（Task 12）前 worker 仍在用的整体口径 */
export type LegacyStatus = 'missing' | 'ready' | 'stale' | 'generating'
export type Domain = 'wiki' | 'cards'

export interface RunView {
  state: RunState
  operation: Operation
  domain: Domain
  stage: RunStage | null
  done: number
  total: number | null
  percent: number | null
  errorCode: string | null
  retriable: boolean
  startedAt: number
  message: string | null
  /** 生产者进程号，用于重启后判定孤儿运行（Qoder 的 worker_interrupted） */
  pid?: number | null
}

export interface ErrorCopy {
  text: string
  hint: string
  action: 'retry' | 'regenerate' | 'login' | 'none'
}

export const STATUS_LABEL: Record<DomainStatus, string> = {
  missing: '未生成',
  generating: '正在生成',
  partial: '部分完成',
  failed: '生成失败',
  stale: '有可用更新',
  ready: '已是最新',
  unreadable: '读取失败'
}

/** 从严到宽的排序：首页要显示"更差"的那个域状态 */
const SEVERITY: DomainStatus[] = ['ready', 'generating', 'stale', 'partial', 'missing', 'failed', 'unreadable']

export function worseStatus(a: DomainStatus, b: DomainStatus): DomainStatus {
  return SEVERITY.indexOf(b) > SEVERITY.indexOf(a) ? b : a
}

const ACTIVE_STATES: RunState[] = ['queued', 'running', 'cancelling']

export function deriveDomainStatus(args: {
  produced: boolean
  baselineCommit: string | null
  head: string | null
  changedCount: number
  run: RunView | null
  failedCount: number
}): DomainStatus {
  const run = args.run
  if (run && ACTIVE_STATES.includes(run.state)) return 'generating'
  if (run && run.state === 'failed') {
    if (args.failedCount > 0 && run.done > 0) return 'partial'
    if (!args.produced) return 'failed'
  }
  if (!args.produced) return 'missing'
  if (args.baselineCommit === null) return 'unreadable'
  // changedFiles 已经合并了工作区未提交变更与 baseline..HEAD 差异，非空即"wiki 落后于代码"
  if (args.changedCount > 0) return 'stale'
  return 'ready'
}

const LEGACY_TO_DOMAIN: Record<LegacyStatus, DomainStatus> = {
  missing: 'missing',
  ready: 'ready',
  stale: 'stale',
  generating: 'generating'
}

/** 老的单值状态喂给分域口径（state.domains 缺失时的兜底） */
export function legacyToDomain(status: LegacyStatus): DomainStatus {
  return LEGACY_TO_DOMAIN[status] ?? 'missing'
}

/** 旧的整体状态口径（无分域、无基线）在协议升级前继续给 worker 用 */
export function deriveLegacyStatus(args: { produced: boolean; changedCount: number; active: boolean }): LegacyStatus {
  if (args.active) return 'generating'
  if (!args.produced) return 'missing'
  if (args.changedCount > 0) return 'stale'
  return 'ready'
}

const STAGE_LABELS: Record<Domain, Partial<Record<RunStage, string>>> = {
  wiki: {
    initializing: '准备上下文',
    catalogue: '目录规划',
    content: '生成正文',
    finalizing: '收尾归档'
  },
  cards: {
    initializing: '准备上下文',
    ancestors: '补齐模块层级',
    content: '生成卡片正文',
    relations: '建立关联',
    repository_cards: '汇总仓库卡',
    finalizing: '收尾归档'
  }
}

export function stageLabel(stage: RunStage | null, domain: Domain): string {
  if (!stage) return ''
  return STAGE_LABELS[domain][stage] ?? ''
}

const COPY_TABLE: Record<string, ErrorCopy> = {
  creditsInsufficient: {
    text: 'Credits 不足，生成已停止',
    hint: '额度用完后无法继续生成，充值或调整套餐后点"重新生成"。',
    action: 'regenerate'
  },
  creditsCheckFailed: {
    text: 'Credits 额度校验失败',
    hint: '额度服务暂时不可用，稍后重试。',
    action: 'retry'
  },
  planRestricted: {
    text: '当前套餐不支持该操作',
    hint: 'Repo Wiki 需要更高的套餐权限，升级后再试。',
    action: 'none'
  },
  teamsSubscriptionExpired: {
    text: '团队订阅已过期',
    hint: '请联系团队管理员续期后再同步团队知识。',
    action: 'none'
  },
  signedOut: {
    text: '登录已失效',
    hint: '重新登录 Qoder 后继续。',
    action: 'login'
  },
  unauthorized: {
    text: '没有该仓库的访问权限',
    hint: '确认账号在仓库与团队空间内的权限后重试。',
    action: 'retry'
  },
  operationConflict: {
    text: '已有生成任务在进行',
    hint: '同一仓库同一语言同时只允许一个任务，等待完成或先取消。',
    action: 'retry'
  },
  modelUnavailable: {
    text: '模型服务暂不可用',
    hint: '稍后重试，或改用其它模型。',
    action: 'retry'
  },
  cliNotDetected: {
    text: '未检测到 qoder CLI（wiki 子命令）',
    hint: '安装 qoder CLI 并在设置里填 wikiCliCommand，或打开 fallbackToAgent 让 Agent 兜底生成',
    action: 'none'
  },
  daemonUnavailable: {
    text: '本地 Qoder 服务未就绪',
    hint: '确认 Qoder 客户端正在运行后重试。',
    action: 'retry'
  },
  network: {
    text: '网络异常',
    hint: '检查网络连接后重试。',
    action: 'retry'
  },
  timeout: {
    text: '生成超时',
    hint: '任务耗时过长已中断，可重试；反复超时请改用全量重新生成。',
    action: 'retry'
  },
  protocolMismatch: {
    text: '生产者协议版本不匹配',
    hint: '升级 qoder CLI，或改用智能体兜底生成。',
    action: 'retry'
  },
  unsupportedMethod: {
    text: '当前 qoder CLI 不支持该命令',
    hint: '升级 qoder CLI，或改用智能体兜底生成。',
    action: 'none'
  },
  repoWikiAutoUpdateRequiresGit: {
    text: '自动更新需要 Git 仓库',
    hint: '该目录不是 git 仓库，只能手动全量重新生成。',
    action: 'regenerate'
  },
  incrementalCommitLimit: {
    text: '变更提交数超出增量上限',
    hint: '差异过大时增量结果不可靠，请全量重新生成。',
    action: 'regenerate'
  },
  incrementalFileLimit: {
    text: '变更文件数超出增量上限',
    hint: '差异过大时增量结果不可靠，请全量重新生成。',
    action: 'regenerate'
  },
  incrementalBaselineUnavailable: {
    text: '本地缺少可续的完整基线',
    hint: '先全量重新生成一次，之后才能增量更新。',
    action: 'regenerate'
  },
  nonGitUpdateUnavailable: {
    text: '非 Git 目录无法增量更新',
    hint: '没有版本信息可比对，请全量重新生成。',
    action: 'regenerate'
  },
  regenerateRequired: {
    text: '需要全量重新生成',
    hint: '当前差异无法增量应用，请重新生成。',
    action: 'regenerate'
  },
  repoWikiPullNoGitRemote: {
    text: '仓库没有配置远端',
    hint: '无法从团队拉取，先添加 git remote。',
    action: 'none'
  },
  repoWikiPullAccessDenied: {
    text: '团队空间访问被拒',
    hint: '确认已加入该仓库对应的团队空间后重试。',
    action: 'retry'
  },
  repoWikiPullUnrelated: {
    text: '团队版本与本地历史无关',
    hint: '先全量重新生成，再拉取团队版本对齐。',
    action: 'regenerate'
  },
  importInterrupted: {
    text: '导入中断',
    hint: '已写出的文件会保留，重新导入即可继续。',
    action: 'retry'
  },
  disk_space: {
    text: '磁盘空间不足',
    hint: '清理磁盘后重试。',
    action: 'retry'
  },
  homeDirectory: {
    text: '无法定位插件数据目录',
    hint: '检查 Orca 数据目录权限后重试。',
    action: 'none'
  }
}

function normalizeCode(code: string): string {
  return code.replace(/[^A-Za-z0-9]/g, '').toLowerCase()
}

const BY_NORMALIZED = new Map<string, ErrorCopy>()
for (const [code, copy] of Object.entries(COPY_TABLE)) BY_NORMALIZED.set(normalizeCode(code), copy)

export const ERROR_CODES: string[] = Object.keys(COPY_TABLE)

export function errorCopy(code: string | null): ErrorCopy | null {
  if (!code) return null
  return BY_NORMALIZED.get(normalizeCode(code)) ?? null
}
