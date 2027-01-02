import { execFile } from 'node:child_process'
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import * as worker from './worker'

const WORKSPACE_ID = 'ws-1'

/** 宿主会把面板答案过一遍 zod 的 json()，任何 undefined 值都会让视角直接报 "answered with a non-JSON value" */
function nonJsonSlots(value: unknown, at = 'answer', seen = new WeakSet<object>()): string[] {
  if (value === undefined) return [`${at} 是 undefined`]
  if (value === null || typeof value !== 'object') return []
  if (seen.has(value)) return []
  seen.add(value)
  return Object.entries(value as Record<string, unknown>).flatMap(([key, item]) => nonJsonSlots(item, `${at}.${key}`, seen))
}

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

function gitText(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    execFile('git', args, { cwd, timeout: 10000, windowsHide: true }, (error, stdout) => {
      if (error) reject(new Error(error.message))
      else resolvePromise(stdout.trim())
    })
  })
}

/** 官方 metadata 要有 wiki_catalogs 与 wiki_repo.last_commit_id，缺一页文件层都报"读取失败" */
async function stampOfficialMeta(repo: string, lang = 'zh'): Promise<void> {
  const head = await gitText(repo, ['rev-parse', 'HEAD'])
  const file = join(repo, '.qoder', 'repowiki', lang, 'meta', 'repowiki-metadata.json')
  await writeFile(
    file,
    JSON.stringify({
      wiki_repo: {
        id: 'r-fake',
        name: 'repo-wiki-fixture',
        last_commit_id: head,
        last_commit_update: '2027-01-01T00:00:00.000Z'
      },
      wiki_catalogs: [
        { id: 'c_overview', name: 'overview', description: 'Overview', parent_id: '', dependent_files: 'src/main.ts' },
        { id: 'c_arch', name: 'architecture', description: 'Architecture', parent_id: '', dependent_files: 'src/main.ts' }
      ],
      wiki_items: [{ catalog_id: 'c_overview' }, { catalog_id: 'c_arch' }]
    }),
    'utf8'
  )
}

async function commitAll(repo: string, message: string): Promise<void> {
  await run(repo, ['add', '-A'])
  await run(repo, ['commit', '-qm', message])
}

function hostFor(repo: string, extra: Record<string, unknown> = {}, options: Record<string, unknown> = {}) {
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
    },
    ...options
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

