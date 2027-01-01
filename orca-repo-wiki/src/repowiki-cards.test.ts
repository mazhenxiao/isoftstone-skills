import { assert, test } from 'orca/testing'
import {
  CARD_CATEGORY_NAMES,
  categorySlug,
  dirNameFor,
  isCardsProduced,
  parseCategoryAnchor,
  readCardsDomain
} from './repowiki-cards'
import type { CardsDomain } from './repowiki-cards'

const officialRepo = new URL('../test/fixtures/official-repo', import.meta.url).pathname
const legacyRepo = new URL('../test/fixtures/legacy-repo', import.meta.url).pathname
const indexOnlyRepo = new URL('../test/fixtures/cards-index-only-repo', import.meta.url).pathname
const badVersionRepo = new URL('../test/fixtures/cards-bad-version-repo', import.meta.url).pathname

test('maps card categories in both directions', () => {
  assert.equal(CARD_CATEGORY_NAMES.tech_stack, '技术栈')
  assert.equal(categorySlug('架构设计', 'zh'), 'architecture_design')
  assert.equal(categorySlug('tech_stack', 'en'), 'tech_stack')
  assert.equal(categorySlug('自定义', 'zh'), null)
})

test('reads the category anchor and rejects a malformed slug', () => {
  assert.equal(parseCategoryAnchor('## 缓存策略 <!-- category:my_aspect -->'), 'my_aspect')
  assert.equal(parseCategoryAnchor('### 三级标题 <!-- category:ok -->'), null)
  assert.equal(parseCategoryAnchor('## 大写 <!-- category:My_Slug -->'), null)
  assert.equal(parseCategoryAnchor('## 空格 <!-- category:my slug -->'), null)
  assert.equal(parseCategoryAnchor(`## 超长 <!-- category:${'a'.repeat(65)} -->`), null)
  assert.equal(parseCategoryAnchor('## 没有锚点'), null)
})

test('builds directory names the way the writer does', () => {
  assert.equal(dirNameFor('src/common'), 'src_common')
  assert.equal(dirNameFor('a\\b:c*d?e<f>g|h'), 'abcdefgh')
  assert.equal(dirNameFor('   '), '_unnamed')
  assert.equal(dirNameFor('x'.repeat(300)).length, 80)
  const taken = new Set<string>(['重复'])
  assert.equal(dirNameFor('重复', taken), '重复_2')
  assert.equal(dirNameFor('重复', taken), '重复_3')
})

test('reads the exported cards domain', async () => {
  const domain = await readCardsDomain(officialRepo, 'zh')
  assert.ok(domain)
  const typed = domain as CardsDomain
  assert.equal(typed.commit, '9c1f5a7e3b8d42c6f0a1b2c3d4e5f60718293a4b')
  assert.equal(typed.branch, 'main')
  assert.equal(typed.exportedAt, '2027-01-01T00:00:00.000Z')

  assert.deepEqual(
    typed.modules.map((module) => [module.path, module.dirName, module.parentPath]),
    [
      ['common', 'smartpark-common', null],
      ['common/redis', 'Redis 封装', 'common'],
      ['system', '_unnamed', null],
      ['missing', 'gone-module', null]
    ]
  )
  assert.deepEqual(typed.modules[0].scope, ['src/common'])

  assert.deepEqual(
    typed.cards.map((card) => [card.modulePath, card.cardType, card.title, card.relPath]),
    [
      ['common', 'overview', '公共模块概览', 'knowledge/zh/smartpark-common/概述.md'],
      ['common', 'architecture_design', '公共模块结构', 'knowledge/zh/smartpark-common/架构设计.md'],
      ['common', 'tech_stack', '技术选型', 'knowledge/zh/smartpark-common/技术栈.md'],
      ['common/redis', 'overview', 'Redis 封装概览', 'knowledge/zh/Redis 封装/概述.md'],
      ['system', 'coding_conventions', '配置约定', 'knowledge/zh/_unnamed/编码规范.md']
    ]
  )
  assert.equal(typed.cards[0].summary, '一句话说清职责')
  assert.equal(typed.cards[2].entityKey, 'vue3')
  assert.equal(typed.modules[0].moduleId, '11111111-2222-3333-4444-555555555555')

  const relation = (from: string, to: string, kind: string) =>
    typed.relations.find((entry) => entry.from === from && entry.to === to && entry.kind === kind)
  assert.equal(relation('common', 'system', 'depends_on')?.reason, '复用配置读取')
  assert.equal(relation('common', 'system', 'version_of')?.reason, '同一能力的历史版本')
  assert.equal(relation('common', 'gateway', 'related_to')?.kind, 'related_to')
  assert.equal(relation('common', 'common/redis', 'similar_to')?.reason, '职责相近')
  assert.equal(relation('common', 'unknown-target', 'depends_on')?.reason, undefined)
  assert.ok(relation('common', 'system', 'version_of'))
  assert.equal(typed.relations.filter((entry) => entry.from === 'common' && entry.to === 'system' && entry.kind === 'depends_on').length, 1)

  assert.deepEqual(
    typed.repoCards.map((card) => [card.cardType, card.relPath]),
    [
      ['overview', 'knowledge/zh/概述.md'],
      ['tech_stack', 'knowledge/zh/技术栈.md']
    ]
  )
  assert.deepEqual(typed.scanErrors, ['knowledge/zh/gone-module/_module.yaml'])
})

test('a broken module directory does not hide the healthy ones', async () => {
  const domain = await readCardsDomain(officialRepo, 'zh')
  assert.ok(domain)
  assert.equal((domain as CardsDomain).cards.length, 5)
  assert.equal((domain as CardsDomain).modules.length, 4)
  assert.ok((domain as CardsDomain).scanErrors.length > 0)
})

test('needs both an index and a module file to count as produced', async () => {
  assert.equal(await isCardsProduced(officialRepo, 'zh'), true)
  assert.equal(await isCardsProduced(legacyRepo, 'zh'), false)
  assert.equal(await isCardsProduced(indexOnlyRepo, 'zh'), false)
  const domain = await readCardsDomain(indexOnlyRepo, 'zh')
  assert.ok(domain)
  assert.equal((domain as CardsDomain).cards.length, 0)
  assert.deepEqual((domain as CardsDomain).scanErrors, ['knowledge/zh/only-module/_module.yaml'])
})

test('refuses an unsupported schema version', async () => {
  assert.equal(await readCardsDomain(badVersionRepo, 'zh'), null)
  assert.equal(await isCardsProduced(badVersionRepo, 'zh'), false)
})
