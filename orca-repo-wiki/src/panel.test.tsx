import { assert, mockHost, mount, test } from 'orca/testing'
import type {
  CardsViewResult,
  CliInfo,
  HomeScope,
  HomeView,
  RepoSummary,
  RunView,
  WikiPageContent,
  WikiState,
  WikiTreeNode,
  WikiTreeResult
} from './protocol'
import * as panel from './panel'

const TAB_LABELS = ['首页', '概览', 'Repo Wiki 页面', '知识卡片']

const cli: CliInfo = { available: false, command: 'qoder', version: null, checkedAt: 0 }

const CLI_OK: CliInfo = { available: true, command: 'qoder', version: '1.0.0', checkedAt: 0 }

function makeRun(overrides: Partial<RunView> = {}): RunView {
  return {
    state: 'running',
    operation: 'generate',
    domain: 'wiki',
    stage: 'content',
    done: 3,
    total: 8,
    percent: 40,
    errorCode: null,
    retriable: false,
    startedAt: 1,
    message: null,
    ...overrides
  }
}

function makeSummary(overrides: Partial<RepoSummary> = {}): RepoSummary {
  return {
    path: '/tmp/sample',
    name: 'sample',
    branch: 'main',
    gitAvailable: true,
    languages: ['zh'],
    wiki: {
      status: 'ready',
      baselineCommit: 'abc123',
      pageCount: 2,
      changedFiles: [],
      run: null,
      nonStandard: false
    },
    cards: {
      status: 'ready',
      baselineCommit: 'abc123',
      pageCount: 3,
      changedFiles: [],
      run: null,
      nonStandard: false
    },
    cardTypes: { overview: 2, tech_stack: 1, architecture_design: 1 },
    cardModuleCount: 3,
    cardCount: 4,
    updatedAt: 5,
    scanAt: 6,
    scanError: null,
    pinned: false,
    ...overrides
  }
}

function makeState(overrides: Partial<WikiState> = {}): WikiState {
  return {
    workspace: { id: 'ws-1', name: 'sample', branch: 'main', path: '/tmp/sample' },
    status: 'ready',
    language: 'zh',
    languages: ['zh'],
    template: 'architecture',
    pages: [
      { path: 'content/overview.md', title: '概述', edited: false, bytes: 42, modifiedAt: 1 },
      {
        path: 'content/architecture.md',
        title: 'Architecture',
        edited: false,
        bytes: 64,
        modifiedAt: 2
      }
    ],
    changedFiles: [],
    head: 'abc123',
    generating: null,
    lastGeneratedAt: 1,
    summary: makeSummary(),
    run: null,
    domains: { wiki: 'ready', cards: 'ready' },
    recent: [],
    ...overrides
  }
}

function makeHome(
  repos: RepoSummary[],
  cliInfo: CliInfo = cli,
  scope: HomeScope = { mode: 'cwd', root: '/tmp/proj' }
): HomeView {
  return { repos, scanning: false, cli: cliInfo, scope }
}

const TREE_NODES: WikiTreeNode[] = [
  {
    id: 'c_overview',
    parentId: null,
    title: '概述',
    relPath: 'content/概述.md',
    depth: 0,
    dependentFiles: ['README.md', 'pom.xml'],
    stale: false,
    hasChildren: false
  },
  {
    id: 'c_arch',
    parentId: null,
    title: '架构设计',
    relPath: 'content/架构设计/架构设计.md',
    depth: 0,
    dependentFiles: ['AGENTS.md'],
    stale: false,
    hasChildren: true
  },
  {
    id: 'c_common',
    parentId: 'c_arch',
    title: '公共模块',
    relPath: 'content/架构设计/公共模块/公共模块.md',
    depth: 1,
    dependentFiles: ['src/common/redis.ts', 'src/common/log.ts'],
    stale: false,
    hasChildren: true
  },
  {
    id: 'c_redis',
    parentId: 'c_common',
    title: 'Redis 封装',
    relPath: 'content/架构设计/公共模块/Redis 封装.md',
    depth: 2,
    dependentFiles: ['src/common/redis.ts'],
    stale: false,
    hasChildren: false
  }
]

function makeTree(nodes: WikiTreeNode[] = TREE_NODES, overrides: Partial<WikiTreeResult> = {}): WikiTreeResult {
  return {
    nodes,
    total: nodes.length,
    truncated: false,
    nonStandard: false,
    language: 'zh',
    ...overrides
  }
}

function pageFixture(overrides: Partial<WikiPageContent> = {}): WikiPageContent {
  return {
    path: 'content/概述.md',
    title: '概述',
    content: '# 项目概览\n\n这是摘要正文。',
    edited: false,
    truncated: false,
    dependentFiles: ['README.md'],
    stale: false,
    nonStandard: false,
    nodeId: 'c_overview',
    emptyDir: false,
    ...overrides
  }
}

const CARD_RELATIONS = [
  { from: 'common', to: 'system', kind: 'depends_on', reason: '复用配置读取' },
  { from: 'common', to: 'unknown-target', kind: 'depends_on' },
  { from: 'common', to: 'gateway', kind: 'related_to' },
  { from: 'common', to: 'common/redis', kind: 'similar_to', reason: '职责相近' },
  { from: 'common', to: 'system', kind: 'version_of', reason: '同一能力的历史版本' }
]