// Task 21：团队上传/下载经 `qoder wiki sync`；上传必须先确认，下载成功后要重扫该仓。
test('team sync refuses an unconfirmed upload and rescans after a download', async () => {
  const repo = await initRepo()
  const scratch = await mkdtemp(join(tmpdir(), 'repo-wiki-team-'))
  const log = join(scratch, 'calls.log')
  let cli: { dir: string; file: string } | null = null
  try {
    await seedWiki(repo)
    await commitAll(repo, 'init wiki')
    await stampOfficialMeta(repo)
    cli = await fakeCli([
      'if [ "$1" = "--version" ]; then echo "fake-qoder 9.9.9"; exit 0; fi',
      `echo "$*" >> "${log}"`,
      `for arg in "$@"; do if [ "$arg" = "download" ]; then printf '# Team\\n' > "${repo}/.qoder/repowiki/zh/content/team.md"; fi; done`,
      'exit 0'
    ].join('\n'))
    // 关掉"生成后自动上传"，团队上传才只剩显式确认这一条放行路径
    const host = hostFor(repo, {}, { settings: { wikiCliCommand: cli.file, uploadAfterGenerate: false } })
    const workerHandle = await mountWorker(worker, { host })
    await workerHandle.request('wiki.state')

    const cold = await workerHandle.request('wiki.exchange', { action: 'upload' })
    assert.equal(cold.ok, false)
    assert.match(cold.message, /确认/)
    assert.deepEqual((await readdir(scratch)).filter((n) => n === 'calls.log'), [], '未经确认不该起进程')

    const up = await workerHandle.request('wiki.exchange', { action: 'upload', confirmed: true })
    assert.equal(up.ok, true, up.message)
    assert.match(
      await readFile(log, 'utf8'),
      /wiki sync --repo .* upload --branch main --language zh/
    )

    const down = await workerHandle.request('wiki.exchange', { action: 'download' })
    assert.equal(down.ok, true, down.message)
    const state = await workerHandle.request('wiki.state')
    assert.equal(
      state.pages.some((page) => page.path === 'content/team.md'),
      true,
      '下载后要重扫文件层'
    )

    await workerHandle.deactivate()
  } finally {
    if (cli) await rm(cli.dir, { recursive: true, force: true })
    await rm(scratch, { recursive: true, force: true })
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

// Task 22：页面编辑——只放过 <lang>/content 下的 Markdown，写入前把原文快照进 snapshot 键。
test('saves page bodies and refuses anything but content markdown', async () => {
  const repo = await initRepo()
  try {
    await seedWiki(repo)
    await commitAll(repo, 'init wiki')
    await stampOfficialMeta(repo)
    const polls = { count: 0 }
    const host = hostFor(repo, {
      'agents.list': agentList(polls, ['done', 'done', 'working']),
      'terminal.sendText': { accepted: true }
    })
    const workerHandle = await mountWorker(worker, { host })
    await workerHandle.request('wiki.state')

    for (const bad of [
      'wiki_plan.yaml',
      '../wiki_plan.yaml',
      'meta/repowiki-metadata.json',
      'zh/meta/repowiki-metadata.json',
      'content/overview.txt',
      'content/.export-hash',
      '/etc/passwd',
      'en/content/overview.md',
      'content/../../escape.md'
    ]) {
      await assert.rejects(
        workerHandle.request('wiki.savePage', { path: bad, content: '# x\n' }),
        (error: unknown) => (error as { code?: string }).code === 'invalid_params',
        `${bad} 不该被当成可编辑正文`
      )
    }
    assert.equal(host.callsOf('editor.open').length, 0, '被拒的写请求不该走到宿主')

    const saved = await workerHandle.request('wiki.savePage', {
      path: 'content/overview.md',
      nodeId: 'c_overview',
      content: '# Overview\n\n人工改写过。\n'
    })
    assert.equal(saved.saved, true, saved.message)
    assert.match(
      await readFile(join(repo, '.qoder', 'repowiki', 'zh', 'content', 'overview.md'), 'utf8'),
      /人工改写过/
    )
    const snapshot = (host.data().storage as Record<string, Record<string, unknown>>)['snapshot:ws-1']
    const backups = snapshot.backups as Record<string, string>
    assert.match(backups['backup:c_overview'], /Initial overview body/, '写入前要留原文快照')
    const state = await workerHandle.request('wiki.state')
    assert.equal(
      state.pages.find((page) => page.path === 'content/overview.md')?.edited,
      true,
      '插件自己写的正文也算人工编辑'
    )

    // 编辑过的页面必须进兜底 Agent 的保护清单，否则生成会把手工内容冲掉
    await workerHandle.request('wiki.generate', {})
    const launch = (host.callsOf('agent.launch') as { prompt?: string }[])[0]
    assert.match(launch?.prompt ?? '', /不得覆盖/)
    assert.match(launch?.prompt ?? '', /content\/overview\.md/)

    await workerHandle.deactivate()
  } finally {
    await rm(repo, { recursive: true, force: true })
  }
})

test('assertEditableRelPath keeps page paths inside content markdown only', () => {
  assert.equal(worker.assertEditableRelPath('content/overview.md', 'zh'), 'content/overview.md')
  assert.equal(worker.assertEditableRelPath('zh/content/子目录/部署.md', 'zh'), 'content/子目录/部署.md')
  assert.equal(worker.assertEditableRelPath('zh\\content\\overview.md', 'zh'), 'content/overview.md')
  assert.equal(worker.assertEditableRelPath('zh/content/overview.md', 'en'), null)
  assert.equal(worker.assertEditableRelPath('content/deep/x.md', 'zh'), 'content/deep/x.md')
  for (const bad of ['', 'content', 'content/x', 'content/x.txt', 'meta/a.md', '../content/a.md', '/content/a.md']) {
    assert.equal(worker.assertEditableRelPath(bad, 'zh'), null, `${bad} 必须被拒`)
  }
})

// Task 23：本地作用计数——读正文/卡片算查看，派发或重新生成才算用作上下文。
test('counts local page and card effects', async () => {
  const repo = await initRepo()
  try {
    await seedWiki(repo)
    await commitAll(repo, 'init wiki')
    await stampOfficialMeta(repo)
    await cp(
      new URL('../test/fixtures/official-repo', import.meta.url).pathname,
      repo,
      { recursive: true }
    )
    const polls = { count: 0 }
    const host = hostFor(repo, {
      'agents.list': agentList(polls, ['done', 'done', 'working']),
      'terminal.sendText': { accepted: true }
    })
    const workerHandle = await mountWorker(worker, { host })
    await workerHandle.request('wiki.state')

    // 面板按目录树节点读正文，计数键要跟重生成用的是同一个 relPath
    await workerHandle.request('wiki.page', { repo, lang: 'zh', nodeId: 'c_overview' })
    await workerHandle.request('wiki.page', { repo, lang: 'zh', nodeId: 'c_overview' })
    await workerHandle.request('wiki.card', { path: repo, lang: 'zh', cardId: 'card-overview' })
    const regen = await workerHandle.request('wiki.regeneratePage', { path: repo, lang: 'zh', nodeId: 'c_overview' })
    assert.ok(regen.dispatched, `单页重生成没有派发：${regen.reason}`)

    const state = await workerHandle.request('wiki.state')
    assert.deepEqual(
      state.effects?.['page:content/概述.md'],
      { views: 2, usedInPrompt: 1, lastAt: state.effects['page:content/概述.md'].lastAt }
    )
    assert.ok(state.effects?.['page:content/概述.md'].lastAt > 0)
    assert.equal(state.effects?.['card:card-overview']?.views, 1)
    assert.equal(state.effects?.['card:card-overview']?.usedInPrompt, 0)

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
    assert.match(prompt, /goal:/)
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

test('closes the terminal and reports agent state when the agent never becomes ready', async () => {
  const calls: { method: string; args?: Record<string, unknown> }[] = []
  const orca = {
    host: {
      has: (method: string) => method === 'terminal.close',
      call: async (method: string, args: Record<string, unknown> = {}) => {
        calls.push({ method, args })
        if (method === 'agents.list') {
          return { agents: [{ terminalId: 'term-other', agent: 'claude', state: 'working' }] }
        }
        if (method === 'terminal.close') return { closed: true }
        throw new Error(`unexpected host call: ${method}`)
      }
    },
    log: () => {}
  } as unknown as Parameters<typeof worker.submitPromptWhenReady>[0]

  await assert.rejects(
    worker.submitPromptWhenReady(orca, WORKSPACE_ID, 'term-1', 'qoder', {
      readyTimeoutMs: 100,
      pollMs: 10
    }),
    (error: unknown) =>
      (error as { code?: string }).code === 'action_failed' &&
      /qoder/.test((error as Error).message) &&
      /did not become ready/.test((error as Error).message) &&
      /not registered/.test((error as Error).message) &&
      /claude\[term-other\]=working/.test((error as Error).message)
  )

  const closes = calls.filter((item) => item.method === 'terminal.close')
  assert.equal(closes.length, 1)
  assert.equal(closes[0].args?.terminalId, 'term-1')
})

test('reports empty agent state when timing out without any registered agent session', async () => {
  const orca = {
    host: {
      has: (method: string) => method === 'terminal.close',
      call: async (method: string) => (method === 'agents.list' ? { agents: [] } : {})
    },
    log: () => {}
  } as unknown as Parameters<typeof worker.submitPromptWhenReady>[0]

  await assert.rejects(
    worker.submitPromptWhenReady(orca, WORKSPACE_ID, 'term-2', 'qoder', {
      readyTimeoutMs: 50,
      pollMs: 10
    }),
    (error: unknown) =>
      /no agent sessions/.test((error as Error).message) && /term-2/.test((error as Error).message)
  )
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

// Task 13：生产者选择——配了 CLI 走 CLI，没配才走 Agent 兜底，关掉兜底就直接报错。
async function fakeCli(body: string): Promise<{ dir: string; file: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'repo-wiki-cli-'))
  const file = join(dir, 'fake-qoder.sh')
  await writeFile(file, `#!/bin/sh\n${body}\n`, 'utf8')
  await chmod(file, 0o755)
  return { dir, file }
}

test('routes generation to the qoder wiki CLI instead of the agent', async () => {
  const repo = await initRepo()
  let cli: { dir: string; file: string } | null = null
  try {
    await seedWiki(repo)
    await commitAll(repo, 'init wiki')
    cli = await fakeCli([
      'if [ "$1" = "--version" ]; then echo "fake-qoder 9.9.9"; exit 0; fi',
      'echo \'{"level":"step","category":"content","message":"生成正文","data":{"stage":"content","index":2,"total":5}}\'',
      'exec sleep 30'
    ].join('\n'))
    const host = hostFor(repo, {}, { settings: { wikiCliCommand: cli.file } })
    const workerHandle = await mountWorker(worker, { host })

    const started = await workerHandle.request('wiki.generate', {})
    assert.equal(started.terminalId, null)
    assert.equal(started.state.status, 'generating')
    assert.equal(started.state.generating, null)
    assert.equal(host.callsOf('agent.launch').length, 0)
    assert.equal(host.callsOf('terminal.sendText').length, 0)

    // 运行态是共享的：worker 重启后这条运行会被判成 interrupted，而不是永远转圈
    await assert.rejects(
      workerHandle.request('wiki.generate', {}),
      (error: unknown) => (error as { code?: string }).code === 'conflict'
    )

    await workerHandle.deactivate()
  } finally {
    if (cli) await rm(cli.dir, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('refuses generation when the agent fallback is turned off', async () => {
  const repo = await initRepo()
  try {
    await seedWiki(repo)
    await commitAll(repo, 'init wiki')
    const host = hostFor(repo, {}, { settings: { fallbackToAgent: false } })
    const workerHandle = await mountWorker(worker, { host })

    await assert.rejects(
      workerHandle.request('wiki.generate', {}),
      (error: unknown) =>
        (error as { code?: string }).code === 'action_failed' &&
        /qoder CLI/.test((error as Error).message)
    )
    assert.equal(host.callsOf('agent.launch').length, 0)
    const state = await workerHandle.request('wiki.state')
    assert.equal(state.status, 'ready')
    await workerHandle.deactivate()
  } finally {
    await rm(repo, { recursive: true, force: true })
  }
})

test('regenerates one page with only that page dependent files', async () => {
  const repo = await initRepo()
  try {
    await seedWiki(repo)
    await writeFile(join(repo, 'src', 'overview.ts'), 'export const overview = 1\n', 'utf8')
    await writeFile(join(repo, 'src', 'other.ts'), 'export const other = 1\n', 'utf8')
    await commitAll(repo, 'init wiki')
    const polls = { count: 0 }
    const host = hostFor(
      repo,
      {
        'agents.list': agentList(polls, ['done', 'done', 'working']),
        'terminal.sendText': { accepted: true }
      }
    )
    const workerHandle = await mountWorker(worker, { host })

    const result = await worker.regeneratePage({
      path: repo,
      lang: 'zh',
      node: {
        id: 'c1',
        parentId: null,
        ordinal: 0,
        sectionName: '概述',
        title: '概述',
        relPath: 'content/概述.md',
        dependentFiles: ['src/overview.ts'],
        relatedCommits: [],
        depth: 0,
        hasChildren: false
      },
      current: '# 概述\n\n旧正文：写了已经作废的启动方式。'
    })

    assert.equal(result.dispatched, true)
    assert.equal(result.reason, null)
    const launchCalls = host.callsOf('agent.launch') as { prompt?: string }[]
    assert.equal(launchCalls.length, 1)
    const prompt = launchCalls[0].prompt ?? ''
    assert.match(prompt, /src\/overview\.ts/)
    assert.match(prompt, /content\/概述\.md/)
    assert.match(prompt, /保留其他页面不改动/)
    assert.doesNotMatch(prompt, /src\/other\.ts/)
    assert.ok(prompt.length <= 4096, `agent.launch prompt over budget: ${prompt.length}`)

    const state = await workerHandle.request('wiki.state')
    assert.equal(state.status, 'generating')

    await workerHandle.deactivate()
  } finally {
    await rm(repo, { recursive: true, force: true })
  }
})

test('does not dispatch a page regeneration when the fallback is off', async () => {
  const repo = await initRepo()
  try {
    await seedWiki(repo)
    await commitAll(repo, 'init wiki')
    const host = hostFor(repo, {}, { settings: { fallbackToAgent: false } })
    const workerHandle = await mountWorker(worker, { host })

    const result = await worker.regeneratePage({
      path: repo,
      lang: 'zh',
      node: {
        id: 'c1',
        parentId: null,
        ordinal: 0,
        sectionName: '概述',
        title: '概述',
        relPath: 'content/概述.md',
        dependentFiles: ['src/main.ts'],
        relatedCommits: [],
        depth: 0,
        hasChildren: false
      },
      current: '# 概述\n'
    })

    assert.equal(result.dispatched, false)
    assert.match(result.reason ?? '', /qoder CLI/)
    assert.equal(host.callsOf('agent.launch').length, 0)
    const state = await workerHandle.request('wiki.state')
    assert.equal(state.status, 'ready')
    await workerHandle.deactivate()
  } finally {
    await rm(repo, { recursive: true, force: true })
  }
})

// 夹具复制到 git 仓外：否则 scanRepo 探到的是本仓库的 HEAD 与工作区状态，状态会随提交历史漂移
test('home, pin and the single-repo state read the official file layer', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'repo-wiki-home-'))
  const fixture = join(sandbox, 'official-repo')
  await cp(new URL('../test/fixtures/official-repo', import.meta.url).pathname, fixture, { recursive: true })
  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: WORKSPACE_ID,
        branch: 'main',
        displayName: 'official-repo',
        terminals: []
      },
      'workspace.list': {
        workspaces: [
          { id: WORKSPACE_ID, kind: 'worktree', name: 'official-repo', path: fixture, branch: 'main', hostId: 'local' }
        ],
        truncated: false
      }
    }
  })
  const workerHandle = await mountWorker(worker, { host })

  const home = await workerHandle.request('wiki.home')
  assert.equal(home.repos.length, 1)
  assert.equal(home.repos[0].name, 'official-repo')
  assert.equal(home.repos[0].wiki.pageCount, 4)
  assert.equal(home.repos[0].cards.status, 'ready')
  assert.equal(home.repos[0].cardCount, 7)
  assert.equal(home.repos[0].pinned, false)
  // 实测：本机 qodercli 没有 wiki 子命令，未配置 CLI 时首页必须如实报"不可用"
  assert.equal(home.cli.available, false)
  assert.equal(home.scanning, false)

  const pinned = await workerHandle.request('wiki.pin', { path: fixture, pinned: true })
  assert.equal(pinned.repos[0].pinned, true)
  const unpinned = await workerHandle.request('wiki.pin', { path: fixture, pinned: false })
  assert.equal(unpinned.repos[0].pinned, false)

  const state = await workerHandle.request('wiki.state', { path: fixture })
  assert.equal(state.summary?.wiki.status, 'ready')
  assert.equal(state.summary?.cardModuleCount, 4)
  assert.deepEqual(state.domains, { wiki: 'ready', cards: 'ready' })
  assert.equal(state.run, null)

  const page = await workerHandle.request('wiki.page', { path: 'content/概述.md' })
  assert.equal(page.truncated, false)
  assert.match(page.content, /项目概览/)
  assert.equal(page.nonStandard, false)
  assert.equal(page.nodeId, 'c_overview')
  assert.deepEqual(page.dependentFiles, ['README.md', 'pom.xml'])

  const big = await workerHandle.request('wiki.page', { path: 'content/架构设计/架构设计.md' })
  assert.equal(big.truncated, false)

  await workerHandle.deactivate()
  await rm(sandbox, { recursive: true, force: true })
})

test('the page tree, empty directory nodes and guarded source opens', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'repo-wiki-tree-'))
  const fixture = join(sandbox, 'official-repo')
  const dirOnly = join(sandbox, 'dir-only-repo')
  await cp(new URL('../test/fixtures/official-repo', import.meta.url).pathname, fixture, { recursive: true })
  await mkdir(join(dirOnly, '.qoder', 'repowiki', 'zh', 'meta'), { recursive: true })
  await writeFile(
    join(dirOnly, '.qoder', 'repowiki', 'zh', 'meta', 'repowiki-metadata.json'),
    JSON.stringify({
      wiki_repo: { id: 'r2', name: 'dir-only-repo', last_commit_id: 'abc' },
      wiki_catalogs: [
        { id: 'dir', name: '分组目录', description: '分组目录', dependent_files: 'README.md' },
        { id: 'leaf', name: '附录', description: '附录', parent_id: 'dir', dependent_files: 'CHANGELOG.md' }
      ]
    }),
    'utf8'
  )
  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: WORKSPACE_ID,
        branch: 'main',
        displayName: 'official-repo',
        terminals: []
      },
      'workspace.list': {
        workspaces: [
          { id: WORKSPACE_ID, kind: 'worktree', name: 'official-repo', path: fixture, branch: 'main', hostId: 'local' },
          { id: 'ws-2', kind: 'folder', name: 'dir-only-repo', path: dirOnly, branch: null, hostId: 'local' }
        ],
        truncated: false
      },
      'editor.open': { opened: true },
      'agent.launch': { terminalId: 'term-2' },
      'terminal.sendText': { accepted: true }
    }
  })
  const workerHandle = await mountWorker(worker, { host })

  const tree = await workerHandle.request('wiki.tree', { path: fixture })
  assert.deepEqual(
    tree.nodes.map((node) => node.id),
    ['c_overview', 'c_arch', 'c_common', 'c_redis']
  )
  assert.equal(tree.total, 4)
  assert.equal(tree.language, 'zh')
  assert.equal(tree.nonStandard, false)
  assert.equal(tree.truncated, false)
  assert.deepEqual(nonJsonSlots(tree), [], `wiki.tree 答案必须严格 JSON：${nonJsonSlots(tree).join(', ')}`)
  const arch = tree.nodes.find((node) => node.id === 'c_arch')
  assert.equal(arch.relPath, 'content/架构设计/架构设计.md')
  assert.equal(arch.hasChildren, true)
  const redis = tree.nodes.find((node) => node.id === 'c_redis')
  assert.equal(redis.parentId, 'c_common')
  assert.equal(redis.depth, 2)

  const byNode = await workerHandle.request('wiki.page', { nodeId: 'c_common', repo: fixture })
  assert.equal(byNode.path, 'content/架构设计/公共模块/公共模块.md')
  assert.match(byNode.content, /公共能力封装一览/)
  assert.equal(byNode.nodeId, 'c_common')
  assert.deepEqual(byNode.dependentFiles, ['src/common/redis.ts', 'src/common/log.ts'])
  assert.equal(byNode.emptyDir, false)

  // 纯目录/正文未生成的节点：只给空正文 + emptyDir，不报错
  const dirTree = await workerHandle.request('wiki.tree', { path: dirOnly })
  const dirNode = dirTree.nodes.find((node) => node.id === 'dir')
  assert.equal(dirNode.hasChildren, true)
  assert.equal(dirNode.relPath, 'content/分组目录/分组目录.md')
  const dirPage = await workerHandle.request('wiki.page', { nodeId: 'dir', repo: dirOnly })
  assert.equal(dirPage.emptyDir, true)
  assert.equal(dirPage.content, '')
  assert.equal(dirPage.title, '分组目录')
  assert.equal(dirPage.path, 'content/分组目录/分组目录.md')
  const leafPage = await workerHandle.request('wiki.page', { nodeId: 'leaf', repo: dirOnly })
  assert.equal(leafPage.emptyDir, true)
  assert.deepEqual(leafPage.dependentFiles, ['CHANGELOG.md'])

  await assert.rejects(
    workerHandle.request('wiki.page', { nodeId: 'ghost', repo: fixture }),
    (error: unknown) => (error as { code?: string }).code === 'invalid_params'
  )
  await assert.rejects(
    workerHandle.request('wiki.page', { path: 'content/../../evil.md', repo: fixture }),
    (error: unknown) => (error as { code?: string }).code === 'invalid_params'
  )

  await workerHandle.request('wiki.openFile', { file: 'src/common/redis.ts', repo: fixture })
  const opens = host.callsOf('editor.open') as { workspaceId?: string; path?: string }[]
  assert.equal(opens.length, 1)
  assert.equal(opens[0].path, 'src/common/redis.ts')
  assert.equal(opens[0].workspaceId, WORKSPACE_ID)
  await assert.rejects(
    workerHandle.request('wiki.openFile', { file: '../../etc/passwd', repo: fixture }),
    (error: unknown) => (error as { code?: string }).code === 'invalid_params'
  )
  await assert.rejects(
    workerHandle.request('wiki.openFile', { file: 'knowledge/zh/别的仓/概述.md', repo: fixture }),
    (error: unknown) => (error as { code?: string }).code === 'not_found'
  )
  assert.equal(host.callsOf('editor.open').length, 1, '仓里没有的文件不该发起 editor.open')

  // 页面正文按 node.relPath 从磁盘读，越界缓存进不来；派发走既有 Agent 路径
  const dispatched = await workerHandle.request('wiki.regeneratePage', {
    path: fixture,
    lang: 'zh',
    nodeId: 'c_common'
  })
  assert.equal(typeof dispatched.dispatched, 'boolean')
  assert.notEqual(dispatched.reason, '找不到该页面')

  await workerHandle.deactivate()
  await rm(sandbox, { recursive: true, force: true })
})

