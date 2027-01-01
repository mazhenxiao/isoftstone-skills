// wiki_plan.yaml 读写与校验。字段面取自 Qoder 官方 io/layout/repowiki-plan 契约：
//   version: 1
//   repowiki:
//     template: architecture | product_requirement
//     notes: [{ text, author? }]
//     documents: [{ title, goal, parent?, hints?, template? }]
//   knowledgecard:
//     notes: [{ text, author? }]
// scope 官方声明不支持，序列化时不写；goal 为空的 documents 条目会被 Qoder 丢弃，
// 因此校验阶段直接报 error，而不是让 Agent 写出一份静默残缺的计划。

import { asArray, asRecord, asString, parseYaml, toYaml } from './yaml-mini'
import type { YamlNode } from './yaml-mini'

export const MAX_PLAN_BYTES = 2 * 1024 * 1024
export const MAX_DOCUMENTS = 500
export const MAX_CHILDREN_PER_PARENT = 80
export const MAX_NOTES = 50
export const MAX_TITLE = 100
export const MAX_GOAL = 5000
export const MAX_NOTE_TEXT = 10000

export interface PlanNote {
  text: string
  author?: string
}

export interface PlanDoc {
  title: string
  goal: string
  parent?: string
  hints?: string
  template?: string
}

export interface WikiPlan {
  version: 1
  template: string
  notes: PlanNote[]
  documents: PlanDoc[]
  cardNotes: PlanNote[]
}

export interface PlanIssue {
  level: 'error' | 'warn'
  path: string
  message: string
}

const TEMPLATES = ['architecture', 'product_requirement']

function notesOf(value: YamlNode | undefined): PlanNote[] {
  const out: PlanNote[] = []
  for (const entry of asArray(value)) {
    if (typeof entry === 'string') {
      const text = entry.trim()
      if (text) out.push({ text })
      continue
    }
    const record = asRecord(entry)
    const text = asString(record.text) || asString(record.note)
    if (!text.trim()) continue
    const author = asString(record.author)
    out.push(author ? { text, author } : { text })
  }
  return out
}

function docsOf(value: YamlNode | undefined): PlanDoc[] {
  const out: PlanDoc[] = []
  asArray(value).forEach((entry, index) => {
    const record = asRecord(entry)
    const title = asString(record.title) || asString(record.name) || asString(record.path) || `document-${index + 1}`
    const doc: PlanDoc = { title, goal: asString(record.goal) || asString(record.summary) }
    const parent = asString(record.parent) || asString(record.parentTitle)
    if (parent) doc.parent = parent
    const hints = asString(record.hints) || asString(record.scope)
    if (hints) doc.hints = hints
    const template = asString(record.template)
    if (template) doc.template = template
    out.push(doc)
  })
  return out
}

export function parseWikiPlan(yaml: string): WikiPlan | null {
  const root = asRecord(parseYaml(String(yaml ?? '')))
  if (Object.keys(root).length === 0) return null
  const repowiki = asRecord(root.repowiki)
  const source = Object.keys(repowiki).length > 0 ? repowiki : root
  const knowledgecard = asRecord(root.knowledgecard ?? root['knowledge-card'] ?? root.cards)
  return {
    version: 1,
    template: asString(source.template) || asString(root.template),
    notes: notesOf(source.notes),
    documents: docsOf(source.documents),
    cardNotes: notesOf(knowledgecard.notes)
  }
}

export function serializeWikiPlan(plan: WikiPlan): string {
  const repowiki: { [key: string]: YamlNode } = {}
  if (plan.template) repowiki.template = plan.template
  if (plan.notes.length > 0) repowiki.notes = plan.notes.map((note) => ({ ...note }))
  if (plan.documents.length > 0) repowiki.documents = plan.documents.map((doc) => ({ ...doc }))
  const root: { [key: string]: YamlNode } = { version: plan.version }
  if (Object.keys(repowiki).length > 0) root.repowiki = repowiki
  if (plan.cardNotes.length > 0) root.knowledgecard = { notes: plan.cardNotes.map((note) => ({ ...note })) }
  return toYaml(root)
}

