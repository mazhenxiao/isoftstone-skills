// Task 20：交换包（导出/导入）的三条硬约束——形状校验、不做自我覆盖、导入只覆盖同名文件。
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { errorCopy } from './status'
import {
  copyExportFrom,
  importPackage,
  teamAction,
  teamArgv,
  validateExportDir,
  zipExport
} from './exchange'

const CLI = { available: true, command: 'qoder', version: '1.0.0', checkedAt: 1 }

async function sandbox(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix))
}

/** 一个最小可用的交换包：<pkg>/<lang>/meta + content、<pkg>/knowledge/<lang> */
async function makePackage(dir: string, options: { meta?: boolean; cards?: boolean } = {}): Promise<void> {
  const withMeta = options.meta !== false
  const withCards = options.cards !== false
  await mkdir(join(dir, 'zh', 'content', '架构设计'), { recursive: true })
  await mkdir(join(dir, 'zh', 'meta'), { recursive: true })
  await mkdir(join(dir, 'knowledge', 'zh', '模块'), { recursive: true })
  if (withMeta) {
    await writeFile(
      join(dir, 'zh', 'meta', 'repowiki-metadata.json'),
      JSON.stringify({ wiki_repo: { last_commit_id: 'a'.repeat(40) }, wiki_catalogs: [], wiki_items: [] }),
      'utf8'
    )
  }
  await writeFile(join(dir, 'zh', 'content', '概述.md'), '# 概述\n\n包内版本。\n', 'utf8')
  await writeFile(join(dir, 'zh', 'content', '架构设计', '架构设计.md'), '# 架构\n', 'utf8')
  if (withCards) {
    await writeFile(join(dir, 'knowledge', 'zh', '_index.yaml'), 'version: 1\nmodules: []\n', 'utf8')
    await writeFile(join(dir, 'knowledge', 'zh', '模块', '卡片.md'), '# 卡片\n', 'utf8')
  }
}

test('validateExportDir rejects a package without wiki metadata', async () => {
  const dir = await sandbox('rw-exchange-bad-')
  await makePackage(dir, { meta: false })
  assert.deepEqual(validateExportDir(dir, 'zh'), {
    ok: false,
    partial: false,
    reason: 'wiki-metadata-missing'
  })
  assert.deepEqual(validateExportDir(dir, '../../zh'), {
    ok: false,
    partial: false,
    reason: 'lang-invalid'
  })
  assert.deepEqual(validateExportDir(join(dir, 'nope'), 'zh'), {
    ok: false,
    partial: false,
    reason: 'package-missing'
  })
})

test('a package without cards is usable but partial', async () => {
  const dir = await sandbox('rw-exchange-cards-')
  await makePackage(dir, { cards: false })
  assert.deepEqual(validateExportDir(dir, 'zh'), { ok: true, partial: true, reason: 'cards-index-missing' })

  const full = await sandbox('rw-exchange-full-')
  await makePackage(full)
  assert.deepEqual(validateExportDir(full, 'zh'), { ok: true, partial: false, reason: null })
})

test('copyExportFrom refuses a source that lives inside the repo', async () => {
  const repo = await sandbox('rw-exchange-repo-')
  const inside = join(repo, 'drop')
  await makePackage(inside)
  const result = await copyExportFrom(repo, inside, 'zh')
  assert.equal(result.ok, false)
  assert.match(result.message, /仓库内部/)
})

test('copyExportFrom overwrites same-named files and keeps the target extras', async () => {
  const repo = await sandbox('rw-exchange-target-')
  const pkg = await sandbox('rw-exchange-src-')
  await makePackage(pkg)
  const wiki = join(repo, '.qoder', 'repowiki')
  await mkdir(join(wiki, 'zh', 'content'), { recursive: true })
  await writeFile(join(wiki, 'zh', 'content', '概述.md'), '# 概述\n\n本地旧版。\n', 'utf8')
  await writeFile(join(wiki, 'zh', 'content', '本地独有.md'), '# 本地独有\n', 'utf8')

  const result = await copyExportFrom(repo, pkg, 'zh')
  assert.equal(result.ok, true)
  assert.equal(result.files, 5, 'metadata + 概述/架构 + 索引/卡片')
  assert.match(await readFile(join(wiki, 'zh', 'content', '概述.md'), 'utf8'), /包内版本/)
  assert.match(await readFile(join(wiki, 'zh', 'content', '本地独有.md'), 'utf8'), /本地独有/)
  assert.match(await readFile(join(wiki, 'knowledge', 'zh', '_index.yaml'), 'utf8'), /version/)
})

