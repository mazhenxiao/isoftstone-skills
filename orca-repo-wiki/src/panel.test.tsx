import { assert, mockHost, mount, test } from 'orca/testing'
import type {
  CliInfo,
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

function makeHome(repos: RepoSummary[]): HomeView {
  return { repos, scanning: false, cli }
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

function hostFor(
  state: WikiState,
  home: HomeView = makeHome([state.summary ?? makeSummary()]),
  tree: WikiTreeResult = makeTree(),
  page: WikiPageContent = pageFixture()
) {
  return mockHost({
    requests: {
      'wiki.state': state,
      'wiki.home': home,
      'wiki.tree': tree,
      'wiki.page': page,
      'wiki.openFile': { opened: true },
      'wiki.regeneratePage': { dispatched: true, reason: null },
      'wiki.generate': {
        terminalId: 'term-1',
        state: makeState({
          status: 'generating',
          generating: { terminalId: 'term-1', startedAt: 1000, kind: 'full' },
          domains: { wiki: 'generating', cards: 'ready' }
        })
      },
      'wiki.openPage': { opened: true }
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

/** 测试面没有 TreeItem 查询：目录结构从 Tree 的 props.items 读 */
interface DrawnItem {
  key: string
  description?: string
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

test('home tells the person to open a project when nothing was found', async () => {
  const view = await mount(panel, { host: hostFor(makeState(), makeHome([])) })

  assert.ok(view.find({ text: /打开本地项目后/ }))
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

test('the pages tab draws the catalog tree and loads the selected page body', async () => {
  const host = hostFor(makeState())
  const view = await openPages(host)

  assert.ok(view.find({ type: 'Tree' }), '页面视角渲染目录树')
  assert.ok(view.find({ text: /目录（4）/ }))
  assert.equal(flatten(treeItems(view)).length, 4)
  assert.ok(view.find({ text: /Redis 封装/ }))
  assert.ok(view.find({ text: /项目概览/ }), '默认选中首个页面并渲染正文')
  assert.ok(view.find({ text: /这是摘要正文/ }))
  // 选中节点后按 nodeId 取正文，而不是把整页列表内联预览
  assert.ok(
    requestsOf(host, 'wiki.page').some(
      (call) => (call.input as { nodeId?: string })?.nodeId === 'c_overview'
    )
  )

  await view.selectItem({ type: 'Tree' }, 'c_common')
  const pageCalls = requestsOf(host, 'wiki.page')
  const picked = pageCalls.find(
    (call) => (call.input as { nodeId?: string })?.nodeId === 'c_common'
  )
  assert.ok(picked, '切换节点按 nodeId 取正文')
  assert.equal((picked?.input as { repo?: string })?.repo, '/tmp/sample')

  await view.unmount()
})

test('the pages toolbar opens the source, quotes the page and dispatches it', async () => {
  const host = hostFor(makeState())
  const view = await openPages(host)

  await view.press({ text: '源码' })
  assert.ok(view.find({ type: 'CodeView' }), '源码态用 CodeView 展示 markdown')
  await view.press({ text: '渲染' })
  assert.equal(view.find({ type: 'CodeView' }), null)

  await view.press({ text: '在编辑器打开' })
  assert.ok(
    requestsOf(host, 'wiki.openPage').some(
      (call) => (call.input as { relPath?: string })?.relPath === 'content/概述.md'
    )
  )

  await view.press({ text: '复制引用' })
  const quote = view.find({ type: 'CodeView' })
  assert.ok(quote, '复制引用给出可手抄的引用文本块')
  assert.match(String(quote?.props.code ?? ''), /引用文件：README\.md/)

  await view.press({ text: '作为上下文派发' })
  const dispatch = requestsOf(host, 'wiki.regeneratePage')[0]
  assert.deepEqual(dispatch?.input, { path: '/tmp/sample', lang: 'zh', nodeId: 'c_overview' })

  await view.press({ label: 'README.md' })
  const openFile = requestsOf(host, 'wiki.openFile')[0]
  assert.deepEqual(openFile?.input, { file: 'README.md', repo: '/tmp/sample' })

  await view.unmount()
})

test('the pages view marks stale nodes, manual edits and mermaid blocks', async () => {
  const staleTree = makeTree(TREE_NODES.map((node) => (node.id === 'c_arch' ? { ...node, stale: true } : node)))
  const page = pageFixture({
    edited: true,
    stale: true,
    content: '# 项目概览\n\n```mermaid\ngraph TD\n  A-->B\n```\n'
  })
  const view = await openPages(hostFor(makeState(), makeHome([makeSummary()]), staleTree, page))

  assert.ok(view.find({ text: /已手动编辑/ }))
  assert.ok(view.find({ text: /引用文件有变更/ }))
  assert.ok(view.find({ text: /图表需在编辑器预览/ }))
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

test('a directory node shows a hint instead of an empty body', async () => {
  const tree = makeTree([{ ...TREE_NODES[1], relPath: null }])
  const view = await openPages(
    hostFor(makeState(), makeHome([makeSummary()]), tree, pageFixture({ content: '', emptyDir: true, path: '' }))
  )

  assert.ok(view.find({ text: /该节点是目录/ }))
  assert.equal(view.find({ text: /这是摘要正文/ }), null)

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

test('the cards tab falls back to an empty state without cards', async () => {
  const state = makeState({
    summary: makeSummary({ cardTypes: {}, cardCount: 0, cardModuleCount: 0 }),
    domains: { wiki: 'ready', cards: 'missing' }
  })
  const view = await mount(panel, { host: hostFor(state) })
  await view.select({ type: 'Tabs' }, 'cards')

  assert.ok(view.find({ text: /还没有知识卡片/ }))

  await view.unmount()
})