const CARDS: CardsViewResult = {
  language: 'zh',
  status: 'ready',
  commit: 'abc123',
  nonStandard: false,
  scanErrors: ['knowledge/zh/gone-module/_module.yaml'],
  modules: [
    { path: 'common', dirName: 'smartpark-common', title: '公共模块', scope: ['src/common'], parentPath: null, ordinal: 0 },
    { path: 'common/redis', dirName: 'Redis 封装', title: 'Redis 封装', scope: ['src/common/redis.ts'], parentPath: 'common', ordinal: 0 },
    { path: 'system', dirName: '_unnamed', title: '系统配置', scope: [], parentPath: null, ordinal: 1 }
  ],
  cards: [
    { id: 'card-overview', modulePath: 'common', cardType: 'overview', title: '公共模块概览', relPath: 'knowledge/zh/smartpark-common/概述.md', summary: '一句话说清职责' },
    { id: 'card-arch', modulePath: 'common', cardType: 'architecture_design', title: '公共模块结构', relPath: 'knowledge/zh/smartpark-common/架构设计.md', summary: '' },
    { id: 'card-tech', modulePath: 'common', cardType: 'tech_stack', title: '技术选型', relPath: 'knowledge/zh/smartpark-common/技术栈.md', summary: '', entityKey: 'vue3' },
    { id: 'redis-overview', modulePath: 'common/redis', cardType: 'overview', title: 'Redis 封装概览', relPath: 'knowledge/zh/Redis 封装/概述.md', summary: '' },
    { id: 'sys-conventions', modulePath: 'system', cardType: 'coding_conventions', title: '配置约定', relPath: '', summary: '' }
  ],
  repoCards: [
    { id: 'repo/overview', modulePath: null, cardType: 'overview', title: '仓库概述', relPath: 'knowledge/zh/概述.md', summary: '' },
    { id: 'repo/tech_stack', modulePath: null, cardType: 'tech_stack', title: '仓库技术栈', relPath: 'knowledge/zh/技术栈.md', summary: '' }
  ],
  relations: CARD_RELATIONS
}

function hostFor(
  state: WikiState,
  home: HomeView = makeHome([state.summary ?? makeSummary()]),
  tree: WikiTreeResult = makeTree(),
  page: WikiPageContent = pageFixture(),
  cards: CardsViewResult = CARDS
) {
  return mockHost({
    requests: {
      'wiki.state': state,
      'wiki.home': home,
      'wiki.tree': tree,
      'wiki.page': page,
      'wiki.cards': cards,
      'wiki.pin': home,
      'wiki.homeScope': (input) => ({
        ...home,
        scope: {
          mode: input?.mode ?? 'cwd',
          root: input?.mode === 'dir' ? input?.root ?? null : input?.mode === 'all' ? null : '/tmp/proj'
        }
      }),
      'wiki.rescan': home,
      'wiki.generate': {
        terminalId: 'term-1',
        state: makeState({
          status: 'generating',
          generating: { terminalId: 'term-1', startedAt: 1000, kind: 'full' },
          domains: { wiki: 'generating', cards: 'ready' }
        })
      },
      'wiki.openPage': { opened: true },
      'wiki.run': (input) => ({
        started: true,
        reason: null,
        state: makeState({
          status: 'generating',
          generating: { terminalId: 'term-1', startedAt: 1000, kind: 'full' },
          run: makeRun({ domain: input.domain as 'wiki' | 'cards', operation: input.op as 'generate' | 'update' | 'regenerate' }),
          domains: { wiki: 'generating', cards: 'ready' }
        })
      }),
      'wiki.cancel': () => ({ cancelled: true }),
      'wiki.openDir': () => ({ opened: true, dir: '.qoder/repowiki/zh' }),
      'wiki.exchange': () => ({ ok: true, message: '已导出到交换包' })
    }
  })
}

async function openOverview(host: ReturnType<typeof mockHost>) {
  const view = await mount(panel, { host })
  await view.select({ type: 'Tabs' }, 'overview')
  return view
}

async function openPages(host: ReturnType<typeof mockHost>) {
  const view = await mount(panel, { host })
  await view.select({ type: 'Tabs' }, 'pages')
  return view
}

async function openCards(host: ReturnType<typeof mockHost>) {
  const view = await mount(panel, { host })
  await view.select({ type: 'Tabs' }, 'cards')
  return view
}

/** 测试面没有 TreeItem 查询：目录结构从 Tree 的 props.items 读 */
interface DrawnItem {
  key: string
  label?: string
  description?: string
  disabled?: boolean
  children?: DrawnItem[]
}

function treeItems(view: { find(query: unknown): { props: { items?: DrawnItem[] } } | null }): DrawnItem[] {
  return (view.find({ type: 'Tree' })?.props.items ?? []) as DrawnItem[]
}

function flatten(items: readonly DrawnItem[]): DrawnItem[] {
  return items.flatMap((item) => [item, ...flatten(item.children ?? [])])
}

function requestsOf(host: ReturnType<typeof mockHost>, name: string) {
  return (host.callsOf('plugin.request') as { name: string; input?: unknown }[]).filter(
    (call) => call.name === name
  )
}

