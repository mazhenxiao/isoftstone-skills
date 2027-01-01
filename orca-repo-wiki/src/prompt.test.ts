import { assert, test } from 'orca/testing'
import { buildGenerationGuide, buildGenerationPrompt, GUIDE_REL_PATH } from './prompt'
import type { WikiNode } from './paths'

function node(sectionName: string, relPath: string, depth = 0, hasChildren = false): WikiNode {
  return {
    id: relPath,
    parentId: null,
    ordinal: 0,
    sectionName,
    title: sectionName,
    relPath,
    dependentFiles: [],
    relatedCommits: [],
    depth,
    hasChildren
  }
}

const empty = {
  changedFiles: [] as string[],
  nodes: [] as WikiNode[],
  editedPages: [] as string[],
  cardNotes: [] as string[]
}

function fencedBlock(text: string, marker: string): string {
  const start = text.indexOf(marker)
  assert.ok(start >= 0, `缺少 ${marker}`)
  const end = text.indexOf('```', start)
  assert.ok(end > start, `${marker} 没有闭合代码块`)
  return text.slice(start, end)
}

test('the guide carries the field-level contract samples', () => {
  const guide = buildGenerationGuide({ language: 'zh', template: 'architecture' })
  assert.match(guide, /version: 1/)
  assert.match(guide, /documents:/)
  assert.match(guide, /goal:/)
  assert.match(guide, /knowledge\/zh\/_index\.yaml/)
  assert.match(guide, /schema_version: 1/)
  assert.match(guide, /wiki_catalogs/)
  assert.match(guide, /wiki_items/)
  assert.match(guide, /knowledge_relations/)
  assert.match(guide, /wiki_repo/)
  assert.match(guide, /dependent_files/)
  assert.match(guide, /parent_id/)
  assert.match(guide, /kk_cards/)
})

test('the plan sample stays inside the supported field set', () => {
  const block = fencedBlock(buildGenerationGuide({ language: 'zh', template: 'product_requirement' }), 'version: 1')
  assert.ok(!block.includes('scope'), block)
  assert.ok(!block.includes('path:'), block)
  assert.match(block, /template: product_requirement/)
})

test('the prompt stays small enough for agent.launch and points at the guide', () => {
  const prompt = buildGenerationPrompt({ language: 'zh', template: 'architecture', kind: 'full', ...empty })
  assert.match(prompt, new RegExp(GUIDE_REL_PATH.replace(/[.$/]/g, '\\$&')))
  assert.match(prompt, /\.qoder\/repowiki\/wiki_plan\.yaml/)
  assert.match(prompt, /\.qoder\/repowiki\/zh\/content\//)
  assert.match(prompt, /\.qoder\/repowiki\/zh\/meta\/repowiki-metadata\.json/)
  assert.match(prompt, /\.qoder\/repowiki\/knowledge\/zh\/_index\.yaml/)
  assert.match(prompt, /只允许改动 `\.qoder\/repowiki\/` 下的文件/)
  assert.match(prompt, /content\/<父链>\/<章节名>\/<章节名>\.md/)
  assert.ok(prompt.length < 2000, `prompt should stay terse: ${prompt.length}`)
  assert.ok(prompt.length <= 4096, `prompt over budget: ${prompt.length}`)
})

test('the prompt keeps the dynamic lists instead of the samples', () => {
  const pages = Array.from({ length: 400 }, (_, index) => node(`页面 ${index}`, `content/页面 ${index}.md`))
  const files = Array.from({ length: 400 }, (_, index) => `src/mod${index}.ts`)
  const prompt = buildGenerationPrompt({
    language: 'zh',
    template: 'architecture',
    kind: 'update',
    changedFiles: files,
    nodes: pages,
    editedPages: ['content/部署.md'],
    cardNotes: ['卡片要覆盖数据库规范']
  })
  assert.match(prompt, /增量刷新/)
  assert.match(prompt, /不得覆盖/)
  assert.match(prompt, /content\/部署\.md/)
  assert.match(prompt, /卡片要覆盖数据库规范/)
  assert.match(prompt, /另有 \d+ 个页面/)
  assert.match(prompt, /另有 \d+ 个文件/)
  assert.match(prompt, /content\/页面 3\.md/)
  assert.ok(prompt.length <= 4096, `prompt over budget: ${prompt.length}`)
})

test('keeps the prompt free of host absolute paths', () => {
  const prompt = buildGenerationPrompt({
    language: 'zh',
    template: 'architecture',
    kind: 'full',
    changedFiles: ['/Users/issuser/secret/src/main.ts'],
    nodes: [node('架构设计', 'content/架构设计/架构设计.md', 0, true), node('Redis 封装', 'content/架构设计/Redis 封装.md', 1)],
    editedPages: [],
    cardNotes: []
  })
  assert.match(prompt, /content\/架构设计\/Redis 封装\.md/)
  assert.ok(!prompt.includes('/Users/'), prompt)
})

test('labels the target language for the agent', () => {
  const zh = buildGenerationPrompt({ language: 'zh-CN', template: 'architecture', kind: 'full', ...empty })
  assert.match(zh, /「简体中文」/)
  const en = buildGenerationPrompt({ language: 'en', template: 'architecture', kind: 'full', ...empty })
  assert.match(en, /「English」/)
  assert.match(en, /\.qoder\/repowiki\/knowledge\/en\/_index\.yaml/)
  assert.match(buildGenerationGuide({ language: 'en', template: 'architecture' }), /locale: en/)
})
