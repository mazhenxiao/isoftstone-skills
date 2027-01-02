// 四个视角的渲染实现。panel.tsx 只留外壳（顶部条 + Tabs），
// 后续 Task 单独换某个视角时不会牵动其余三个。
import {
  Badge,
  Button,
  Callout,
  Card,
  EmptyState,
  Grid,
  IconButton,
  Input,
  KeyValue,
  List,
  ListItem,
  Markdown,
  Progress,
  RadioGroup,
  Row,
  Select,
  Separator,
  Skeleton,
  Spinner,
  Stack,
  Table,
  Text,
  Tree,
  type TableColumn,
  type TableRow,
  type Tone,
  type TreeItem
} from 'orca'
import {
  CARD_CATEGORY_NAMES,
  STATUS_LABEL,
  errorCopy,
  worseStatus,
  pageContentFits,
  stageLabel,
  type ActionItem,
  type CardItem,
  type CardsViewResult,
  type Domain,
  type DomainStatus,
  type HomeScope,
  type HomeScopeMode,
  type HomeView as HomeData,
  type RecentChange,
  type RepoSummary,
  type RunView,
  type WikiPageContent,
  type WikiState,
  type WikiTreeNode,
  type WikiTreeResult
} from './protocol'

/** 操作区：矩阵由 availableActions 决定，消耗 Credits 的动作先内联确认再下发 */
export interface ActionsBarProps {
  actions: ActionItem[]
  pending: string | null
  confirmKey: string | null
  onAction: (key: string) => void
  onConfirm: () => void
  onDiscard: () => void
}