test('renders the four views as tabs and starts on the home tab', async () => {
  const view = await mount(panel, { host: hostFor(makeState()) })

  const tabs = view.findAll({ type: 'Tab' })
  assert.deepEqual(
    tabs.map((tab) => tab.label),
    TAB_LABELS
  )
  assert.equal(view.find({ type: 'Tabs' })?.props.value, 'home')
  // 首页是默认视角：能看到仓库墙，看不到概览的区块
  assert.ok(view.find({ text: /仓库（1）/ }))
  assert.equal(view.find({ text: /仓库信息/ }), null)
  assert.equal(view.errors.length, 0)
  assert.equal(view.refusals.length, 0)

  await view.unmount()
})

test('home says which range came up empty when nothing was found', async () => {
  const view = await mount(panel, { host: hostFor(makeState(), makeHome([])) })

  // 文案改了：范围可选之后，空墙要先说清按哪档扫的、下一步能换范围
  assert.ok(view.find({ text: /当前扫描范围（当前目录）里没有/ }))
  assert.equal(view.find({ text: /仓库（1）/ }), null)

  await view.unmount()
})

test('overview shows both domain progress bars while a run is live', async () => {
  const state = makeState({
    status: 'generating',
    run: makeRun(),
    summary: makeSummary({
      wiki: {
        status: 'generating',
        baselineCommit: 'abc123',
        pageCount: 2,
        changedFiles: [],
        run: makeRun(),
        nonStandard: false
      },
      cards: {
        status: 'generating',
        baselineCommit: 'abc123',
        pageCount: 3,
        changedFiles: [],
        run: makeRun({ domain: 'cards', stage: 'repository_cards', percent: null, total: null }),
        nonStandard: false
      }
    }),
    domains: { wiki: 'generating', cards: 'generating' }
  })
  const view = await openOverview(hostFor(state))

  assert.equal(view.findAll({ type: 'Progress' }).length, 2)
  assert.ok(view.find({ text: /3\/8/ }))
  assert.ok(view.find({ label: 'Wiki 文档生成进度' }))
  assert.ok(view.find({ label: '知识卡片生成进度' }))

  await view.unmount()
})

test('overview lists card composition and the snapshot-diff update feed', async () => {
  const state = makeState({
    recent: [
      { path: 'content/overview.md', kind: 'updated', at: 1_700_000_000_000 },
      { path: 'content/removed.md', kind: 'removed', at: 1_700_000_000_001 }
    ]
  })
  const view = await openOverview(hostFor(state))

  assert.ok(view.find({ text: /项目概览/ }), 'overview page body is rendered as markdown')
  const table = view.find({ type: 'Table' })
  assert.ok(table)
  assert.equal(view.rowsOf({ type: 'Table' }).length, 3)
  assert.ok(view.find({ text: /概述/ }))
  assert.ok(view.find({ text: /技术栈/ }))
  assert.ok(view.find({ text: /content\/removed\.md/ }))
  assert.ok(view.find({ text: /口径：本地快照差异/ }))

  await view.unmount()
})

test('shows empty state and dispatches generation for a missing wiki', async () => {
  const state = makeState({
    status: 'missing',
    pages: [],
    template: null,
    lastGeneratedAt: null,
    summary: makeSummary({
      wiki: {
        status: 'missing',
        baselineCommit: null,
        pageCount: 0,
        changedFiles: [],
        run: null,
        nonStandard: false
      }
    }),
    domains: { wiki: 'missing', cards: 'missing' }
  })
  const host = hostFor(state, makeHome([]), makeTree([]))
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: /还没有 Repo Wiki/ }))
  assert.equal(view.errors.length, 0)
  assert.equal(view.refusals.length, 0)

  await view.press({ text: '生成 Wiki' })

  const generateCall = requestsOf(host, 'wiki.generate')[0]
  assert.deepEqual(generateCall?.input, { kind: 'full' })
  assert.ok(view.find({ text: /正在生成 Repo Wiki/ }))

  await view.unmount()
})

test('the pages tab draws only the catalog tree and opens pages in the center editor', async () => {
  // c_arch 当作纯目录节点（没有自己的正文），用来验证点目录不开文件
  const nodes = TREE_NODES.map((node) => (node.id === 'c_arch' ? { ...node, relPath: null } : node))
  const host = hostFor(makeState(), makeHome([makeSummary()]), makeTree(nodes))
  const view = await openPages(host)

  assert.ok(view.find({ type: 'Tree' }), '页面视角渲染目录树')
  assert.ok(view.find({ text: /目录（4）/ }))
  assert.equal(flatten(treeItems(view)).length, 4)
  assert.ok(view.find({ text: /Redis 封装/ }))
  assert.ok(view.find({ text: /点击页面即在 Orca 中间编辑区打开正文/ }))
  assert.equal(view.find({ type: 'Markdown' }), null, '面板不再内联渲染正文')
  // 打开列表不抢编辑器：加载目录时不取正文、也不自动开文件
  assert.equal(requestsOf(host, 'wiki.openPage').length, 0, '加载目录不会自动打开文件')
  assert.ok(
    requestsOf(host, 'wiki.page').every(
      (call) => (call.input as { nodeId?: string }).nodeId === undefined
    ),
    '页面视角不再按 nodeId 拉正文（概览页的摘要除外）'
  )

  await view.selectItem({ type: 'Tree' }, 'c_common')
  const opened = requestsOf(host, 'wiki.openPage').at(-1)?.input as
    | { relPath?: string; repo?: string }
    | undefined
  assert.equal(opened?.relPath, 'content/架构设计/公共模块/公共模块.md', '点击页面按相对路径打开')
  assert.equal(opened?.path, '/tmp/sample', 'path 位带仓路径，worker 才不会开错仓')

  await view.selectItem({ type: 'Tree' }, 'c_arch')
  assert.equal(requestsOf(host, 'wiki.openPage').length, 1, '目录节点只选中展开，不开文件')

  await view.unmount()
})

