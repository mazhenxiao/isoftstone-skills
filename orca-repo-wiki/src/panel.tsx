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
  type CardContent,
  type CardsViewResult,
  type CliInfo,
  type DomainStatus,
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
const pageAtom = atom<WikiPageContent | null>(null)
const sourceModeAtom = atom<boolean>(false)
const quoteAtom = atom<string | null>(null)
const editingAtom = atom<boolean>(false)
const draftAtom = atom<string>('')
const cardsAtom = atom<CardsViewResult | null>(null)
const cardAtom = atom<CardContent | null>(null)
const cardTabsAtom = atom<string[]>([])
const cardQueryAtom = atom<string>('')
const pageQueryAtom = atom<string>('')
const changedExpandedAtom = atom<boolean>(false)
const cardScopeAtom = atom<string | null>(null)
const homeQueryAtom = atom<string>('')
const homeStatusAtom = atom<string>('all')
const homeLayoutAtom = atom<string>('card')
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

async function selectNode(nodeId: string): Promise<void> {
  const state = read(stateAtom)
  const repo = currentRepo(state)
  set(quoteAtom, null)
  set(editingAtom, false)
  try {
    set(
      pageAtom,
      await plugin.request('wiki.page', {
        nodeId,
        ...(repo ? { repo } : {}),
        lang: read(langAtom) ?? state?.language
      })
    )
  } catch (error) {
    set(pageAtom, null)
    set(errorMessageAtom, errorText(error))
  }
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
    const selected = read(pageAtom)?.nodeId ?? null
    const keeps = selected !== null && tree.nodes.some((node) => node.id === selected)
    if (keeps && selected) {
      await selectNode(selected)
      return
    }
    const first = tree.nodes.find((node) => node.relPath !== null) ?? tree.nodes[0]
    if (!first) {
      set(pageAtom, null)
      return
    }
    await selectNode(first.id)
  } catch (error) {
    set(treeAtom, null)
    set(errorMessageAtom, errorText(error))
  }
}

async function selectCard(id: string): Promise<void> {
  const state = read(stateAtom)
  const repo = currentRepo(state) ?? state?.workspace?.path ?? ''
  try {
    const card = await plugin.request('wiki.card', {
      path: repo,
      lang: read(langAtom) ?? state?.language ?? '',
      cardId: id
    })
    set(cardAtom, card)
    if (!read(cardTabsAtom).includes(id)) set(cardTabsAtom, [...read(cardTabsAtom), id])
  } catch (error) {
    set(cardAtom, null)
    set(errorMessageAtom, errorText(error))
  }
}

/** 卡片视角：模块树/卡片列表/关系都来自文件层，过滤在本地做，不再请求 worker */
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
    const alive = new Set([...cards.cards, ...cards.repoCards].map((item) => item.id))
    const tabs = read(cardTabsAtom).filter((id) => alive.has(id))
    if (cards.status === 'missing' || cards.cards.length === 0) {
      set(cardTabsAtom, [])
      set(cardAtom, null)
      return
    }
    const wanted = tabs[tabs.length - 1] ?? cards.cards[0].id
    set(cardTabsAtom, tabs.length > 0 ? tabs : [wanted])
    await selectCard(wanted)
  } catch (error) {
    set(cardsAtom, null)
    set(errorMessageAtom, errorText(error))
  }
}

function closeCard(id: string): void {
  const tabs = read(cardTabsAtom).filter((item) => item !== id)
  set(cardTabsAtom, tabs)
  if (read(cardAtom)?.id !== id) return
  const next = tabs[tabs.length - 1]
  if (next) void selectCard(next)
  else set(cardAtom, null)
}

function filterCards(value: string): void {
  set(cardQueryAtom, value)
}

function scopeCards(path: string | null): void {
  set(cardScopeAtom, path)
}

/** 行内编辑：草稿从当前正文起，切换节点或保存后都退出编辑态 */
function startEdit(): void {
  const page = read(pageAtom)
  if (!page || page.emptyDir) return
  set(draftAtom, page.content)
  set(editingAtom, true)
}

