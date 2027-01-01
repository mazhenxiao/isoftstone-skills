// repowiki-metadata.json 读写。字段面取自 Qoder 写入器源码
// （qoder-context 1.0.157 runtime/knowledge-background-worker.mjs 的 GTe.render / GTe.parse / evt）：
//
// wiki_repo: { id, name, progress_status, wiki_present_status, recovery_checkpoint,
//              last_commit_id, last_commit_update, gmt_create, gmt_modified,
//              extend_info: <JSON 字符串 {language, active, branch}> }   // 可选，缺失按未知处理
// wiki_catalogs[]: { id!, repo_id, name(=sectionName,决定文件名), description(=展示标题),
//                    prompt, progress_status, dependent_files: "a,b" 逗号串,
//                    gmt_create, gmt_modified,
//                    parent_id?: "" 表示顶层, layer_level?: number, order?: number(仅 ordinal!==0 时写),
//                    kk_dependent_files?: string[], kk_meta?: object（原样回读，可放 Orca 侧扩展键） }
// wiki_items[]: { id, catalog_id!, title, description, extend, progress_status, repo_id,
//                 reference_count, gmt_create, gmt_modified }             // 仅收录有正文的段落
// knowledge_relations[]: { id, source_id, target_id, source_type:"WIKI_ITEM",
//                          target_type:"WIKI_ITEM", relationship_type:"PARENT_CHILD", gmt_* }
//
// 读取端一律"未知字段忽略、已知字段类型宽容"：parent_id 接受 ""|null|缺失，dependent_files 接受
// string|string[]，段落次序按文档出现顺序（与 Qoder 一致），order 字段仅作展示。

