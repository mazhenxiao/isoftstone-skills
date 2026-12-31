import { assert, mockHost, mount, test } from 'orca/testing'
import type { WikiState } from './protocol'
import * as panel from './panel'

function makeState(overrides: Partial<WikiState> = {}): WikiState {
  return {
    workspace: { id: 'ws-1', name: 'sample', branch: 'main', path: '/tmp/sample' },
    status: 'ready',
    language: 'zh',
    languages: ['zh'],
    template: 'architecture',
    pages: [
      { path: 'content/overview.md', title: 'Overview', edited: false, bytes: 42, modifiedAt: 1 },
      {
        path: 'content/architecture.md',
        title: 'Architecture',
        edited: false,
        bytes: 64,
        modifiedAt: 2
      }
    ],
    changedFiles: [],
    head: 'abc123',
    generating: null,
    lastGeneratedAt: 1,
    ...overrides
  }
}

function hostFor(state: WikiState) {
  return mockHost({
    requests: {
      'wiki.state': state,
      'wiki.generate': {
        terminalId: 'term-1',
        state: makeState({
          status: 'generating',
          generating: { terminalId: 'term-1', startedAt: 1000, kind: 'full' }
        })
      },
      'wiki.openPage': { opened: true }
    }
  })
}

test('shows empty state and dispatches generation for a missing wiki', async () => {
  const state = makeState({ status: 'missing', pages: [], template: null, lastGeneratedAt: null })
  const host = hostFor(state)
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: /No Repo Wiki yet/ }))
  assert.equal(view.errors.length, 0)
  assert.equal(view.refusals.length, 0)

  await view.press({ text: 'Generate wiki' })

  const requests = host.callsOf('plugin.request') as { name: string; input?: unknown }[]
  const generateCall = requests.find((call) => call.name === 'wiki.generate')
  assert.ok(generateCall)
  assert.deepEqual(generateCall?.input, { kind: 'full' })
  assert.ok(view.find({ text: /Agent is generating the wiki/ }))

  await view.unmount()
})

test('lists pages and opens the clicked page without inline preview', async () => {
  const state = makeState()
  const host = hostFor(state)
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: /Pages \(2\)/ }))
  assert.ok(view.find({ text: /content\/overview\.md/ }))
  assert.equal(view.find({ text: /Overview body text/ }), null)

  await view.press({ label: 'Architecture' })

  const requests = host.callsOf('plugin.request') as { name: string; input?: unknown }[]
  assert.equal(requests.filter((call) => call.name === 'wiki.page').length, 0)
  const openCalls = requests.filter((call) => call.name === 'wiki.openPage')
  assert.ok(openCalls.some((call) => (call.input as { path?: string })?.path === 'content/architecture.md'))

  await view.unmount()
})

test('shows stale changes and regenerates stale pages', async () => {
  const state = makeState({
    status: 'stale',
    changedFiles: ['src/api.ts', 'src/ui.tsx']
  })
  const host = hostFor(state)
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: /2 files changed since last generation/ }))
  assert.ok(view.find({ text: /src\/api\.ts/ }))

  await view.press({ text: 'Regenerate stale pages' })

  const requests = host.callsOf('plugin.request') as { name: string; input?: unknown }[]
  const generateCall = requests.find((call) => call.name === 'wiki.generate')
  assert.deepEqual(generateCall?.input, { kind: 'stale' })

  await view.unmount()
})

test('marks manually edited pages and reacts to worker events', async () => {
  const state = makeState({
    pages: [
      { path: 'content/overview.md', title: 'Overview', edited: true, bytes: 42, modifiedAt: 1 },
      {
        path: 'content/architecture.md',
        title: 'Architecture',
        edited: false,
        bytes: 64,
        modifiedAt: 2
      }
    ]
  })
  const host = mockHost({
    requests: {
      'wiki.state': state
    }
  })
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: /content\/overview\.md · edited/ }))

  await view.post('wiki.state', makeState({ status: 'stale', changedFiles: ['src/app.ts'] }))
  assert.ok(view.find({ text: /1 file changed since last generation/ }))
  assert.ok(view.find({ text: /src\/app\.ts/ }))

  await view.unmount()
})