test('the knowledge-card view reads modules, card bodies and relations from the file layer', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'repo-wiki-cards-'))
  const fixture = join(sandbox, 'official-repo')
  const bare = join(sandbox, 'bare-repo')
  await cp(new URL('../test/fixtures/official-repo', import.meta.url).pathname, fixture, { recursive: true })
  await mkdir(join(bare, 'src'), { recursive: true })
  await writeFile(join(bare, 'README.md'), '# bare\n', 'utf8')
  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: WORKSPACE_ID,
        branch: 'main',
        displayName: 'official-repo',
        terminals: []
      },
      'workspace.list': {
        workspaces: [
          { id: WORKSPACE_ID, kind: 'worktree', name: 'official-repo', path: fixture, branch: 'main', hostId: 'local' },
          { id: 'ws-3', kind: 'folder', name: 'bare-repo', path: bare, branch: null, hostId: 'local' }
        ],
        truncated: false
      }
    }
  })
  const workerHandle = await mountWorker(worker, { host })

  const cards = await workerHandle.request('wiki.cards', { path: fixture })
  assert.equal(cards.language, 'zh')
  assert.equal(cards.status, 'ready')
  assert.equal(cards.commit, '9c1f5a7e3b8d42c6f0a1b2c3d4e5f60718293a4b')
  assert.deepEqual(
    cards.modules.map((module) => module.path).sort(),
    ['common', 'common/redis', 'missing', 'system']
  )
  assert.equal(cards.modules.find((module) => module.path === 'common').dirName, 'smartpark-common')
  assert.equal(cards.modules.find((module) => module.path === 'common/redis').parentPath, 'common')
  assert.equal(cards.cards.length, 5)
  assert.ok(cards.cards.some((card) => card.id === 'card-overview' && card.title === '公共模块概览'))
  assert.deepEqual(
    cards.repoCards.map((card) => card.cardType),
    ['overview', 'tech_stack']
  )
  // gone-module 没有 _module.yaml：坏项记在 scanErrors，不掀掉整个视角
  assert.equal(cards.scanErrors.length, 1)
  assert.match(cards.scanErrors[0], /gone-module/)
  assert.ok(cards.relations.some((rel) => rel.kind === 'version_of' && rel.reason === '同一能力的历史版本'))
  // gone-module 没有 kk_module_id：宁可不建 moduleId 键，也不能留 undefined 进答案
  assert.equal('moduleId' in cards.modules.find((module) => module.path === 'missing'), false)
  assert.deepEqual(nonJsonSlots(cards), [], `wiki.cards 答案必须严格 JSON：${nonJsonSlots(cards).join(', ')}`)

  const card = await workerHandle.request('wiki.card', { path: fixture, lang: 'zh', cardId: 'card-overview' })
  assert.equal(card.id, 'card-overview')
  assert.equal(card.title, '公共模块概览')
  assert.equal(card.cardType, 'overview')
  assert.equal(card.modulePath, 'common')
  assert.match(card.body, /公共模块/)
  assert.equal(card.body.includes('<!-- category:'), false, '类别锚点不进正文')
  assert.match(card.categoryLabel, /my_aspect/, '自定义锚点在 categoryLabel 呈现')
  // parents 只收能导航到的模块：unknown-target 这类悬空目标留在 relations 里
  assert.deepEqual(card.parents, ['system'])
  assert.deepEqual(card.children, ['common/redis'])
  assert.deepEqual(
    [...new Set(card.relations.map((rel) => rel.kind))].sort(),
    ['depends_on', 'related_to', 'similar_to', 'version_of']
  )
  assert.deepEqual(nonJsonSlots(card), [], `wiki.card 答案必须严格 JSON：${nonJsonSlots(card).join(', ')}`)

  await assert.rejects(
    workerHandle.request('wiki.card', { path: fixture, lang: 'zh', cardId: 'ghost-card' }),
    (error: unknown) => (error as { code?: string }).code === 'invalid_params'
  )

  const missing = await workerHandle.request('wiki.cards', { path: bare })
  assert.equal(missing.status, 'missing')
  assert.equal(missing.modules.length, 0)
  assert.equal(missing.cards.length, 0)
  assert.deepEqual(nonJsonSlots(missing), [], `wiki.cards 缺产物骨架也必须严格 JSON：${nonJsonSlots(missing).join(', ')}`)

  await workerHandle.deactivate()
  await rm(sandbox, { recursive: true, force: true })
})