async function savePageDraft(): Promise<void> {
  const page = read(pageAtom)
  if (!page) return
  const repo = currentRepo(read(stateAtom))
  try {
    const result = await plugin.request('wiki.savePage', {
      path: page.path,
      content: read(draftAtom),
      nodeId: page.nodeId,
      ...(repo ? { repo } : {})
    })
    set(editingAtom, false)
    set(noticeAtom, result.message)
    await load()
  } catch (error) {
    set(errorMessageAtom, errorText(error))
  }
}

async function openEditor(): Promise<void> {
  const state = read(stateAtom)
  const page = read(pageAtom)
  const repo = currentRepo(state)
  if (!page?.path) return
  set(errorMessageAtom, null)
  try {
    if (repo) {
      await plugin.request('wiki.openPage', { path: repo, relPath: page.path, lang: state?.language })
    } else {
      await plugin.request('wiki.openPage', { path: page.path })
    }
  } catch (error) {
    set(errorMessageAtom, errorText(error))
  }
}

async function openFile(file: string): Promise<void> {
  const repo = currentRepo(read(stateAtom))
  set(errorMessageAtom, null)
  try {
    await plugin.request('wiki.openFile', { file, ...(repo ? { repo } : {}) })
  } catch (error) {
    set(errorMessageAtom, errorText(error))
  }
}

async function dispatchPage(): Promise<void> {
  const state = read(stateAtom)
  const page = read(pageAtom)
  const repo = currentRepo(state)
  const nodeId = page?.nodeId ?? null
  if (!state || !repo || !nodeId) {
    set(errorMessageAtom, '当前没有可派发的页面节点')
    return
  }
  set(errorMessageAtom, null)
  try {
    const result = await plugin.request('wiki.regeneratePage', { path: repo, lang: state.language, nodeId })
    if (!result.dispatched) set(errorMessageAtom, result.reason ?? '派发失败')
  } catch (error) {
    set(errorMessageAtom, errorText(error))
  }
}

function copyQuote(): void {
  const state = read(stateAtom)
  const page = read(pageAtom)
  if (!page) {
    set(quoteAtom, null)
    return
  }
  const deps = page.dependentFiles.length > 0 ? page.dependentFiles.join(', ') : '（无）'
  const head = state?.workspace?.name ?? 'repo'
  set(
    quoteAtom,
    [
      `@${head} Repo Wiki · ${page.title || '未命名页面'}`,
      page.path ? `路径：.qoder/repowiki/${state?.language ?? 'zh'}/${page.path}` : null,
      `引用文件：${deps}`
    ]
      .filter((line): line is string => line !== null)
      .join('\n')
  )
}

function toggleSource(): void {
  set(sourceModeAtom, !read(sourceModeAtom))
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
    page: read(pageAtom),
    sourceMode: read(sourceModeAtom),
    quote: read(quoteAtom),
    pageQuery: read(pageQueryAtom),
    working,
    onGenerate: (kind) => void generate(kind),
    onOpenPage: (path) => void openPage(path),
    onSelectNode: (nodeId) => void selectNode(nodeId),
    onToggleSource: toggleSource,
    onOpenEditor: () => void openEditor(),
    onOpenFile: (file) => void openFile(file),
    onCopyQuote: copyQuote,
    onDispatch: () => void dispatchPage(),
    onPageQuery: (value) => set(pageQueryAtom, value),
    editing: read(editingAtom),
    draft: read(draftAtom),
    onEdit: startEdit,
    onDraft: (value) => set(draftAtom, value),
    onSavePage: () => void savePageDraft(),
    onCancelEdit: () => set(editingAtom, false),
    cards: read(cardsAtom),
    card: read(cardAtom),
    cardTabs: read(cardTabsAtom),
    cardQuery: read(cardQueryAtom),
    cardScope: read(cardScopeAtom),
    onSelectCard: (id) => void selectCard(id),
    onCloseCard: closeCard,
    onCardQuery: filterCards,
    onCardScope: scopeCards,
    homeQuery: read(homeQueryAtom),
    homeStatus: read(homeStatusAtom),
    homeLayout: read(homeLayoutAtom),
    repoScope: currentRepo(state) ?? '',
    onHomeQuery: (value) => set(homeQueryAtom, value),
    onHomeStatus: (value) => set(homeStatusAtom, value),
    onHomeLayout: (value) => set(homeLayoutAtom, value),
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