export function ActionsBar({ actions, pending, confirmKey, onAction, onConfirm, onDiscard }: ActionsBarProps) {
  if (actions.length === 0) return null
  const confirmed = actions.find((entry) => entry.key === confirmKey && entry.confirm !== null) ?? null
  const hints = [...new Set(actions.filter((entry) => !entry.enabled && entry.hint).map((entry) => entry.hint as string))]
  return (
    <Stack gap="xs">
      <Row gap="xs" wrap>
        {actions.map((entry) => (
          <Button
            key={entry.key}
            icon={entry.icon}
            tone={entry.tone}
            size="sm"
            disabled={!entry.enabled || pending !== null}
            onPress={() => onAction(entry.key)}
          >
            {entry.label}
          </Button>
        ))}
      </Row>
      {hints.length > 0 ? (
        <Text size="xs" muted>
          {hints.join('；')}
        </Text>
      ) : null}
      {confirmed ? (
        <Callout tone="warning" title={`确认${confirmed.label}？`} icon="warning">
          <Stack gap="xs">
            <Text size="xs">{confirmed.confirm}</Text>
            <Row gap="xs">
              <Button tone="accent" size="sm" disabled={pending !== null} onPress={onConfirm}>
                确认开始
              </Button>
              <Button size="sm" onPress={onDiscard}>
                先不
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}
    </Stack>
  )
}

export interface PanelViewProps {
  state: WikiState | null
  home: HomeData | null
  /** 概览页的仓库摘要正文（首个 Wiki 页面），读不到时为 null，不影响其余区块 */
  overview: WikiPageContent | null
  /** 页面视角的目录树与本地选中节点（正文一律在 Orca 中间编辑区打开，不在面板里渲染） */
  tree: WikiTreeResult | null
  selectedNode: string | null
  /** 页面视角目录树的本地过滤条件 */
  pageQuery: string
  /** 知识卡片视角：文件层快照与本地过滤条件（卡片正文同样不在面板里渲染） */
  cards: CardsViewResult | null
  cardQuery: string
  /** 知识卡片树的展开态；null 表示用默认的全展开 */
  cardExpanded: readonly string[] | null
  /** 首页卡片墙的本地筛选态 */
  homeQuery: string
  repoScope: string
  homeStatus: string
  homeLayout: string
  /** 首页扫描范围：worker 回传的生效范围 + 面板里尚未下发的草稿 */
  homeScope: HomeScope | null
  homeScopeDraft: string | null
  homeRootDraft: string
  working: 'generate' | null
  onGenerate: (kind: 'full' | 'stale') => void
  /** 在 Orca 中间编辑区打开页面正文 */
  onOpenPage: (path: string) => void
  onSelectNode: (nodeId: string) => void
  /** 在 Orca 中间编辑区打开卡片正文文件 */
  onOpenCard: (relPath: string) => void
  onCardQuery: (value: string) => void
  onCardExpanded: (keys: readonly string[]) => void
  onPageQuery: (value: string) => void
  onHomeQuery: (value: string) => void
  onHomeStatus: (value: string) => void
  onHomeLayout: (value: string) => void
  /** 下发扫描范围；dir 档必须带上已确认的目录 */
  onHomeScope: (mode: HomeScopeMode, root?: string) => void
  onHomeScopeDraft: (mode: string | null) => void
  onHomeRootDraft: (value: string) => void
  onFocusRepo: (path: string) => void
  onPin: (path: string, pinned: boolean) => void
  onRetry: (path: string) => void
}

const STATUS_TONE: Record<DomainStatus, Tone> = {
  missing: 'neutral',
  generating: 'accent',
  partial: 'warning',
  failed: 'danger',
  stale: 'warning',
  ready: 'success',
  unreadable: 'danger'
}

const DOMAIN_LABEL: Record<Domain, string> = { wiki: 'Wiki 文档', cards: '知识卡片' }

const RECENT_LABEL: Record<RecentChange['kind'], string> = {
  added: '新增',
  updated: '更新',
  removed: '删除'
}

const CARD_COLUMNS: TableColumn[] = [
  { key: 'category', label: '类别' },
  { key: 'count', label: '数量', align: 'end', width: 'xs' }
]

function statusBadge(status: DomainStatus) {
  return <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>
}

function when(working: 'generate' | null) {
  return working !== null
}

const HOME_STATUS_OPTIONS = [
  { value: 'all', label: '全部状态' },
  { value: 'ready', label: '已生成' },
  { value: 'missing', label: '未生成' },
  { value: 'unreadable', label: '读取失败' }
]

const HOME_SCOPE_OPTIONS = [
  { value: 'cwd', label: '当前目录' },
  { value: 'all', label: 'Orca 全部工作区' },
  { value: 'dir', label: '指定目录' }
]

const HOME_SCOPE_LABEL: Record<string, string> = {
  cwd: '当前目录',
  all: 'Orca 全部工作区',
  dir: '指定目录'
}

const HOME_LAYOUT_OPTIONS = [
  { value: 'card', label: '卡片' },
  { value: 'list', label: '列表' }
]

const HOME_COLUMNS: TableColumn[] = [
  { key: 'name', label: '仓库' },
  { key: 'status', label: '状态', width: 'sm' },
  { key: 'branch', label: '分支', width: 'xs' },
  { key: 'wiki', label: '文档', align: 'end', width: 'xs' },
  { key: 'cards', label: '知识卡', align: 'end', width: 'xs' },
  { key: 'updated', label: '最近更新', width: 'md' }
]

/** 卡片墙只给一个主标签：两域里更差的那个；读不到算最高优先级 */
function homeBadge(repo: RepoSummary): DomainStatus {
  if (repo.scanError) return 'unreadable'
  return worseStatus(repo.wiki.status, repo.cards.status)
}

function matchesHomeStatus(repo: RepoSummary, status: string): boolean {
  if (status === 'all') return true
  const primary = homeBadge(repo)
  if (status === 'unreadable') return primary === 'unreadable' || primary === 'failed'
  if (status === 'missing') return primary === 'missing' || primary === 'partial' || primary === 'generating'
  return primary === status
}

export function HomeView({
  home,
  state,
  working,
  homeQuery,
  homeStatus,
  homeLayout,
  homeScope,
  homeScopeDraft,
  homeRootDraft,
  onGenerate,
  repoScope,
  onHomeQuery,
  onHomeStatus,
  onHomeLayout,
  onHomeScope,
  onHomeScopeDraft,
  onHomeRootDraft,
  onFocusRepo,
  onPin,
  onRetry
}: PanelViewProps) {
  if (!home) {
    return (
      <Stack gap="sm">
        <Skeleton shape="block" lines={3} label="正在扫描本地仓库" />
        <Text muted size="sm">
          正在扫描本地仓库…
        </Text>
      </Stack>
    )
  }
  // 墙空了也要留工具栏：否则「扫描范围」选错档或目录失效时，用户没有换回来的入口
  const pickingDir = (homeScopeDraft ?? homeScope?.mode) === 'dir'
  const query = homeQuery.trim().toLowerCase()
  const visible = home.repos.filter(
    (repo) =>
      matchesHomeStatus(repo, homeStatus) &&
      (!query || repo.name.toLowerCase().includes(query) || repo.path.toLowerCase().includes(query))
  )
  const filtering = visible.length !== home.repos.length
  const cards = homeLayout !== 'list'
  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Text weight="semibold" size="sm">{`仓库（${home.repos.length}）`}</Text>
        <Text muted size="xs" truncate>
          {home.cli.available
            ? `qoder CLI ${home.cli.version ?? '已就绪'}`
            : '未检测到 qoder wiki CLI，生成走 Agent 兜底'}
        </Text>
      </Row>

      <Row gap="sm" align="end" wrap>
        <Input
          label="搜索仓库"
          type="search"
          value={homeQuery}
          placeholder="按名称或路径过滤"
          onChange={onHomeQuery}
        />
        <Select label="状态筛选" value={homeStatus} options={HOME_STATUS_OPTIONS} onChange={onHomeStatus} />
        <RadioGroup
          label="展示方式"
          orientation="horizontal"
          value={homeLayout}
          options={HOME_LAYOUT_OPTIONS}
          onChange={onHomeLayout}
        />
        <Select
          label="扫描范围"
          value={homeScopeDraft ?? homeScope?.mode ?? 'cwd'}
          options={HOME_SCOPE_OPTIONS}
          onChange={onHomeScopeDraft}
        />
        {pickingDir ? (
          <Row gap="xs" align="end">
            <Input
              label="扫描目录"
              value={homeRootDraft}
              placeholder="绝对路径，支持 ~"
              onChange={onHomeRootDraft}
            />
            <Button
              size="sm"
              disabled={homeRootDraft.trim() === ''}
              onPress={() => onHomeScope('dir', homeRootDraft.trim())}
            >
              应用
            </Button>
          </Row>
        ) : null}
      </Row>

      <Text size="xs" muted truncate>
        {`扫描范围：${HOME_SCOPE_LABEL[homeScope?.mode ?? 'cwd']}${homeScope?.root ? ` · ${homeScope.root}` : ''}`}
      </Text>
      {homeScope?.note ? (
        <Text size="xs" tone="danger" truncate>
          {homeScope.note}
        </Text>
      ) : null}

      {home.scanning ? <Spinner label="正在扫描剩余仓库" /> : null}
      {filtering ? (
        <Row gap="xs" align="center">
          <Text muted size="xs">{`筛选出 ${visible.length}/${home.repos.length} 个仓库`}</Text>
          <Button variant="ghost" size="xs" icon="delete" onPress={() => { onHomeQuery(''); onHomeStatus('all') }}>
            清除筛选
          </Button>
        </Row>
      ) : null}

      {home.repos.length === 0 ? (
        <EmptyState
          title="还没有 Repo Wiki 产物"
          description={`当前扫描范围（${HOME_SCOPE_LABEL[homeScope?.mode ?? 'cwd']}）里没有带 .qoder/repowiki 或 .git 的仓库；可以在上面换范围，或先生成 Wiki。`}
          icon="book"
        >
          <Button
            icon="play"
            disabled={when(working) || !state?.workspace}
            onPress={() => onGenerate('full')}
          >
            生成 Wiki
          </Button>
        </EmptyState>
      ) : null}

      {home.repos.length > 0 && visible.length === 0 ? (
        <EmptyState title="没有符合条件的仓库" description="换个关键词或把状态筛选改回全部状态。" icon="search" />
      ) : null}

      {visible.length > 0 && cards ? (
        <Grid minItemWidth="md" gap="sm">
          {visible.map((repo) => (
            <Card
              key={repo.path}
              title={repo.pinned ? `★ ${repo.name}` : repo.name}
              description={repo.path}
            >
              <Stack gap="xs">
                <Row gap="xs" align="center" wrap>
                  {statusBadge(homeBadge(repo))}
                  {repo.scanAt === 0 ? <Badge tone="neutral">待扫描</Badge> : null}
                  {repo.path === repoScope ? <Badge tone="accent">当前</Badge> : null}
                </Row>
                {repo.scanError ? (
                  <Text size="xs" tone="danger" truncate>
                    {repo.scanError}
                  </Text>
                ) : null}
                <KeyValue
                  items={[
                    { label: '分支', value: repo.branch ?? '—' },
                    { label: '文档', value: `${repo.wiki.pageCount} 页` },
                    { label: '知识卡', value: `${repo.cardCount} 张 · ${repo.cardModuleCount} 个模块` },
                    { label: '最近更新', value: recentTime(repo.updatedAt ?? 0) }
                  ]}
                />
                <Text muted size="xs">{`文档 ${STATUS_LABEL[repo.wiki.status]} · 知识卡 ${STATUS_LABEL[repo.cards.status]}`}</Text>
                <Row gap="xs" align="center" wrap>
                  <Button size="xs" variant="ghost" icon="book" onPress={() => onFocusRepo(repo.path)}>
                    {`查看 ${repo.name}`}
                  </Button>
                  <IconButton
                    icon="star"
                    label={`${repo.pinned ? '取消固定' : '固定'} ${repo.name}`}
                    onPress={() => onPin(repo.path, !repo.pinned)}
                  />
                  {repo.scanError || repo.scanAt === 0 ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      icon="refresh"
                      disabled={when(working)}
                      onPress={() => onRetry(repo.path)}
                    >
                      {`重试 ${repo.name}`}
                    </Button>
                  ) : null}
                </Row>
              </Stack>
            </Card>
          ))}
        </Grid>
      ) : null}

      {visible.length > 0 && !cards ? (
        <Table
          label="仓库列表"
          columns={HOME_COLUMNS}
          rows={visible.map((repo) => ({
            key: repo.path,
            cells: {
              name: repo.pinned ? `★ ${repo.name}` : repo.name,
              status: STATUS_LABEL[homeBadge(repo)] + (repo.scanAt === 0 ? ' · 待扫描' : ''),
              branch: repo.branch ?? '—',
              wiki: repo.wiki.pageCount,
              cards: repo.cardCount,
              updated: recentTime(repo.updatedAt ?? 0)
            }
          }))}
          selectionMode="single"
          selected={[repoScope]}
          onSelectionChange={(selection) => {
            const key = selection.keys[0]
            if (key) onFocusRepo(key)
          }}
          onRowAction={(row) => onFocusRepo(row.key)}
          emptyText="没有符合条件的仓库"
        />
      ) : null}
    </Stack>
  )
}