test('the home view details the focused repo first and batches the rest', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'repo-wiki-home-'))
  const fixture = join(sandbox, 'official-repo')
  await cp(new URL('../test/fixtures/official-repo', import.meta.url).pathname, fixture, { recursive: true })
  const others: string[] = []
  for (let index = 0; index < 29; index += 1) {
    const path = join(sandbox, `repo-${index}`)
    await mkdir(path, { recursive: true })
    await writeFile(join(path, '.git'), 'gitdir: /elsewhere\n', 'utf8')
    others.push(path)
  }
  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: WORKSPACE_ID,
        branch: 'main',
        displayName: 'official-repo',
        terminals: []
      },
      'workspace.list': {
        workspaces: [
          { id: WORKSPACE_ID, kind: 'worktree', name: 'official-repo', path: fixture, branch: 'main', hostId: 'local' },
          ...others.map((path, index) => ({
            id: `ws-${index + 2}`,
            kind: 'folder',
            name: path.split('/').pop() ?? path,
            path,
            branch: null,
            hostId: 'local'
          }))
        ],
        truncated: false
      }
    }
  })
  const workerHandle = await mountWorker(worker, { host })

  const startedAt = Date.now()
  const home = await workerHandle.request('wiki.home')
  const elapsed = Date.now() - startedAt
  // Review Focus ⑤：30 仓首屏只详扫聚焦仓，其余排队（假 git 下也必须 < 300ms）
  assert.ok(elapsed < 300, `首屏耗时 ${elapsed}ms`)
  assert.equal(home.repos.length, 30)
  assert.deepEqual(
    home.repos.filter((repo) => repo.scanAt > 0).map((repo) => repo.name),
    ['official-repo']
  )
  assert.equal(home.repos.filter((repo) => repo.scanAt === 0).length, 29)
  assert.equal(home.scanning, true)

  const pinnedView = await workerHandle.request('wiki.pin', { path: others[3], pinned: true })
  assert.equal(pinnedView.repos[0].path, others[3])
  assert.equal(pinnedView.repos[0].pinned, true)

  const rescan = await workerHandle.request('wiki.rescan')
  assert.equal(rescan.repos.length, 30)
  assert.equal(rescan.repos.filter((repo) => repo.scanAt === 0).length, 0)
  assert.equal(rescan.scanning, false)
  assert.equal(rescan.repos[0].path, others[3], '固定仓排序在最前')

  const posts = workerHandle.posts.filter((post) => post.event === 'wiki.home')
  const batches = posts.map((post) => (post.payload as { repos: unknown[] }).repos.length)
  assert.ok(batches.every((count) => count >= 1), '每次事件至少带一个条目')
  for (const post of posts) {
    const payload = post.payload as { cli?: { available?: boolean } }
    assert.equal(
      typeof payload.cli?.available,
      'boolean',
      '推送体必须带 cli：漏了会把面板 home.cli 变成 undefined，整页渲染崩掉'
    )
  }
  // 禁止每仓一事件：30 仓的推送数必须远小于仓数（批量 3 + 每次请求的全量推送）
  assert.ok(posts.length < 30, `推送了 ${posts.length} 条事件`)
  assert.ok(posts.length <= Math.ceil(29 / 3) + 3, `推送了 ${posts.length} 条事件`)

  await workerHandle.deactivate()
  await rm(sandbox, { recursive: true, force: true })
})