test('the pages view filters the catalog tree and keeps the matched branch', async () => {
  const host = hostFor(makeState())
  const view = await openPages(host)

  await view.type({ type: 'Input' }, 'Redis', { replace: true })

  assert.deepEqual(
    flatten(treeItems(view)).map((item) => item.key),
    ['c_arch', 'c_common', 'c_redis'],
    '命中节点连祖先一起留下，未命中的概述被剪掉'
  )
  assert.ok(view.find({ text: /筛选出 1 个页面/ }))

  await view.press({ text: '清空过滤' })
  assert.equal(flatten(treeItems(view)).length, 4, '清空过滤后目录树恢复完整')

  await view.type({ type: 'Input' }, '不存在的页面', { replace: true })
  assert.ok(view.find({ text: /没有符合条件的页面/ }))
  assert.equal(flatten(treeItems(view)).length, 0)

  await view.unmount()
})

// Task 23：概览页的"作用分布"必须写明口径，且没数据时不摆空表。
test('the overview shows local effect counts with an honest caption', async () => {
  const bare = await mount(panel, { host: hostFor(makeState()) })
  await bare.select({ type: 'Tabs' }, 'overview')
  assert.ok(bare.find({ text: /暂无作用统计/ }), '没有计数时不摆空表')
  await bare.unmount()

  const host = hostFor(
    makeState({
      effects: {
        'page:content/概述.md': { views: 4, usedInPrompt: 2, lastAt: 1 },
        'card:card-overview': { views: 1, usedInPrompt: 0, lastAt: 1 }
      }
    })
  )
  const view = await mount(panel, { host })
  await view.select({ type: 'Tabs' }, 'overview')
  assert.ok(view.find({ text: /本地统计，非服务端口径/ }), '口径要写在界面上')
  assert.ok(view.find({ text: /4 次/ }), '作用分布给出可读次数')
  await view.unmount()
})

test('the pages view marks stale nodes in the tree', async () => {
  const staleTree = makeTree(TREE_NODES.map((node) => (node.id === 'c_arch' ? { ...node, stale: true } : node)))
  const view = await openPages(hostFor(makeState(), makeHome([makeSummary()]), staleTree))

  const arch = flatten(treeItems(view)).find((item) => item.key === 'c_arch')
  assert.match(String(arch?.description ?? ''), /待更新/, 'stale 节点在树里带标记')

  await view.unmount()
})

test('the pages view notes the tree cap instead of failing on a huge tree', async () => {
  const nodes: WikiTreeNode[] = Array.from({ length: 2000 }, (_unused, index) => ({
    id: `n${index}`,
    parentId: null,
    title: `页面 ${index}`,
    relPath: `content/页面 ${index}.md`,
    depth: 0,
    dependentFiles: [],
    stale: false,
    hasChildren: false
  }))
  const view = await openPages(hostFor(makeState(), makeHome([makeSummary()]), makeTree(nodes, { truncated: true })))

  assert.ok(view.find({ text: /仅展示前 2000 项/ }))
  assert.equal(view.errors.length, 0)
  assert.equal(view.refusals.length, 0)

  await view.unmount()
})

test('shows stale changes and regenerates stale pages', async () => {
  const state = makeState({
    status: 'stale',
    changedFiles: ['src/api.ts', 'src/ui.tsx'],
    domains: { wiki: 'stale', cards: 'ready' }
  })
  const host = hostFor(state)
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: /2 个文件在上次生成后变更/ }))
  assert.ok(view.find({ text: /src\/api\.ts/ }))

  await view.press({ text: '重新生成变更页面' })

  const generateCall = requestsOf(host, 'wiki.generate')[0]
  assert.deepEqual(generateCall?.input, { kind: 'stale' })

  await view.unmount()
})

test('the stale callout reveals the whole changed-file list only on demand', async () => {
  const files = Array.from({ length: 8 }, (_, index) => `src/module-${index + 1}/index.ts`)
  const host = hostFor(
    makeState({ status: 'stale', changedFiles: files, domains: { wiki: 'stale', cards: 'ready' } })
  )
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: /8 个文件在上次生成后变更/ }))
  assert.equal(view.find({ text: /src\/module-7\/index\.ts/ }), null, '默认只列前 6 条')
  assert.ok(view.find({ text: /展开全部 8 个变更文件/ }))

  await view.press({ text: '展开全部 8 个变更文件' })
  assert.ok(view.find({ text: /src\/module-7\/index\.ts/ }), '展开后第 7、8 条也列出来')

  await view.press({ text: '收起（仅看前 6 个）' })
  assert.equal(view.find({ text: /src\/module-7\/index\.ts/ }), null)

  await view.unmount()
})

