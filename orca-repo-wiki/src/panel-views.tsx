// 四个视角的渲染实现。panel.tsx 只留外壳（顶部条 + Tabs），
// 后续 Task 单独换某个视角时不会牵动其余三个。
import {
  Badge,
  Button,
  Callout,
  Card,
  EmptyState,
  Grid,
  KeyValue,
  List,
  ListItem,
  Markdown,
  Progress,
  Row,
  Separator,
  Skeleton,
  Spinner,
  Stack,
  Table,
  Text,
  type TableColumn,
  type TableRow,
  type Tone
} from 'orca'
import {
  CARD_CATEGORY_NAMES,
  STATUS_LABEL,
  errorCopy,
  pageContentFits,
  stageLabel,
  type Domain,
  type DomainStatus,
  type HomeView as HomeData,
  type RecentChange,
  type RepoSummary,
  type RunView,
  type WikiPageContent,
  type WikiState
} from './protocol'

export interface PanelViewProps {
  state: WikiState | null
  home: HomeData | null
  /** 概览页的仓库摘要正文（首个 Wiki 页面），读不到时为 null，不影响其余区块 */
  overview: WikiPageContent | null
  working: 'generate' | null
  onGenerate: (kind: 'full' | 'stale') => void
  onOpenPage: (path: string) => void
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

export function HomeView({ home, state, working, onGenerate }: PanelViewProps) {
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
      {home.scanning ? <Spinner label="正在重新扫描仓库" /> : null}
      <Grid minItemWidth="md" gap="sm">
        {home.repos.map((repo) => (
          <Card key={repo.path} title={repo.name} description={repo.path}>
            <Stack gap="xs">
              <Row gap="xs" align="center">
                {statusBadge(repo.wiki.status)}
                <Text muted size="xs">{`${repo.wiki.pageCount} 个页面`}</Text>
              </Row>
              <Row gap="xs" align="center">
                {statusBadge(repo.cards.status)}
                <Text muted size="xs">{`${repo.cardCount} 张卡片 · ${repo.cardModuleCount} 个模块`}</Text>
              </Row>
              {repo.pinned ? <Text size="xs" muted>已固定到首页</Text> : null}
              {repo.scanError ? (
                <Text size="xs" tone="danger" truncate>
                  {repo.scanError}
                </Text>
              ) : null}
            </Stack>
          </Card>
        ))}
      </Grid>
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

function recentTime(at: number): string {
  const date = new Date(at)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('zh-CN', { hour12: false })
}

export function OverviewView({ state, overview, working, onGenerate }: PanelViewProps) {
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

export function PagesView({ state, working, onGenerate, onOpenPage }: PanelViewProps) {
  if (!state) return <Spinner label="正在读取页面列表" />
  if (state.pages.length === 0) {
    return (
      <EmptyState
        title="还没有 Wiki 页面"
        description="生成后这里会列出 .qoder/repowiki 下的全部页面。"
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
  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Text weight="semibold" size="sm">{`Pages (${state.pages.length})`}</Text>
        {state.status === 'ready' ? (
          <Button
            variant="ghost"
            size="xs"
            icon="refresh"
            disabled={when(working)}
            onPress={() => onGenerate('full')}
          >
            重新生成
          </Button>
        ) : null}
      </Row>
      <List label="Wiki pages">
        {state.pages.map((page) => (
          <ListItem
            key={page.path}
            title={page.title}
            description={page.edited ? `${page.path} · 已手动编辑` : page.path}
            icon={page.edited ? 'edit' : 'file-text'}
            onPress={() => onOpenPage(page.path)}
          />
        ))}
      </List>
    </Stack>
  )
}

export function CardsView({ state }: PanelViewProps) {
  if (!state) return <Spinner label="正在读取知识卡片" />
  const summary = state.summary
  if (!summary || summary.cardCount === 0) {
    return (
      <EmptyState
        title="还没有知识卡片"
        description="卡片写在 .qoder/repowiki/knowledge/ 下，由 Qoder 生成或手工维护。"
        icon="package"
      />
    )
  }
  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Text weight="semibold" size="sm">{`知识卡片（${summary.cardCount}）`}</Text>
        <Text muted size="xs">{`${summary.cardModuleCount} 个模块`}</Text>
      </Row>
      <Table
        label="知识卡片按类别计数"
        columns={CARD_COLUMNS}
        rows={cardRows(summary)}
        emptyText="还没有知识卡片"
      />
      <Text size="xs" muted>
        卡片正文与关联关系在后续版本接入，先按类别看数量分布。
      </Text>
    </Stack>
  )
}