import { readdir, readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { WikiCatalog } from './paths'

export interface RepowikiMeta {
  baselineCommit: string | null
  catalogs: WikiCatalog[]
  items: Array<{ catalogId: string }>
  /** true = 不是官方写入器产出的形状（agent 手写的 legacy 布局） */
  nonStandard: boolean
  repoId?: string
  repoName?: string
  branch?: string
  locale?: string
  exportedAt?: string
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function str(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function strList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(str).filter((item) => item.length > 0)
  const single = str(value)
  if (!single) return []
  return single.split(',').map((item) => item.trim()).filter((item) => item.length > 0)
}

function basenameWithoutExt(path: string): string {
  const leaf = path.replace(/\\/g, '/').split('/').pop() ?? ''
  return leaf.replace(/\.md$/i, '')
}

function parseOfficial(root: Record<string, unknown>): RepowikiMeta {
  const rawCatalogs = Array.isArray(root.wiki_catalogs) ? root.wiki_catalogs : []
  const repo = asRecord(root.wiki_repo)
  const known = new Set<string>()
  for (const entry of rawCatalogs) {
    const item = asRecord(entry)
    if (item && str(item.id)) known.add(str(item.id))
  }

  const seenPerParent = new Map<string, number>()
  const catalogs: WikiCatalog[] = []
  for (const entry of rawCatalogs) {
    const item = asRecord(entry)
    const id = item ? str(item.id) : ''
    if (!id) continue
    // 未知 parent 降级为顶层，与 Qoder parse 的 n.has(parent_id) ? parent_id : "" 一致
    const rawParent = item ? str(item.parent_id) : ''
    const parent = rawParent && rawParent !== id && known.has(rawParent) ? rawParent : ''
    const ordinal = seenPerParent.get(parent) ?? 0
    seenPerParent.set(parent, ordinal + 1)
    const meta = asRecord(item?.kk_meta)
    const dependent = strList(item?.kk_dependent_files ?? item?.dependent_files)
    catalogs.push({
      id,
      name: str(item?.name) || str(item?.description) || id,
      title: str(item?.description) || str(item?.name) || id,
      parentId: parent || null,
      order: ordinal,
      prompt: str(item?.prompt),
      dependentFiles: dependent,
      relatedCommits: meta ? strList(meta.related_commits) : []
    })
  }

  const rawItems = Array.isArray(root.wiki_items) ? root.wiki_items : []
  const items: Array<{ catalogId: string }> = []
  for (const entry of rawItems) {
    const item = asRecord(entry)
    const catalogId = item ? str(item.catalog_id) : ''
    if (catalogId) items.push({ catalogId })
  }

  const extend = asRecord(safeJsonObject(str(repo?.extend_info)))

  return {
    baselineCommit: str(repo?.last_commit_id) || null,
    catalogs,
    items,
    nonStandard: false,
    repoId: str(repo?.id) || undefined,
    repoName: str(repo?.name) || undefined,
    branch: str(extend?.branch) || undefined,
    locale: str(extend?.language) || undefined,
    exportedAt: str(repo?.last_commit_update) || str(repo?.gmt_modified) || undefined
  }
}

function safeJsonObject(raw: string): unknown {
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function parseLegacy(root: Record<string, unknown>): RepowikiMeta | null {
  const rawPages = Array.isArray(root.pages) ? root.pages : []
  const catalogs: WikiCatalog[] = []
  const items: Array<{ catalogId: string }> = []
  rawPages.forEach((entry, index) => {
    const page = asRecord(entry)
    if (!page) return
    const title = str(page.title)
    const id = str(page.id) || `page-${index + 1}`
    const sectionName = basenameWithoutExt(str(page.path)) || title || id
    const dependent = strList(page.sourceFiles ?? page.dependent_files)
    catalogs.push({
      id,
      name: sectionName,
      title: title || sectionName,
      parentId: null,
      order: index,
      prompt: '',
      dependentFiles: dependent,
      relatedCommits: strList(page.relatedCommits ?? page.related_commits)
    })
    items.push({ catalogId: id })
  })
  if (catalogs.length === 0) return null
  const commit = str(root.commit) || str(root.last_commit_id) || str(root.lastCommitId)
  return {
    baselineCommit: commit || null,
    catalogs,
    items,
    nonStandard: true,
    repoName: str(root.repository) || undefined,
    branch: str(root.branch) || undefined,
    locale: str(root.language) || undefined,
    exportedAt: str(root.generatedAt) || undefined
  }
}

export function parseRepowikiMeta(raw: unknown): RepowikiMeta | null {
  const root = asRecord(raw)
  if (!root) return null
  if (Array.isArray(root.wiki_catalogs)) return parseOfficial(root)
  if (Array.isArray(root.pages)) return parseLegacy(root)
  return null
}

const STAMP = '2027-01-01T00:00:00.000Z'

export function serializeRepowikiMeta(meta: RepowikiMeta): string {
  const repoId = meta.repoId || ''
  const stamp = meta.exportedAt || STAMP
  const catalogs = [...meta.catalogs].sort((a, b) => (a.parentId ?? '').localeCompare(b.parentId ?? '') || a.order - b.order)
  const known = new Set(catalogs.map((catalog) => catalog.id))
  const payload: Record<string, unknown> = {
    wiki_catalogs: catalogs.map((catalog) => {
      const parent = catalog.parentId && catalog.parentId !== catalog.id && known.has(catalog.parentId) ? catalog.parentId : ''
      const entry: Record<string, unknown> = {
        id: catalog.id,
        repo_id: repoId,
        name: catalog.name,
        description: catalog.title,
        prompt: catalog.prompt,
        progress_status: 'completed',
        dependent_files: catalog.dependentFiles.join(','),
        gmt_create: stamp,
        gmt_modified: stamp
      }
      if (parent) {
        entry.parent_id = parent
        entry.layer_level = depthOf(catalogs, catalog)
      }
      if (catalog.order !== 0) entry.order = catalog.order
      if (catalog.dependentFiles.length > 0) entry.kk_dependent_files = [...catalog.dependentFiles]
      if (catalog.relatedCommits.length > 0) entry.kk_meta = { related_commits: [...catalog.relatedCommits] }
      return entry
    }),
    wiki_items: meta.items.map((item) => {
      const catalog = catalogs.find((entry) => entry.id === item.catalogId)
      return {
        id: item.catalogId,
        catalog_id: item.catalogId,
        title: catalog?.name ?? item.catalogId,
        description: catalog?.title ?? '',
        extend: '{}',
        progress_status: 'completed',
        repo_id: repoId,
        reference_count: 0,
        gmt_create: stamp,
        gmt_modified: stamp
      }
    }),
    knowledge_relations: catalogs
      .filter((catalog) => catalog.parentId && known.has(catalog.parentId))
      .map((catalog, index) => ({
        id: index + 1,
        source_id: catalog.parentId,
        target_id: catalog.id,
        source_type: 'WIKI_ITEM',
        target_type: 'WIKI_ITEM',
        relationship_type: 'PARENT_CHILD',
        gmt_create: stamp,
        gmt_modified: stamp
      }))
  }
  const extendInfo: Record<string, unknown> = { language: meta.locale || 'zh-CN', active: true, branch: meta.branch || '' }
  payload.wiki_repo = {
    ...(repoId ? { id: repoId } : {}),
    ...(meta.repoName ? { name: meta.repoName } : {}),
    progress_status: 'completed',
    wiki_present_status: 'COMPLETED',
    recovery_checkpoint: 'wiki_generation_completed',
    last_commit_id: meta.baselineCommit || '',
    last_commit_update: stamp,
    gmt_create: stamp,
    gmt_modified: stamp,
    extend_info: JSON.stringify(extendInfo)
  }
  return JSON.stringify(payload, null, 2) + '\n'
}

function depthOf(catalogs: readonly WikiCatalog[], target: WikiCatalog): number {
  let depth = 0
  const seen = new Set<string>([target.id])
  let cursor = target.parentId
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor)
    depth += 1
    cursor = catalogs.find((entry) => entry.id === cursor)?.parentId ?? null
  }
  return depth
}

export function repowikiRoot(repoPath: string): string {
  return join(repoPath, '.qoder', 'repowiki')
}

export function languageDir(repoPath: string, lang: string): string {
  return join(repowikiRoot(repoPath), lang)
}

const LANG_PATTERN = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,4})?$/

