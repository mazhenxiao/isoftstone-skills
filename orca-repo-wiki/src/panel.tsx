// 面板外壳：顶部条（仓库/语言/状态/刷新）+ 四个视角的 Tabs。
// 渲染细节都在 panel-views.tsx，这里只管请求、原子状态和可见的操作入口。
import {
  atom,
  Badge,
  Button,
  Callout,
  EmptyState,
  Heading,
  IconButton,
  plugin,
  read,
  Row,
  Select,
  set,
  Spinner,
  Stack,
  Tab,
  Tabs,
  Text,
  type PanelContext,
  type Tone
} from 'orca'
import {
  CardsView,
  HomeView,
  OverviewView,
  PagesView,
  type PanelViewProps
} from './panel-views'
import {
  STATUS_LABEL,
  type DomainStatus,
  type HomeView as HomeData,
  type WikiPageContent,
  type WikiState,
  type WikiStatus
} from './protocol'

const stateAtom = atom<WikiState | null>(null)
const homeAtom = atom<HomeData | null>(null)
const overviewAtom = atom<WikiPageContent | null>(null)
const busyAtom = atom<'generate' | null>(null)
const errorMessageAtom = atom<string | null>(null)
const tabAtom = atom<string>('home')
const repoAtom = atom<string | null>(null)
const langAtom = atom<string | null>(null)

// 旧面板只有 WikiStatus；有了 domains 之后一律读文件层状态
const LEGACY_DOMAIN: Record<WikiStatus, DomainStatus> = {
  missing: 'missing',
  ready: 'ready',
  stale: 'stale',
  generating: 'generating'
}

const DOMAIN_TONE: Record<DomainStatus, Tone> = {
  missing: 'neutral',
  generating: 'accent',
  partial: 'warning',
  failed: 'danger',
  stale: 'warning',
  ready: 'success',
  unreadable: 'danger'
}

const OVERVIEW_TITLES = new Set(['概述', '概览', 'Overview'])

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function domainStatus(state: WikiState): DomainStatus {
  return state.domains?.wiki ?? LEGACY_DOMAIN[state.status]
}

function pickOverviewPath(state: WikiState): string | null {
  const hit =
    state.pages.find((page) => OVERVIEW_TITLES.has(page.title.trim())) ??
    state.pages.find((page) => /概述|overview/i.test(page.path)) ??
    state.pages[0]
  return hit?.path ?? null
}

function applyState(state: WikiState): void {
  set(stateAtom, state)
}

async function loadOverview(state: WikiState): Promise<void> {
  const path = pickOverviewPath(state)
  if (!path) {
    set(overviewAtom, null)
    return
  }
  const repo = state.workspace?.path
  try {
    set(
      overviewAtom,
      await plugin.request('wiki.page', {
        path,
        ...(repo ? { repo } : {}),
        lang: state.language
      })
    )
  } catch {
    // 摘要读不到不影响其余区块，概览页会显示"还没有可读的摘要页面"
    set(overviewAtom, null)
  }
}

async function load(): Promise<void> {
  const repo = read(repoAtom)
  const lang = read(langAtom)
  const input = { ...(repo ? { path: repo } : {}), ...(lang ? { lang } : {}) }
  try {
    const [home, state] = await Promise.all([
      plugin.request('wiki.home'),
      Object.keys(input).length > 0 ? plugin.request('wiki.state', input) : plugin.request('wiki.state')
    ])
    set(homeAtom, home)
    applyState(state)
    await loadOverview(state)
  } catch (error) {
    set(errorMessageAtom, errorText(error))
  }
}

async function generate(kind: 'full' | 'stale'): Promise<void> {
  set(errorMessageAtom, null)
  set(busyAtom, 'generate')
  try {
    const state = read(stateAtom)
    const resolved = kind === 'full' && state?.status === 'stale' ? 'stale' : kind
    const repo = read(repoAtom)
    const result = await plugin.request('wiki.generate', {
      kind: resolved,
      ...(repo ? { path: repo } : {})
    })
    applyState(result.state)
  } catch (error) {
    set(errorMessageAtom, errorText(error))
  } finally {
    set(busyAtom, null)
  }
}

async function openPage(path: string): Promise<void> {
  set(errorMessageAtom, null)
  const repo = read(repoAtom)
  try {
    if (repo) {
      await plugin.request('wiki.openPage', {
        path: repo,
        relPath: path,
        lang: read(langAtom) ?? read(stateAtom)?.language
      })
    } else {
      await plugin.request('wiki.openPage', { path })
    }
  } catch (error) {
    set(errorMessageAtom, errorText(error))
  }
}

function selectRepo(value: string): void {
  set(repoAtom, value || null)
  void load()
}

function selectLang(value: string): void {
  set(langAtom, value || null)
  void load()
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('wiki.state', (state) => {
      applyState(state)
      void loadOverview(state)
    }),
    plugin.on('wiki.home', (home) => set(homeAtom, home)),
    plugin.on('wiki.run', () => {
      void load()
    })
  )
  void load()
}

