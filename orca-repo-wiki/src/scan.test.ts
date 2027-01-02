import { assert, test } from 'orca/testing'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { IndexStore, keyOf } from './index-store'
import { discoverRepos, expandHomePath, findReposUnder, readHeadBranch, scanRepo } from './scan'
import type { GitRunner } from './scan'

const officialRepo = new URL('../test/fixtures/official-repo', import.meta.url).pathname
const legacyRepo = new URL('../test/fixtures/legacy-repo', import.meta.url).pathname
const brokenRepo = new URL('../test/fixtures/broken-repo', import.meta.url).pathname
const BASELINE = '9c1f5a7e3b8d42c6f0a1b2c3d4e5f60718293a4b'

function memoryKv() {
  const map = new Map<string, unknown>()
  return {
    map,
    get<T>(key: string): T | undefined {
      return map.get(key) as T | undefined
    },
    set(key: string, value: unknown): void {
      map.set(key, value)
    }
  }
}

function gitRunner(handlers: Record<string, string>): { git: GitRunner; calls: string[][] } {
  const calls: string[][] = []
  const git: GitRunner = async (args) => {
    calls.push([...args])
    return handlers[args.join(' ')] ?? null
  }
  return { git, calls }
}

const head = (commit: string) => ({ 'rev-parse HEAD': `${commit}\n`, 'rev-parse --abbrev-ref HEAD': 'main\n' })

test('dedupes discovered repos by absolute path and keeps the first branch', () => {
  const found = discoverRepos([
    [{ path: '/repo/a', branch: 'main' }, { path: '/repo/b' }, { path: '/repo/empty' }],
    [{ path: '/repo/a', branch: 'dev' }, { path: '/repo/c', branch: null }, { path: '', branch: 'x' }]
  ])
  assert.deepEqual(found, [
    { path: '/repo/a', branch: 'main' },
    { path: '/repo/b', branch: null },
    { path: '/repo/empty', branch: null },
    { path: '/repo/c', branch: null }
  ])
  assert.deepEqual(discoverRepos([]), [])
})

test('reports a legacy export as non-standard but still readable', async () => {
  const { git } = gitRunner(head('0123456789abcdef0123456789abcdef01234567'))
  const summary = await scanRepo(legacyRepo, { branch: 'develop', git, store: new IndexStore(memoryKv()), lang: 'zh' })
  assert.equal(summary.wiki.nonStandard, true)
  assert.equal(summary.wiki.status, 'ready')
  assert.equal(summary.wiki.pageCount, 2)
  assert.equal(summary.cards.status, 'missing')
  assert.equal(summary.scanError, null)
  assert.deepEqual(summary.languages, ['zh'])
  assert.equal(summary.branch, 'develop')
  assert.equal(summary.name, 'legacy-repo')
})

test('scans the official layout end to end', async () => {
  const { git } = gitRunner(head(BASELINE))
  const store = new IndexStore(memoryKv())
  const summary = await scanRepo(officialRepo, { branch: null, git, store, lang: 'zh' })
  assert.equal(summary.branch, 'main')
  assert.equal(summary.gitAvailable, true)
  assert.equal(summary.wiki.status, 'ready')
  assert.equal(summary.wiki.baselineCommit, BASELINE)
  assert.equal(summary.wiki.pageCount, 4)
  assert.equal(summary.wiki.nonStandard, false)
  assert.equal(summary.cards.status, 'ready')
  assert.equal(summary.cardModuleCount, 4)
  assert.equal(summary.cardCount, 7)
  assert.equal(
    Object.values(summary.cardTypes).reduce((sum, n) => sum + n, 0),
    7,
    '卡片类型计数之和要等于卡片总数'
  )
  assert.equal(summary.scanError, null)
  assert.equal(summary.pinned, false)
  assert.ok(summary.updatedAt && summary.updatedAt > 0)

  const key = keyOf(officialRepo, 'main', 'zh')
  assert.equal(store.tree(key)?.length, 4)
  assert.equal(store.cards(key)?.modules.length, 4)
  assert.equal(store.repos()[officialRepo].cardCount, 7)
})

test('marks stale when HEAD moved and there are real changes', async () => {
  const { git } = gitRunner({
    ...head('ffffffffffffffffffffffffffffffffffffffff'),
    'status --porcelain --untracked-files=all': ' M src/app.ts\n?? docs/new.md\n'
  })
  const summary = await scanRepo(officialRepo, { branch: 'main', git, store: new IndexStore(memoryKv()), lang: 'zh' })
  assert.equal(summary.wiki.status, 'stale')
  assert.deepEqual(summary.wiki.changedFiles, ['docs/new.md', 'src/app.ts'])
  assert.equal(summary.cards.status, 'stale')
})

test('a corrupted metadata file degrades to unreadable without throwing', async () => {
  const { git } = gitRunner(head(BASELINE))
  const summary = await scanRepo(brokenRepo, { branch: null, git, store: new IndexStore(memoryKv()), lang: 'zh' })
  assert.equal(summary.wiki.status, 'unreadable')
  assert.ok(summary.scanError)
  assert.match(summary.scanError as string, /repowiki-metadata\.json/)
  assert.equal(summary.wiki.pageCount, 0)
  assert.equal(summary.cards.status, 'missing')
})

