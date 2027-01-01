// knowledge/<lang>/ 卡片导出布局解析。字段面取自 Qoder 写入器源码
// （knowledge-background-worker 的 _index/_module render：schema_version/locale/commit/branch/
//  exported_at/modules{<path>:{dir_name,title,scope,source_files,children,depends_on,related_to,...}}/
//  kk_relations[{a_id,b_id,kind,meta}]，_module.yaml 另有 module_path/title/kk_module_id/kk_ordinal/
//  kk_meta/kk_cards{cardType:{id,title,entity_key,meta}}/kk_repo_cards）。
// 目录名规则与正文不同：Vbt = title 把 "/" 换成 "_"、删掉 [\\:*?"<>|]、按码点截断 80、重名追加 _2，
// 全空则落 "_unnamed"。

import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { asArray, asNumber, asRecord, asString, parseYaml } from './yaml-mini'
import { repowikiRoot } from './repowiki-fs'

export type RelationKind = 'depends_on' | 'related_to' | 'version_of' | 'similar_to'

export const RELATION_KINDS: RelationKind[] = ['depends_on', 'related_to', 'version_of', 'similar_to']
const MAX_DIR_NAME = 80
const UNNAMED_DIR = '_unnamed'
const SLUG = /^[a-z0-9_]{1,64}$/

/** 卡片类别 → 中文显示文件名（Qoder UTe 表） */
export const CARD_CATEGORY_NAMES: Record<string, string> = {
  overview: '概述',
  architecture_design: '架构设计',
  tech_stack: '技术栈',
  coding_conventions: '编码规范',
  unique_setup_and_commands: '特殊配置与命令'
}

const CATEGORY_SLUGS: Record<string, string> = {}
for (const [slug, name] of Object.entries(CARD_CATEGORY_NAMES)) CATEGORY_SLUGS[name] = slug

export function categorySlug(fileName: string, locale = 'zh'): string | null {
  const stem = fileName.replace(/\.md$/i, '')
  if (CATEGORY_SLUGS[stem]) return CATEGORY_SLUGS[stem]
  if (CARD_CATEGORY_NAMES[stem]) return stem
  return locale.startsWith('en') ? stem.toLowerCase() : null
}

export function categoryName(slug: string, locale = 'zh'): string {
  if (!locale.startsWith('en') && CARD_CATEGORY_NAMES[slug]) return CARD_CATEGORY_NAMES[slug]
  return slug
}

export function parseCategoryAnchor(line: string): string | null {
  const match = String(line ?? '').match(/^\s{0,3}##\s.+?<!--\s*category:([A-Za-z0-9_ -]+?)\s*-->/)
  if (!match) return null
  const slug = match[1].trim()
  return SLUG.test(slug) ? slug : null
}

export function dirNameFor(title: string, taken?: Set<string>): string {
  let base = ''
  const withoutIllegal = String(title ?? '').replace(/\//g, '_').replace(/[\\:*?"<>|]/g, '')
  for (const char of withoutIllegal) {
    if (base.length >= MAX_DIR_NAME) break
    base += char
  }
  base = base.trim() || UNNAMED_DIR
  if (!taken) return base
  let candidate = base
  let index = 2
  while (taken.has(candidate)) {
    candidate = `${base}_${index}`
    index += 1
  }
  taken.add(candidate)
  return candidate
}

export interface CardModule {
  path: string
  dirName: string
  title: string
  scope: string[]
  parentPath: string | null
  ordinal: number
  moduleId?: string
}

export interface CardItem {
  id: string
  modulePath: string | null
  cardType: string
  title: string
  relPath: string
  summary: string
  entityKey?: string
}

export interface CardRelation {
  from: string
  to: string
  kind: RelationKind | string
  reason?: string
}

export interface CardsDomain {
  commit: string | null
  branch: string | null
  exportedAt: string | null
  modules: CardModule[]
  cards: CardItem[]
  repoCards: CardItem[]
  relations: CardRelation[]
  /** 单个文件或目录读坏不影响其余模块，坏项记在这里 */
  scanErrors: string[]
}

function stringsOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => (typeof item === 'string' ? item.trim() : '')).filter((item) => item.length > 0)
  const single = typeof value === 'string' ? value.trim() : ''
  return single ? [single] : []
}

function relationsOf(modulePath: string, record: Record<string, unknown>): CardRelation[] {
  const out: CardRelation[] = []
  for (const kind of RELATION_KINDS) {
    for (const entry of asArray(record[kind])) {
      const item = asRecord(entry)
      const target = asString(item.path) || asString(item.target)
      if (!target) continue
      const reason = asString(item.reason)
      out.push(reason ? { from: modulePath, to: target, kind, reason } : { from: modulePath, to: target, kind })
    }
  }
  return out
}

function indexModules(index: Record<string, unknown>): { modules: CardModule[]; raw: Map<string, unknown> } {
  const modules = asRecord(index.modules)
  const parentOf = new Map<string, string>()
  for (const [path, raw] of Object.entries(modules)) {
    for (const child of stringsOf(asRecord(raw).children)) parentOf.set(child, path)
  }
  const ordinals = new Map<string, number>()
  const out: CardModule[] = []
  for (const [path, raw] of Object.entries(modules)) {
    const record = asRecord(raw)
    const parent = parentOf.get(path) ?? null
    const ordinal = ordinals.get(parent ?? '') ?? 0
    ordinals.set(parent ?? '', ordinal + 1)
    const scope = stringsOf(record.scope).length > 0 ? stringsOf(record.scope) : stringsOf(asRecord(record.kk_meta).paths)
    const dirName = asString(record.dir_name)
    out.push({
      path,
      dirName: dirName || dirNameFor(asString(record.title) || path),
      title: asString(record.title) || path,
      scope,
      parentPath: parent,
      ordinal,
      moduleId: asString(record.kk_module_id) || undefined
    })
  }
  return { modules: out, raw: new Map(Object.entries(modules).map(([path, value]) => [path, asRecord(value)])) }
}