// Task 19：操作区的写动作一律经 wiki.run / wiki.cancel —— CLI 优先、Wiki 域才允许 Agent 兜底、
// 卡片域没 CLI 直接说明原因；自动检查只提示不生成。
test('wiki.run starts a CLI run, refuses to stack a second one and can be cancelled', async () => {
  const repo = await initRepo()
  let cli: { dir: string; file: string } | null = null
  try {
    await seedWiki(repo)
    await commitAll(repo, 'init wiki')
    cli = await fakeCli([
      'if [ "$1" = "--version" ]; then echo "fake-qoder 9.9.9"; exit 0; fi',
      `echo '{"level":"step","category":"content","message":"生成正文","data":{"stage":"content","index":2,"total":5}}'`,
      'exec sleep 30'
    ].join('\n'))
    const host = hostFor(repo, {}, { settings: { wikiCliCommand: cli.file } })
    const workerHandle = await mountWorker(worker, { host })

    const started = await workerHandle.request('wiki.run', { op: 'generate', domain: 'wiki' })
    assert.equal(started.started, true)
    assert.equal(started.state?.domains?.wiki, 'generating')

    const again = await workerHandle.request('wiki.run', { op: 'update', domain: 'wiki' })
    assert.equal(again.started, false)
    assert.match(again.reason ?? '', /已有生成任务/)
    assert.equal(host.callsOf('agent.launch').length, 0, 'CLI 可用时不该退回 Agent')

    const cancelled = await workerHandle.request('wiki.cancel', { domain: 'wiki' })
    assert.equal(cancelled.cancelled, true)

    await workerHandle.deactivate()
  } finally {
    if (cli) await rm(cli.dir, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('wiki.run falls back to the agent only for the wiki domain', async () => {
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

    const cards = await workerHandle.request('wiki.run', { op: 'generate', domain: 'cards' })
    assert.equal(cards.started, false)
    assert.match(cards.reason ?? '', /CLI/)
    assert.equal(host.callsOf('agent.launch').length, 0, '卡片生成不能靠 Agent 兜底')

    const wiki = await workerHandle.request('wiki.run', { op: 'update', domain: 'wiki' })
    assert.equal(wiki.started, true)
    assert.equal(host.callsOf('agent.launch').length, 1)

    await workerHandle.deactivate()
  } finally {
    await rm(repo, { recursive: true, force: true })
  }
})

test('wiki.run reports the disabled fallback instead of starting anything', async () => {
  const repo = await initRepo()
  try {
    await seedWiki(repo)
    await commitAll(repo, 'init wiki')
    const host = hostFor(repo, {}, { settings: { fallbackToAgent: false } })
    const workerHandle = await mountWorker(worker, { host })

    const result = await workerHandle.request('wiki.run', { op: 'regenerate', domain: 'wiki' })
    assert.equal(result.started, false)
    assert.match(result.reason ?? '', /Agent 兜底/)
    assert.equal(host.callsOf('agent.launch').length, 0)

    await workerHandle.deactivate()
  } finally {
    await rm(repo, { recursive: true, force: true })
  }
})

test('wiki.openDir lists the artifact folder in a workspace terminal', async () => {
  const repo = await initRepo()
  try {
    await seedWiki(repo)
    await commitAll(repo, 'init wiki')
    const host = hostFor(repo, { 'terminal.create': { terminalId: 'term-9' } })
    const workerHandle = await mountWorker(worker, { host })

    const result = await workerHandle.request('wiki.openDir', {})
    assert.equal(result.opened, true)
    assert.equal(result.dir, '.qoder/repowiki/zh')
    const calls = host.callsOf('terminal.create') as { command?: string; workspaceId?: string }[]
    assert.equal(calls[0]?.workspaceId, WORKSPACE_ID)
    assert.equal(calls[0]?.command, 'ls -la .qoder/repowiki/zh')

    await workerHandle.deactivate()
  } finally {
    await rm(repo, { recursive: true, force: true })
  }
})

test('the auto check marks stale once and never starts a run', async () => {
  const repo = await initRepo()
  try {
    await seedWiki(repo)
    await commitAll(repo, 'init wiki')
    await stampOfficialMeta(repo)
    const host = hostFor(repo, {}, { settings: { autoCheck: true, checkIntervalMinutes: 5 } })
    const workerHandle = await mountWorker(worker, { host })
    await workerHandle.request('wiki.state')

    assert.deepEqual(await worker.runAutoCheck(), { stale: false, notified: false })

    await writeFile(join(repo, 'src', 'feature.ts'), 'export const feature = true\n', 'utf8')
    const first = await worker.runAutoCheck()
    assert.equal(first.stale, true)
    assert.equal(first.notified, true)
    assert.equal((host.callsOf('notifications.show') as unknown[]).length, 1)

    const bars = host.callsOf('statusBar.update') as { text?: string }[]
    assert.equal(String(bars[bars.length - 1]?.text), 'Wiki: 有可用更新(1)', '状态栏按分域口径显示变更数')

    const second = await worker.runAutoCheck()
    assert.equal(second.stale, true)
    assert.equal(second.notified, false, '同一状态只提示一次')
    assert.equal((host.callsOf('notifications.show') as unknown[]).length, 1)
    assert.equal(host.callsOf('agent.launch').length, 0, '自动检查绝不自动生成')

    await workerHandle.deactivate()
  } finally {
    await rm(repo, { recursive: true, force: true })
  }
})

test('the auto check stays silent when autoCheck is turned off', async () => {
  const repo = await initRepo()
  try {
    await seedWiki(repo)
    await commitAll(repo, 'init wiki')
    await writeFile(join(repo, 'src', 'feature.ts'), 'export const feature = true\n', 'utf8')
    const host = hostFor(repo, {}, { settings: { autoCheck: false } })
    const workerHandle = await mountWorker(worker, { host })
    await workerHandle.request('wiki.state')

    assert.deepEqual(await worker.runAutoCheck(), { stale: false, notified: false })
    assert.equal((host.callsOf('notifications.show') as unknown[]).length, 0)

    await workerHandle.deactivate()
  } finally {
    await rm(repo, { recursive: true, force: true })
  }
})

test('wiki.exchange exports a package and imports one back', async () => {
  const repo = await initRepo()
  const pkg = await mkdtemp(join(tmpdir(), 'repo-wiki-pkg-'))
  try {
    await seedWiki(repo)
    await commitAll(repo, 'init wiki')
    await stampOfficialMeta(repo)
    const host = hostFor(repo, {})
    const workerHandle = await mountWorker(worker, { host })
    await workerHandle.request('wiki.state')

    const exported = await workerHandle.request('wiki.exchange', { action: 'export' })
    assert.equal(exported.ok, true, exported.message)
    assert.match(exported.message, /已导出交换包/)
    assert.equal(host.callsOf('agent.launch').length, 0, '导出只是打包，不该惊动 CLI 或 Agent')

    await mkdir(join(pkg, 'zh', 'meta'), { recursive: true })
    await mkdir(join(pkg, 'zh', 'content'), { recursive: true })
    await writeFile(
      join(pkg, 'zh', 'meta', 'repowiki-metadata.json'),
      JSON.stringify({ wiki_repo: { last_commit_id: 'b'.repeat(40) }, wiki_catalogs: [], wiki_items: [] }),
      'utf8'
    )
    await writeFile(join(pkg, 'zh', 'content', '概述.md'), '# 概述\n\n交换包版本。\n', 'utf8')

    const imported = await workerHandle.request('wiki.exchange', { action: 'import', source: pkg })
    assert.equal(imported.ok, true, imported.message)
    assert.match(
      await readFile(join(repo, '.qoder', 'repowiki', 'zh', 'content', '概述.md'), 'utf8'),
      /交换包版本/
    )

    // 没配 wikiCliCommand 时团队动作只报错，不会偷偷起进程
    const team = await workerHandle.request('wiki.exchange', { action: 'upload', confirmed: true })
    assert.equal(team.ok, false)
    assert.match(team.message, /团队同步不可用/)

    await workerHandle.deactivate()
  } finally {
    await rm(pkg, { recursive: true, force: true })
    await rm(repo, { recursive: true, force: true })
  }
})

test('home scans the focused directory by default and switches scope on request', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'repo-wiki-scope-'))
  const fixture = new URL('../test/fixtures/official-repo', import.meta.url).pathname
  const proj = join(sandbox, 'proj')
  const outside = join(sandbox, 'bots')
  const focused = join(proj, 'repo-a')
  await cp(fixture, focused, { recursive: true })
  await cp(fixture, join(proj, 'repo-b'), { recursive: true })
  await cp(fixture, join(outside, 'repo-x'), { recursive: true })
  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: WORKSPACE_ID,
        branch: 'main',
        displayName: 'repo-a',
        terminals: []
      },
      'workspace.list': {
        workspaces: [
          { id: WORKSPACE_ID, kind: 'worktree', name: 'repo-a', path: focused, branch: 'main', hostId: 'local' },
          { id: 'ws-x', kind: 'folder', name: 'repo-x', path: join(outside, 'repo-x'), branch: null, hostId: 'local' }
        ],
        truncated: false
      }
    }
  })
  const workerHandle = await mountWorker(worker, { host })

  const home = await workerHandle.request('wiki.home')
  assert.equal(home.scope.mode, 'cwd')
  assert.equal(home.scope.root, proj, '默认范围 = 聚焦仓所在目录')
  assert.deepEqual(home.repos.map((repo) => repo.name).sort(), ['repo-a', 'repo-b'])

  const all = await workerHandle.request('wiki.homeScope', { mode: 'all' })
  assert.equal(all.scope.mode, 'all')
  assert.ok(all.repos.some((repo) => repo.name === 'repo-x'), '全部工作区档保留原行为')

  const dir = await workerHandle.request('wiki.homeScope', { mode: 'dir', root: `${outside}/` })
  assert.equal(dir.scope.root, outside, '尾斜杠要归一')
  // 聚焦仓始终在候选里：范围切窄也不能把"当前仓"从墙上摘掉
  assert.deepEqual(dir.repos.map((repo) => repo.name).sort(), ['repo-a', 'repo-x'])

  const pinned = await workerHandle.request('wiki.pin', { path: focused, pinned: true })
  assert.equal(pinned.scope.mode, 'dir')
  assert.ok(pinned.repos.some((repo) => repo.path === focused), '固定仓跨范围保留')

  await assert.rejects(
    workerHandle.request('wiki.homeScope', { mode: 'dir', root: join(sandbox, 'nope') }),
    (error: unknown) => (error as { code?: string }).code === 'invalid_params',
    '目录不存在要报错'
  )
  const kept = await workerHandle.request('wiki.home')
  assert.deepEqual(kept.scope, { mode: 'dir', root: outside }, '报错不覆写上一个有效范围')

  const back = await workerHandle.request('wiki.homeScope', { mode: 'cwd' })
  assert.equal(back.scope.root, proj)
  assert.ok(back.repos.every((repo) => repo.path.startsWith(proj)))
  assert.ok(back.repos.some((repo) => repo.path === focused && repo.pinned), '切回当前目录仍看得到固定仓')

  const reloaded = await workerHandle.request('wiki.homeScope', { mode: 'all' })
  assert.equal(reloaded.scope.mode, 'all')
  const again = await workerHandle.request('wiki.home')
  assert.equal(again.scope.mode, 'all', '范围存进索引，重开面板不会退回默认档')

  await workerHandle.deactivate()
  await rm(sandbox, { recursive: true, force: true })
})

