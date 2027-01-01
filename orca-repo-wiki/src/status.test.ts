import { assert, test } from 'orca/testing'
import { deriveDomainStatus, deriveLegacyStatus, errorCopy, ERROR_CODES, stageLabel, STATUS_LABEL } from './status'
import type { DomainStatus, RunView } from './status'

function run(overrides: Partial<RunView> = {}): RunView {
  return {
    state: 'idle',
    operation: 'generate',
    domain: 'wiki',
    stage: null,
    done: 0,
    total: null,
    percent: null,
    errorCode: null,
    retriable: false,
    startedAt: 0,
    message: null,
    ...overrides
  }
}

const quiet = { produced: true, baselineCommit: 'a'.repeat(40), head: 'a'.repeat(40), changedCount: 0, failedCount: 0, run: null }

test('the active run wins over everything else', () => {
  for (const state of ['queued', 'running', 'cancelling'] as const) {
    assert.equal(
      deriveDomainStatus({ ...quiet, produced: false, run: run({ state }) }),
      'generating',
      state
    )
  }
  assert.equal(deriveDomainStatus({ ...quiet, run: run({ state: 'cancelled' }) }), 'ready')
  assert.equal(deriveDomainStatus({ ...quiet, run: run({ state: 'interrupted' }) }), 'ready')
})

test('a failed run is partial only when something got written', () => {
  assert.equal(deriveDomainStatus({ ...quiet, failedCount: 3, run: run({ state: 'failed', done: 5 }) }), 'partial')
  assert.equal(deriveDomainStatus({ ...quiet, produced: false, failedCount: 3, run: run({ state: 'failed', done: 0 }) }), 'failed')
  assert.equal(deriveDomainStatus({ ...quiet, failedCount: 0, run: run({ state: 'failed', done: 0 }) }), 'ready')
})

test('missing, unreadable and stale follow the artifact facts', () => {
  assert.equal(deriveDomainStatus({ produced: false, baselineCommit: null, head: null, changedCount: 0, failedCount: 0, run: null }), 'missing')
  assert.equal(deriveDomainStatus({ ...quiet, produced: true, baselineCommit: null }), 'unreadable')
  assert.equal(deriveDomainStatus({ ...quiet, baselineCommit: 'b'.repeat(40), changedCount: 2 }), 'stale')
  assert.equal(deriveDomainStatus({ ...quiet, baselineCommit: 'b'.repeat(40), changedCount: 0 }), 'ready')
  assert.equal(deriveDomainStatus({ ...quiet, head: null, changedCount: 1, baselineCommit: 'b'.repeat(40) }), 'stale')
  // 工作区未提交的变更同样算落后：baseline 与 HEAD 相同时不能报"已是最新"
  assert.equal(deriveDomainStatus({ ...quiet, changedCount: 1 }), 'stale')
})

test('labels every status with the Qoder wording', () => {
  const labels: Record<DomainStatus, string> = {
    missing: '未生成',
    generating: '正在生成',
    partial: '部分完成',
    failed: '生成失败',
    stale: '有可用更新',
    ready: '已是最新',
    unreadable: '读取失败'
  }
  assert.deepEqual(Object.keys(STATUS_LABEL).sort(), Object.keys(labels).sort())
  for (const [status, label] of Object.entries(labels)) assert.equal(STATUS_LABEL[status as DomainStatus], label)
})

test('stage labels stay inside the domain pipeline', () => {
  assert.equal(stageLabel(null, 'cards'), '')
  assert.equal(stageLabel('catalogue', 'cards'), '')
  assert.equal(stageLabel('repository_cards', 'wiki'), '')
  assert.match(stageLabel('catalogue', 'wiki'), /目录/)
  assert.match(stageLabel('content', 'wiki'), /正文/)
  assert.match(stageLabel('content', 'cards'), /正文/)
  assert.match(stageLabel('ancestors', 'cards'), /模块/)
  assert.match(stageLabel('relations', 'cards'), /关联/)
  assert.match(stageLabel('repository_cards', 'cards'), /仓库/)
  assert.match(stageLabel('initializing', 'wiki'), /准备/)
  assert.match(stageLabel('finalizing', 'cards'), /收尾/)
})

test('carries a copy for every code the producer can report', () => {
  for (const code of ERROR_CODES) {
    const copy = errorCopy(code)
    assert.ok(copy, `missing copy for ${code}`)
    assert.ok(copy.text.length > 3, code)
    assert.ok(copy.hint.length > 3, code)
    assert.ok(['retry', 'regenerate', 'login', 'none'].includes(copy.action), `${code}: ${copy.action}`)
  }
  assert.ok(ERROR_CODES.length >= 25, `only ${ERROR_CODES.length} codes`)
})

test('steers the user to the action that actually works', () => {
  const credits = errorCopy('creditsInsufficient')
  assert.ok(credits)
  assert.match(credits.text, /Credits/)
  assert.equal(credits.action, 'regenerate')
  assert.equal(errorCopy('incrementalBaselineUnavailable')?.action, 'regenerate')
  assert.equal(errorCopy('incrementalCommitLimit')?.action, 'regenerate')
  assert.equal(errorCopy('signedOut')?.action, 'login')
  assert.equal(errorCopy('network')?.action, 'retry')
  assert.equal(errorCopy('DISK_SPACE')?.action, 'retry')
  assert.equal(errorCopy('repo-wiki-pull-no-git-remote')?.action, 'none')
  assert.equal(errorCopy('never-heard-of-it'), null)
  assert.equal(errorCopy(null), null)
})

test('the legacy repository-level status keeps its four values', () => {
  assert.equal(deriveLegacyStatus({ produced: false, changedCount: 0, active: true }), 'generating')
  assert.equal(deriveLegacyStatus({ produced: false, changedCount: 0, active: false }), 'missing')
  assert.equal(deriveLegacyStatus({ produced: true, changedCount: 0, active: false }), 'ready')
  assert.equal(deriveLegacyStatus({ produced: true, changedCount: 4, active: false }), 'stale')
})