test('a non-git directory still reports its artifacts', async () => {
  const { git } = gitRunner({})
  const summary = await scanRepo(officialRepo, { branch: null, git, store: new IndexStore(memoryKv()), lang: 'zh' })
  assert.equal(summary.gitAvailable, false)
  assert.equal(summary.branch, null)
  assert.deepEqual(summary.wiki.changedFiles, [])
  assert.equal(summary.wiki.status, 'ready')
})

test('reuses the cached summary while the artifact stamps hold', async () => {
  const store = new IndexStore(memoryKv())
  const first = gitRunner(head(BASELINE))
  await scanRepo(officialRepo, { branch: null, git: first.git, store, lang: 'zh' })
  assert.ok(first.calls.length > 0)

  const second = gitRunner({})
  store.setPinned([officialRepo])
  store.putRun(keyOf(officialRepo, 'main', 'zh'), 'cards', {
    state: 'running',
    operation: 'update',
    domain: 'cards',
    stage: 'relations',
    done: 2,
    total: 4,
    percent: 50,
    errorCode: null,
    retriable: false,
    startedAt: 1,
    message: null
  })
  const cached = await scanRepo(officialRepo, { branch: null, git: second.git, store, lang: 'zh' })
  assert.equal(second.calls.length, 0)
  assert.equal(cached.cardCount, 7)
  assert.equal(cached.pinned, true)
  assert.equal(cached.cards.run?.stage, 'relations')
  assert.equal(cached.wiki.status, 'ready')

  const afterBranch = await scanRepo(officialRepo, { branch: 'release', git: second.git, store, lang: 'zh' })
  assert.equal(afterBranch.gitAvailable, false)
})

test('findReposUnder takes one level of children by .git or .qoder/repowiki', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'repo-wiki-scope-'))
  const root = join(sandbox, 'proj')
  await mkdir(join(root, 'wt-a', '.git'), { recursive: true })
  await mkdir(join(root, 'wt-b'), { recursive: true })
  // worktree 的 .git 是文件而不是目录，按 isDirectory 判会整批漏掉
  await writeFile(join(root, 'wt-b', '.git'), 'gitdir: /elsewhere\n', 'utf8')
  await mkdir(join(root, 'wiki-only', '.qoder', 'repowiki'), { recursive: true })
  await mkdir(join(root, '.hidden', '.git'), { recursive: true })
  await mkdir(join(root, 'plain'), { recursive: true })
  await mkdir(join(root, 'deep', 'inner', '.git'), { recursive: true })
  await writeFile(join(root, 'note.txt'), 'x', 'utf8')

  assert.deepEqual(await findReposUnder(root), [
    join(root, 'wiki-only'),
    join(root, 'wt-a'),
    join(root, 'wt-b')
  ])
})

test('findReposUnder puts the root first when the root itself is a repo', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'repo-wiki-scope-'))
  await mkdir(join(sandbox, '.qoder', 'repowiki'), { recursive: true })
  await mkdir(join(sandbox, 'child', '.git'), { recursive: true })
  assert.deepEqual(await findReposUnder(sandbox), [sandbox, join(sandbox, 'child')])
})

test('findReposUnder caps candidates and shrinks on bad roots', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'repo-wiki-scope-'))
  for (const name of ['a', 'b', 'c']) await mkdir(join(sandbox, name, '.git'), { recursive: true })
  assert.equal((await findReposUnder(sandbox, { max: 2 })).length, 2)
  assert.deepEqual(await findReposUnder(join(sandbox, 'missing')), [])
  assert.deepEqual(await findReposUnder(join(sandbox, 'a', '.git')), [])
  assert.deepEqual(await findReposUnder(''), [])
})

test('expandHomePath handles ~ and trailing slashes for typed roots', () => {
  assert.equal(expandHomePath('~/code/proj', '/Users/u'), '/Users/u/code/proj')
  assert.equal(expandHomePath('~', '/Users/u'), '/Users/u')
  assert.equal(expandHomePath('  /tmp/x/  ', '/Users/u'), '/tmp/x')
  assert.equal(expandHomePath('', '/Users/u'), '')
  assert.match(expandHomePath('~u/x', '/Users/u'), /~u[/]x$/)
})

test('readHeadBranch follows the worktree gitdir and drops a detached HEAD', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'repo-wiki-head-'))
  const gitdir = join(sandbox, 'gitdirs', 'wt-a')
  const wt = join(sandbox, 'wt-a')
  await mkdir(gitdir, { recursive: true })
  await mkdir(wt, { recursive: true })
  await writeFile(join(wt, '.git'), `gitdir: ${gitdir}\n`, 'utf8')
  await writeFile(join(gitdir, 'HEAD'), 'ref: refs/heads/feature/old\n', 'utf8')
  assert.equal(await readHeadBranch(wt), 'feature/old', 'worktree 的 .git 是 gitdir 指针文件')

  await writeFile(join(gitdir, 'HEAD'), 'ref: refs/heads/main\n', 'utf8')
  assert.equal(await readHeadBranch(wt), 'main', '切分支后要立刻读到新分支')

  const plain = join(sandbox, 'plain')
  await mkdir(join(plain, '.git'), { recursive: true })
  await writeFile(join(plain, '.git', 'HEAD'), '0123456789abcdef0123456789abcdef01234567\n', 'utf8')
  assert.equal(await readHeadBranch(plain), null, '游离 HEAD 上没有分支名')
  assert.equal(await readHeadBranch(join(sandbox, 'nope')), null, '目录不存在给 null，不抛')

  await rm(sandbox, { recursive: true, force: true })
})
