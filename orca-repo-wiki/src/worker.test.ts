import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import * as worker from './worker'

const WORKSPACE_ID = 'ws-1'

function run(cwd: string, args: string[]): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    execFile(
      'git',
      args,
      { cwd, timeout: 10000, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) reject(new Error(`${error.message} ${stderr}`))
        else resolvePromise()
      }
    )
  })
}

async function initRepo(): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), 'repo-wiki-orca-'))
  await run(repo, ['init', '-q'])
  await run(repo, ['config', 'user.email', 'repo-wiki@example.com'])
  await run(repo, ['config', 'user.name', 'Repo Wiki Test'])
  await run(repo, ['config', 'commit.gpgsign', 'false'])
  return repo
}

async function seedWiki(repo: string): Promise<void> {
  const wiki = join(repo, '.qoder', 'repowiki')
  await mkdir(join(wiki, 'zh', 'content'), { recursive: true })
  await mkdir(join(wiki, 'zh', 'meta'), { recursive: true })
  await writeFile(
    join(wiki, 'wiki_plan.yaml'),
    'version: 1\nrepowiki:\n  template: architecture\nscope:\n  include: []\n',
    'utf8'
  )
  await writeFile(
    join(wiki, 'zh', 'content', 'overview.md'),
    '# Overview\n\nInitial overview body.\n',
    'utf8'
  )
  await writeFile(
    join(wiki, 'zh', 'content', 'architecture.md'),
    '# Architecture\n\nInitial architecture body.\n',
    'utf8'
  )
  await writeFile(
    join(wiki, 'zh', 'meta', 'repowiki-metadata.json'),
    JSON.stringify({ version: 1, pages: [] }),
    'utf8'
  )
  await mkdir(join(repo, 'src'), { recursive: true })
  await writeFile(join(repo, 'src', 'main.ts'), 'export const main = 1\n', 'utf8')
}

async function commitAll(repo: string, message: string): Promise<void> {
  await run(repo, ['add', '-A'])
  await run(repo, ['commit', '-qm', message])
}

function hostFor(repo: string, extra: Record<string, unknown> = {}) {
  return mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: WORKSPACE_ID,
        branch: 'main',
        displayName: 'sample',
        terminals: []
      },
      'workspace.list': {
        workspaces: [
          {
            id: WORKSPACE_ID,
            kind: 'folder',
            name: 'sample',
            path: repo,
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'agent.launch': { terminalId: 'term-1' },
      'editor.open': { opened: true },
      ...extra
    }
  })
}

test('reports missing wiki when workspace has none', async () => {
  const repo = await initRepo()
  try {
    await writeFile(join(repo, 'README.md'), '# Empty\n', 'utf8')
    const workerHandle = await mountWorker(worker, { host: hostFor(repo) })
    const state = await workerHandle.request('wiki.state')
    assert.equal(state.status, 'missing')
    assert.equal(state.workspace?.id, WORKSPACE_ID)
    assert.deepEqual(state.pages, [])
    await workerHandle.deactivate()
  } finally {
    await rm(repo, { recursive: true, force: true })
  }
})

