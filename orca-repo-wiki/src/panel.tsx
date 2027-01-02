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
  ActionsBar,
  CardsView,
  HomeView,
  OverviewView,
  PagesView,
  type PanelViewProps
} from './panel-views'
import {
  STATUS_LABEL,
  availableActions,
  type ActionItem,
  type CardsViewResult,
  type CliInfo,
  type DomainStatus,
  type HomeScope,
  type HomeScopeMode,
  type HomeView as HomeData,
  type WikiPageContent,
  type WikiState,
  type WikiStatus,
  type WikiTreeResult
} from './protocol'

const stateAtom = atom<WikiState | null>(null)
const homeAtom = atom<HomeData | null>(null)
const overviewAtom = atom<WikiPageContent | null>(null)
const busyAtom = atom<'generate' | null>(null)
const errorMessageAtom = atom<string | null>(null)
const tabAtom = atom<string>('home')
const repoAtom = atom<string | null>(null)
const langAtom = atom<string | null>(null)
const treeAtom = atom<WikiTreeResult | null>(null)
const selectedNodeAtom = atom<string | null>(null)
const cardsAtom = atom<CardsViewResult | null>(null)
const cardQueryAtom = atom<string>('')
const cardExpandedAtom = atom<readonly string[] | null>(null)
const pageQueryAtom = atom<string>('')
const changedExpandedAtom = atom<boolean>(false)
const homeQueryAtom = atom<string>('')
const homeStatusAtom = atom<string>('all')
const homeLayoutAtom = atom<string>('card')
const homeScopeAtom = atom<HomeScope | null>(null)
const homeScopeDraftAtom = atom<string | null>(null)
const homeRootDraftAtom = atom<string>('')
const pendingActionAtom = atom<string | null>(null)
const confirmActionAtom = atom<string | null>(null)
const noticeAtom = atom<string | null>(null)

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

/** 变更文件默认只列前若干条，其余靠"展开全部"展开，避免把面板顶长 */
const CHANGED_PREVIEW = 6

const NO_CLI: CliInfo = { available: false, command: 'qoder', version: null, checkedAt: 0 }

/** 动作 key → worker 入参：一个 key 只对应一次请求，不做乐观状态 */
const RUN_OPS: Record<string, { op: Operation; domain: Domain }> = {
  generate: { op: 'generate', domain: 'wiki' },
  generateCards: { op: 'generate', domain: 'cards' },
  update: { op: 'update', domain: 'wiki' },
  regenerate: { op: 'regenerate', domain: 'wiki' }
}

const EXCHANGE_OPS: Record<string, 'export' | 'import' | 'download' | 'upload'> = {
  export: 'export',
  import: 'import',
  pull: 'download',
  upload: 'upload'
}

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

function currentRepo(state: WikiState | null): string | undefined {
  return read(repoAtom) ?? state?.workspace?.path ?? undefined
}

/** 页面视角只记选中节点：正文交中间编辑区，面板不再拉 wiki.page */
function selectNode(nodeId: string): void {
  set(selectedNodeAtom, nodeId)
}

async function loadTree(): Promise<void> {
  const state = read(stateAtom)
  const repo = currentRepo(state)
  const lang = read(langAtom) ?? state?.language
  try {
    const tree = await plugin.request('wiki.tree', {
      ...(repo ? { path: repo } : {}),
      ...(lang ? { lang } : {})
    })
    set(treeAtom, tree)
    const selected = read(selectedNodeAtom)
    if (selected !== null && !tree.nodes.some((node) => node.id === selected)) {
      set(selectedNodeAtom, null)
    }
  } catch (error) {
    set(treeAtom, null)
    set(errorMessageAtom, errorText(error))
  }
}

/** 仓库或语言换了：丢掉上一个仓的目录/卡片与本地筛选态，再整组重拉 */
function reloadArtifactViews(): void {
  set(treeAtom, null)
  set(selectedNodeAtom, null)
  set(pageQueryAtom, '')
  set(cardsAtom, null)
  set(cardQueryAtom, '')
  set(cardExpandedAtom, null)
  void Promise.all([loadTree(), loadCards()])
}

/** 卡片视角只拉文件层快照：单棵模块树本地过滤，正文交中间编辑区 */
async function loadCards(): Promise<void> {
  const state = read(stateAtom)
  const repo = currentRepo(state)
  const lang = read(langAtom) ?? state?.language
  try {
    const cards = await plugin.request('wiki.cards', {
      ...(repo ? { path: repo } : {}),
      ...(lang ? { lang } : {})
    })
    set(cardsAtom, cards)
  } catch (error) {
    set(cardsAtom, null)
    set(errorMessageAtom, errorText(error))
  }
}