async function readYamlFile(path: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed = parseYaml(await readFile(path, 'utf8'))
    const record = asRecord(parsed)
    return Object.keys(record).length > 0 ? record : null
  } catch {
    return null
  }
}

export async function readCardsDomain(repoPath: string, lang: string): Promise<CardsDomain | null> {
  const knowledgeDir = join(repowikiRoot(repoPath), 'knowledge')
  const index = await readYamlFile(join(knowledgeDir, lang, '_index.yaml'))
  if (!index) return null
  if (asNumber(index.schema_version) !== 1) return null

  const scanErrors: string[] = []
  const { modules, raw } = indexModules(index)

  const cards: CardItem[] = []
  const relations: CardRelation[] = []
  const repoTypes: string[] = []
  const localeDir = join(knowledgeDir, lang)

  for (const entry of stringsOf(index.kk_repo_cards)) repoTypes.push(entry)

  // 模块关系既可能写在 _index.modules[*].depends_on，也可能只在 _module.yaml 里，两处都读
  for (const module of modules) {
    relations.push(...relationsOf(module.path, asRecord(raw.get(module.path))))
    const dirPath = join(localeDir, module.dirName)
    const file = await readYamlFile(join(dirPath, '_module.yaml'))
    if (!file) {
      scanErrors.push(`knowledge/${lang}/${module.dirName}/_module.yaml`)
      continue
    }
    module.moduleId = asString(file.kk_module_id) || module.moduleId
    const ordinal = asNumber(file.kk_ordinal)
    if (ordinal !== null) module.ordinal = ordinal
    for (const type of stringsOf(file.kk_repo_cards)) {
      if (!repoTypes.includes(type)) repoTypes.push(type)
    }
    relations.push(...relationsOf(module.path, file))
    const declared = asRecord(file.kk_cards)
    for (const [cardType, raw] of Object.entries(declared)) {
      const record = asRecord(raw)
      const title = asString(record.title) || cardType
      const entityKey = asString(record.entity_key)
      cards.push({
        id: asString(record.id) || `${module.path}/${cardType}`,
        modulePath: module.path,
        cardType,
        title,
        relPath: `knowledge/${lang}/${module.dirName}/${categoryName(cardType, lang)}.md`,
        summary: asString(asRecord(record.meta).summary),
        ...(entityKey ? { entityKey } : {})
      })
    }
    const inline = asRecord(file.cards)
    for (const [cardType, raw] of Object.entries(inline)) {
      const record = asRecord(raw)
      if (cards.some((card) => card.modulePath === module.path && card.cardType === cardType)) continue
      cards.push({
        id: asString(record.id) || `${module.path}/${cardType}`,
        modulePath: module.path,
        cardType,
        title: asString(record.title) || cardType,
        relPath: `knowledge/${lang}/${module.dirName}/${categoryName(cardType, lang)}.md`,
        summary: asString(record.summary)
      })
    }
  }

  const repoCards: CardItem[] = []
  const rootModule = await readYamlFile(join(localeDir, '_module.yaml'))
  for (const type of stringsOf(rootModule?.kk_repo_cards)) {
    if (!repoTypes.includes(type)) repoTypes.push(type)
  }
  if (repoTypes.length > 0) {
    let loose: string[] = []
    try {
      loose = (await readdir(localeDir)).filter((entry) => entry.toLowerCase().endsWith('.md'))
    } catch {
      scanErrors.push(`knowledge/${lang}`)
    }
    for (const type of repoTypes) {
      const wanted = categoryName(type, lang).toLowerCase()
      const hit = loose.find((entry) => entry.replace(/\.md$/i, '').toLowerCase() === wanted)
      repoCards.push({
        id: `repo/${type}`,
        modulePath: null,
        cardType: type,
        title: categoryName(type, lang),
        relPath: hit ? `knowledge/${lang}/${hit}` : '',
        summary: ''
      })
    }
  }

  for (const entry of asArray(index.kk_relations)) {
    const record = asRecord(entry)
    const from = asString(record.a_id)
    const to = asString(record.b_id)
    const kind = asString(record.kind)
    if (!from || !to || !kind) continue
    const reason = asString(asRecord(record.meta).reason)
    relations.push(reason ? { from, to, kind, reason } : { from, to, kind })
  }

  // 同一对关系会在 _index 与 _module 各写一次，去重并保留带 reason 的那条
  const unique = new Map<string, CardRelation>()
  for (const relation of relations) {
    const key = `${relation.from}\u0000${relation.to}\u0000${relation.kind}`
    const previous = unique.get(key)
    if (!previous || (!previous.reason && relation.reason)) unique.set(key, relation)
  }

  return {
    commit: asString(index.commit) || null,
    branch: asString(index.branch) || null,
    exportedAt: asString(index.exported_at) || null,
    modules,
    cards,
    repoCards,
    relations: [...unique.values()],
    scanErrors
  }
}

export async function isCardsProduced(repoPath: string, lang: string): Promise<boolean> {
  const localeDir = join(repowikiRoot(repoPath), 'knowledge', lang)
  const index = await readYamlFile(join(localeDir, '_index.yaml'))
  if (!index) return false
  const modules = indexModules(index).modules
  if (modules.length === 0) return false
  for (const module of modules) {
    if (await readYamlFile(join(localeDir, module.dirName, '_module.yaml'))) return true
  }
  return (await readYamlFile(join(localeDir, '_module.yaml'))) !== null
}