function utf8Length(text: string): number {
  let size = 0
  for (const char of text) {
    const point = char.codePointAt(0) ?? 0
    size += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4
  }
  return size
}

export function validateWikiPlan(plan: WikiPlan): PlanIssue[] {
  const issues: PlanIssue[] = []
  const template = plan.template.trim()
  if (template && !TEMPLATES.includes(template)) {
    issues.push({ level: 'error', path: 'repowiki.template', message: `模板只支持 ${TEMPLATES.join(' / ')}` })
  }

  if (plan.notes.length > MAX_NOTES) {
    issues.push({ level: 'warn', path: 'repowiki.notes', message: `说明超过 ${MAX_NOTES} 条，后续条目会被忽略` })
  }
  plan.notes.forEach((note, index) => {
    if (note.text.length > MAX_NOTE_TEXT) {
      issues.push({ level: 'warn', path: `repowiki.notes[${index}].text`, message: `说明超过 ${MAX_NOTE_TEXT} 字符，会被截断` })
    }
  })
  plan.cardNotes.forEach((note, index) => {
    if (note.text.length > MAX_NOTE_TEXT) {
      issues.push({ level: 'warn', path: `knowledgecard.notes[${index}].text`, message: `说明超过 ${MAX_NOTE_TEXT} 字符，会被截断` })
    }
  })

  if (plan.documents.length > MAX_DOCUMENTS) {
    issues.push({ level: 'error', path: 'repowiki.documents', message: `页面条目超过 ${MAX_DOCUMENTS} 条上限` })
  }

  const titles = new Set<string>()
  for (const doc of plan.documents) titles.add(doc.title)
  const childCounts = new Map<string, number>()
  plan.documents.forEach((doc, index) => {
    const path = `repowiki.documents[${index}]`
    if (!doc.title.trim()) issues.push({ level: 'error', path: `${path}.title`, message: '标题不能为空' })
    if (doc.title.length > MAX_TITLE) {
      issues.push({ level: 'warn', path: `${path}.title`, message: `标题超过 ${MAX_TITLE} 字符，会被截断` })
    }
    if (!doc.goal.trim()) issues.push({ level: 'error', path: `${path}.goal`, message: '缺少 goal，Qoder 会丢弃该条目' })
    if (doc.goal.length > MAX_GOAL) {
      issues.push({ level: 'warn', path: `${path}.goal`, message: `写作目标超过 ${MAX_GOAL} 字符，会被截断` })
    }
    if (doc.template && !TEMPLATES.includes(doc.template)) {
      issues.push({ level: 'warn', path: `${path}.template`, message: `模板只支持 ${TEMPLATES.join(' / ')}` })
    }
    const parent = doc.parent?.trim()
    if (!parent) return
    if (parent === doc.title || !titles.has(parent)) {
      issues.push({ level: 'warn', path: `${path}.parent`, message: `父级「${parent}」不存在，会被降级为根节点` })
      return
    }
    const count = (childCounts.get(parent) ?? 0) + 1
    childCounts.set(parent, count)
    if (count === MAX_CHILDREN_PER_PARENT + 1) {
      issues.push({ level: 'warn', path: `${path}.parent`, message: `同一父级下的子页面超过 ${MAX_CHILDREN_PER_PARENT} 个` })
    }
  })

  if (utf8Length(serializeWikiPlan(plan)) > MAX_PLAN_BYTES) {
    issues.push({ level: 'error', path: 'wiki_plan.yaml', message: `计划超过 ${MAX_PLAN_BYTES} 字节上限` })
  }
  return issues
}

export function detectTemplate(yaml: string): string | null {
  return parseWikiPlan(yaml)?.template || null
}