/** 造一片范围测试的沙箱目录：每个路径都是 official-repo 的副本（带 .qoder/repowiki） */
async function scopeFixtures(tag: string, dirs: string[]): Promise<string> {
  const sandbox = await mkdtemp(join(tmpdir(), `repo-wiki-${tag}-`))
  const fixture = new URL('../test/fixtures/official-repo', import.meta.url).pathname
  for (const dir of dirs) await cp(fixture, join(sandbox, dir), { recursive: true })
  return sandbox
}

function scopeHost(sandbox: string, focused: string | null, extraBranch: string | null = null) {
  return mockHost({
    results: {
      'workspace.readContext': focused
        ? { workspaceId: WORKSPACE_ID, branch: 'main', displayName: focused.split('/').pop(), terminals: [] }
        : null,
      'workspace.list': {
        workspaces: [
          ...(focused
            ? [{ id: WORKSPACE_ID, kind: 'worktree', name: focused.split('/').pop(), path: focused, branch: 'main', hostId: 'local' }]
            : []),
          ...(extraBranch
            ? [{ id: 'ws-x', kind: 'folder', name: extraBranch.split('/').pop(), path: extraBranch, branch: null, hostId: 'local' }]
            : [])
        ],
        truncated: false
      }
    }
  })
}

test('a discovered repo reports the branch read from its HEAD file', async () => {
  // 目录发现的候选不在 workspace.list 里；scanRepo 见 branch 为 null 会直接吃缓存，
  // 所以分支必须在候选阶段就算出来，否则缓存里的旧分支会被当成现状
  const sandbox = await scopeFixtures('branch', ['proj/repo-a', 'proj/repo-b'])
  const gitdir = join(sandbox, 'gitdirs', 'repo-b')
  await mkdir(gitdir, { recursive: true })
  await writeFile(join(sandbox, 'proj', 'repo-b', '.git'), `gitdir: ${gitdir}\n`, 'utf8')
  await writeFile(join(gitdir, 'HEAD'), 'ref: refs/heads/feature/b\n', 'utf8')
  const workerHandle = await mountWorker(worker, { host: scopeHost(sandbox, join(sandbox, 'proj', 'repo-a')) })

  const home = await workerHandle.request('wiki.home')
  const repoB = home.repos.find((item: { name: string }) => item.name === 'repo-b')
  assert.ok(repoB, '同目录的仓要进墙')
  assert.equal(repoB.branch, 'feature/b', 'git 跑不动时按 .git/HEAD 认分支，不能留给缓存')

  await workerHandle.deactivate()
  await rm(sandbox, { recursive: true, force: true })
})

