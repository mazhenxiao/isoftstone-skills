import assert from 'node:assert/strict'
import { test } from 'node:test'
import { availableActions } from './actions'
import type { CliInfo } from './cli'
import type { DomainSummary, RepoSummary, WikiState } from './protocol'

const CLI: CliInfo = { available: true, command: 'qoder', version: '1.0.0', checkedAt: 1 }
const NO_CLI: CliInfo = { available: false, command: 'qoder', version: null, checkedAt: 1 }

function domain(status: DomainSummary['status'], overrides: Partial<DomainSummary> = {}): DomainSummary {
  return {
    status,
    baselineCommit: 'abc123',
    pageCount: 4,
    changedFiles: [],
    run: null,
    nonStandard: false,
    ...overrides
  }
}

function stateFor(
  wiki: DomainSummary,
  cards: DomainSummary,
  overrides: Partial<WikiState> = {}
): WikiState {
  const summary = {
    path: '/tmp/repo',
    name: 'repo',
    branch: 'main',
    gitAvailable: true,
    languages: ['zh'],
    wiki,
    cards,
    cardModuleCount: 2,
    cardCount: 5,
    cardTypes: {},
    updatedAt: 10,
    scanAt: 11,
    scanError: null,
    pinned: false
  } as RepoSummary
  return {
    workspace: { id: 'ws-1', name: 'repo', branch: 'main', path: '/tmp/repo' },
    status: wiki.status === 'ready' ? 'ready' : wiki.status === 'missing' ? 'missing' : 'stale',
    language: 'zh',
    languages: ['zh'],
    template: 'architecture',
    pages: [],
    changedFiles: wiki.changedFiles ?? [],
    head: 'def456',
    generating: null,
    lastGeneratedAt: 9,
    summary,
    run: wiki.run ?? null,
    domains: { wiki: wiki.status, cards: cards.status }
  }
}

const keys = (items: Array<{ key: string }>): string[] => items.map((item) => item.key)
const labelOf = (items: Array<{ key: string; label: string }>, key: string): string | undefined =>
  items.find((item) => item.key === key)?.label

test('the action matrix offers only the writes the current state can take', () => {
  assert.deepEqual(
    keys(availableActions(stateFor(domain('missing'), domain('missing')), CLI)),
    ['generate', 'refresh'],
    '两域都没生成时只给一次生成 + 刷新'
  )
  assert.equal(labelOf(availableActions(stateFor(domain('missing'), domain('missing')), CLI), 'generate'), '生成 Repo Wiki（含知识卡片）')

  assert.deepEqual(
    keys(availableActions(stateFor(domain('ready', { changedFiles: ['a.md'] }), domain('ready')), CLI)),
    ['update', 'regenerate', 'export', 'import', 'pull', 'upload', 'openDir', 'refresh'],
    '有变更时才给更新'
  )
})

test('a live run collapses the matrix to cancel only', () => {
  const running = domain('generating', {
    run: {
      state: 'running',
      operation: 'generate',
      domain: 'wiki',
      stage: 'content',
      done: 3,
      total: 9,
      percent: 33,
      errorCode: null,
      retriable: false,
      startedAt: 1,
      message: null
    }
  })
  assert.deepEqual(keys(availableActions(stateFor(running, domain('ready')), CLI)), ['cancel'])
})

test('a failed run maps to retry or regenerate by its error code', () => {
  const retriable = domain('failed', {
    run: {
      state: 'failed',
      operation: 'generate',
      domain: 'wiki',
      stage: 'content',
      done: 1,
      total: 9,
      percent: 11,
      errorCode: 'rateLimited',
      retriable: true,
      startedAt: 1,
      message: null
    }
  })
  const items = availableActions(stateFor(retriable, domain('missing')), CLI)
  assert.deepEqual(keys(items), ['generate', 'refresh'])
  assert.equal(labelOf(items, 'generate'), '重试生成')

  const fatal = domain('failed', {
    run: { ...retriable.run!, errorCode: 'wikiPlanInvalid', retriable: false }
  })
  assert.equal(labelOf(availableActions(stateFor(fatal, domain('missing')), CLI), 'generate'), '重新生成')
})

test('a repo with docs but no cards gets a cards-only action', () => {
  const items = availableActions(stateFor(domain('ready'), domain('missing')), CLI)
  assert.ok(keys(items).includes('generateCards'), '生成会同时产出两域，但已生成的域不该再来一次')
  assert.equal(labelOf(items, 'generateCards'), '补生成知识卡片')
  assert.equal(keys(items).includes('generate'), false)
})

test('exchange and team actions are disabled with a reason when the CLI is missing', () => {
  const items = availableActions(stateFor(domain('ready', { changedFiles: ['a.md'] }), domain('ready')), NO_CLI)
  for (const key of ['export', 'import', 'pull', 'upload']) {
    const item = items.find((entry) => entry.key === key)
    assert.ok(item, `缺少 ${key} 动作`)
    assert.equal(item?.enabled, false)
    assert.ok(item?.hint && item.hint.length > 0, `${key} 必须给禁用原因`)
  }
  for (const key of ['update', 'regenerate']) {
    const item = items.find((entry) => entry.key === key)
    assert.ok(item, `缺少 ${key} 动作`)
    assert.equal(item?.enabled, true, `CLI 缺失时 ${key} 仍可走 Agent 兜底`)
  }
})

test('a missing repo is still generatable by the Agent when the CLI is absent', () => {
  const items = availableActions(stateFor(domain('missing'), domain('missing')), NO_CLI)
  assert.deepEqual(keys(items), ['generate', 'refresh'], '没有产物时不给交换与团队入口')
  assert.equal(items.find((entry) => entry.key === 'generate')?.enabled, true, 'CLI 缺失时仍可走 Agent 兜底生成')
})

test('credit-consuming actions carry their own confirmation copy', () => {
  const items = availableActions(stateFor(domain('ready', { changedFiles: ['a.md'] }), domain('ready')), CLI)
  for (const key of ['update', 'regenerate']) {
    const confirm = items.find((entry) => entry.key === key)?.confirm ?? ''
    assert.match(confirm, /Credits/)
    assert.match(confirm, /数十分钟/)
  }
  assert.equal(items.find((entry) => entry.key === 'export')?.confirm, null, '导出不消耗 Credits')
})