function runRow(domain: Domain, run: RunView | null) {
  const label = DOMAIN_LABEL[domain]
  const stage = run ? stageLabel(run.stage ?? null, domain) : ''
  const percent = run && run.percent !== null && run.percent !== undefined ? `${run.percent}%` : '—'
  const copy = run && run.state === 'failed' ? errorCopy(run.errorCode ?? null) : null
  return (
    <Stack gap="xs">
      <Row justify="between" align="center">
        <Text size="sm">{label}</Text>
        <Text muted size="xs" truncate>
          {`${stage || '—'} · ${percent}`}
        </Text>
      </Row>
      <Progress label={`${label}生成进度`} value={run?.percent ?? undefined} />
      <Text muted size="xs">{`${run?.done ?? 0}/${run?.total ?? '?'}`}</Text>
      {copy ? (
        <Text size="xs" tone="danger">
          {copy.text}
        </Text>
      ) : null}
    </Stack>
  )
}

function cardRows(summary: RepoSummary): TableRow[] {
  return Object.entries(summary.cardTypes)
    .map(([type, count]) => ({
      key: type,
      cells: { category: CARD_CATEGORY_NAMES[type] ?? type, count }
    }))
    .sort((left, right) => Number(right.cells.count) - Number(left.cells.count))
}

