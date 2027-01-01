// 四个视角的渲染实现。panel.tsx 只留外壳（顶部条 + Tabs），
// 后续 Task 单独换某个视角时不会牵动其余三个。
import {
  Badge,
  Button,
  Callout,
  Card,
  CodeView,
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
  Textarea,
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
  type CardContent,
  type CardItem,
  type CardsViewResult,
  type Domain,
  type DomainStatus,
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
  /** 页面视角的目录树、当前正文与展示模式 */
  tree: WikiTreeResult | null
  page: WikiPageContent | null
  sourceMode: boolean
  quote: string | null
  /** 页面正文的行内编辑态（编辑此页 → 草稿 → 回写） */
  editing: boolean
  draft: string
  onEdit: () => void
  onDraft: (value: string) => void
  onSavePage: () => void
  onCancelEdit: () => void
  /** 知识卡片视角：文件层快照、当前卡片、已开卡片 tab、本地过滤条件 */
  cards: CardsViewResult | null
  card: CardContent | null
  cardTabs: string[]
  cardQuery: string
  cardScope: string | null
  /** 页面视角目录树的本地过滤条件 */
  pageQuery: string
  /** 首页卡片墙的本地筛选态 */
  homeQuery: string
  repoScope: string
  homeStatus: string
  homeLayout: string
  working: 'generate' | null
  onGenerate: (kind: 'full' | 'stale') => void
  onOpenPage: (path: string) => void
  onSelectNode: (nodeId: string) => void
  onToggleSource: () => void
  onOpenEditor: () => void
  onOpenFile: (file: string) => void
  onCopyQuote: () => void
  onDispatch: () => void
  onSelectCard: (id: string) => void
  onCloseCard: (id: string) => void
  onCardQuery: (value: string) => void
  onCardScope: (path: string | null) => void
  onPageQuery: (value: string) => void
  onHomeQuery: (value: string) => void
  onHomeStatus: (value: string) => void
  onHomeLayout: (value: string) => void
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
  onGenerate,
  repoScope,
  onHomeQuery,
  onHomeStatus,
  onHomeLayout,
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
  if (home.repos.length === 0) {
    return (
      <EmptyState
        title="还没有 Repo Wiki 产物"
        description="打开本地项目后，Orca 会自动列出带 .qoder/repowiki 的仓库；没生成过的仓库可以先点下面的按钮。"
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
    )
  }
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
      </Row>

      {home.scanning ? <Spinner label="正在扫描剩余仓库" /> : null}
      {filtering ? (
        <Row gap="xs" align="center">
          <Text muted size="xs">{`筛选出 ${visible.length}/${home.repos.length} 个仓库`}</Text>
          <Button variant="ghost" size="xs" icon="delete" onPress={() => { onHomeQuery(''); onHomeStatus('all') }}>
            清除筛选
          </Button>
        </Row>
      ) : null}

      {visible.length === 0 ? (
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

function effectNote(state: WikiState | null, entryKey: string | null) {
  const count = entryKey ? state?.effects?.[entryKey] : undefined
  if (!count || (count.views === 0 && count.usedInPrompt === 0)) return null
  return (
    <Text size="xs" muted>
      {`本地统计，非服务端口径 · 查看 ${count.views} 次 · 用作上下文 ${count.usedInPrompt} 次`}
    </Text>
  )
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

function hasMermaid(content: string): boolean {
  return /```\s*mermaid/i.test(content)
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
  page,
  sourceMode,
  quote,
  pageQuery,
  working,
  onGenerate,
  onPageQuery,
  onSelectNode,
  onToggleSource,
  onOpenEditor,
  onOpenFile,
  onCopyQuote,
  onDispatch,
  editing,
  draft,
  onEdit,
  onDraft,
  onSavePage,
  onCancelEdit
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
  const selected = page?.nodeId ?? null
  const fitted = page && !page.emptyDir ? pageContentFits(page.content) : null
  const mermaid = fitted !== null && hasMermaid(fitted.body)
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
        <Grid columns={2} gap="sm">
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
              items={treeItems(visible, selected)}
              selected={selected ?? undefined}
              defaultExpanded={visible.filter((node) => node.hasChildren).map((node) => node.id)}
              onSelect={(item) => onSelectNode(item.key)}
              onAction={(item) => onSelectNode(item.key)}
              maxHeight="lg"
            />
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
          {page ? (
            <Stack gap="xs">
              <Row justify="between" align="center" wrap>
                <Text weight="semibold" size="sm">
                  {page.title || '未命名页面'}
                </Text>
                <Row gap="xs" align="center">
                  <Button variant="ghost" size="xs" icon="code" onPress={onToggleSource}>
                    {sourceMode ? '渲染' : '源码'}
                  </Button>
                  <Button variant="ghost" size="xs" icon="open-external" onPress={onOpenEditor}>
                    在编辑器打开
                  </Button>
                  {page.emptyDir || editing ? null : (
                    <Button variant="ghost" size="xs" icon="edit" onPress={onEdit}>
                      编辑此页
                    </Button>
                  )}
                  <Button variant="ghost" size="xs" icon="copy" onPress={onCopyQuote}>
                    复制引用
                  </Button>
                  <Button variant="ghost" size="xs" icon="bot" onPress={onDispatch}>
                    作为上下文派发
                  </Button>
                </Row>
              </Row>
              <Row gap="xs" align="center" wrap>
                {page.edited ? <Badge tone="warning">已手动编辑</Badge> : null}
                {page.stale ? <Badge tone="warning">引用文件有变更</Badge> : null}
                {page.truncated ? <Badge tone="neutral">已截断</Badge> : null}
                {page.path ? (
                  <Text muted size="xs" truncate>
                    {page.path}
                  </Text>
                ) : null}
              </Row>
              {effectNote(state, page.path ? `page:${page.path}` : null)}
              {quote ? (
                <CodeView
                  code={quote}
                  language="markdown"
                  label="引用文本（Orca 面板没有剪贴板 API，请手动复制）"
                />
              ) : null}
              {editing ? (
                <Stack gap="xs">
                  <Textarea
                    label="正文（Markdown）"
                    rows={14}
                    value={draft}
                    onChange={onDraft}
                    onSubmit={onSavePage}
                  />
                  <Row gap="xs" align="center">
                    <Button icon="check" onPress={onSavePage}>
                      保存
                    </Button>
                    <Button variant="ghost" icon="close" onPress={onCancelEdit}>
                      取消
                    </Button>
                    <Text size="xs" muted>
                      只写当前语言 content 下的 Markdown，保存前会自动留一份原文快照。
                    </Text>
                  </Row>
                </Stack>
              ) : page.emptyDir ? (
                <Text size="sm" muted>
                  该节点是目录，没有正文；展开子节点查看页面。
                </Text>
              ) : sourceMode || mermaid ? (
                <Stack gap="xs">
                  <CodeView code={fitted?.body ?? ''} language="markdown" label="页面源码" maxHeight="lg" />
                  {mermaid ? (
                    <Text size="xs" muted>
                      含 mermaid 图表，按源码展示；图表需在编辑器预览。
                    </Text>
                  ) : null}
                </Stack>
              ) : (
                <Markdown content={fitted?.body ?? ''} />
              )}
              {fitted?.truncated ? (
                <Button variant="ghost" size="xs" icon="open-external" onPress={onOpenEditor}>
                  内容已截断，点击在编辑器查看
                </Button>
              ) : null}
              <Separator />
              <Text weight="semibold" size="sm">
                {`引用文件（${page.dependentFiles.length}）`}
              </Text>
              {page.dependentFiles.length > 0 ? (
                <List label="页面引用的源码文件">
                  {page.dependentFiles.map((file) => (
                    <ListItem
                      key={file}
                      title={file}
                      description="点击在编辑器打开源码"
                      icon="code"
                      onPress={() => onOpenFile(file)}
                    />
                  ))}
                </List>
              ) : (
                <Text size="xs" muted>
                  该页面没有登记引用文件。
                </Text>
              )}
            </Stack>
          ) : (
            <Text size="sm" muted>
              选择左侧目录节点查看正文。
            </Text>
          )}
        </Grid>
      )}
    </Stack>
  )
}

const RELATION_GROUPS: { kind: string; label: string }[] = [
  { kind: 'depends_on', label: '依赖' },
  { kind: 'related_to', label: '相关' },
  { kind: 'version_of', label: '版本' },
  { kind: 'similar_to', label: '相似' }
]

function findCard(cards: CardsViewResult, id: string): CardItem | null {
  return cards.cards.find((item) => item.id === id) ?? cards.repoCards.find((item) => item.id === id) ?? null
}

function moduleTitle(cards: CardsViewResult, path: string): string {
  return cards.modules.find((item) => item.path === path)?.title ?? path
}

function firstCardOf(cards: CardsViewResult, path: string): CardItem | null {
  return cards.cards.find((item) => item.modulePath === path) ?? null
}

function categoryOf(card: CardItem, lang: string): string {
  return CARD_CATEGORY_NAMES[card.cardType] ?? card.cardType ?? card.id
}

function matches(card: CardItem, query: string): boolean {
  if (!query) return true
  const haystack = `${card.title} ${card.summary} ${card.cardType} ${categoryOf(card, '')}`.toLowerCase()
  return haystack.includes(query)
}

function buildModuleTree(cards: CardsViewResult): TreeItem[] {
  const known = new Set(cards.modules.map((item) => item.path))
  const byParent = new Map<string | null, typeof cards.modules>()
  for (const module of cards.modules) {
    const parent = module.parentPath && known.has(module.parentPath) ? module.parentPath : null
    const list = byParent.get(parent)
    if (list) list.push(module)
    else byParent.set(parent, [module])
  }
  const countOf = (path: string): number => cards.cards.filter((item) => item.modulePath === path).length
  const walk = (parent: string | null): TreeItem[] =>
    (byParent.get(parent) ?? []).map((module) => {
      const children = walk(module.path)
      return {
        key: module.path,
        label: module.title || module.path,
        description: `${countOf(module.path)} 张${module.scope.length > 0 ? ` · ${module.scope[0]}` : ''}`,
        icon: children.length > 0 ? 'folder' : 'package',
        hasChildren: children.length > 0,
        children: children.length > 0 ? children : undefined
      }
    })
  return walk(null)
}

export function CardsView({ state, cards, card, cardTabs, cardQuery, cardScope, working, onGenerate, onSelectCard, onCloseCard, onCardQuery, onCardScope }: PanelViewProps) {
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
          description="卡片落在 .qoder/repowiki/knowledge/ 下，随 Repo Wiki 一起生成；生成后这里会按模块展示卡片与关系。"
          icon="package"
        >
          <Button icon="play" disabled={when(working) || !state.workspace} onPress={() => onGenerate('full')}>
            生成 Repo Wiki（含知识卡片）
          </Button>
        </EmptyState>
      </Stack>
    )
  }
  const scoped = cardScope ? cards.cards.filter((item) => item.modulePath === cardScope) : cards.cards
  const visibleModule = scoped.filter((item) => matches(item, query))
  const visibleRepo = cardScope ? [] : cards.repoCards.filter((item) => matches(item, query))
  const visible = [...visibleModule, ...visibleRepo]
  const filtering = query !== '' || cardScope !== null
  const tree = buildModuleTree(cards)
  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Text weight="semibold" size="sm">{`知识卡片（${total}）`}</Text>
        <Text muted size="xs" truncate>
          {`.qoder/repowiki/knowledge/${cards.language}`}
          {cards.commit ? ` · ${cards.commit.slice(0, 8)}` : ''}
        </Text>
      </Row>
      <Row gap="sm" align="end" wrap>
        <Input
          label="搜索知识卡片"
          type="search"
          value={cardQuery}
          placeholder="按标题、摘要或类别过滤"
          onChange={onCardQuery}
        />
        {cardScope ? (
          <Button variant="ghost" size="xs" icon="delete" onPress={() => onCardScope(null)}>
            取消模块筛选
          </Button>
        ) : null}
      </Row>
      {filtering ? (
        <Text size="xs" muted>
          {`筛选出 ${visible.length}/${cards.cards.length} 张卡片`}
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

      <Grid columns={2} gap="sm">
        <Stack gap="xs">
          <Tree
            label="知识卡模块"
            items={tree}
            selected={cardScope ?? undefined}
            defaultExpanded={cards.modules.filter((item) => item.parentPath !== null).map((item) => item.parentPath as string)}
            onSelect={(item) => onCardScope(item.key === cardScope ? null : item.key)}
            onAction={(item) => onCardScope(item.key === cardScope ? null : item.key)}
            maxHeight="md"
          />
          {visible.length === 0 ? (
            <Text size="sm" muted>
              没有匹配的卡片。
            </Text>
          ) : (
            <List label="知识卡片列表">
              {visible.map((item) => (
                <ListItem
                  key={item.id}
                  title={item.title || item.id}
                  description={`${categoryOf(item, cards.language)}${item.summary ? ` · ${item.summary}` : ''}`}
                  icon="package"
                  current={item.id === card?.id}
                  disabled={item.relPath === ''}
                  onPress={() => onSelectCard(item.id)}
                />
              ))}
            </List>
          )}
        </Stack>
        <Stack gap="xs">
          {cardTabs.length > 0 ? (
            <Row gap="xs" align="center" wrap>
              {cardTabs.map((id) => {
                const item = findCard(cards, id)
                const label = item?.title ?? id
                return (
                  <Row key={id} gap="xs" align="center">
                    <Button
                      variant={card?.id === id ? 'primary' : 'ghost'}
                      size="xs"
                      onPress={() => onSelectCard(id)}
                    >
                      {label}
                    </Button>
                    <IconButton icon="delete" label={`关闭 ${label}`} onPress={() => onCloseCard(id)} />
                  </Row>
                )
              })}
            </Row>
          ) : null}
          {card ? (
            <Stack gap="xs">
              <Row justify="between" align="center" wrap>
                <Text weight="semibold" size="sm">
                  {card.title || '未命名卡片'}
                </Text>
                <Badge tone="neutral">{card.categoryLabel}</Badge>
              </Row>
              <Row gap="xs" align="center" wrap>
                {card.truncated ? <Badge tone="neutral">已截断</Badge> : null}
                <Text muted size="xs" truncate>
                  {card.modulePath ? `${moduleTitle(cards, card.modulePath)} · ${card.modulePath}` : '仓库级卡片'}
                </Text>
              </Row>
              {effectNote(state, `card:${card.id}`)}
              {card.body ? (
                <Markdown content={card.body} />
              ) : (
                <Text size="sm" muted>
                  卡片正文文件缺失或尚未导出，补写 knowledge 目录后刷新即可。
                </Text>
              )}
              <Separator />
              <Text weight="semibold" size="sm">
                关系
              </Text>
              {card.relations.length === 0 ? (
                <Text size="xs" muted>
                  该卡片所在模块没有登记关系。
                </Text>
              ) : (
                RELATION_GROUPS.map((group) => {
                  const list = card.relations.filter((item) => item.kind === group.kind)
                  if (list.length === 0) return null
                  return (
                    <Stack key={group.kind} gap="xs">
                      <Text size="xs" weight="semibold">
                        {`${group.label}（${list.length}）`}
                      </Text>
                      {list.map((item, index) => {
                        const outgoing = item.from === card.modulePath
                        const target = outgoing ? item.to : item.from
                        return (
                          <Row key={`${group.kind}:${item.from}:${item.to}:${index}`} gap="xs" align="center" wrap>
                            <Text size="xs">{`${outgoing ? '→' : '←'} ${moduleTitle(cards, target)}`}</Text>
                            {moduleTitle(cards, target) !== target ? (
                              <Text size="xs" muted truncate>
                                {target}
                              </Text>
                            ) : null}
                            {item.reason ? (
                              <Text size="xs" muted>
                                {`· ${item.reason}`}
                              </Text>
                            ) : null}
                          </Row>
                        )
                      })}
                    </Stack>
                  )
                })
              )}
              {card.parents.length > 0 || card.children.length > 0 ? (
                <Stack gap="xs">
                  <Text weight="semibold" size="sm">
                    上下游模块
                  </Text>
                  <List label="卡片所在模块的上下游">
                    {[...card.parents.map((path) => ({ path, note: '上游' })), ...card.children.map((path) => ({ path, note: '下游' }))].map(
                      (entry) => {
                        const hit = firstCardOf(cards, entry.path)
                        return (
                          <ListItem
                            key={`${entry.note}:${entry.path}`}
                            title={`${entry.note} · ${moduleTitle(cards, entry.path)}`}
                            description={hit ? `打开${entry.note}首张卡片` : '该模块没有可读卡片'}
                            icon={entry.note === '上游' ? 'branch' : 'package'}
                            disabled={hit === null}
                            onPress={() => {
                              if (hit) onSelectCard(hit.id)
                            }}
                          />
                        )
                      }
                    )}
                  </List>
                </Stack>
              ) : null}
            </Stack>
          ) : (
            <Text size="sm" muted>
              选择左侧卡片查看详情，可同时打开多张并逐个关闭。
            </Text>
          )}
        </Stack>
      </Grid>
    </Stack>
  )
}