test('switching scope while the queue drains keeps out-of-scope repos off the wall', async () => {
  const sandbox = await scopeFixtures('drain', ['proj/repo-a', 'proj/repo-b', 'proj/repo-c', 'bots/repo-x'])
  const workerHandle = await mountWorker(worker, { host: scopeHost(sandbox, join(sandbox, 'proj', 'repo-a')) })

  const first = await workerHandle.request('wiki.home')
  assert.equal(first.scanning, true, '首屏之后还有仓排在后台队列')

  const dir = await workerHandle.request('wiki.homeScope', { mode: 'dir', root: join(sandbox, 'bots') })
  assert.ok(
    !dir.repos.some((item: { name: string }) => item.name === 'repo-b' || item.name === 'repo-c'),
    '等旧队列扫完时回填进来的仓要挡住'
  )
  const settled = await workerHandle.request('wiki.home')
  assert.deepEqual(settled.repos.map((item: { name: string }) => item.name).sort(), ['repo-a', 'repo-x'])

  await workerHandle.deactivate()
  await rm(sandbox, { recursive: true, force: true })
})

test('a scan directory that went away falls back to the focused directory with a note', async () => {
  const sandbox = await scopeFixtures('gone', ['proj/repo-a', 'bots/repo-x'])
  const proj = join(sandbox, 'proj')
  const bots = join(sandbox, 'bots')
  const workerHandle = await mountWorker(worker, { host: scopeHost(sandbox, join(proj, 'repo-a')) })

  await workerHandle.request('wiki.homeScope', { mode: 'dir', root: bots })
  await rm(bots, { recursive: true, force: true })

  const gone = await workerHandle.request('wiki.home')
  assert.equal(gone.scope.mode, 'cwd', '目录没了要退回当前目录，而不是留一个空墙')
  assert.equal(gone.scope.root, proj)
  assert.match(gone.scope.note ?? '', /不存在/, '降级要说得出原因')
  assert.ok(gone.repos.some((item: { name: string }) => item.name === 'repo-a'))

  await writeFile(bots, 'x', 'utf8')
  const swapped = await workerHandle.request('wiki.home')
  assert.equal(swapped.scope.mode, 'cwd', '同一路径变成文件也要退回，只判存在会漏')
  await rm(bots, { force: true })

  await mkdir(bots, { recursive: true })
  const back = await workerHandle.request('wiki.home')
  assert.equal(back.scope.mode, 'dir', '目录恢复后仍按存盘的指定目录扫，不用重设')
  assert.equal(back.scope.root, bots)
  assert.ok(!back.scope.note, '降级说明只在降级时出现')

  await workerHandle.deactivate()
  await rm(sandbox, { recursive: true, force: true })
})

