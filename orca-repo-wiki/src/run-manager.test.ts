import { assert, test } from 'orca/testing'
import { IndexStore, keyOf } from './index-store'
import { RunManager, runKeyOf } from './run-manager'
import type { RunHandlers, RunKey, SpawnRun } from './run-manager'
import { deriveDomainStatus } from './status'
import type { RunView, Domain } from './status'

function memoryStore(): IndexStore {
  const map = new Map<string, unknown>()
  return new IndexStore({
    get<T>(key: string): T | undefined {
      return map.get(key) as T | undefined
    },
    set(key: string, value: unknown): void {
      map.set(key, value)
    }
  })
}

interface Harness {
  store: IndexStore
  patches: Array<{ id: string; run: RunView | null }>
  spawned: Array<{ argv: string[]; handlers: RunHandlers }>
  manager: RunManager
}

function harness(options: { available?: boolean; pid?: number | null; isAlive?: (pid: number) => boolean; killEndsProcess?: boolean } = {}): Harness {
  const store = memoryStore()
  const patches: Array<{ id: string; run: RunView | null }> = []
  const spawned: Array<{ argv: string[]; handlers: RunHandlers }> = []
  const manager = new RunManager({
    store,
    cli: { available: options.available ?? true, command: 'qoder' },
    isAlive: options.isAlive ?? (() => false),
    onPatch: (id, run) => patches.push({ id, run }),
    spawnRun: ((argv, handlers) => {
      spawned.push({ argv, handlers })
      return {
        pid: options.pid === undefined ? 4242 : options.pid,
        kill: () => {
          if (options.killEndsProcess !== false) handlers.onExit(null)
        }
      }
    }) as SpawnRun
  })
  return { store, patches, spawned, manager }
}

const wikiKey: RunKey = { path: '/repo/a', branch: 'main', lang: 'zh', domain: 'wiki' }
const cardsKey: RunKey = { path: '/repo/a', branch: 'main', lang: 'zh', domain: 'cards' }
const id = runKeyOf(wikiKey)

function step(index: number, total: number): ReturnType<typeof JSON.parse> {
  return JSON.parse(`{"level":"step","category":"wiki","message":"章节 ${index}","data":{"index":${index},"total":${total},"stage":"content"}}`)
}

test('refuses a second run on the same key but allows the other domain', () => {
  const h = harness()
  assert.deepEqual(h.manager.start(wikiKey, 'generate'), { ok: true })
  assert.deepEqual(h.manager.start(wikiKey, 'update'), { ok: false, reason: 'conflict' })
  assert.deepEqual(h.manager.start(cardsKey, 'generate'), { ok: true })
  assert.deepEqual(h.manager.activeKeys().sort(), [runKeyOf(cardsKey), id])
  assert.equal(h.spawned.length, 2)
  assert.deepEqual(h.spawned[0].argv, ['qoder', 'wiki', 'generate', '--repo', '/repo/a', '--lang', 'zh'])
  assert.deepEqual(h.spawned[1].argv, ['qoder', 'wiki', 'generate', '--repo', '/repo/a', '--lang', 'zh', '--cards'])
})

test('does not touch the process table without a CLI', () => {
  const h = harness({ available: false })
  assert.deepEqual(h.manager.start(wikiKey, 'generate'), { ok: false, reason: 'no-cli' })
  assert.equal(h.spawned.length, 0)
  assert.deepEqual(h.manager.activeKeys(), [])
})

test('rejects bad arguments before spawning', () => {
  const h = harness()
  assert.deepEqual(h.manager.start({ ...wikiKey, lang: '' }, 'generate'), { ok: false, reason: 'bad-args' })
  assert.deepEqual(h.manager.start(wikiKey, 'generate', ['--force=all']), { ok: false, reason: 'bad-args' })
  assert.deepEqual(h.manager.start(wikiKey, 'generate', ['  ']), { ok: false, reason: 'bad-args' })
  assert.equal(h.spawned.length, 0)
})

test('regenerate maps onto the force flag and stores the pid', () => {
  const h = harness({ pid: 987654 })
  h.manager.start(wikiKey, 'regenerate')
  assert.deepEqual(h.spawned[0].argv, ['qoder', 'wiki', 'generate', '--repo', '/repo/a', '--lang', 'zh', '--force'])
  const stored = h.store.run(keyOf('/repo/a', 'main', 'zh'), 'wiki')
  assert.equal(stored?.pid, 987654)
  assert.equal(stored?.state, 'queued')
  assert.equal(h.patches.length, 1, 'the first patch must not wait for the window')
})

