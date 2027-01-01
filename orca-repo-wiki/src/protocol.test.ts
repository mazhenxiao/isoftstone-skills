import { assert, test } from 'orca/testing'
import { PAGE_LIMIT, pageContentFits } from './protocol'

test('keeps a page that fits the panel budget untouched', () => {
  const body = 'x'.repeat(1000)
  const fitted = pageContentFits(body)
  assert.equal(fitted.truncated, false)
  assert.equal(fitted.body, body)
})

test('truncates an oversized page at the panel budget', () => {
  const fitted = pageContentFits('y'.repeat(70000))
  assert.equal(fitted.truncated, true)
  assert.ok(fitted.body.length <= PAGE_LIMIT, `body over budget: ${fitted.body.length}`)
  assert.equal(fitted.body.length, PAGE_LIMIT)
})

test('never cuts through a surrogate pair', () => {
  // 高位代理正好压在上限上：直接 slice 会把半个 emoji 留在末尾
  const body = 'a'.repeat(PAGE_LIMIT - 1) + '\uD83D\uDE00tail'
  const fitted = pageContentFits(body)
  assert.equal(fitted.truncated, true)
  assert.equal(/[\uD800-\uDBFF]$/.test(fitted.body), false)
  assert.equal(fitted.body.length, PAGE_LIMIT - 1)
})

test('treats empty and non-string input as an empty body', () => {
  assert.deepEqual(pageContentFits(''), { body: '', truncated: false })
  assert.deepEqual(pageContentFits(null as unknown as string), { body: '', truncated: false })
})
