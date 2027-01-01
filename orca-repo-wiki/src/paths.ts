// 正文路径规则对齐 Qoder 导出写入器（knowledge-background-worker 的 HTe/nvt/WTe 实测）：
//   文件名 = sectionName.replace(/[/\\:*?"<>|]/g, "_").trim()，空格与中文原样保留；
//   有子节点的段落建同名目录，正文写成 content/<父链>/<自身>/<自身>.md，否则 content/<父链>/<自身>.md。
// Orca 侧另外加了控制字符、点号开头、80 字符上限与渲染条数/深度防护，避免 agent 手写的标题逃逸 content 目录。

export const MAX_SEGMENT_LENGTH = 80
export const MAX_TREE_ITEMS = 2000
export const MAX_TREE_DEPTH = 16

const ILLEGAL = /[/\\:*?"<>|]/g
const CONTROL = /[\u0000-\u001f]/g

function hashSuffix(value: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/** 与 Qoder 写入器一致的字面替换：只换非法字符，空格保留。 */
export function sanitizeName(name: string): string {
  return String(name ?? '').replace(ILLEGAL, '_').trim()
}

function safeSegment(name: string): string {
  const literal = sanitizeName(name)
  const cleaned = literal.replace(CONTROL, '_').replace(/^\.+/, (dots) => '_'.repeat(dots.length))
  if (cleaned.length <= MAX_SEGMENT_LENGTH) return cleaned
  return `${cleaned.slice(0, MAX_SEGMENT_LENGTH - 9).trimEnd()}-${hashSuffix(literal)}`
}

export function contentRelPath(ancestors: readonly string[], name: string, nested = false): string | null {
  const own = safeSegment(name)
  // 空标题不落在父目录自己的文件上，交给调用方按 id 兜底
  if (!own) return null
  const segments = [...ancestors.map(safeSegment).filter((segment) => segment.length > 0), own]
  if (nested) segments.push(own)
  return `content/${segments.join('/')}.md`
}

export interface WikiCatalog {
  id: string
  /** sectionName：决定正文文件名 */
  name: string
  /** 展示标题（官方 wiki_catalogs.description） */
  title: string
  parentId: string | null
  order: number
  prompt: string
  dependentFiles: string[]
  relatedCommits: string[]
}

export interface WikiNode {
  id: string
  parentId: string | null
  ordinal: number
  sectionName: string
  title: string
  relPath: string | null
  dependentFiles: string[]
  relatedCommits: string[]
  depth: number
  hasChildren: boolean
}

export interface WikiTree {
  nodes: WikiNode[]
  truncated: boolean
}

export function buildWikiTree(catalogs: readonly WikiCatalog[]): WikiTree {
  const known = new Map<string, WikiCatalog>()
  for (const item of catalogs) known.set(item.id, item)

  // Qoder 用 parent_id: "" 表示顶层；未知或自引用的 parent 降级为根
  const rawParent = new Map<string, string | null>()
  for (const item of catalogs) {
    const parent = typeof item.parentId === 'string' ? item.parentId.trim() : ''
    rawParent.set(item.id, parent && parent !== item.id && known.has(parent) ? parent : null)
  }

  const nodes: WikiNode[] = []
  let truncated = false
  const parentOf = new Map<string, string | null>()
  for (const item of catalogs) {
    const seen = new Set<string>([item.id])
    let cursor = rawParent.get(item.id) ?? null
    let cyclic = false
    while (cursor) {
      if (seen.has(cursor)) {
        cyclic = true
        break
      }
      seen.add(cursor)
      cursor = rawParent.get(cursor) ?? null
    }
    // 成环的分支整体提到根，既不漏节点也不会死循环
    if (cyclic) truncated = true
    parentOf.set(item.id, cyclic ? null : rawParent.get(item.id) ?? null)
  }

  const childrenOf = new Map<string | null, WikiCatalog[]>()
  for (const item of catalogs) {
    const parent = parentOf.get(item.id) ?? null
    const list = childrenOf.get(parent)
    if (list) list.push(item)
    else childrenOf.set(parent, [item])
  }
  for (const list of childrenOf.values()) {
    list.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'zh-Hans-CN'))
  }

  const walk = (parentId: string | null, depth: number, ancestors: readonly string[]): void => {
    const children = childrenOf.get(parentId) ?? []
    children.forEach((item, ordinal) => {
      if (nodes.length >= MAX_TREE_ITEMS || depth >= MAX_TREE_DEPTH) {
        truncated = true
        return
      }
      const nested = (childrenOf.get(item.id)?.length ?? 0) > 0
      nodes.push({
        id: item.id,
        parentId,
        ordinal,
        sectionName: item.name,
        title: item.title || item.name,
        relPath: contentRelPath(ancestors, item.name, nested),
        dependentFiles: [...item.dependentFiles],
        relatedCommits: [...item.relatedCommits],
        depth,
        hasChildren: nested
      })
      if (nested) walk(item.id, depth + 1, [...ancestors, safeSegment(item.name) || `catalog-${hashSuffix(item.id)}`])
    })
  }

  walk(null, 0, [])
  return { nodes, truncated }
}