function controls(state: WikiState | null, home: HomeData | null) {
  const repos = home?.repos ?? []
  const language = state?.language ?? 'zh'
  const languages = state?.languages?.length ? state.languages : ['zh', 'en']
  return (
    <Row gap="sm" align="center" wrap>
      <Select
        label="仓库"
        value={read(repoAtom) ?? repos.find((repo) => repo.path === state?.workspace?.path)?.path ?? state?.workspace?.path ?? ''}
        options={[
          ...(state?.workspace
            ? [{ value: state.workspace.path, label: `${state.workspace.name}（当前）` }]
            : []),
          ...repos
            .filter((repo) => repo.path !== state?.workspace?.path)
            .map((repo) => ({ value: repo.path, label: repo.name }))
        ]}
        onChange={selectRepo}
      />
      <Select
        label="语言"
        value={read(langAtom) ?? language}
        options={languages.map((item) => ({ value: item, label: item }))}
        disabled={languages.length < 2}
        onChange={selectLang}
      />
    </Row>
  )
}

function alerts(state: WikiState | null, working: 'generate' | null) {
  if (!state) return null
  const changed = state.changedFiles.length
  return (
    <Stack gap="sm">
      {state.status === 'missing' ? (
        <EmptyState
          title="还没有 Repo Wiki"
          description="按 Qoder 契约在 .qoder/repowiki/ 生成页面与知识卡片。"
          icon="book"
        >
          <Button
            icon="play"
            disabled={working !== null || !state.workspace}
            onPress={() => void generate('full')}
          >
            生成 Wiki
          </Button>
        </EmptyState>
      ) : null}
      {state.status === 'stale' ? (
        <Callout
          tone="warning"
          title={`${changed} 个文件在上次生成后变更`}
          icon="warning"
        >
          <Stack gap="xs">
            {state.changedFiles.slice(0, 6).map((file) => (
              <Text key={file} size="xs" muted truncate>
                {file}
              </Text>
            ))}
            {changed > 6 ? (
              <Text size="xs" muted>
                …还有 {changed - 6} 个
              </Text>
            ) : null}
            <Row gap="xs">
              <Button
                icon="refresh"
                disabled={working !== null}
                onPress={() => void generate('stale')}
              >
                重新生成变更页面
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}
      {state.status === 'generating' ? (
        <Callout tone="accent" title="正在生成 Repo Wiki" icon="bot">
          <Stack gap="xs">
            <Spinner label="正在生成 Repo Wiki" />
            <Text size="xs" muted>
              {state.generating
                ? `终端 ${state.generating.terminalId} 正在写 .qoder/repowiki，完成后会自动刷新。`
                : '生产者正在写 .qoder/repowiki，完成后会自动刷新。'}
            </Text>
          </Stack>
        </Callout>
      ) : null}
    </Stack>
  )
}

export default function Panel() {
  const state = read(stateAtom)
  const home = read(homeAtom)
  const overview = read(overviewAtom)
  const working = read(busyAtom)
  const error = read(errorMessageAtom)
  const views: PanelViewProps = {
    state,
    home,
    overview,
    working,
    onGenerate: (kind) => void generate(kind),
    onOpenPage: (path) => void openPage(path)
  }
  const status = state ? domainStatus(state) : 'missing'

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Row gap="xs" align="center">
          <Heading level={2}>Repo Wiki</Heading>
          <Badge tone={DOMAIN_TONE[status]}>{STATUS_LABEL[status]}</Badge>
        </Row>
        <IconButton
          icon="refresh"
          label="刷新 Repo Wiki 状态"
          tooltip="刷新"
          onPress={() => void load()}
        />
      </Row>

      {state?.workspace ? (
        <Stack gap="xs">
          {controls(state, home)}
          <Text muted size="xs" truncate>
            {`${state.workspace.name}${state.workspace.branch ? ` · ${state.workspace.branch}` : ''} · .qoder/repowiki/${state.language}`}
            {state.template ? ` · ${state.template}` : ''}
          </Text>
        </Stack>
      ) : (
        <Text muted size="sm">
          聚焦一个工作区后可以看到它的 Repo Wiki。
        </Text>
      )}

      {error ? (
        <Callout tone="danger" title="Repo Wiki 错误" icon="error">
          <Text size="xs">{error}</Text>
        </Callout>
      ) : null}

      {alerts(state, working)}

      <Tabs label="Repo Wiki 视图" value={read(tabAtom)} onChange={(value) => set(tabAtom, value)}>
        <Tab value="home" label="首页" icon="book">
          <HomeView {...views} />
        </Tab>
        <Tab value="overview" label="概览" icon="layers">
          <OverviewView {...views} />
        </Tab>
        <Tab value="pages" label="Repo Wiki 页面" icon="file-text">
          <PagesView {...views} />
        </Tab>
        <Tab value="cards" label="知识卡片" icon="package">
          <CardsView {...views} />
        </Tab>
      </Tabs>
    </Stack>
  )
}
