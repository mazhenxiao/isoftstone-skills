import { assert, test } from 'orca/testing'
import { detectQoder, eventToRunView, parseWikiEvent, startWikiRun } from './cli'
import type { RunView } from './status'

const STEP = '{"level":"step","category":"wiki_catalog","message":"生成章节 3/9","data":{"index":3,"total":9,"stage":"content"}}'
const STEP_NO_TOTAL = '{"level":"step","category":"wiki_catalog","message":"生成章节","data":{"index":4}}'
const FAILURE = '{"level":"error","category":"wiki","message":"生成失败","data":{"errorCode":"creditsInsufficient"}}'
const STATUS_FAILURE = '{"level":"error","category":"wiki","message":"no file","data":{"status":"NO_FILE_FAILED"}}'
const SUCCESS = '{"level":"success","category":"wiki","message":"wiki generation completed","data":{"status":"COMPLETED"}}'
const WARNING = '{"level":"warning","category":"wiki","message":"skip unsupported file","data":{}}'

function base(overrides: Partial<RunView> = {}): RunView {
  return {
    state: 'running',
    operation: 'generate',
    domain: 'wiki',
    stage: 'catalogue',
    done: 0,
    total: null,
    percent: null,
    errorCode: null,
    retriable: false,
    startedAt: 1767225600000,
    message: null,
    ...overrides
  }
}

test('ignores noise lines instead of inventing events', () => {
  assert.equal(parseWikiEvent(''), null)
  assert.equal(parseWikiEvent('   '), null)
  assert.equal(parseWikiEvent('qoder wiki generate: building index...'), null)
  assert.equal(parseWikiEvent('{"level":"not-a-level"}'), null)
  assert.equal(parseWikiEvent('{"nope":1}'), null)
  assert.equal(parseWikiEvent('{level:"step"}'), null)
  assert.equal(parseWikiEvent('{"level":"step"}')?.level, 'step')
  assert.deepEqual(parseWikiEvent('{"level":"step","message":"x"}')?.data, {})
})

test('reads the six lines the producer really emits', () => {
  for (const line of [STEP, STEP_NO_TOTAL, FAILURE, STATUS_FAILURE, SUCCESS, WARNING]) {
    assert.ok(parseWikiEvent(line), line)
  }
  assert.equal(parseWikiEvent(STEP)?.data.total, 9)
  assert.equal(parseWikiEvent(SUCCESS)?.message, 'wiki generation completed')
})

test('turns a step event into progress', () => {
  const view = eventToRunView(parseWikiEvent(STEP) as never, base())
  assert.equal(view.percent, 33)
  assert.equal(view.done, 3)
  assert.equal(view.total, 9)
  assert.equal(view.stage, 'content')

  const noTotal = eventToRunView(parseWikiEvent(STEP_NO_TOTAL) as never, view)
  assert.equal(noTotal.percent, null)
  assert.equal(noTotal.done, 4)
  assert.equal(noTotal.state, 'running')

  const counted = eventToRunView(parseWikiEvent(STEP) as never, base({ done: 5, total: 9 }))
  assert.equal(counted.done, 5, 'done never moves backwards')
})

test('an error event carries the code and its retry advice', () => {
  const failed = eventToRunView(parseWikiEvent(FAILURE) as never, base())
  assert.equal(failed.state, 'failed')
  assert.equal(failed.errorCode, 'creditsInsufficient')
  assert.equal(failed.retriable, true)

  const status = eventToRunView(parseWikiEvent(STATUS_FAILURE) as never, base())
  assert.equal(status.errorCode, 'NO_FILE_FAILED')
  assert.equal(status.retriable, false)

  const unknown = eventToRunView(
    { level: 'error', category: 'weird', message: 'boom', data: {} },
    base()
  )
  assert.equal(unknown.errorCode, 'weird')
  assert.equal(unknown.retriable, false)
})

test('success and warning keep the run readable', () => {
  const success = eventToRunView(parseWikiEvent(SUCCESS) as never, base({ done: 9, total: 9 }))
  assert.equal(success.state, 'idle')
  assert.equal(success.percent, 100)
  assert.equal(success.errorCode, null)

  const warning = eventToRunView(parseWikiEvent(WARNING) as never, base({ state: 'idle' }))
  assert.equal(warning.state, 'running')
  assert.equal(warning.message, 'skip unsupported file')
})

test('detection only asks for a version', async () => {
  const node = await detectQoder('node')
  assert.equal(node.available, true)
  assert.match(node.version as string, /^\d+\.\d+/)

  const missing = await detectQoder('qoder-definitely-not-installed')
  assert.equal(missing.available, false)
  assert.equal(missing.version, null)
  assert.equal(missing.command, 'qoder-definitely-not-installed')
  assert.ok(missing.checkedAt > 0)
})

test('streams whole lines and flushes the last partial one', async () => {
  const payload = [STEP, STEP_NO_TOTAL, '{"level":"info","category":"wiki","message":"tail without newline"}'].join('\n') + '\n' + '{"level":"success","category":"wiki","message":"no newline"}'
  const events: string[] = []
  const result = await new Promise<{ codes: (number | null)[]; errors: string[] }>((resolve) => {
    const errors: string[] = []
    const codes: (number | null)[] = []
    startWikiRun(['node', '-e', `process.stdout.write(${JSON.stringify(payload)})`], {
      onEvent: (event) => events.push(event.level),
      onError: (message) => errors.push(message),
      onExit: (code) => codes.push(code)
    })
    setTimeout(() => resolve({ codes, errors }), 1500)
  })
  assert.deepEqual(events, ['step', 'step', 'info', 'success'])
  assert.deepEqual(result.codes, [0])
  assert.deepEqual(result.errors, [])
})

test('reports a missing command and can kill a running one', async () => {
  const errors: string[] = []
  startWikiRun(['qoder-definitely-not-installed', 'wiki', 'generate'], {
    onEvent: () => {},
    onError: (message) => errors.push(message),
    onExit: () => {}
  })
  await new Promise((resolve) => setTimeout(resolve, 400))
  assert.ok(errors.length > 0, 'expected an ENOENT report')
  assert.match(errors[0], /找不到命令/)

  const codes: (number | null)[] = []
  const child = startWikiRun(['node', '-e', 'setTimeout(() => {}, 30000)'], {
    onEvent: () => {},
    onError: () => {},
    onExit: (code) => codes.push(code)
  })
  assert.equal(typeof child.pid, 'number')
  child.kill()
  const deadline = Date.now() + 4000
  while (codes.length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.equal(codes.length, 1)
})
