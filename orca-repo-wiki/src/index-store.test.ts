import { assert, test } from 'orca/testing'
import { statSync } from 'node:fs'
import { fileStamp, IndexStore, isFresh, keyOf } from './index-store'
import type { WikiNode } from './paths'
import type { RepoSummary } from './scan'
import type { RunView } from './status'

const fixture = new URL('../test/fixtures/official-repo/.qoder/repowiki/knowledge/zh/_index.yaml', import.meta.url).pathname

function memoryKv() {
  const map = new Map<string, unknown>()
  return {
    map,
    get<T>(key: string): T | undefined {
      return map.get(key) as T | undefined
    },
    set(key: string, value: unknown): void {
      map.set(key, value)
    }
  }
}

function repo(path: string, name: string): RepoSummary {
  const domain = { status: 'ready' as const, baselineCommit: 'c1', pageCount: 3, changedFiles: [], run: null, nonStandard: false }
  return {
    path,
    name,
    branch: 'main',
    gitAvailable: true,
    languages: ['zh'],
    wiki: domain,
    cards: domain,
    cardModuleCount: 2,
    cardCount: 5,
    updatedAt: 1767225600000,
    scanAt: 1767225601000,
    scanError: null,
    pinned: false
  }
}

const runView: RunView = {
  state: 'running',
  operation: 'generate',
  domain: 'wiki',
  stage: 'content',
  done: 4,
  total: 9,
  percent: 44,
  errorCode: null,
  retriable: false,
  startedAt: 1767225600000,
  message: null
}

function node(index: number): WikiNode {
  return {
    id: `c${index}`,
    parentId: null,
    ordinal: index,
    sectionName: `页面 ${index}`,
    title: `页面 ${index} ${'详'.repeat(120)}`,
    relPath: `content/模块 ${index}/页面 ${index}.md`,
    dependentFiles: [`src/module${index}/main.ts`, `src/module${index}/util.ts`],
    relatedCommits: [`0123456789abcdef0123456789abcdef01234567`],
    depth: 1,
    hasChildren: false
  }
}

test('builds a stable cache key for the repo identity', () => {
  assert.equal(keyOf('/repo/a', null, 'zh'), '/repo/a##zh')
  assert.equal(keyOf('/repo/a', 'main', 'zh'), '/repo/a#main#zh')
  assert.notEqual(keyOf('/repo/a', null, 'zh'), keyOf('/repo/a', 'main', 'zh'))
  assert.equal(keyOf('/repo/a', null, 'zh'), keyOf('/repo/a/', null, 'zh'))
  assert.equal(keyOf('C:\\repo\\a', 'main', 'en'), 'C:/repo/a#main#en')
  assert.equal(keyOf('/repo/a', null, 'zh-CN'), keyOf('/repo/a', null, 'zh-CN'))
})

test('compares stamps on mtime and size', () => {
  const stamp = { mtime: 1000, size: 10 }
  assert.equal(isFresh(stamp, stamp), true)
  assert.equal(isFresh({ mtime: 1001, size: 10 }, stamp), false)
  assert.equal(isFresh({ mtime: 1000, size: 11 }, stamp), false)
  assert.equal(isFresh(null, stamp), false)
  assert.equal(isFresh(stamp, null), false)
  assert.equal(isFresh(null, null), false)
})

test('reads a real file stamp and returns null when absent', () => {
  const stamp = fileStamp(fixture)
  assert.ok(stamp)
  const info = statSync(fixture)
  assert.equal(stamp.size, info.size)
  assert.equal(stamp.mtime, Math.round(info.mtimeMs))
  assert.equal(fileStamp(`${fixture}.nope`), null)
})

test('an empty store reads back empty values instead of throwing', () => {
  const store = new IndexStore(memoryKv())
  assert.deepEqual(store.repos(), {})
  assert.equal(store.tree('/repo/a##zh'), null)
  assert.equal(store.cards('/repo/a##zh'), null)
  assert.deepEqual(store.hashes('/repo/a##zh'), {})
  assert.equal(store.run('/repo/a##zh', 'wiki'), null)
  assert.deepEqual(store.pinned(), [])
})