test('the actions bar confirms a credit-consuming run before asking the worker', async () => {
  const state = makeState({
    status: 'stale',
    changedFiles: ['src/api.ts'],
    domains: { wiki: 'stale', cards: 'ready' }
  })
  const host = hostFor(state, makeHome([state.summary], CLI_OK))
  const view = await mount(panel, { host })
  const label = '更新 Wiki（1 个变更）'

  assert.ok(view.find({ text: label }), '有变更时操作区给出更新入口')
  await view.press({ text: label })
  assert.equal(requestsOf(host, 'wiki.run').length, 0, '首次点击只出确认，不下发请求')
  assert.ok(view.find({ text: /Credits/ }), '确认文案要交代 Credits 与耗时')

  await view.press({ text: '确认开始' })
  assert.deepEqual(requestsOf(host, 'wiki.run')[0]?.input, { op: 'update', domain: 'wiki', path: '/tmp/sample' })

  await view.unmount()
})

test('the actions bar disables CLI-only actions and says why', async () => {
  const state = makeState({ changedFiles: ['src/api.ts'] })
  const view = await mount(panel, { host: hostFor(state, makeHome([state.summary])) })

  assert.equal(view.find({ type: 'Button', text: '导出交换包' })?.disabled, true)
  assert.equal(view.find({ type: 'Button', text: '团队上传' })?.disabled, true)
  assert.ok(view.find({ text: /未检测到 qoder CLI/ }), '禁用必须给出原因')
  assert.equal(view.find({ type: 'Button', text: '刷新' })?.disabled, false)

  await view.unmount()
})

test('a live run collapses the actions bar to cancel', async () => {
  const state = makeState({ status: 'generating', run: makeRun(), domains: { wiki: 'generating', cards: 'ready' } })
  const host = hostFor(state, makeHome([state.summary], CLI_OK))
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: '取消生成' }))
  assert.equal(view.find({ text: '重新生成' }), null, '生成中不给任何写操作')

  await view.press({ text: '取消生成' })
  assert.deepEqual(requestsOf(host, 'wiki.cancel')[0]?.input, { path: '/tmp/sample', domain: 'wiki' })

  await view.unmount()
})

test('reacts to worker events pushed by the worker', async () => {
  const host = hostFor(makeState())
  const view = await openPages(host)

  await view.post(
    'wiki.state',
    makeState({ status: 'stale', changedFiles: ['src/app.ts'], domains: { wiki: 'stale', cards: 'ready' } })
  )
  assert.ok(view.find({ text: /1 个文件在上次生成后变更/ }))
  assert.ok(view.find({ text: /src\/app\.ts/ }))

  await view.unmount()
})

test('the cards tab draws one tree with cards as leaves and opens a card in the center editor', async () => {
  const host = hostFor(makeState())
  const view = await openCards(host)

  assert.equal(requestsOf(host, 'wiki.cards').length, 1)
  assert.deepEqual(requestsOf(host, 'wiki.cards')[0]?.input, { path: '/tmp/sample', lang: 'zh' })
  assert.ok(view.find({ text: /知识卡片（7）/ }))
  assert.equal(requestsOf(host, 'wiki.card').length, 0, '只出树，不拉卡片正文')
  assert.equal(view.find({ text: /公共模块概览/ }), null, '卡片标题不进树，正文更不在面板里渲染')
  assert.equal(view.findAll({ type: 'Tree' }).length, 1, '只剩一棵树')
  assert.equal(view.findAll({ type: 'List' }).length, 0, '末层平铺区已删')
  assert.deepEqual(
    flatten(treeItems(view)).map((item) => item.key),
    [
      'common', 'card:common:card-overview', 'card:common:card-arch', 'card:common:card-tech',
      'common/redis', 'card:common/redis:redis-overview',
      'system', 'card:system:sys-conventions',
      '~repo-level', 'card:~repo-level:repo/overview', 'card:~repo-level:repo/tech_stack'
    ],
    '模块在前、该模块的卡片紧随其后，仓库级卡片挂在虚拟节点下'
  )

  await view.activateItem({ type: 'Tree' }, 'card:common:card-arch')
  assert.deepEqual(requestsOf(host, 'wiki.openFile')[0]?.input, {
    file: '.qoder/repowiki/knowledge/zh/smartpark-common/架构设计.md',
    repo: '/tmp/sample'
  }, '点叶子按 repowiki 根拼路径交中间编辑区')

  await view.unmount()
})

test('the cards view prunes the tree to cards matching the query', async () => {
  const view = await openCards(hostFor(makeState()))

  await view.type({ type: 'Input' }, 'Redis', { replace: true })

  assert.deepEqual(
    flatten(treeItems(view)).map((item) => item.key),
    ['common', 'common/redis', 'card:common/redis:redis-overview'],
    '命中卡片连祖先模块保留，未命中的卡片剪掉'
  )
  assert.ok(view.find({ text: /筛选出 1\/7 张卡片/ }))
  assert.equal(view.find({ text: /取消模块筛选/ }), null, '点击模块不再兼职筛选')

  await view.type({ type: 'Input' }, '配置约定', { replace: true })
  assert.deepEqual(
    flatten(treeItems(view)).map((item) => item.key),
    ['system', 'card:system:sys-conventions'],
    '只命中卡片标题时按卡片剪枝，不靠模块名命中'
  )
  assert.ok(view.find({ text: /筛选出 1\/7 张卡片/ }), '命中数按卡片计，模块链不计数')

  await view.unmount()
})