test('zipExport writes a zip the user can hand to Qoder', async () => {
  const repo = await sandbox('rw-exchange-zip-')
  const wiki = join(repo, '.qoder', 'repowiki')
  await mkdir(join(wiki, 'zh', 'meta'), { recursive: true })
  await writeFile(join(wiki, 'zh', 'meta', 'repowiki-metadata.json'), '{"wiki_catalogs":[]}', 'utf8')
  await mkdir(join(wiki, 'zh', 'content'), { recursive: true })
  await writeFile(join(wiki, 'zh', 'content', '概述.md'), '# 概述\n', 'utf8')
  const out = join(await sandbox('rw-exchange-out-'), 'wiki.zip')

  const result = await zipExport(repo, out)
  assert.equal(result.ok, true, result.message)
  assert.equal(result.bytes !== undefined && result.bytes > 0, true, 'zip 应该有体积')
  assert.equal((await readFile(out)).subarray(0, 2).toString(), 'PK')
})

test('an exported zip round-trips into another repo', async () => {
  const repoA = await sandbox('rw-exchange-a-')
  const repoB = await sandbox('rw-exchange-b-')
  const wiki = join(repoA, '.qoder', 'repowiki')
  await mkdir(join(wiki, 'zh', 'meta'), { recursive: true })
  await writeFile(join(wiki, 'zh', 'meta', 'repowiki-metadata.json'), '{"wiki_catalogs":[]}', 'utf8')
  await mkdir(join(wiki, 'zh', 'content'), { recursive: true })
  await writeFile(join(wiki, 'zh', 'content', '概述.md'), '# 概述\n\n甲仓。\n', 'utf8')
  const out = join(await sandbox('rw-exchange-out2-'), 'demo-zh.zip')
  assert.equal((await zipExport(repoA, out)).ok, true)

  const imported = await importPackage(repoB, 'zh', out)
  assert.equal(imported.ok, true, imported.message)
  assert.match(
    await readFile(join(repoB, '.qoder', 'repowiki', 'zh', 'content', '概述.md'), 'utf8'),
    /甲仓/
  )
})

test('import without a package points at the exchange directory instead of guessing', async () => {
  const repo = await sandbox('rw-exchange-empty-')
  const result = await importPackage(repo, 'zh', join(repo, 'nope.zip'))
  assert.equal(result.ok, false)
  assert.match(result.message, /找不到交换包/)
})

test('team actions call qoder wiki sync with an exact argv', () => {
  assert.deepEqual(
    teamArgv(CLI, '/tmp/repo', 'upload', 'main', 'zh'),
    ['qoder', 'wiki', 'sync', '--repo', '/tmp/repo', 'upload', '--branch', 'main', '--language', 'zh']
  )
  assert.deepEqual(
    teamArgv({ command: 'qoder' }, '/tmp/repo', 'download', 'feat/x', 'en').slice(1),
    ['wiki', 'sync', '--repo', '/tmp/repo', 'download', '--branch', 'feat/x', '--language', 'en']
  )
})

test('team actions refuse to run without a git branch or a CLI', async () => {
  const spawns: string[][] = []
  const spy = { run: async (argv: readonly string[]) => { spawns.push([...argv]); return { code: 0, tail: '' } } }

  const noBranch = await teamAction(CLI, '/tmp/repo', 'download', null, 'zh', { run: spy.run })
  assert.equal(noBranch.ok, false)
  assert.equal(noBranch.message, errorCopy('repoWikiPullNoGitRemote')?.text)
  assert.equal(spawns.length, 0, '非 git 仓库不该起进程')

  const noCli = await teamAction(
    { available: false, command: 'qoder', version: null, checkedAt: 1 },
    '/tmp/repo',
    'download',
    'main',
    'zh',
    { run: spy.run }
  )
  assert.equal(noCli.ok, false)
  assert.match(noCli.message, /qoder/)
  assert.equal(spawns.length, 0)
})

test('team upload needs an explicit confirmation before it touches the shared space', async () => {
  const spawns: string[][] = []
  const spy = { run: async (argv: readonly string[]) => { spawns.push([...argv]); return { code: 0, tail: '' } } }
  const args = { run: spy.run }

  const cold = await teamAction(CLI, '/tmp/repo', 'upload', 'main', 'zh', args)
  assert.equal(cold.ok, false)
  assert.match(cold.message, /确认/)
  assert.equal(spawns.length, 0)

  const afterGenerate = await teamAction(CLI, '/tmp/repo', 'upload', 'main', 'zh', {
    ...args,
    uploadAfterGenerate: true
  })
  assert.equal(afterGenerate.ok, true, afterGenerate.message)
  assert.equal(spawns.length, 1)

  const confirmed = await teamAction(CLI, '/tmp/repo', 'upload', 'main', 'zh', { ...args, confirmed: true })
  assert.equal(confirmed.ok, true)
  assert.equal(spawns.length, 2)
})