const EFFECT_COLUMNS: TableColumn[] = [
  { key: 'target', label: '对象' },
  { key: 'views', label: '查看', align: 'end', width: 'xs' },
  { key: 'used', label: '用作上下文', align: 'end', width: 'md' }
]

/** 服务端的效果评估口径拿不到，这里只报插件自己观测到的引用次数 */
function effectRows(state: WikiState): TableRow[] {
  return Object.entries(state.effects ?? {})
    .filter(([, count]) => count.views > 0 || count.usedInPrompt > 0)
    .sort(
      (left, right) =>
        right[1].views + right[1].usedInPrompt - (left[1].views + left[1].usedInPrompt)
    )
    .map(([entryKey, count]) => ({
      key: entryKey,
      cells: {
        target: effectLabel(state, entryKey),
        views: `${count.views} 次`,
        used: `${count.usedInPrompt} 次`
      }
    }))
}

function effectLabel(state: WikiState, entryKey: string): string {
  const [kind, ...rest] = entryKey.split(':')
  const path = rest.join(':')
  if (kind === 'card') return `卡片 ${path}`
  const page = state.pages.find((item) => item.path === path)
  return page?.title ? `页面 ${page.title}` : `页面 ${path}`
}

function recentTime(at: number): string {
  const date = new Date(at)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('zh-CN', { hour12: false })
}