/**
 * 把 wiki 段落 relPath 解析成磁盘绝对路径，越界时返回 null。
 * relPath 来自仓库自带的元数据/索引缓存，不可信：先 resolve 再断言落在 `<lang>/content/` 下。
 */
export function pageFilePath(repoPath: string, lang: string, relPath: string): string | null {
  const clean = String(relPath ?? '').replace(/\\/g, '/')
  if (!clean || clean.startsWith('/') || clean.includes('\u0000')) return null
  if (!LANG_PATTERN.test(String(lang ?? ''))) return null
  const base = languageDir(repoPath, lang)
  const contentDir = join(base, 'content')
  const target = resolve(base, clean)
  if (!/\.md$/i.test(target)) return null
  if (target !== contentDir && !target.startsWith(`${contentDir}/`)) return null
  return target
}

/**
 * 把卡片 relPath（形如 `knowledge/<lang>/<dir>/<name>.md`）解析成磁盘绝对路径。
 * dir_name 来自仓库自带的 _index.yaml，同样不可信：先 resolve 再断言落在 `knowledge/<lang>/` 下。
 */
export function knowledgeFilePath(repoPath: string, lang: string, relPath: string): string | null {
  const clean = String(relPath ?? '').replace(/\\/g, '/')
  if (!clean || clean.startsWith('/') || clean.includes('\u0000')) return null
  if (!LANG_PATTERN.test(String(lang ?? ''))) return null
  const root = repowikiRoot(repoPath)
  const localeDir = join(root, 'knowledge', lang)
  const target = resolve(root, clean)
  if (!/\.md$/i.test(target)) return null
  if (!target.startsWith(`${localeDir}/`)) return null
  return target
}

export function metadataPath(repoPath: string, lang: string): string {
  return join(languageDir(repoPath, lang), 'meta', 'repowiki-metadata.json')
}

export async function readRepowikiMeta(repoPath: string, lang: string): Promise<RepowikiMeta | null> {
  try {
    const raw = await readFile(metadataPath(repoPath, lang), 'utf8')
    return parseRepowikiMeta(JSON.parse(raw))
  } catch {
    return null
  }
}

/** 只要 meta 或 content 任一有货就算已生成，对齐 Qoder 的 wiki_present_status 判定入口。 */
export async function isWikiProduced(repoPath: string, lang: string): Promise<boolean> {
  try {
    const info = await stat(metadataPath(repoPath, lang))
    if (info.isFile() && info.size > 0) return true
  } catch {
    // 没有 metadata 时再确认正文目录里确有 markdown
  }
  try {
    const entries = await readdir(join(languageDir(repoPath, lang), 'content'))
    return entries.some((entry) => entry.toLowerCase().endsWith('.md'))
  } catch {
    return false
  }
}
