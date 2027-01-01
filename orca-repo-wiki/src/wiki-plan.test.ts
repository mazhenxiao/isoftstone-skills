import { assert, test } from 'orca/testing'
import { detectTemplate, parseWikiPlan, serializeWikiPlan, validateWikiPlan } from './wiki-plan'
import type { PlanIssue, WikiPlan } from './wiki-plan'

const official = [
  'version: 1',
  'repowiki:',
  '  template: architecture',
  '  notes:',
  '    - text: 重点讲清 openGauss A 模式禁区',
  '      author: zx',
  '    - text: 忽略已废弃列',
  '  documents:',
  '    - title: 项目概览',
  '      goal: 说明仓库定位与五服务全景',
  '    - title: 架构设计',
  '      goal: 说明分层与边界',
  '      parent: 项目概览',
  '      hints: 看 smartpark-modules/',
  '      template: product_requirement',
  'knowledgecard:',
  '  notes:',
  '    - text: 卡片要覆盖数据库规范',
  'scope:',
  '  include:',
  '    - src',
  '  exclude: []'
].join('\n')

function issuesFor(plan: WikiPlan): string {
  return validateWikiPlan(plan)
    .map((issue: PlanIssue) => `${issue.level}:${issue.path}:${issue.message}`)
    .join('\n')
}

test('parses the official plan shape and ignores the unsupported scope block', () => {
  const plan = parseWikiPlan(official)
  assert.ok(plan)
  const typed = plan as WikiPlan
  assert.equal(typed.version, 1)
  assert.equal(typed.template, 'architecture')
  assert.deepEqual(typed.notes, [{ text: '重点讲清 openGauss A 模式禁区', author: 'zx' }, { text: '忽略已废弃列' }])
  assert.equal(typed.documents.length, 2)
  assert.deepEqual(typed.documents[1], {
    title: '架构设计',
    goal: '说明分层与边界',
    parent: '项目概览',
    hints: '看 smartpark-modules/',
    template: 'product_requirement'
  })
  assert.deepEqual(typed.cardNotes, [{ text: '卡片要覆盖数据库规范' }])
})

test('normalises bare-string notes and the legacy documents shape', () => {
  const plan = parseWikiPlan(
    ['repowiki:', '  notes:', '    - 只有一句话', '  documents:', '    - id: overview', '      title: 概览', '      path: content/overview.md', '      summary: 旧写法当 goal 用'].join('\n')
  )
  assert.ok(plan)
  const typed = plan as WikiPlan
  assert.deepEqual(typed.notes, [{ text: '只有一句话' }])
  assert.deepEqual(typed.documents, [{ title: '概览', goal: '旧写法当 goal 用' }])
})

test('detects the template the same way the old helper did', () => {
  assert.equal(detectTemplate(['version: 1', 'repowiki:', '  template: architecture', 'scope:', '  include: []'].join('\n')), 'architecture')
  assert.equal(detectTemplate('repowiki:\n  template: "product_requirement"\n'), 'product_requirement')
  assert.equal(detectTemplate('version: 1\n'), null)
  assert.equal(parseWikiPlan(''), null)
  assert.equal(parseWikiPlan('garbage without keys'), null)
})

test('round-trips without emitting the unsupported scope key', () => {
  const plan = parseWikiPlan(official) as WikiPlan
  const text = serializeWikiPlan(plan)
  assert.ok(!text.includes('scope'), text)
  assert.deepEqual(parseWikiPlan(text), plan)
  assert.deepEqual(parseWikiPlan(serializeWikiPlan(plan)), parseWikiPlan(official))
})

test('flags the shapes Qoder would silently drop', () => {
  const plan: WikiPlan = {
    version: 1,
    template: 'freeform',
    notes: [],
    cardNotes: [],
    documents: [{ title: '缺 goal', goal: '  ' }]
  }
  const report = issuesFor(plan)
  assert.match(report, /error:repowiki\.documents\[0\]\.goal/)
  assert.match(report, /会丢弃该条目/)
  assert.match(report, /error:repowiki\.template/)
})

test('reports limits as warnings on the offending index', () => {
  const notes = Array.from({ length: 55 }, (_, index) => ({ text: `说明 ${index}` }))
  const docs = Array.from({ length: 505 }, (_, index) => ({ title: `页面 ${index}`, goal: 'x' }))
  const plan: WikiPlan = { version: 1, template: 'architecture', notes, cardNotes: [], documents: docs }
  const report = issuesFor(plan)
  assert.match(report, /warn:repowiki\.notes:/)
  assert.match(report, /error:repowiki\.documents:/)

  const kids: WikiPlan = {
    version: 1,
    template: 'architecture',
    notes: [],
    cardNotes: [],
    documents: [
      { title: '父', goal: 'g' },
      ...Array.from({ length: 85 }, (_, index) => ({ title: `子 ${index}`, goal: 'g', parent: '父' }))
    ]
  }
  assert.match(issuesFor(kids), /同一父级下的子页面超过 80 个/)

  const badParent: WikiPlan = {
    version: 1,
    template: 'architecture',
    notes: [],
    cardNotes: [],
    documents: [{ title: '甲', goal: 'g', parent: '不存在' }, { title: '  ', goal: 'g' }, { title: '长'.repeat(120), goal: 'g' }, { title: '乙', goal: 'y'.repeat(6000) }]
  }
  const report2 = issuesFor(badParent)
  assert.match(report2, /降级为根节点/)
  assert.match(report2, /error:repowiki\.documents\[1\]\.title/)
  assert.match(report2, /标题超过 100 字符/)
  assert.match(report2, /写作目标超过 5000 字符/)
})

test('blocks a plan that cannot fit the file size limit', () => {
  const plan: WikiPlan = {
    version: 1,
    template: 'architecture',
    notes: [{ text: 'a'.repeat(2_400_000) }],
    cardNotes: [],
    documents: []
  }
  const issues = validateWikiPlan(plan)
  assert.ok(issues.some((issue) => issue.level === 'error' && issue.path === 'wiki_plan.yaml'))
})