test('the cards tree starts fully expanded and keeps manual collapse across filtering', async () => {
  const view = await openCards(hostFor(makeState()))
  const tree = { type: 'Tree' }

  assert.deepEqual(
    [...view.expandedOf(tree)].sort(),
    ['~repo-level', 'common', 'common/redis', 'system'].sort(),
    '默认展开全部带卡片的模块分支'
  )
  assert.equal(view.find(tree)?.props.maxHeight, 'lg', '卡片进树后放宽高度')

  await view.collapse(tree, 'common')
  assert.deepEqual(
    [...view.expandedOf(tree)].sort(),
    ['~repo-level', 'common/redis', 'system'].sort(),
    '折叠只影响该分支'
  )

  await view.type({ type: 'Input' }, 'Redis', { replace: true })
  assert.ok(view.expandedOf(tree).includes('common'), '过滤时命中分支无视折叠强制展开')

  await view.unmount()
})

test('the cards tree degrades on edge inputs instead of breaking', async () => {
  const host = hostFor(makeState())
  const view = await openCards(host)
  const tree = { type: 'Tree' }

  const dead = flatten(treeItems(view)).find((item) => item.key === 'card:system:sys-conventions')
  assert.equal(dead?.disabled, true, '正文缺失的卡片置灰')
  // 宿主拒绝激活置灰项，面板侧 pick 也拦了一道：这里只钉"不会发起打开"
  await view.activateItem(tree, 'card:system:sys-conventions').catch(() => undefined)
  assert.equal(requestsOf(host, 'wiki.openFile').length, 0, '置灰叶子不发起打开')

  await view.type({ type: 'Input' }, 'zzz-no-match', { replace: true })
  assert.ok(view.find({ text: /没有匹配的卡片/ }))
  assert.ok(view.find({ text: /筛选出 0\/7 张卡片/ }))
  assert.equal(view.errors.length, 0)

  await view.unmount()
})

test('the cards tree skips the repo-level node when there are no repo cards', async () => {
  const host = hostFor(makeState(), makeHome([makeSummary()]), makeTree(), pageFixture(), {
    ...CARDS,
    repoCards: []
  })
  const view = await openCards(host)

  assert.equal(flatten(treeItems(view)).some((item) => item.key === '~repo-level'), false)
  assert.ok(view.find({ text: /知识卡片（5）/ }))

  await view.unmount()
})

test('the cards tree keeps leaves apart when two modules reuse the same card id', async () => {
  const host = hostFor(makeState(), makeHome([makeSummary()]), makeTree(), pageFixture(), {
    ...CARDS,
    modules: [
      { path: 'card:one', dirName: 'one', title: '模块一', scope: [], parentPath: null, ordinal: 0 },
      { path: 'two', dirName: 'two', title: '模块二', scope: [], parentPath: null, ordinal: 1 }
    ],
    cards: [
      { id: 'overview', modulePath: 'card:one', cardType: 'overview', title: '一的概述', relPath: 'knowledge/zh/one/概述.md', summary: '' },
      { id: 'overview', modulePath: 'two', cardType: 'overview', title: '二的概述', relPath: 'knowledge/zh/two/概述.md', summary: '' }
    ],
    repoCards: [],
    relations: []
  })
  const view = await openCards(host)

  assert.deepEqual(
    flatten(treeItems(view)).map((item) => item.key),
    ['card:one', 'card:card:one:overview', 'two', 'card:two:overview'],
    '同 id 卡片靠模块段分开，模块 path 带 card: 前缀也不与叶子撞 key'
  )

  await view.activateItem({ type: 'Tree' }, 'card:two:overview')
  assert.deepEqual(requestsOf(host, 'wiki.openFile')[0]?.input, {
    file: '.qoder/repowiki/knowledge/zh/two/概述.md',
    repo: '/tmp/sample'
  }, '点第二个叶子打开的是它自己的正文，不是同 id 的第一张')

  await view.unmount()
})

test('the cards tree keeps cards of modules whose parent chain cycles', async () => {
  const host = hostFor(makeState(), makeHome([makeSummary()]), makeTree(), pageFixture(), {
    ...CARDS,
    modules: [
      { path: 'a', dirName: 'a', title: '环A', scope: [], parentPath: 'b', ordinal: 0 },
      { path: 'b', dirName: 'b', title: '环B', scope: [], parentPath: 'a', ordinal: 1 }
    ],
    cards: [
      { id: 'a1', modulePath: 'a', cardType: 'overview', title: 'A 概览', relPath: 'knowledge/zh/a/概述.md', summary: '' },
      { id: 'b1', modulePath: 'b', cardType: 'overview', title: 'B 概览', relPath: 'knowledge/zh/b/概述.md', summary: '' }
    ],
    repoCards: [],
    relations: []
  })
  const view = await openCards(host)

  assert.deepEqual(
    flatten(treeItems(view)).map((item) => item.key),
    ['a', 'card:a:a1', 'b', 'card:b:b1'],
    '成环模块从根走不到，卡片按原始 path 补到顶层而不是消失'
  )
  assert.ok(view.find({ text: /知识卡片（2）/ }))

  await view.unmount()
})

test('collapsing while filtering does not leak the filtered tree into the plain one', async () => {
  const view = await openCards(hostFor(makeState()))
  const tree = { type: 'Tree' }

  await view.type({ type: 'Input' }, 'Redis', { replace: true })
  await view.collapse(tree, 'common/redis')
  await view.type({ type: 'Input' }, '', { replace: true })

  assert.deepEqual(
    [...view.expandedOf(tree)].sort(),
    ['~repo-level', 'common', 'common/redis', 'system'].sort(),
    '过滤期的折叠不写回面板，清空过滤词后仍是全展开'
  )

  await view.unmount()
})