export function OverviewView({ state, overview, working, onGenerate, onOpenPage }: PanelViewProps) {
  if (!state) return <Spinner label="正在读取仓库摘要" />
  const summary = state.summary
  if (!summary) {
    return (
      <EmptyState
        title="当前工作区没有可读的 Repo Wiki"
        description="聚焦一个仓库，或点右上角刷新重扫 .qoder/repowiki 文件层。"
        icon="book"
      >
        <Button
          icon="play"
          disabled={when(working) || !state.workspace}
          onPress={() => onGenerate('full')}
        >
          生成 Wiki
        </Button>
      </EmptyState>
    )
  }
  const live = summary.wiki.run !== null || summary.cards.run !== null
  const fitted = overview ? pageContentFits(overview.content) : null
  const rows = cardRows(summary)
  return (
    <Stack gap="md">
      <KeyValue
        label="仓库信息"
        items={[
          { label: '分支', value: summary.branch ?? '非 git 仓库' },
          { label: '基线提交', value: summary.wiki.baselineCommit ?? '—', code: true },
          { label: '语言', value: summary.languages.join(', ') || state.language },
          { label: 'Wiki 页面', value: summary.wiki.pageCount },
          { label: '知识卡片', value: summary.cardCount },
          { label: '卡片模块', value: summary.cardModuleCount },
          { label: '扫描时间', value: recentTime(summary.scanAt) }
        ]}
      />

      {live ? (
        <Stack gap="sm">
          <Text weight="semibold" size="sm">
            生成进度
          </Text>
          {runRow('wiki', summary.wiki.run)}
          {runRow('cards', summary.cards.run)}
        </Stack>
      ) : null}

      {fitted && overview ? (
        <Stack gap="xs">
          <Row justify="between" align="center">
            <Text weight="semibold" size="sm">
              {overview.title}
            </Text>
            <Button
              variant="ghost"
              size="xs"
              icon="file-text"
              onPress={() => onOpenPage(overview.path)}
            >
              打开原文
            </Button>
          </Row>
          <Markdown content={fitted.body} />
          {fitted.truncated ? (
            <Text size="xs" muted>
              正文过长，已按面板预算截断，点“打开原文”看完整内容。
            </Text>
          ) : null}
        </Stack>
      ) : (
        <Text size="xs" muted>
          还没有可读的摘要页面。
        </Text>
      )}

      <Separator />

      <Stack gap="xs">
        <Text weight="semibold" size="sm">
          知识卡片构成
        </Text>
        <Table
          label="知识卡片按类别计数"
          columns={CARD_COLUMNS}
          rows={rows}
          emptyText="还没有知识卡片"
        />
      </Stack>

      <Stack gap="xs">
        <Text weight="semibold" size="sm">
          作用分布
        </Text>
        {effectRows(state).length > 0 ? (
          <Table label="本地知识作用计数" columns={EFFECT_COLUMNS} rows={effectRows(state)} />
        ) : (
          <Text size="sm" muted>
            暂无作用统计
          </Text>
        )}
        <Text size="xs" muted>
          口径：本地统计，非服务端口径
        </Text>
      </Stack>

      <Stack gap="xs">
        <Text weight="semibold" size="sm">
          最新更新
        </Text>
        {state.recent && state.recent.length > 0 ? (
          <List label="最近更新页面">
            {state.recent.slice(0, 10).map((item) => (
              <ListItem
                key={`${item.kind}:${item.path}`}
                title={item.path}
                description={`${RECENT_LABEL[item.kind]} · ${recentTime(item.at)}`}
                icon={item.kind === 'removed' ? 'delete' : item.kind === 'added' ? 'add' : 'edit'}
                onPress={item.kind === 'removed' ? undefined : () => onOpenPage(item.path)}
              />
            ))}
          </List>
        ) : (
          <Text size="sm" muted>
            暂无变化记录。
          </Text>
        )}
        <Text size="xs" muted>
          口径：本地快照差异
        </Text>
      </Stack>
    </Stack>
  )
}

function treeItems(nodes: readonly WikiTreeNode[], selected: string | null): TreeItem[] {
  const known = new Set(nodes.map((node) => node.id))
  const byParent = new Map<string | null, WikiTreeNode[]>()
  for (const node of nodes) {
    const parent = node.parentId && known.has(node.parentId) ? node.parentId : null
    const list = byParent.get(parent)
    if (list) list.push(node)
    else byParent.set(parent, [node])
  }
  const walk = (parent: string | null): TreeItem[] =>
    (byParent.get(parent) ?? []).map((node) => {
      const children = walk(node.id)
      const notes = [node.relPath === null ? '目录' : null, node.stale ? '待更新' : null].filter(
        (note): note is string => note !== null
      )
      return {
        key: node.id,
        label: node.title || node.id,
        description: notes.length > 0 ? notes.join(' · ') : undefined,
        icon: node.id === selected ? 'file-text' : children.length > 0 ? 'folder' : 'file-text',
        hasChildren: children.length > 0 || node.hasChildren,
        children: children.length > 0 ? children : undefined
      }
    })
  return walk(null)
}