test('copies the main worktree wiki into a newly created linked worktree', async () => {
  const repo = await initRepo()
  const linkedHolder = await mkdtemp(join(tmpdir(), 'repo-wiki-linked-'))
  await rm(linkedHolder, { recursive: true, force: true })
  try {
    await writeFile(join(repo, 'README.md'), '# Sample\n', 'utf8')
    await commitAll(repo, 'init')
    await seedWiki(repo)
    await run(repo, ['worktree', 'add', '-q', '-b', 'feature', linkedHolder])
    const host = hostFor(linkedHolder)
    const workerHandle = await mountWorker(worker, { host })

    const state = await workerHandle.request('wiki.state')
    assert.equal(state.status, 'ready')
    assert.equal(state.language, 'zh')
    assert.deepEqual(
      state.pages.map((page) => page.path),
      ['content/architecture.md', 'content/overview.md']
    )
    const copied = await readFile(
      join(linkedHolder, '.qoder', 'repowiki', 'zh', 'content', 'overview.md'),
      'utf8'
    )
    assert.match(copied, /Initial overview body/)

    await workerHandle.deactivate()
  } finally {
    await rm(linkedHolder, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('reads pages, protects manual edits and detects staleness', async () => {
  const repo = await initRepo()
  try {
    await seedWiki(repo)
    await commitAll(repo, 'init wiki')
    const host = hostFor(repo)
    const workerHandle = await mountWorker(worker, { host })

    const ready = await workerHandle.request('wiki.state')
    assert.equal(ready.status, 'ready')
    assert.equal(ready.language, 'zh')
    assert.equal(ready.template, 'architecture')
    assert.deepEqual(
      ready.pages.map((page) => page.path),
      ['content/architecture.md', 'content/overview.md']
    )
    assert.equal(ready.pages[1].title, 'Overview')
    assert.ok(ready.head)

    const page = await workerHandle.request('wiki.page', { path: 'content/overview.md' })
    assert.match(page.content, /Initial overview body/)
    assert.equal(page.edited, false)

    await assert.rejects(
      workerHandle.request('wiki.page', { path: '../wiki_plan.yaml' }),
      (error: unknown) => (error as { code?: string }).code === 'invalid_params'
    )

    await writeFile(
      join(repo, '.qoder', 'repowiki', 'zh', 'content', 'overview.md'),
      '# Overview\n\nUser edited overview.\n',
      'utf8'
    )
    const editedState = await workerHandle.request('wiki.refresh')
    const overview = editedState.pages.find((item) => item.path === 'content/overview.md')
    assert.equal(overview?.edited, true)
    assert.equal(editedState.status, 'ready')

    await writeFile(join(repo, 'src', 'feature.ts'), 'export const feature = true\n', 'utf8')
    const stale = await workerHandle.request('wiki.refresh')
    assert.equal(stale.status, 'stale')
    assert.deepEqual(stale.changedFiles, ['src/feature.ts'])

    await workerHandle.request('wiki.openPage', { path: 'content/architecture.md' })
    const openCalls = host.callsOf('editor.open') as { path?: string }[]
    assert.equal(openCalls.length, 1)
    assert.match(openCalls[0].path ?? '', /\.qoder\/repowiki\/zh\/content\/architecture\.md$/)

    await workerHandle.deactivate()
  } finally {
    await rm(repo, { recursive: true, force: true })
  }
})

function agentList(polls: { count: number }, sequence: string[]) {
  return () => {
    polls.count += 1
    const state = sequence[Math.min(polls.count - 1, sequence.length - 1)]
    return {
      agents: [
        {
          terminalId: 'term-1',
          title: '◇ Qoder CLI',
          agent: 'qoder',
          state,
          stateStartedAt: Date.now(),
          sessionId: null,
          task: null
        }
      ]
    }
  }
}

test('dispatches generation, submits qoder prompt and finishes on agent done event', async () => {
  const repo = await initRepo()
  try {
    await seedWiki(repo)
    await commitAll(repo, 'init wiki')
    const polls = { count: 0 }
    const host = hostFor(repo, {
      'agents.list': agentList(polls, ['done', 'done', 'working']),
      'terminal.sendText': { accepted: true }
    })
    const workerHandle = await mountWorker(worker, { host })

    const started = await workerHandle.request('wiki.generate', {})
    assert.equal(started.terminalId, 'term-1')
    assert.equal(started.state.status, 'generating')
    assert.equal(started.state.generating?.terminalId, 'term-1')
    assert.equal(started.state.generating?.kind, 'full')
    assert.ok(started.state.generating?.submittedAt)
    assert.ok(started.state.generating?.workingAt)

    const launchCalls = host.callsOf('agent.launch') as {
      workspaceId?: string
      agent?: string
      prompt?: string
    }[]
    assert.equal(launchCalls.length, 1)
    assert.equal(launchCalls[0].workspaceId, WORKSPACE_ID)
    assert.equal(launchCalls[0].agent, 'qoder')
    const prompt = launchCalls[0].prompt ?? ''
    assert.match(prompt, /\.qoder\/repowiki\/wiki_plan\.yaml/)
    assert.match(prompt, /generation-guide\.md/)
    assert.ok(prompt.length <= 4096, `agent.launch prompt over budget: ${prompt.length}`)
    const guide = await readFile(join(repo, '.qoder', 'repowiki', '.orca', 'generation-guide.md'), 'utf8')
    assert.match(guide, /schema_version: 1/)
    assert.match(guide, /repowiki:\n\s+template: architecture/)

    const sendCalls = host.callsOf('terminal.sendText') as {
      terminalId?: string
      text?: string
      enter?: boolean
    }[]
    assert.equal(sendCalls.length, 1)
    assert.equal(sendCalls[0].terminalId, 'term-1')
    assert.equal(sendCalls[0].text, '\r')
    assert.equal(sendCalls[0].enter, false)

    await assert.rejects(
      workerHandle.request('wiki.generate', {}),
      (error: unknown) => (error as { code?: string }).code === 'conflict'
    )

    await workerHandle.emit('agent.status.changed', {
      workspaceId: WORKSPACE_ID,
      workspaceListId: WORKSPACE_ID,
      paneKey: 'pane-1',
      terminalId: 'term-1',
      state: 'done',
      receivedAt: Date.now()
    })

    const finished = await workerHandle.request('wiki.state')
    assert.equal(finished.status, 'ready')
    assert.equal(finished.generating, null)
    assert.ok(finished.lastGeneratedAt)
    assert.ok(host.callsOf('notifications.show').length >= 1)
    const lastPost = workerHandle.posts[workerHandle.posts.length - 1]
    assert.equal(lastPost.event, 'wiki.state')

    await workerHandle.deactivate()
  } finally {
    await rm(repo, { recursive: true, force: true })
  }
})

test('ignores a done event from before the agent started working', async () => {
  const repo = await initRepo()
  try {
    await seedWiki(repo)
    await commitAll(repo, 'init wiki')
    const polls = { count: 0 }
    const host = hostFor(repo, {
      'agents.list': agentList(polls, ['done', 'working']),
      'terminal.sendText': { accepted: true }
    })
    const workerHandle = await mountWorker(worker, { host })

    const started = await workerHandle.request('wiki.generate', {})
    assert.ok(started.state.generating?.workingAt)
    const lastGeneratedAt = started.state.lastGeneratedAt

    await workerHandle.emit('agent.status.changed', {
      workspaceId: WORKSPACE_ID,
      workspaceListId: WORKSPACE_ID,
      paneKey: 'pane-1',
      terminalId: 'term-1',
      state: 'done',
      receivedAt: started.state.generating?.startedAt ?? 0
    })

    const stillGenerating = await workerHandle.request('wiki.state')
    assert.equal(stillGenerating.status, 'generating')
    assert.equal(stillGenerating.generating?.terminalId, 'term-1')
    assert.equal(stillGenerating.lastGeneratedAt, lastGeneratedAt)
    assert.equal(host.callsOf('notifications.show').length, 0)

    await workerHandle.deactivate()
  } finally {
    await rm(repo, { recursive: true, force: true })
  }
})

test('clears generating state and reports an actionable error when submit fails', async () => {
  const repo = await initRepo()
  try {
    await seedWiki(repo)
    await commitAll(repo, 'init wiki')
    const polls = { count: 0 }
    const host = hostFor(repo, {
      'agents.list': agentList(polls, ['done']),
      'terminal.sendText': () => {
        throw hostError('action_failed', 'terminal is outside the active worktree')
      }
    })
    const workerHandle = await mountWorker(worker, { host })

    await assert.rejects(
      workerHandle.request('wiki.generate', {}),
      (error: unknown) =>
        (error as { code?: string }).code === 'action_failed' &&
        /workspace focus changed/i.test((error as Error).message)
    )

    const state = await workerHandle.request('wiki.state')
    assert.equal(state.status, 'ready')
    assert.equal(state.generating, null)
    assert.equal(host.callsOf('notifications.show').length, 0)

    await workerHandle.deactivate()
  } finally {
    await rm(repo, { recursive: true, force: true })
  }
})

test('reports no workspace when none is focused', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': null,
      'workspace.list': { workspaces: [], truncated: false }
    }
  })
  const workerHandle = await mountWorker(worker, { host })
  const state = await workerHandle.request('wiki.state')
  assert.equal(state.workspace, null)
  assert.equal(state.status, 'missing')
  await assert.rejects(
    workerHandle.request('wiki.generate', {}),
    (error: unknown) => (error as { code?: string }).code === 'invalid_params'
  )
  await workerHandle.deactivate()
})