function filterCards(value: string): void {
  set(cardQueryAtom, value)
}

function setCardExpanded(keys: readonly string[]): void {
  set(cardExpandedAtom, keys)
}

/** 切扫描范围：worker 校验并落盘后回整份首页视图，面板不自己猜范围 */
async function pickScope(mode: HomeScopeMode, root?: string): Promise<void> {
  set(errorMessageAtom, null)
  // 草稿先收掉：请求失败时下拉回到真正生效的那档，不会和下面的范围行自相矛盾
  set(homeScopeDraftAtom, null)
  try {
    const home = await plugin.request('wiki.homeScope', { mode, ...(root ? { root } : {}) })
    set(homeAtom, home)
    set(homeScopeAtom, home.scope ?? null)
  } catch (error) {
    set(errorMessageAtom, errorText(error))
  }
}

/** 「指定目录」只先露出输入框，避免把空路径下发给 worker */
function draftScope(mode: string): void {
  if (mode === 'dir') {
    // 已经在指定目录档时把生效目录填回去，用户改一下就能用，不用重打整条路径
    const shown = read(homeScopeAtom)
    if (!read(homeRootDraftAtom) && shown?.mode === 'dir') set(homeRootDraftAtom, shown.root ?? '')
    set(homeScopeDraftAtom, 'dir')
    return
  }
  set(homeScopeDraftAtom, null)
  void pickScope(mode as HomeScopeMode)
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
    set(homeScopeAtom, home.scope ?? null)
    applyState(state)
    await Promise.all([loadOverview(state), loadTree(), loadCards()])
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
  // 一律带上当前展示的仓，避免 worker 回落到聚焦工作区时开错仓
  const repo = currentRepo(read(stateAtom))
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

/** 卡片正文是 knowledge 目录里的 md：走 openFile 交中间编辑区（openPage 只认 content/） */
async function openCard(relPath: string): Promise<void> {
  set(errorMessageAtom, null)
  const repo = currentRepo(read(stateAtom))
  try {
    await plugin.request('wiki.openFile', {
      file: `.qoder/repowiki/${relPath}`,
      ...(repo ? { repo } : {})
    })
  } catch (error) {
    set(errorMessageAtom, errorText(error))
  }
}

async function pinRepo(path: string, pinned: boolean): Promise<void> {
  set(errorMessageAtom, null)
  try {
    set(homeAtom, await plugin.request('wiki.pin', { path, pinned }))
  } catch (error) {
    set(errorMessageAtom, errorText(error))
  }
}

async function retryRepo(path: string): Promise<void> {
  set(errorMessageAtom, null)
  try {
    set(homeAtom, await plugin.request('wiki.rescan', { path }))
  } catch (error) {
    set(errorMessageAtom, errorText(error))
  }
}

function actionList(state: WikiState | null, home: HomeData | null): ActionItem[] {
  return availableActions(state, home?.cli ?? NO_CLI)
}

async function runAction(key: string, confirmed = false): Promise<void> {
  const state = read(stateAtom)
  const repo = currentRepo(state)
  set(errorMessageAtom, null)
  set(noticeAtom, null)
  set(confirmActionAtom, null)
  set(pendingActionAtom, key)
  try {
    if (key === 'refresh') {
      await load()
      return
    }
    if (key === 'cancel') {
      const domain: Domain = state?.run?.domain ?? 'wiki'
      const result = await plugin.request('wiki.cancel', { ...(repo ? { path: repo } : {}), domain })
      if (!result.cancelled) set(errorMessageAtom, '当前没有可取消的生成')
      await load()
      return
    }
    const exchange = EXCHANGE_OPS[key]
    if (exchange) {
      const result = await plugin.request('wiki.exchange', {
        action: exchange,
        ...(confirmed ? { confirmed: true } : {}),
        ...(repo ? { path: repo } : {})
      })
      if (!result.ok) set(errorMessageAtom, result.message)
      else {
        set(noticeAtom, result.message)
        await load()
      }
      return
    }
    if (key === 'openDir') {
      const result = await plugin.request('wiki.openDir', {
        ...(repo ? { path: repo } : {}),
        ...(state?.language ? { lang: state.language } : {})
      })
      set(noticeAtom, `已在终端进入 ${result.dir}`)
      return
    }
    const plan = RUN_OPS[key]
    if (!plan) return
    const result = await plugin.request('wiki.run', {
      op: plan.op,
      domain: plan.domain,
      ...(repo ? { path: repo } : {})
    })
    if (!result.started) set(errorMessageAtom, result.reason ?? '未能开始生成')
    else if (result.state) applyState(result.state)
    await load()
  } catch (error) {
    set(errorMessageAtom, errorText(error))
  } finally {
    set(pendingActionAtom, null)
  }
}

function pressAction(key: string): void {
  const hit = actionList(read(stateAtom), read(homeAtom)).find((entry) => entry.key === key)
  if (hit?.confirm) {
    set(confirmActionAtom, key)
    return
  }
  void runAction(key)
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
      const before = `${currentRepo(read(stateAtom)) ?? ''}#${read(langAtom) ?? read(stateAtom)?.language ?? ''}`
      applyState(state)
      void loadOverview(state)
      // 聚焦仓或语言换了：目录/卡片还是上一个仓的就会把旧相对路径带进新仓，必须整组重拉
      const after = `${currentRepo(state) ?? ''}#${read(langAtom) ?? state.language ?? ''}`
      if (before !== after) reloadArtifactViews()
    }),
    plugin.on('wiki.home', (home) => {
      set(homeAtom, home)
      set(homeScopeAtom, home.scope ?? null)
    }),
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
  const expanded = read(changedExpandedAtom)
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
            {(expanded ? state.changedFiles : state.changedFiles.slice(0, CHANGED_PREVIEW)).map(
              (file) => (
                <Text key={file} size="xs" muted truncate>
                  {file}
                </Text>
              )
            )}
            {changed > CHANGED_PREVIEW ? (
              <Button
                variant="ghost"
                size="xs"
                icon={expanded ? 'collapse' : 'expand'}
                onPress={() => set(changedExpandedAtom, !expanded)}
              >
                {expanded
                  ? `收起（仅看前 ${CHANGED_PREVIEW} 个）`
                  : `展开全部 ${changed} 个变更文件`}
              </Button>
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
  const notice = read(noticeAtom)
  const views: PanelViewProps = {
    state,
    home,
    overview,
    tree: read(treeAtom),
    selectedNode: read(selectedNodeAtom),
    pageQuery: read(pageQueryAtom),
    working,
    onGenerate: (kind) => void generate(kind),
    onOpenPage: (path) => void openPage(path),
    onSelectNode: selectNode,
    onPageQuery: (value) => set(pageQueryAtom, value),
    cards: read(cardsAtom),
    cardQuery: read(cardQueryAtom),
    cardExpanded: read(cardExpandedAtom),
    onOpenCard: (relPath) => void openCard(relPath),
    onCardQuery: filterCards,
    onCardExpanded: setCardExpanded,
    homeQuery: read(homeQueryAtom),
    homeStatus: read(homeStatusAtom),
    homeLayout: read(homeLayoutAtom),
    homeScope: read(homeScopeAtom),
    homeScopeDraft: read(homeScopeDraftAtom),
    homeRootDraft: read(homeRootDraftAtom),
    repoScope: currentRepo(state) ?? '',
    onHomeQuery: (value) => set(homeQueryAtom, value),
    onHomeStatus: (value) => set(homeStatusAtom, value),
    onHomeLayout: (value) => set(homeLayoutAtom, value),
    onHomeScope: (mode, root) => void pickScope(mode, root),
    onHomeScopeDraft: draftScope,
    onHomeRootDraft: (value) => set(homeRootDraftAtom, value),
    onFocusRepo: (path) => selectRepo(path),
    onPin: (path, pinned) => void pinRepo(path, pinned),
    onRetry: (path) => void retryRepo(path)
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

      {state?.workspace ? (
        <ActionsBar
          actions={actionList(state, home)}
          pending={read(pendingActionAtom)}
          confirmKey={read(confirmActionAtom)}
          onAction={pressAction}
          onConfirm={() => void runAction(read(confirmActionAtom) ?? '', true)}
          onDiscard={() => set(confirmActionAtom, null)}
        />
      ) : null}

      {notice && !error ? (
        <Callout tone="success" title="操作完成" icon="check">
          <Text size="xs">{notice}</Text>
        </Callout>
      ) : null}

      <Tabs
        label="Repo Wiki 视图"
        value={read(tabAtom)}
        onChange={(value) => {
          set(tabAtom, value)
          if (value === 'pages' && read(treeAtom) === null) void loadTree()
          if (value === 'cards' && read(cardsAtom) === null) void loadCards()
        }}
      >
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