/** 目录树本地过滤：命中节点连同祖先一起保留，未命中的分支整枝剪掉 */
function filterNodes(
  nodes: readonly WikiTreeNode[],
  query: string
): { visible: WikiTreeNode[]; hits: number } {
  const needle = query.trim().toLowerCase()
  if (!needle) return { visible: [...nodes], hits: nodes.length }
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const keep = new Set<string>()
  let hits = 0
  for (const node of nodes) {
    const haystack = `${node.title} ${node.relPath ?? ''}`.toLowerCase()
    if (!haystack.includes(needle)) continue
    hits += 1
    const guard = new Set<string>()
    let cursor: WikiTreeNode | undefined = node
    while (cursor && !guard.has(cursor.id)) {
      guard.add(cursor.id)
      keep.add(cursor.id)
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined
    }
  }
  return { visible: nodes.filter((node) => keep.has(node.id)), hits }
}

export function PagesView({
  state,
  tree,
  selectedNode,
  pageQuery,
  working,
  onGenerate,
  onPageQuery,
  onSelectNode,
  onOpenPage
}: PanelViewProps) {
  if (!state) return <Spinner label="正在读取页面列表" />
  if (state.pages.length === 0) {
    return (
      <EmptyState
        title="还没有 Wiki 页面"
        description="生成后这里会按 Qoder 目录树列出 .qoder/repowiki 下的全部页面。"
        icon="file-text"
      >
        <Button
          icon="play"
          disabled={when(working) || !state.workspace}
          onPress={() => onGenerate('full')}
        >
          生成 Wiki
        </Button>
      </EmptyState>
    )
  }
  const nodes = tree?.nodes ?? []
  const { visible, hits } = filterNodes(nodes, pageQuery)
  const pageFiltering = pageQuery.trim() !== ''
  // 正文不在面板里画：选中即交给你在中间编辑区看，目录节点只展开
  const openNode = (key: string): void => {
    onSelectNode(key)
    const node = nodes.find((item) => item.id === key)
    if (node?.relPath) onOpenPage(node.relPath)
  }
  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Text weight="semibold" size="sm">{`目录（${tree?.total ?? state.pages.length}）`}</Text>
        <Text muted size="xs" truncate>
          {`.qoder/repowiki/${tree?.language ?? state.language}/content`}
        </Text>
      </Row>
      {tree === null ? (
        <Skeleton shape="block" lines={4} label="正在读取目录树" />
      ) : (
        <Stack gap="xs">
          <Row gap="sm" align="end" wrap>
            <Input
              label="搜索页面"
              type="search"
              value={pageQuery}
              placeholder="按标题或路径过滤"
              onChange={onPageQuery}
            />
            {pageFiltering ? (
              <Button variant="ghost" size="xs" icon="delete" onPress={() => onPageQuery('')}>
                清空过滤
              </Button>
            ) : null}
          </Row>
          {pageFiltering ? (
            <Text size="xs" muted>{`筛选出 ${hits} 个页面`}</Text>
          ) : null}
          {pageFiltering && hits === 0 ? (
            <Text size="xs" muted>
              没有符合条件的页面，换个关键词。
            </Text>
          ) : null}
          <Tree
            label="Repo Wiki 目录"
            items={treeItems(visible, selectedNode)}
            selected={selectedNode ?? undefined}
            defaultExpanded={visible.filter((node) => node.hasChildren).map((node) => node.id)}
            onSelect={(item) => openNode(item.key)}
            onAction={(item) => openNode(item.key)}
            maxHeight="lg"
          />
          <Text size="xs" muted>
            点击页面即在 Orca 中间编辑区打开正文，标注「目录」的节点只展开。
          </Text>
          {tree.truncated ? (
            <Text size="xs" tone="warning">
              目录过长，仅展示前 2000 项
            </Text>
          ) : null}
          {tree.nonStandard ? (
            <Text size="xs" muted>
              元数据不是官方写入器格式，目录按页面文件推断。
            </Text>
          ) : null}
        </Stack>
      )}
    </Stack>
  )
}

function categoryOf(card: CardItem, lang: string): string {
  return CARD_CATEGORY_NAMES[card.cardType] ?? card.cardType ?? card.id
}

