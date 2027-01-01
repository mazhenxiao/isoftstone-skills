import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { buildWikiTree, contentRelPath } from './paths'
import {
  isWikiProduced,
  knowledgeFilePath,
  pageFilePath,
  parseRepowikiMeta,
  readRepowikiMeta,
  serializeRepowikiMeta
} from './repowiki-fs'
import type { RepowikiMeta } from './repowiki-fs'

const officialRepo = new URL('../test/fixtures/official-repo', import.meta.url).pathname
const legacyRepo = new URL('../test/fixtures/legacy-repo', import.meta.url).pathname
const brokenRepo = new URL('../test/fixtures/broken-repo', import.meta.url).pathname
const emptyRepo = new URL('../test/fixtures/empty-repo', import.meta.url).pathname

test('reads the official writer layout', () => {
  const meta = parseRepowikiMeta({
    wiki_repo: { id: 'r1', name: 'fixture-repo', last_commit_id: 'abc', extend_info: '{"language":"zh-CN","branch":"main"}' },
    wiki_catalogs: [
      { id: 'c1', name: '概述', description: '项目概览', dependent_files: 'README.md,pom.xml' },
      { id: 'c2', name: '架构设计', description: '架构设计', dependent_files: 'AGENTS.md' },
      { id: 'c3', name: '公共模块', description: '公共模块', parent_id: 'c2', kk_dependent_files: ['src/a.ts'] },
      { id: 'c4', name: 'Redis 封装', description: 'Redis 封装', parent_id: 'c2', kk_meta: { related_commits: ['dead001'] } },
      { id: 'c5', name: '孤儿', description: '孤儿', parent_id: 'ghost' }
    ],
    wiki_items: [{ catalog_id: 'c1' }, { catalog_id: '' }, { id: 'x' }],
    knowledge_relations: []
  })
  assert.ok(meta)
  const typed = meta as RepowikiMeta
  assert.equal(typed.nonStandard, false)
  assert.equal(typed.baselineCommit, 'abc')
  assert.equal(typed.repoName, 'fixture-repo')
  assert.equal(typed.branch, 'main')
  assert.equal(typed.catalogs.length, 5)
  assert.deepEqual(
    typed.catalogs.map((catalog) => catalog.parentId),
    [null, null, 'c2', 'c2', null]
  )
  assert.deepEqual(
    typed.catalogs.filter((catalog) => catalog.parentId === 'c2').map((catalog) => catalog.order),
    [0, 1]
  )
  assert.deepEqual(typed.catalogs[2].dependentFiles, ['src/a.ts'])
  assert.deepEqual(typed.catalogs[3].relatedCommits, ['dead001'])
  assert.deepEqual(typed.items, [{ catalogId: 'c1' }])
})

test('tolerates loose field types', () => {
  const meta = parseRepowikiMeta({
    wiki_catalogs: [
      { id: 'c1', name: 42, description: null, parent_id: null, order: '3', dependent_files: ['a.ts', ' b.ts ', ''] },
      { id: '', name: 'ignored' }
    ]
  })
  assert.ok(meta)
  const catalog = (meta as RepowikiMeta).catalogs[0]
  assert.equal(catalog.name, '42')
  assert.equal(catalog.title, '42')
  assert.equal(catalog.parentId, null)
  assert.equal(catalog.order, 0)
  assert.deepEqual(catalog.dependentFiles, ['a.ts', 'b.ts'])
})

test('falls back to the agent-written legacy layout', () => {
  const meta = parseRepowikiMeta({
    version: 1,
    language: 'zh',
    commit: '0123456789abcdef',
    branch: 'develop',
    pages: [
      { id: 'overview', title: '项目概览', path: 'zh/content/overview.md', sourceFiles: ['pom.xml'] },
      { title: '缺 id', path: 'zh/content/data-model.md' }
    ]
  })
  assert.ok(meta)
  const typed = meta as RepowikiMeta
  assert.equal(typed.nonStandard, true)
  assert.equal(typed.baselineCommit, '0123456789abcdef')
  assert.equal(typed.branch, 'develop')
  assert.deepEqual(
    typed.catalogs.map((catalog) => [catalog.id, catalog.name, catalog.title]),
    [
      ['overview', 'overview', '项目概览'],
      ['page-2', 'data-model', '缺 id']
    ]
  )
  assert.equal(typed.items.length, 2)
})

test('returns null instead of throwing on unusable input', () => {
  for (const raw of [undefined, null, 'x', 7, [], {}, { wiki_catalogs: 'no' }, { pages: [] }]) {
    assert.equal(parseRepowikiMeta(raw), null)
  }
})

