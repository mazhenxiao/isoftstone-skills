// 交换包：把 <repo>/.qoder/repowiki 打成 zip 交出去，或把一个交换包目录并回文件层。
//
// 实测结论（Task 20 Step 4，用已解包的 Qoder 扩展 bundle 比对，未跑任何消耗 Credits 的命令）：
// qoder-context 的默认配置是
//   export: { root: ".knowledge/exports", layout: "repowiki", repowikiRoot: ".qoder/repowiki", localeStyle: "short" }
//   import: { layout: "repowiki", refuseWhenPending: false }
// 三个文件（bg.mjs / daemon.mjs / main.cjs）里都搜不到 export-hash / exportHash：
// 当前版本的导入侧不校验每模块目录的哈希文件，设计文档里担心的"插件手写的目录被静默拒绝"不成立，
// 因此导入可以继续走 node:fs 拼接，不必退化成"只让 Qoder 自己 sync --export"。
// 团队上传/下载走 `qoder wiki sync <upload|download>`：这会碰共享空间，所以未确认不放行。
// 官方导出根目录是仓库内的 .knowledge/exports，本插件不占它，zip 落在 $TMPDIR/repo-wiki-exchange。
// 另外：导出只打文件层的包，绝不在点击时代跑 `qoder wiki sync --export`（那是需要用户先点头的 CLI 动作）。
import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { cp, mkdir, readdir, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { repowikiRoot } from './repowiki-fs'
import { errorCopy } from './status'

export interface ExchangeResult {
  ok: boolean
  message: string
  files?: number
  bytes?: number
}

export interface ExportCheck {
  ok: boolean
  /** 只有 wiki 域、没有卡片索引：可以用，但要在界面上说清"卡片没跟着走" */
  partial: boolean
  reason: string | null
}

const LANG_PATTERN = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,4})?$/
const SYNC_TIMEOUT = 60_000

/** 插件自己的交换包目录（不占用官方 .knowledge/exports） */
export function exchangeDir(): string {
  return join(tmpdir(), 'repo-wiki-exchange')
}

function cleanLang(lang: string): string | null {
  const raw = String(lang ?? '').trim()
  return LANG_PATTERN.test(raw) ? raw : null
}

export function validateExportDir(dir: string, lang: string): ExportCheck {
  const locale = cleanLang(lang)
  if (!locale) return { ok: false, partial: false, reason: 'lang-invalid' }
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    return { ok: false, partial: false, reason: 'package-missing' }
  }
  if (!existsSync(join(dir, locale, 'meta', 'repowiki-metadata.json'))) {
    return { ok: false, partial: false, reason: 'wiki-metadata-missing' }
  }
  if (!existsSync(join(dir, 'knowledge', locale, '_index.yaml'))) {
    return { ok: true, partial: true, reason: 'cards-index-missing' }
  }
  return { ok: true, partial: false, reason: null }
}

async function copyTree(from: string, to: string): Promise<number> {
  let count = 0
  await mkdir(to, { recursive: true })
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const src = join(from, entry.name)
    const dst = join(to, entry.name)
    if (entry.isDirectory()) {
      count += await copyTree(src, dst)
    } else if (entry.isFile()) {
      // 只覆盖同名文件：目标里多出来的产物属于本地，不能顺手删掉
      await cp(src, dst, { force: true })
      count += 1
    }
  }
  return count
}

/** 把一个交换包目录并进 <repo>/.qoder/repowiki；sourceDir 必须在仓库之外 */
export async function copyExportFrom(
  repoPath: string,
  sourceDir: string,
  lang: string
): Promise<ExchangeResult> {
  const locale = cleanLang(lang)
  if (!locale) return { ok: false, message: '语言代码不合法，导入已取消' }
  const source = resolve(sourceDir)
  const repo = resolve(repoPath)
  if (source === repo || source.startsWith(repo + sep)) {
    return { ok: false, message: '交换包目录在仓库内部，导入会自我覆盖，已取消' }
  }
  const check = validateExportDir(source, locale)
  if (!check.ok) {
    return { ok: false, message: `交换包不可用：${check.reason}` }
  }
  const files = await copyTree(source, repowikiRoot(repoPath))
  return {
    ok: true,
    message: check.partial
      ? `已导入 ${files} 个文件（交换包里没有知识卡片索引）`
      : `已导入 ${files} 个文件`,
    files
  }
}

function run(argv: readonly string[], cwd?: string): Promise<{ code: number; tail: string }> {
  return new Promise((resolvePromise) => {
    const [command, ...args] = argv
    const child = spawn(String(command), args.map(String), { cwd, windowsHide: true })
    let tail = ''
    const push = (chunk: Buffer | string) => {
      tail = (tail + String(chunk)).slice(-2000)
    }
    child.stdout?.on('data', push)
    child.stderr?.on('data', push)
    const timer = setTimeout(() => child.kill('SIGKILL'), SYNC_TIMEOUT)
    child.once('error', (error) => {
      clearTimeout(timer)
      resolvePromise({ code: -1, tail: String((error as Error).message) })
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      resolvePromise({ code: code ?? -1, tail })
    })
  })
}

