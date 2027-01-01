import { assert, test } from 'orca/testing'
import { buildWikiTree, contentRelPath, sanitizeName } from './paths'
import type { WikiCatalog } from './paths'

function catalog(id: string, name: string, parentId: string | null = null, order = 0): WikiCatalog {
  return {
    id,
    name,
    title: name,
    parentId,
    order,
    prompt: `${name} 的写作要求`,
    dependentFiles: [`src/${id}.ts`],
    relatedCommits: []
  }
}

test('matches the Qoder writer rule: illegal chars to underscore, spaces kept', () => {
  assert.equal(sanitizeName('a/b:c*d?e"f<g>h|i'), 'a_b_c_d_e_f_g_h_i')
  assert.equal(sanitizeName('Redis 封装'), 'Redis 封装')
  assert.equal(sanitizeName('  架构设计  '), '架构设计')
  assert.equal(sanitizeName('架构设计 / 公共模块'), '架构设计 _ 公共模块')
})

test('turns an over-long title into a bounded segment with a stable hash tail', () => {
  const segment = (name: string): string => String(contentRelPath([], name)).slice('content/'.length, -3)
  assert.equal(segment('x'.repeat(300)).length, 80)
  assert.equal(segment('x'.repeat(300)), segment('x'.repeat(300)))
  assert.notEqual(segment('x'.repeat(300)), segment('y'.repeat(300)))
  assert.equal(segment('你好'.repeat(60)).length, 80)
})

test('writes a leaf beside its parents and a branch inside its own directory', () => {
  assert.equal(contentRelPath(['架构', '公共模块'], 'Redis 封装'), 'content/架构/公共模块/Redis 封装.md')
  assert.equal(contentRelPath(['架构'], '公共模块', true), 'content/架构/公共模块/公共模块.md')
  assert.equal(contentRelPath([], '概述'), 'content/概述.md')
  assert.equal(contentRelPath(['a'], '...'), 'content/a/___.md')
  assert.equal(contentRelPath(['a'], ''), null)
  assert.equal(contentRelPath([], ''), null)
})

test('orders children by order then by name, and keeps the tree walk stable', () => {
  const tree = buildWikiTree([
    catalog('c', '缓存', 'p', 2),
    catalog('b', '配置', 'p', 1),
    catalog('a', '概述', null, 1),
    catalog('p', '架构', null, 2),
    catalog('d', '部署', 'p', 3)
  ])
  assert.deepEqual(
    tree.nodes.map((node) => node.relPath),
    [
      'content/概述.md',
      'content/架构/架构.md',
      'content/架构/配置.md',
      'content/架构/缓存.md',
      'content/架构/部署.md'
    ]
  )
  assert.equal(tree.nodes[0].hasChildren, false)
  assert.equal(tree.nodes[1].hasChildren, true)
  assert.equal(tree.nodes[1].depth, 0)
  assert.equal(tree.nodes[2].depth, 1)
  assert.equal(tree.nodes[2].ordinal, 0)
  assert.equal(tree.nodes[2].title, '配置')
  assert.deepEqual(tree.nodes[2].dependentFiles, ['src/b.ts'])
  assert.equal(tree.truncated, false)
})

test('sorts equal order values by name', () => {
  const tree = buildWikiTree([catalog('3', 'Gamma', null, 0), catalog('1', 'Alpha', null, 0), catalog('2', 'Beta', null, 0)])
  assert.deepEqual(
    tree.nodes.map((node) => node.title),
    ['Alpha', 'Beta', 'Gamma']
  )
})

test('demotes an unknown or self parent to the root', () => {
  const tree = buildWikiTree([catalog('a', '甲', 'ghost', 1), catalog('b', '乙', 'b', 2)])
  assert.equal(tree.nodes.length, 2)
  assert.deepEqual(
    tree.nodes.map((node) => node.parentId),
    [null, null]
  )
  assert.equal(tree.truncated, false)
})

test('survives a parent cycle without hanging', () => {
  const tree = buildWikiTree([
    catalog('a', '甲', 'b', 1),
    catalog('b', '乙', 'c', 2),
    catalog('c', '丙', 'a', 3),
    catalog('d', '丁', null, 4)
  ])
  assert.equal(tree.truncated, true)
  assert.equal(tree.nodes.length, 4)
  assert.ok(tree.nodes.every((node) => node.parentId === null))
})

test('reports truncation instead of throwing past the render caps', () => {
  const many: WikiCatalog[] = []
  for (let i = 0; i < 2100; i += 1) many.push(catalog(`n${i}`, `节点 ${i}`, null, i))
  const wide = buildWikiTree(many)
  assert.equal(wide.truncated, true)
  assert.equal(wide.nodes.length, 2000)

  const deep: WikiCatalog[] = []
  for (let i = 0; i < 40; i += 1) deep.push(catalog(`d${i}`, `层 ${i}`, i === 0 ? null : `d${i - 1}`, 1))
  const tall = buildWikiTree(deep)
  assert.equal(tall.truncated, true)
  assert.equal(tall.nodes.length, 16)
  assert.ok(tall.nodes.every((node) => node.depth < 16))
})

test('never escapes the content directory for hostile titles', () => {
  const hostile = [
    '..',
    '../../etc/passwd',
    '/etc/passwd',
    'C:\\Windows\\system32',
    '%2e%2e%2fetc',
    '.',
    '...',
    '',
    ' ',
    '.'.repeat(300),
    'a'.repeat(300),
    'name\u0000with\u0000nulls',
    'line\nbreak',
    'tab\there',
    'quote"and<angle>',
    "ap'ostr",
    'pipe|and:colon',
    'trailing.',
    '  ../  ',
    '你好/世界'
  ]
  const children = hostile.map((title, index) => catalog(`h${index}`, title, 'root', index))
  const tree = buildWikiTree([catalog('root', '总览', null, -1), ...children])
  assert.equal(tree.nodes.length, hostile.length + 1)
  for (const node of tree.nodes) {
    if (!node.relPath) {
      assert.ok(!sanitizeName(node.sectionName), node.sectionName)
      continue
    }
    assert.ok(node.relPath.startsWith('content/'), node.relPath)
    assert.ok(node.relPath.endsWith('.md'), node.relPath)
    for (const segment of node.relPath.slice('content/'.length, -3).split('/')) {
      assert.ok(segment.length > 0 && segment.length <= 80, `${segment.length}`)
      assert.ok(!segment.includes('/'), segment)
      assert.notEqual(segment, '..')
      assert.ok(!segment.startsWith('.'), segment)
    }
  }
})