test('the cards view says the index has no cards instead of rendering an empty tree', async () => {
  const host = hostFor(makeState(), makeHome([makeSummary()]), makeTree(), pageFixture(), {
    ...CARDS,
    modules: [],
    cards: [],
    repoCards: [],
    relations: []
  })
  const view = await openCards(host)

  assert.equal(view.find({ type: 'Tree' }), null)
  assert.ok(view.find({ text: /知识卡索引里还没有卡片/ }))
  assert.equal(view.errors.length, 0)

  await view.unmount()
})

test('switching the focused repo reloads the tree and cards instead of keeping the old repo', async () => {
  const host = hostFor(makeState())
  const view = await openCards(host)
  const cardsBefore = requestsOf(host, 'wiki.cards').length
  const treeBefore = requestsOf(host, 'wiki.tree').length

  await view.collapse({ type: 'Tree' }, 'common')
  await view.post(
    'wiki.state',
    makeState({ workspace: { id: 'ws-2', name: 'other-one', branch: 'main', path: '/tmp/other-one' } })
  )

  assert.ok((view.find({ type: 'Tree' })?.props.expanded as string[]).includes('common'), '换仓后展开态归零，不把旧仓的折叠带过来')
  assert.ok(requestsOf(host, 'wiki.cards').length > cardsBefore, '换仓后重拉知识卡片')
  assert.ok(requestsOf(host, 'wiki.tree').length > treeBefore, '换仓后重拉目录')

  await view.activateItem({ type: 'Tree' }, 'card:common:card-arch')
  const opened = requestsOf(host, 'wiki.openFile').at(-1)?.input as { repo?: string } | undefined
  assert.equal(opened?.repo, '/tmp/other-one', '打开的是新仓，不会把旧仓的相对路径带过去')

  await view.unmount()
})

test('the cards view notes unreadable module dirs instead of failing', async () => {
  const view = await openCards(hostFor(makeState()))

  assert.ok(view.find({ text: /1 个模块目录读不到/ }))
  assert.ok(view.find({ text: /knowledge\/zh\/gone-module\/_module\.yaml/ }))

  await view.unmount()
})

test('the cards view shows a not-generated state instead of an error', async () => {
  const state = makeState({
    summary: makeSummary({ cards: { status: 'missing', baselineCommit: null, pageCount: 0, changedFiles: [], run: null, nonStandard: false }, cardTypes: {}, cardCount: 0, cardModuleCount: 0 }),
    domains: { wiki: 'ready', cards: 'missing' }
  })
  const host = hostFor(state, makeHome([state.summary ?? makeSummary()]), makeTree(), pageFixture(), {
    ...CARDS,
    status: 'missing',
    modules: [],
    cards: [],
    repoCards: [],
    relations: [],
    scanErrors: [],
    commit: null
  })
  const view = await openCards(host)

  assert.ok(view.find({ text: /知识卡未生成/ }))
  assert.equal(view.find({ type: 'Tree' }), null)
  assert.equal(view.find({ type: 'Input' })?.props.disabled, true, '未生成时搜索框禁用')
  assert.equal(view.errors.length, 0)

  await view.press({ text: '生成 Repo Wiki（含知识卡片）' })
  assert.deepEqual(requestsOf(host, 'wiki.generate')[0]?.input, { kind: 'full' })

  await view.unmount()
})

const HOME_WALL: HomeView = makeHome([
  makeSummary(),
  makeSummary({
    path: '/tmp/other-one',
    name: 'other-one',
    wiki: { status: 'missing', baselineCommit: null, pageCount: 0, changedFiles: [], run: null, nonStandard: false },
    cards: { status: 'missing', baselineCommit: null, pageCount: 0, changedFiles: [], run: null, nonStandard: false },
    cardTypes: {},
    cardCount: 0,
    cardModuleCount: 0
  }),
  makeSummary({
    path: '/tmp/broken',
    name: 'broken',
    scanError: 'zh/meta/repowiki-metadata.json 无法解析或不是 Qoder 形状',
    scanAt: 0
  })
])

test('the home wall labels each repo, marks pending scans and offers retry', async () => {
  const host = hostFor(makeState(), HOME_WALL)
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: /仓库（3）/ }))
  assert.ok(view.find({ text: /已是最新/ }))
  assert.ok(view.find({ text: /未生成/ }))
  assert.ok(view.find({ text: /待扫描/ }), '未详扫的仓标待扫描，而不是谎报未生成')
  assert.ok(view.find({ text: /读取失败/ }), 'scanError 优先于状态标签')
  assert.ok(view.find({ text: '重试 broken' }))
  assert.equal(view.errors.length, 0)

  await view.press({ text: '重试 broken' })
  const retry = requestsOf(host, 'wiki.rescan')[0]
  assert.deepEqual(retry?.input, { path: '/tmp/broken' })

  await view.unmount()
})