/** 导出成交换包 zip：macOS 用 ditto，其余退回 zip -r */
export async function zipExport(repoPath: string, outPath: string): Promise<ExchangeResult> {
  const root = repowikiRoot(repoPath)
  if (!existsSync(root)) return { ok: false, message: '还没有 Repo Wiki 产物，先生成再导出' }
  await mkdir(dirname(outPath), { recursive: true })
  const result =
    process.platform === 'darwin'
      ? await run(['ditto', '-ck', root, outPath])
      : await run(['zip', '-r', '-q', outPath, root.split(sep).pop() ?? 'repowiki'], {
          cwd: dirname(root)
        })
  if (result.code !== 0 || !existsSync(outPath)) {
    return { ok: false, message: `打包失败：${result.tail.trim() || `退出码 ${result.code}`}` }
  }
  return {
    ok: true,
    message: `已导出交换包 ${outPath}`,
    bytes: (await stat(outPath)).size
  }
}

/** source 没给时，取交换包目录里最近的一个 zip（就是"导出"刚产出的那个） */
export async function newestPackage(lang: string): Promise<string | null> {
  const root = exchangeDir()
  let entries: string[]
  try {
    entries = await readdir(root)
  } catch {
    return null
  }
  const zips = entries.filter((name) => name.endsWith('.zip'))
  if (zips.length === 0) return null
  const scored = await Promise.all(
    zips.map(async (name) => ({ name, mtime: (await stat(join(root, name))).mtimeMs }))
  )
  scored.sort((a, b) => b.mtime - a.mtime)
  const preferred = scored.find((entry) => entry.name.endsWith(`-${lang}.zip`)) ?? scored[0]
  return preferred ? join(root, preferred.name) : null
}

/** 导入入口：目录直接并进来，zip 先解到临时目录再并进来 */
export async function importPackage(
  repoPath: string,
  lang: string,
  source?: string
): Promise<ExchangeResult> {
  const raw = String(source ?? '').trim()
  const pkg = raw || (await newestPackage(lang))
  if (!pkg) {
    return { ok: false, message: `交换包目录里没有 zip（${exchangeDir()}），请给出目录或 zip 路径` }
  }
  if (!existsSync(pkg)) return { ok: false, message: `找不到交换包：${pkg}` }
  if (!pkg.toLowerCase().endsWith('.zip')) return copyExportFrom(repoPath, pkg, lang)
  const work = join(exchangeDir(), `work-${Date.now()}`)
  await mkdir(work, { recursive: true })
  const result =
    process.platform === 'darwin'
      ? await run(['ditto', '-x', '-k', pkg, work])
      : await run(['unzip', '-q', '-o', pkg, '-d', work])
  if (result.code !== 0) {
    return { ok: false, message: `解压失败：${result.tail.trim() || `退出码 ${result.code}`}` }
  }
  // ditto -ck 会把源目录名（repowiki）留在包里，解压后要落到那一层再并
  const nested = join(work, 'repowiki')
  const locale = cleanLang(lang)
  const root =
    locale && existsSync(join(nested, locale, 'meta', 'repowiki-metadata.json'))
      ? nested
      : work
  return copyExportFrom(repoPath, root, lang)
}

interface CliLike {
  available: boolean
  command: string
}

export type TeamAction = 'upload' | 'download'

export interface TeamOptions {
  /** 面板上真的点过"确认开始" */
  confirmed?: boolean
  /** 设置里的"生成完成后自动上传" */
  uploadAfterGenerate?: boolean
  /** 注入以便测试断言 argv，而不真起进程 */
  run?: (argv: readonly string[]) => Promise<{ code: number; tail: string }>
}

export function teamArgv(
  cli: { command: string },
  repoPath: string,
  action: TeamAction,
  branch: string,
  lang: string
): string[] {
  return [
    cli.command,
    'wiki',
    'sync',
    '--repo',
    repoPath,
    action,
    '--branch',
    branch,
    '--language',
    lang
  ]
}

/** 团队同步：下载把共享空间的产物拉到本地文件层，上传反向；两者都要 git 远端 */
export async function teamAction(
  cli: CliLike,
  repoPath: string,
  action: TeamAction,
  branch: string | null,
  lang: string,
  options: TeamOptions = {}
): Promise<ExchangeResult> {
  const locale = cleanLang(lang)
  if (!locale) return { ok: false, message: '语言代码不合法' }
  if (!branch) {
    return { ok: false, message: errorCopy('repoWikiPullNoGitRemote')?.text ?? '仓库没有配置远端' }
  }
  if (!cli.available) {
    return { ok: false, message: `未检测到 ${cli.command} wiki 子命令，团队同步不可用` }
  }
  if (action === 'upload' && !options.confirmed && !options.uploadAfterGenerate) {
    return { ok: false, message: '团队上传会改动共享空间，需要先确认' }
  }
  const runner = options.run ?? ((argv: readonly string[]) => run(argv))
  const result = await runner(teamArgv(cli, repoPath, action, branch, locale))
  if (result.code !== 0) {
    const label = action === 'upload' ? '上传' : '下载'
    return { ok: false, message: `团队${label}未生效：${result.tail.trim() || `退出码 ${result.code}`}` }
  }
  return {
    ok: true,
    message: action === 'upload' ? '已上传到团队空间' : '已从团队空间下载最新产物'
  }
}