function matches(card: CardItem, query: string): boolean {
  if (!query) return true
  const haystack = `${card.title} ${card.summary} ${card.cardType} ${categoryOf(card, '')}`.toLowerCase()
  return haystack.includes(query)
}

/** 仓库级卡片（modulePath 为 null）挂在树根的虚拟节点下 */
export const REPO_LEVEL_KEY = '~repo-level'

// 卡片 id 直接取自仓库 YAML 且不去重，key 带上模块段才不会跨模块撞车（Tree 要求 key 跨层唯一）
function cardKey(card: CardItem): string {
  return `card:${card.modulePath ?? REPO_LEVEL_KEY}:${card.id}`
}

function cardLeaf(card: CardItem, language: string): TreeItem {
  return {
    key: cardKey(card),
    label: categoryOf(card, language),
    description: card.summary || undefined,
    icon: 'file-text',
    disabled: card.relPath === ''
  }
}

/** 一棵树讲完全部知识：模块是分支、卡片是叶子；query 非空时命中卡片连祖先模块一起保留 */
function buildModuleTree(cards: CardsViewResult, query: string): { items: TreeItem[]; hits: number } {
  const known = new Set(cards.modules.map((item) => item.path))
  const byParent = new Map<string | null, typeof cards.modules>()
  const byPath = new Map(cards.modules.map((item) => [item.path, item]))
  const byModule = new Map<string, CardItem[]>()
  for (const module of cards.modules) {
    const parent = module.parentPath && known.has(module.parentPath) ? module.parentPath : null
    const list = byParent.get(parent)
    if (list) list.push(module)
    else byParent.set(parent, [module])
  }
  for (const card of cards.cards) {
    if (card.modulePath === null) continue
    const list = byModule.get(card.modulePath)
    if (list) list.push(card)
    else byModule.set(card.modulePath, [card])
  }
  // 命中模块名等于命中整枝：该模块及其下所有子模块的卡片都不剪
  const titleHit = new Set(
    query === ''
      ? []
      : cards.modules
          .filter((module) => `${module.title} ${module.dirName} ${module.path}`.toLowerCase().includes(query))
          .map((module) => module.path)
  )
  const chainOf = (path: string): string[] => {
    const chain: string[] = []
    const guard = new Set<string>()
    let cursor = byPath.get(path)
    while (cursor && !guard.has(cursor.path)) {
      guard.add(cursor.path)
      chain.push(cursor.path)
      cursor = cursor.parentPath ? byPath.get(cursor.parentPath) : undefined
    }
    return chain
  }
  const keptCards = (path: string): CardItem[] =>
    (byModule.get(path) ?? []).filter(
      (card) => matches(card, query) || chainOf(path).some((item) => titleHit.has(item))
    )
  let hits = 0
  const rendered = new Set<string>()
  const walk = (parent: string | null): TreeItem[] =>
    (byParent.get(parent) ?? []).flatMap((module) => {
      rendered.add(module.path)
      const branches = walk(module.path)
      const own = keptCards(module.path)
      if (query !== '' && own.length === 0 && branches.length === 0) return []
      hits += own.length
      const children = [...own.map((card) => cardLeaf(card, cards.language)), ...branches]
      return [
        {
          key: module.path,
          label: module.title || module.path,
          description: `${own.length} 张${module.scope.length > 0 ? ` · ${module.scope[0]}` : ''}`,
          icon: children.length > 0 ? 'folder' : 'package',
          hasChildren: children.length > 0,
          children: children.length > 0 ? children : undefined
        }
      ]
    })
  const items = walk(null)
  // parentPath 成环的模块从根走不到，卡片不能因此静默消失：按原始 path 补到顶层
  for (const path of byModule.keys()) {
    if (rendered.has(path)) continue
    const own = keptCards(path)
    if (own.length === 0) continue
    hits += own.length
    const module = byPath.get(path)
    items.push({
      key: path,
      label: module?.title || path,
      description: `${own.length} 张${module && module.scope.length > 0 ? ` · ${module.scope[0]}` : ''}`,
      icon: 'folder',
      hasChildren: true,
      children: own.map((card) => cardLeaf(card, cards.language))
    })
  }
  const repoLeaves = cards.repoCards.filter((card) => matches(card, query))
  if (repoLeaves.length > 0) {
    hits += repoLeaves.length
    items.push({
      key: REPO_LEVEL_KEY,
      label: '仓库级',
      description: `${repoLeaves.length} 张`,
      icon: 'package',
      hasChildren: true,
      children: repoLeaves.map((card) => cardLeaf(card, cards.language))
    })
  }
  return { items, hits }
}

