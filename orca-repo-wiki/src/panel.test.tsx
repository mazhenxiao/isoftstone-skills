import { assert, mockHost, mount, test } from 'orca/testing'
import type { CliInfo, HomeView, RepoSummary, RunView, WikiState } from './protocol'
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

function pageFixture() {
  return {
    path: 'content/overview.md',
    title: '概述',
    content: '# 项目概览\n\n这是摘要正文。',
    edited: false,
    truncated: false,
    dependentFiles: ['README.md'],
    stale: false,
    nonStandard: false
  }
}

function hostFor(state: WikiState, home: HomeView = makeHome([state.summary ?? makeSummary()])) {
  return mockHost({
    requests: {
      'wiki.state': state,
      'wiki.home': home,
      'wiki.page': pageFixture(),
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
  const host = hostFor(state, makeHome([]))
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: /还没有 Repo Wiki/ }))
  assert.equal(view.errors.length, 0)
  assert.equal(view.refusals.length, 0)

  await view.press({ text: '生成 Wiki' })

  const requests = host.callsOf('plugin.request') as { name: string; input?: unknown }[]
  const generateCall = requests.find((call) => call.name === 'wiki.generate')
  assert.ok(generateCall)
  assert.deepEqual(generateCall?.input, { kind: 'full' })
  assert.ok(view.find({ text: /正在生成 Repo Wiki/ }))

  await view.unmount()
})

test('the pages tab lists pages and opens the clicked page without inline preview', async () => {
  const host = hostFor(makeState())
  const view = await mount(panel, { host })
  await view.select({ type: 'Tabs' }, 'pages')

  assert.ok(view.find({ text: /Pages \(2\)/ }))
  assert.ok(view.find({ text: /content\/overview\.md/ }))
  assert.equal(view.find({ text: /摘要正文/ }), null)

  await view.press({ label: 'Architecture' })

  const requests = host.callsOf('plugin.request') as { name: string; input?: unknown }[]
  assert.equal(requests.filter((call) => call.name === 'wiki.page').length, 1)
  const openCalls = requests.filter((call) => call.name === 'wiki.openPage')
  assert.ok(openCalls.some((call) => (call.input as { path?: string })?.path === 'content/architecture.md'))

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

  const requests = host.callsOf('plugin.request') as { name: string; input?: unknown }[]
  const generateCall = requests.find((call) => call.name === 'wiki.generate')
  assert.deepEqual(generateCall?.input, { kind: 'stale' })

  await view.unmount()
})

test('marks manually edited pages and reacts to worker events', async () => {
  const state = makeState({
    pages: [
      { path: 'content/overview.md', title: '概述', edited: true, bytes: 42, modifiedAt: 1 },
      {
        path: 'content/architecture.md',
        title: 'Architecture',
        edited: false,
        bytes: 64,
        modifiedAt: 2
      }
    ]
  })
  const host = mockHost({
    requests: {
      'wiki.state': state,
      'wiki.home': makeHome([makeSummary()]),
      'wiki.page': pageFixture()
    }
  })
  const view = await mount(panel, { host })
  await view.select({ type: 'Tabs' }, 'pages')

  assert.ok(view.find({ text: /content\/overview\.md · 已手动编辑/ }))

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