test('coalesces events inside the patch window', async () => {
  const h = harness()
  h.manager.start(wikiKey, 'generate')
  const handlers = h.spawned[0].handlers
  for (let index = 1; index <= 10; index += 1) handlers.onEvent(step(index, 10))
  assert.equal(h.patches.length, 1, `expected the start patch only, got ${h.patches.length}`)
  await new Promise((resolve) => setTimeout(resolve, 500))
  assert.equal(h.patches.length, 2)
  assert.equal(h.patches[1].run?.done, 10)
  assert.equal(h.patches[1].run?.percent, 100)
  assert.equal(h.store.run(keyOf('/repo/a', 'main', 'zh'), 'wiki')?.stage, 'content')
})

test('cancel ends as cancelled and keeps the artifacts', async () => {
  const h = harness({ killEndsProcess: false })
  h.manager.start(wikiKey, 'generate')
  assert.deepEqual(h.manager.cancel(wikiKey), { ok: true })
  assert.deepEqual(h.manager.cancel(cardsKey), { ok: false })
  assert.equal(h.patches[h.patches.length - 1].run?.state, 'cancelling')
  assert.deepEqual(h.manager.activeKeys(), [id], 'the run stays live until the process is gone')
  await new Promise((resolve) => setTimeout(resolve, 450))
  assert.equal(h.patches.filter((patch) => patch.id === id).length, 2)

  h.spawned[0].handlers.onExit(null)
  const last = h.patches[h.patches.length - 1]
  assert.equal(last.run?.state, 'cancelled')
  assert.match(last.run?.message ?? '', /保留/)
  assert.deepEqual(h.manager.activeKeys(), [])
})

test('a clean exit closes the run and a dirty one reports the code', () => {
  const ok = harness()
  ok.manager.start(wikiKey, 'generate')
  ok.spawned[0].handlers.onExit(0)
  assert.equal(ok.patches[1].run?.state, 'idle')
  assert.equal(ok.patches[1].run?.percent, 100)

  const bad = harness()
  bad.manager.start(wikiKey, 'generate')
  bad.spawned[0].handlers.onExit(2)
  const run = bad.patches[bad.patches.length - 1].run
  assert.equal(run?.state, 'failed')
  assert.equal(run?.errorCode, 'daemonUnavailable')
  assert.match(run?.message ?? '', /退出码 2/)
  assert.equal(bad.manager.activeKeys().length, 0)
})

test('an error event keeps its own code and retry advice', () => {
  const h = harness()
  h.manager.start(wikiKey, 'generate')
  h.spawned[0].handlers.onEvent(JSON.parse('{"level":"error","category":"wiki","message":"额度不足","data":{"errorCode":"creditsInsufficient"}}'))
  const run = h.patches[h.patches.length - 1].run
  assert.equal(run?.state, 'failed')
  assert.equal(run?.errorCode, 'creditsInsufficient')
  assert.equal(run?.retriable, true)
  assert.equal(h.store.run(keyOf('/repo/a', 'main', 'zh'), 'wiki')?.state, 'failed')
})

test('orphans become interrupted instead of spinning forever', () => {
  const h = harness()
  const base = keyOf('/repo/a', 'main', 'zh')
  h.store.putRun(base, 'wiki', {
    state: 'running',
    operation: 'generate',
    domain: 'wiki',
    stage: 'content',
    done: 3,
    total: 9,
    percent: 33,
    errorCode: null,
    retriable: false,
    startedAt: 1,
    message: null,
    pid: 555555
  })
  const recovered = h.manager.recover()
  assert.equal(recovered.length, 1)
  assert.equal(recovered[0].state, 'interrupted')
  assert.equal(h.store.run(base, 'wiki')?.state, 'interrupted')
  assert.equal(h.patches[0].run?.state, 'interrupted')
  assert.equal(
    deriveDomainStatus({ produced: true, baselineCommit: 'a', head: 'a', changedCount: 0, run: recovered[0], failedCount: 0 }),
    'ready'
  )

  const alive = harness({ isAlive: () => true })
  alive.store.putRun(keyOf('/repo/b', 'main', 'zh'), 'cards', {
    state: 'running',
    operation: 'update',
    domain: 'cards',
    stage: null,
    done: 1,
    total: null,
    percent: null,
    errorCode: null,
    retriable: false,
    startedAt: 1,
    message: null,
    pid: 555555
  } as RunView)
  assert.deepEqual(alive.manager.recover(), [])
  assert.equal(alive.store.run(keyOf('/repo/b', 'main', 'zh'), 'cards' as Domain)?.state, 'running')
})