test('a pinned repo outside the scan root is backfilled and a non-directory root is rejected', async () => {
  const sandbox = await scopeFixtures('pin', ['proj/repo-a', 'bots/repo-x'])
  const note = join(sandbox, 'note.txt')
  await writeFile(note, 'x', 'utf8')
  const workerHandle = await mountWorker(worker, { host: scopeHost(sandbox, join(sandbox, 'proj', 'repo-a')) })

  const pinned = await workerHandle.request('wiki.pin', { path: join(sandbox, 'bots', 'repo-x'), pinned: true })
  assert.ok(
    pinned.repos.some((item: { name: string; pinned: boolean }) => item.name === 'repo-x' && item.pinned),
    '固定的仓既不在范围内也不是聚焦仓，仍要留在墙上'
  )

  const all = await workerHandle.request('wiki.homeScope', { mode: 'all' })
  assert.ok(
    all.repos.some((item: { name: string; pinned: boolean }) => item.name === 'repo-x' && item.pinned),
    '固定仓在「Orca 全部工作区」档也要保留'
  )

  await assert.rejects(
    workerHandle.request('wiki.homeScope', { mode: 'dir', root: note }),
    (error: unknown) => (error as { code?: string }).code === 'invalid_params',
    '扫描目录指向文件要报错'
  )

  await workerHandle.deactivate()
  await rm(sandbox, { recursive: true, force: true })
})

test('home with no focused workspace shows an empty wall instead of the whole registry', async () => {
  const sandbox = await scopeFixtures('nofocus', ['bots/repo-x'])
  const workerHandle = await mountWorker(worker, { host: scopeHost(sandbox, null, join(sandbox, 'bots', 'repo-x')) })

  const home = await workerHandle.request('wiki.home')
  assert.equal(home.scope.mode, 'cwd')
  assert.equal(home.scope.root, null)
  assert.deepEqual(home.repos, [], '没有聚焦仓就不猜目录，退回全量会把老问题带回来')

  const all = await workerHandle.request('wiki.homeScope', { mode: 'all' })
  assert.ok(all.repos.some((item: { name: string }) => item.name === 'repo-x'), '逃生口仍可用')

  await workerHandle.deactivate()
  await rm(sandbox, { recursive: true, force: true })
})