/** 收集所有带子节点的 key，用作树的展开态 */
export function branchKeys(items: readonly TreeItem[]): string[] {
  return items.flatMap((item) => {
    const children = item.children ?? []
    return children.length > 0 ? [item.key, ...branchKeys(children)] : []
  })
}

export function CardsView({ state, cards, cardQuery, cardExpanded, working, onGenerate, onOpenCard, onCardQuery, onCardExpanded }: PanelViewProps) {
  if (!state) return <Spinner label="正在读取知识卡片" />
  if (cards === null) return <Skeleton shape="block" lines={4} label="正在读取知识卡片" />
  const total = cards.cards.length + cards.repoCards.length
  const query = cardQuery.trim().toLowerCase()
  if (cards.status === 'missing') {
    return (
      <Stack gap="sm">
        <Row justify="between" align="center">
          <Text weight="semibold" size="sm">
            知识卡片（0）
          </Text>
          <Text muted size="xs" truncate>
            {`.qoder/repowiki/knowledge/${cards.language}`}
          </Text>
        </Row>
        <Input label="搜索知识卡片" type="search" value={cardQuery} placeholder="按标题或摘要过滤" disabled onChange={onCardQuery} />
        <EmptyState
          title="知识卡未生成"
          description="卡片落在 .qoder/repowiki/knowledge/ 下，随 Repo Wiki 一起生成；生成后这里会按模块列出卡片。"
          icon="package"
        >
          <Button icon="play" disabled={when(working) || !state.workspace} onPress={() => onGenerate('full')}>
            生成 Repo Wiki（含知识卡片）
          </Button>
        </EmptyState>
      </Stack>
    )
  }
  const filtering = query !== ''
  const { items: tree, hits } = buildModuleTree(cards, query)
  // 过滤词非空时命中分支一律展开，折叠态只在无过滤词时生效，不把过滤期的展开写回面板
  const branches = branchKeys(tree)
  const expanded = filtering ? branches : (cardExpanded ?? branches)
  const leafOf = new Map<string, CardItem>()
  for (const card of [...cards.cards, ...cards.repoCards]) leafOf.set(cardKey(card), card)
  // 命中的是卡片叶子才交中间编辑区，模块节点只交给 Tree 展开
  const pick = (key: string): void => {
    const card = leafOf.get(key)
    if (card && card.relPath !== '') onOpenCard(card.relPath)
  }
  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Text weight="semibold" size="sm">{`知识卡片（${total}）`}</Text>
        <Text muted size="xs" truncate>
          {`.qoder/repowiki/knowledge/${cards.language}`}
          {cards.commit ? ` · ${cards.commit.slice(0, 8)}` : ''}
        </Text>
      </Row>
      <Input
        label="搜索知识卡片"
        type="search"
        value={cardQuery}
        placeholder="按标题、摘要或类别过滤"
        onChange={onCardQuery}
      />
      {filtering ? (
        <Text size="xs" muted>
          {`筛选出 ${hits}/${total} 张卡片`}
        </Text>
      ) : null}
      {cards.scanErrors.length > 0 ? (
        <Text size="xs" tone="warning" truncate>
          {`${cards.scanErrors.length} 个模块目录读不到：${cards.scanErrors[0]}`}
        </Text>
      ) : null}
      {cards.nonStandard ? (
        <Text size="xs" muted>
          知识卡索引不是官方写入器格式，按现有字段尽力展示。
        </Text>
      ) : null}

      <Stack gap="xs">
        {tree.length > 0 ? (
          <Tree
            // key 带过滤词：Orca 只在 Tree 重挂时用 expanded 重建展开记录，换过滤条件才能把命中分支强制展开
            key={`cards:${query}`}
            label="知识卡模块"
            items={tree}
            expanded={expanded}
            onToggle={(item) => {
              if (filtering) return
              onCardExpanded(item.expanded ? [...expanded, item.key] : expanded.filter((key) => key !== item.key))
            }}
            onSelect={(item) => pick(item.key)}
            onAction={(item) => pick(item.key)}
            maxHeight="lg"
          />
        ) : null}
        {tree.length === 0 ? (
          <Text size="xs" muted>
            {filtering ? '没有匹配的卡片。' : '知识卡索引里还没有卡片。'}
          </Text>
        ) : null}
        <Text size="xs" muted>点击卡片即在 Orca 中间编辑区打开正文。</Text>
      </Stack>
    </Stack>
  )
}