test('serializes the authoritative shape and survives a round trip', () => {
  const source: RepowikiMeta = {
    baselineCommit: 'beef00',
    nonStandard: false,
    repoId: 'r9',
    repoName: 'round-trip',
    branch: 'main',
    locale: 'zh-CN',
    catalogs: [
      { id: 'a', name: '概述', title: '概述', parentId: null, order: 0, prompt: 'p', dependentFiles: ['x.md'], relatedCommits: [] },
      { id: 'b', name: '架构', title: '架构', parentId: null, order: 1, prompt: '', dependentFiles: [], relatedCommits: [] },
      { id: 'c', name: '子页', title: '子页', parentId: 'b', order: 0, prompt: '', dependentFiles: ['c.ts'], relatedCommits: ['cafe1'] }
    ],
    items: [{ catalogId: 'a' }, { catalogId: 'b' }, { catalogId: 'c' }]
  }
  const text = serializeRepowikiMeta(source)
  const parsed = JSON.parse(text) as Record<string, unknown>
  const repo = parsed.wiki_repo as Record<string, unknown>
  assert.equal(typeof repo.extend_info, 'string')
  assert.equal(repo.last_commit_id, 'beef00')
  const catalogs = parsed.wiki_catalogs as Array<Record<string, unknown>>
  assert.equal(catalogs[0].parent_id, undefined)
  assert.equal(catalogs[2].parent_id, 'b')
  assert.equal(catalogs[2].layer_level, 1)
  assert.equal(catalogs[0].dependent_files, 'x.md')
  assert.deepEqual((parsed.knowledge_relations as unknown[]).length, 1)

  const back = parseRepowikiMeta(parsed)
  assert.ok(back)
  const typed = back as RepowikiMeta
  assert.equal(typed.baselineCommit, 'beef00')
  assert.deepEqual(
    typed.catalogs.map((catalog) => [catalog.id, catalog.name, catalog.parentId ?? '', catalog.order]),
    source.catalogs.map((catalog) => [catalog.id, catalog.name, catalog.parentId ?? '', catalog.order])
  )
  assert.deepEqual(typed.catalogs[2].relatedCommits, ['cafe1'])
})

test('exposes the tree paths the pages view needs', () => {
  const meta = parseRepowikiMeta({
    wiki_catalogs: [
      { id: 'a', name: '架构设计', description: '架构设计' },
      { id: 'b', name: '公共模块', description: '公共模块', parent_id: 'a' }
    ]
  })
  assert.ok(meta)
  const tree = buildWikiTree((meta as RepowikiMeta).catalogs)
  assert.deepEqual(
    tree.nodes.map((node) => node.relPath),
    [contentRelPath([], '架构设计', true), 'content/架构设计/公共模块.md']
  )
})

test('reads metadata from disk and treats broken files as absent', async () => {
  const official = await readRepowikiMeta(officialRepo, 'zh')
  assert.ok(official)
  assert.equal((official as RepowikiMeta).nonStandard, false)
  assert.equal((official as RepowikiMeta).catalogs.length, 4)
  assert.equal(await readRepowikiMeta(brokenRepo, 'zh'), null)
  assert.equal(await readRepowikiMeta('/tmp/definitely-not-a-repo-9a7c', 'zh'), null)
})

test('detects a generated wiki from metadata or content', async () => {
  assert.equal(await isWikiProduced(officialRepo, 'zh'), true)
  assert.equal(await isWikiProduced(legacyRepo, 'zh'), true)
  assert.equal(await isWikiProduced(brokenRepo, 'zh'), true)
  assert.equal(await isWikiProduced(emptyRepo, 'zh'), false)
})

test('pageFilePath keeps reads inside <lang>/content and rejects traversal', () => {
  const base = join('/repo', '.qoder', 'repowiki', 'zh')
  assert.equal(pageFilePath('/repo', 'zh', 'content/架构设计/架构设计.md'), join(base, 'content/架构设计/架构设计.md'))
  // 先 resolve 再断言前缀：带 .. 的路径必须落到 null，而不是去读 content 之外的文件
  assert.equal(pageFilePath('/repo', 'zh', 'content/架构设计/../公共模块/公共模块.md'), join(base, 'content/公共模块/公共模块.md'))
  assert.equal(pageFilePath('/repo', 'zh', 'content/../../evil.md'), null)
  assert.equal(pageFilePath('/repo', 'zh', 'content/../meta/x.md'), null)
  assert.equal(pageFilePath('/repo', 'zh', 'meta/repowiki-metadata.json'), null)
  assert.equal(pageFilePath('/repo', 'zh', 'content/a.txt'), null)
  assert.equal(pageFilePath('/repo', 'zh', 'content/\u0000.md'), null)
  assert.equal(pageFilePath('/repo', 'zh', ''), null)
  assert.equal(pageFilePath('/repo', '../../evil', 'content/a.md'), null)
  assert.equal(pageFilePath('/repo', 'zh-CN', 'content/a.md'), join('/repo', '.qoder', 'repowiki', 'zh-CN', 'content/a.md'))
})

test('knowledgeFilePath keeps card reads inside knowledge/<lang>', () => {
  const root = join('/repo', '.qoder', 'repowiki')
  assert.equal(
    knowledgeFilePath('/repo', 'zh', 'knowledge/zh/smartpark-common/概述.md'),
    join(root, 'knowledge/zh/smartpark-common/概述.md')
  )
  assert.equal(knowledgeFilePath('/repo', 'zh', 'knowledge/zh/../_index.yaml'), null)
  assert.equal(knowledgeFilePath('/repo', 'zh', 'knowledge/zh/../../zh/content/a.md'), null)
  assert.equal(knowledgeFilePath('/repo', 'zh', '_index.yaml'), null)
  assert.equal(knowledgeFilePath('/repo', 'zh', 'knowledge/zh/x.txt'), null)
  // 跨语言目录不算本语言的卡片：宁可读不到，也不把 en 的正文当 zh 展示
  assert.equal(knowledgeFilePath('/repo', 'zh', 'knowledge/en/x.md'), null)
  assert.equal(knowledgeFilePath('/repo', 'en', 'knowledge/en/x.md'), join(root, 'knowledge/en/x.md'))
  assert.equal(knowledgeFilePath('/repo', 'zh', ''), null)
})