test('stores repos and overwrites one entry only', () => {
  const kv = memoryKv()
  const store = new IndexStore(kv)
  store.putRepo(repo('/repo/a', 'a'))
  store.putRepo(repo('/repo/b', 'b'))
  store.putRepo(repo('/repo/a', 'a renamed'))
  assert.deepEqual(Object.keys(store.repos()).sort(), ['/repo/a', '/repo/b'])
  assert.equal(store.repos()['/repo/a'].name, 'a renamed')
  assert.equal([...kv.map.keys()].filter((key) => key === 'repos').length, 1)
  assert.equal(kv.map.size, 1)
})

test('keeps the pinned list verbatim', () => {
  const store = new IndexStore(memoryKv())
  store.setPinned(['/repo/b', '/repo/a'])
  assert.deepEqual(store.pinned(), ['/repo/b', '/repo/a'])
  store.setPinned([])
  assert.deepEqual(store.pinned(), [])
})

test('round-trips runs per domain and clears them with null', () => {
  const kv = memoryKv()
  const store = new IndexStore(kv)
  const key = keyOf('/repo/a', 'main', 'zh')
  store.putRun(key, 'wiki', runView)
  store.putRun(key, 'cards', { ...runView, domain: 'cards', state: 'failed', errorCode: 'network' })
  assert.equal(store.run(key, 'wiki')?.stage, 'content')
  assert.equal(store.run(key, 'cards')?.errorCode, 'network')
  store.putRun(key, 'wiki', null)
  assert.equal(store.run(key, 'wiki'), null)
  assert.equal(store.run(key, 'cards')?.state, 'failed')
})

test('round-trips trees, cards and hashes', () => {
  const store = new IndexStore(memoryKv())
  const key = keyOf('/repo/a', null, 'zh')
  const nodes = [node(1), node(2)]
  store.putTree(key, nodes)
  assert.deepEqual(store.tree(key), nodes)

  const cards = {
    commit: 'c1',
    branch: 'main',
    exportedAt: '2027-01-01T00:00:00.000Z',
    modules: [{ path: 'common', dirName: '公共模块', title: '公共模块', scope: ['src/common'], parentPath: null, ordinal: 0 }],
    cards: [],
    repoCards: [],
    relations: [],
    scanErrors: []
  }
  store.putCards(key, cards)
  assert.deepEqual(store.cards(key), cards)

  store.putHashes(key, { 'content/概述.md': 'hash1' })
  assert.deepEqual(store.hashes(key), { 'content/概述.md': 'hash1' })
  store.putHashes(key, {})
  assert.deepEqual(store.hashes(key), {})
})

test('splits an oversized slice into shards that read back whole', () => {
  const kv = memoryKv()
  const store = new IndexStore(kv)
  const key = keyOf('/repo/big', 'main', 'zh')
  const nodes = Array.from({ length: 3000 }, (_, index) => node(index))
  store.putTree(key, nodes)
  const read = store.tree(key)
  assert.ok(read)
  assert.equal((read as WikiNode[]).length, 3000)
  assert.equal((read as WikiNode[])[2999].relPath, 'content/模块 2999/页面 2999.md')
  const shards = [...kv.map.keys()].filter((name) => name.startsWith('tree:'))
  assert.ok(shards.length > 2, `expected sharded keys, got ${shards.length}`)

  store.putTree(key, nodes.slice(0, 3))
  assert.equal((store.tree(key) as WikiNode[]).length, 3)
  assert.ok([...kv.map.values()].every((value) => value !== undefined))
})

// Task 23：作用计数按仓库分片存，键为 "<kind>:<key>"，kind ∈ page|card。
test('effects stores per-repo counters and stays inside its own shard', () => {
  const kv = memoryKv()
  const store = new IndexStore(kv)
  const zh = keyOf('/repo/a', 'main', 'zh')
  const en = keyOf('/repo/a', 'main', 'en')
  assert.deepEqual(store.effects(zh), {})

  store.putEffects(zh, {
    'page:content/概述.md': { views: 2, usedInPrompt: 1, lastAt: 1767225600000 },
    'card:card-overview': { views: 1, usedInPrompt: 0, lastAt: 1767225601000 }
  })
  assert.deepEqual(store.effects(zh), {
    'page:content/概述.md': { views: 2, usedInPrompt: 1, lastAt: 1767225600000 },
    'card:card-overview': { views: 1, usedInPrompt: 0, lastAt: 1767225601000 }
  })
  assert.deepEqual(store.effects(en), {}, '不同语言分片互不影响')
})
