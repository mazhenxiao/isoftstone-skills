import type { WikiState, WikiStatus } from './protocol'

export function firstHeading(markdown: string): string | null {
  for (const line of markdown.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('#')) continue
    const heading = trimmed.replace(/^#+\s*/, '').trim()
    if (heading) return heading
  }
  return null
}

export function titleFromPath(relativePath: string): string {
  const base = relativePath.split('/').pop() ?? relativePath
  const stem = base.replace(/\.md$/i, '')
  if (/^(index|readme)$/i.test(stem)) return 'Overview'
  return stem
    .replace(/[-_]+/g, ' ')
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase())
}

export function pageTitle(markdown: string, relativePath: string): string {
  return firstHeading(markdown) ?? titleFromPath(relativePath)
}

export function hashText(text: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `${hash.toString(16)}-${text.length.toString(16)}`
}

function unquote(value: string): string {
  const trimmed = value.trim()
  if (!trimmed.startsWith('"') || !trimmed.endsWith('"')) return trimmed
  return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\')
}

export function parsePorcelainPaths(porcelain: string): string[] {
  const paths: string[] = []
  for (const raw of porcelain.split(/\r?\n/)) {
    if (!raw.trim()) continue
    let rest = raw.slice(3)
    const arrow = rest.indexOf(' -> ')
    if (arrow >= 0) rest = rest.slice(arrow + 4)
    rest = unquote(rest)
    if (rest) paths.push(rest)
  }
  return paths
}

export function parseNameOnly(output: string): string[] {
  return output
    .split(/\r?\n/)
    .map((line) => unquote(line))
    .filter((line) => line.length > 0)
}

export function isWikiOwned(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\.\//, '')
  return normalized === '.qoder/repowiki' || normalized.startsWith('.qoder/repowiki/')
}

export function collectChangedFiles(lists: readonly (readonly string[])[]): string[] {
  const changed = new Set<string>()
  for (const list of lists) {
    for (const item of list) {
      const normalized = item.replace(/\\/g, '/').replace(/^\.\//, '')
      if (!normalized || isWikiOwned(normalized)) continue
      changed.add(normalized)
    }
  }
  return [...changed].sort()
}

export function deriveStatus(args: {
  hasWiki: boolean
  changedFiles: readonly string[]
  generating: boolean
}): WikiStatus {
  if (args.generating) return 'generating'
  if (!args.hasWiki) return 'missing'
  if (args.changedFiles.length > 0) return 'stale'
  return 'ready'
}