test('the home wall pins a repo and shows the worse domain as the main badge', async () => {
  const mixed = makeSummary({
    cards: { status: 'missing', baselineCommit: null, pageCount: 0, changedFiles: [], run: null, nonStandard: false }
  })
  const host = hostFor(makeState(), makeHome([mixed]))
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: /未生成/ }), '两域不一致时主标签取更差的那个')
  assert.ok(view.find({ text: /文档 已是最新 · 知识卡 未生成/ }))

  await view.press({ label: '固定 sample' })
  const pin = requestsOf(host, 'wiki.pin')[0]
  assert.deepEqual(pin?.input, { path: '/tmp/sample', pinned: true })

  await view.unmount()
})

test('the home wall filters by keyword and by status', async () => {
  const view = await mount(panel, { host: hostFor(makeState(), HOME_WALL) })
  assert.equal(view.findAll({ type: 'Card' }).length, 3)

  await view.type({ type: 'Input' }, 'broken', { replace: true })
  assert.ok(view.find({ text: /读取失败/ }))
  assert.equal(view.find({ type: 'Card', label: 'other-one' }), null, '关键词过滤后不再列出未命中的仓')
  assert.ok(view.find({ text: /筛选出 1\/3 个仓库/ }))

  await view.type({ type: 'Input' }, '', { replace: true })
  await view.select({ type: 'Select', label: '状态筛选' }, 'ready')
  assert.equal(view.findAll({ type: 'Card' }).length, 1)
  assert.equal(view.find({ type: 'Card', label: 'broken' }), null, '状态筛选只看主标签')
  assert.ok(view.find({ text: /筛选出 1\/3 个仓库/ }))

  await view.press({ text: '清除筛选' })
  assert.equal(view.findAll({ type: 'Card' }).length, 3)
  assert.equal(view.find({ text: /筛选出/ }), null)

  await view.unmount()
})

test('the home wall switches repo scope and the list layout', async () => {
  const view = await mount(panel, { host: hostFor(makeState(), HOME_WALL) })

  await view.press({ text: '查看 other-one' })
  assert.equal(view.valueOf({ type: 'Select', label: '仓库' }), '/tmp/other-one')

  await view.select({ type: 'RadioGroup', label: '展示方式' }, 'list')
  assert.equal(view.find({ type: 'Grid' }), null, '列表态不再画卡片')
  const table = view.find({ type: 'Table' })
  assert.ok(table)
  assert.deepEqual((table?.props.rows as Array<{ key: string }>).map((row) => row.key), [
    '/tmp/sample',
    '/tmp/other-one',
    '/tmp/broken'
  ])
  assert.ok((table?.props.rows as Array<{ cells: Record<string, string> }>).every((row) => row.cells.status))
  assert.ok((table?.props.rows as Array<{ cells: Record<string, string> }>)[2].cells.status.includes('待扫描'))

  await view.select({ type: 'RadioGroup', label: '展示方式' }, 'card')
  assert.equal(view.findAll({ type: 'Card' }).length, 3)

  await view.unmount()
})

test('the home toolbar picks a scan scope and asks the worker to apply a typed directory', async () => {
  const host = hostFor(makeState(), HOME_WALL)
  const view = await mount(panel, { host })

  assert.ok(view.find({ type: 'Select', label: '扫描范围' }), '首页要有扫描范围控件')
  assert.ok(view.find({ text: /扫描范围：当前目录/ }), '要说清现在按哪档扫')
  assert.ok(view.find({ text: /\/tmp\/proj/ }), '当前目录档要显示生效的目录')
  assert.equal(view.find({ type: 'Input', label: '扫描目录' }), null, '非指定目录档不出现输入框')

  await view.select({ type: 'Select', label: '扫描范围' }, 'all')
  assert.deepEqual(requestsOf(host, 'wiki.homeScope').at(-1)?.input, { mode: 'all' })
  assert.ok(view.find({ text: /扫描范围：Orca 全部工作区/ }))

  await view.select({ type: 'Select', label: '扫描范围' }, 'dir')
  assert.equal(requestsOf(host, 'wiki.homeScope').length, 1, '选「指定目录」只是露出输入框，不带空路径下发')
  assert.ok(view.find({ type: 'Input', label: '扫描目录' }), '指定目录档出现路径输入框')

  await view.type({ type: 'Input', label: '扫描目录' }, '/tmp/other')
  await view.press({ text: '应用' })
  assert.deepEqual(requestsOf(host, 'wiki.homeScope').at(-1)?.input, { mode: 'dir', root: '/tmp/other' })
  assert.ok(view.find({ text: /扫描范围：指定目录/ }))
  assert.equal(view.errors.length, 0)

  await view.unmount()
})

test('the empty wall keeps the scope picker reachable and explains a degraded range', async () => {
  const empty = makeHome([], HOME_WALL.cli, {
    mode: 'dir',
    root: '/tmp/gone',
    note: '扫描目录不存在，已退回当前目录：/tmp/gone'
  })
  const host = hostFor(makeState(), empty)
  const view = await mount(panel, { host })

  assert.ok(view.find({ type: 'Select', label: '扫描范围' }), '墙空了也要能换范围')
  assert.ok(view.find({ text: /扫描目录不存在/ }), '降级原因要显示出来')
  assert.ok(view.find({ text: /还没有 Repo Wiki 产物/ }))

  await view.select({ type: 'Select', label: '扫描范围' }, 'all')
  assert.deepEqual(requestsOf(host, 'wiki.homeScope').at(-1)?.input, { mode: 'all' })
  assert.equal(view.errors.length, 0)

  await view.unmount()
})
