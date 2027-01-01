import { assert, test } from 'orca/testing'
import { asArray, asNumber, asRecord, asString, parseYaml, toYaml } from './yaml-mini'

test('parses nested mappings by indentation', () => {
  const doc = parseYaml(['version: 1', 'repowiki:', '  template: architecture', '  deep:', '    key: value'].join('\n'))
  const root = asRecord(doc)
  assert.equal(root.version, '1')
  assert.equal(asRecord(root.repowiki).template, 'architecture')
  assert.equal(asRecord(asRecord(root.repowiki).deep).key, 'value')
})

test('parses a sequence of mappings', () => {
  const doc = parseYaml(
    [
      'repowiki:',
      '  notes:',
      '    - text: "第一条说明"',
      '      author: zx',
      '    - text: second',
      '  documents:',
      '    - title: 架构',
      '      goal: 说明整体分层',
      '    - title: 缓存',
      '      goal: 说明 Redis 封装',
    ].join('\n')
  )
  const repowiki = asRecord(asRecord(doc).repowiki)
  const notes = asArray(repowiki.notes)
  assert.equal(notes.length, 2)
  assert.equal(asString(asRecord(notes[0]).text), '第一条说明')
  assert.equal(asString(asRecord(notes[0]).author), 'zx')
  assert.equal(asString(asRecord(notes[1]).text), 'second')
  const docs = asArray(repowiki.documents)
  assert.equal(docs.length, 2)
  assert.equal(asString(asRecord(docs[1]).goal), '说明 Redis 封装')
})

test('parses inline lists and empty collections', () => {
  const doc = parseYaml(['scope:', '  include: [src, docs]', '  exclude: []', 'empty:', 'missing: null'].join('\n'))
  const root = asRecord(doc)
  const scope = asRecord(root.scope)
  assert.deepEqual(asArray(scope.include), ['src', 'docs'])
  assert.deepEqual(asArray(scope.exclude), [])
  assert.equal(root.empty, null)
  assert.equal(root.missing, null)
})

test('keeps colons inside quoted values and ignores comments', () => {
  const doc = parseYaml(
    ['# 顶部注释', 'url: "https://example.com:8443/wiki"', 'plan: "a: b"', 'trailing: value # 行尾注释', 'hashy: ab#cd'].join('\n')
  )
  const root = asRecord(doc)
  assert.equal(root.url, 'https://example.com:8443/wiki')
  assert.equal(root.plan, 'a: b')
  assert.equal(root.trailing, 'value')
  assert.equal(root.hashy, 'ab#cd')
})

test('reads block scalars', () => {
  const literal = parseYaml(['body: |', '  line one', '  line two', 'after: 1'].join('\n'))
  assert.equal(asString(asRecord(literal).body), 'line one\nline two')
  assert.equal(asNumber(asRecord(literal).after), 1)
  const folded = parseYaml(['body: >', '  first', '  second', '', '  third'].join('\n'))
  assert.equal(asString(asRecord(folded).body), 'first second\nthird')
})

test('handles CRLF, tabs and a root sequence', () => {
  const doc = parseYaml('version: 1\r\nrepowiki:\r\n\ttemplate: architecture\r\n')
  assert.equal(asRecord(asRecord(doc).repowiki).template, 'architecture')
  const list = parseYaml(['- a', '- b'].join('\n'))
  assert.deepEqual(asArray(list), ['a', 'b'])
})

test('round-trips the wiki plan shape', () => {
  const plan = {
    version: '1',
    repowiki: {
      template: 'architecture',
      notes: [{ text: '重点说明: 含冒号与 # 号', author: 'zx' }, { text: 'plain' }],
      documents: [{ title: '架构总览', goal: '讲清分层', parent: '', hints: '看 src/' }]
    },
    knowledgecard: { notes: [{ text: '卡片备注' }] }
  }
  const text = toYaml(plan)
  assert.deepEqual(parseYaml(text), plan)
})

test('quotes scalars that would otherwise change meaning', () => {
  const text = toYaml({ a: 'true', b: '1', c: '- dash', d: 'x: y', e: '', f: 'normal words' })
  const back = asRecord(parseYaml(text))
  assert.equal(back.a, 'true')
  assert.equal(back.b, '1')
  assert.equal(back.c, '- dash')
  assert.equal(back.d, 'x: y')
  assert.equal(back.e, '')
  assert.equal(back.f, 'normal words')
  assert.match(text, /a: "true"/)
  assert.match(text, /f: normal words/)
})
