// 操作区矩阵：把"当前状态下允许哪些写操作"抽成纯函数，
// 面板按钮、命令面板与 worker 的 wiki.run 共用同一份判定，不会出现按钮能点、命令拒绝的分歧。
import type { IconName, Tone } from 'orca'
import type { CliInfo } from './cli'
import type { DomainStatus, RunView, WikiState } from './protocol'
import { legacyToDomain } from './status'

export interface ActionItem {
  /** 与 repo-wiki.<key> 命令同名（generateCards 走 repo-wiki.generate 的 cards 域） */
  key: string
  label: string
  icon: IconName
  tone: Tone
  enabled: boolean
  /** enabled 为 false 时必须给出原因 */
  hint: string | null
  /** 非空表示点击后需要二次确认；文案要交代 Credits 与耗时 */
  confirm: string | null
}

export interface ActionsSettings {
  /** 关闭后团队上传/下载入口置灰，而不是从矩阵里消失 */
  teamSync?: boolean
}

const CREDIT_CONFIRM = '这会调用 Qoder 生成，消耗 Qoder Credits，全量重建可能需要数十分钟。确认继续？'
const TEAM_CONFIRM = '这会把本仓当前产物覆盖到团队共享空间，其他人拉到的就是这一版。确认继续？'
const NO_CLI = '未检测到 qoder CLI，此操作只能走 CLI'

function item(
  key: string,
  label: string,
  icon: IconName,
  tone: Tone,
  options: Partial<ActionItem> = {}
): ActionItem {
  return { key, label, icon, tone, enabled: true, hint: null, confirm: null, ...options }
}

/** 两域状态一律以文件层为准；老 state 没有 domains 时退回单值 status */
function sides(state: WikiState): { wiki: DomainStatus; cards: DomainStatus } {
  if (state.summary) return { wiki: state.summary.wiki.status, cards: state.summary.cards.status }
  return {
    wiki: state.domains?.wiki ?? legacyToDomain(state.status),
    cards: state.domains?.cards ?? 'missing'
  }
}

function isActive(run: RunView | null | undefined): boolean {
  return run !== null && run !== undefined && (run.state === 'queued' || run.state === 'running' || run.state === 'cancelling')
}

export function availableActions(
  state: WikiState | null,
  cli: CliInfo,
  settings: ActionsSettings = {}
): ActionItem[] {
  if (!state?.workspace) return []
  const run = state.run ?? state.summary?.run ?? null
  if (isActive(run)) {
    return [item('cancel', '取消生成', 'stop', 'danger')]
  }
  const { wiki, cards } = sides(state)
  const changed = state.changedFiles?.length ?? 0
  const hasDocs = wiki === 'ready' || wiki === 'stale' || wiki === 'partial'
  const items: ActionItem[] = []

  if (wiki === 'missing') {
    items.push(
      item(
        'generate',
        cards === 'missing' ? '生成 Repo Wiki（含知识卡片）' : '生成 Repo Wiki',
        'play',
        'accent',
        { confirm: CREDIT_CONFIRM }
      )
    )
  } else if (wiki === 'failed') {
    items.push(
      item('generate', run?.retriable ? '重试生成' : '重新生成', 'play', 'accent', { confirm: CREDIT_CONFIRM })
    )
  }
  if (cards === 'missing' && hasDocs) {
    items.push(item('generateCards', '补生成知识卡片', 'package', 'neutral', { confirm: CREDIT_CONFIRM }))
  }
  if (wiki === 'stale' || (wiki === 'ready' && changed > 0)) {
    items.push(
      item('update', changed > 0 ? `更新 Wiki（${changed} 个变更）` : '更新 Wiki', 'layers', 'accent', {
        confirm: CREDIT_CONFIRM
      })
    )
  }
  if (hasDocs) {
    const teamOff = settings.teamSync === false
    const teamEnabled = cli.available && !teamOff
    const teamHint = teamOff ? '设置里已关闭团队同步' : NO_CLI
    items.push(
      item('regenerate', '重新生成', 'zap', 'neutral', { confirm: CREDIT_CONFIRM }),
      item('export', '导出交换包', 'file-text', 'neutral', {
        enabled: cli.available,
        hint: cli.available ? null : NO_CLI
      }),
      item('import', '从交换包导入', 'download', 'neutral', {
        enabled: cli.available,
        hint: cli.available ? null : NO_CLI
      }),
      item('pull', '团队下载', 'cloud', 'neutral', { enabled: teamEnabled, hint: teamEnabled ? null : teamHint }),
      item('upload', '团队上传', 'upload', 'neutral', {
        enabled: teamEnabled,
        hint: teamEnabled ? null : teamHint,
        confirm: TEAM_CONFIRM
      }),
      item('openDir', '打开产物目录', 'folder', 'neutral')
    )
  }
  items.push(item('refresh', '刷新', 'refresh', 'neutral'))
  return items
}
