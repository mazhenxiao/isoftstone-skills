import type { WikiState, WikiStatus } from './protocol'

export function parsePlanTemplate(yaml: string): string | null {
  for (const line of yaml.split(/\r?\n/)) {
    const match = line.match(/^\s*template\s*:\s*["']?([A-Za-z0-9_-]+)["']?\s*(?:#.*)?$/)
    if (match) return match[1]
  }
  return null
}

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

const LANGUAGE_NAMES: Record<string, string> = {
  zh: 'Simplified Chinese',
  en: 'English',
  ja: 'Japanese',
  ko: 'Korean'
}

export function buildGenerationPrompt(args: {
  state: WikiState
  language: string
  template: string
  kind: 'full' | 'stale'
}): string {
  const { state, language, template, kind } = args
  const languageName = LANGUAGE_NAMES[language] ?? language
  const editedPages = state.pages.filter((page) => page.edited).map((page) => page.path)
  const lines: string[] = []

  lines.push(
    `Generate or refresh the Qoder Repo Wiki for this repository in the "${language}" language directory.`,
    '',
    'Required layout (must stay compatible with Qoder Repo Wiki):',
    '- `.qoder/repowiki/wiki_plan.yaml` with `version: 1`, `repowiki.template: ' + template + '`, `repowiki.documents` listing every page, and `scope.include` / `scope.exclude`.',
    `- \`.qoder/repowiki/${language}/content/*.md\`: one Markdown document per page listed in wiki_plan.yaml.`,
    `- \`.qoder/repowiki/${language}/meta/repowiki-metadata.json\`: JSON metadata describing the generated pages (keep valid JSON).`,
    `- Write all page content in ${languageName}.`,
    '- Only create or modify files inside `.qoder/repowiki/`. Do not touch source code or commit unless the user asks.',
    ''
  )

  if (kind === 'stale') {
    lines.push('The existing wiki is stale. Focus the refresh on the changed areas:')
  } else {
    lines.push('Build the wiki from scratch (or fully refresh the existing pages):')
  }

  if (state.changedFiles.length > 0) {
    lines.push('Changed files since the wiki was last generated:')
    for (const file of state.changedFiles.slice(0, 80)) lines.push(`- ${file}`)
    if (state.changedFiles.length > 80) lines.push(`- ... and ${state.changedFiles.length - 80} more`)
    lines.push('')
  }

  if (state.pages.length > 0) {
    lines.push('Existing pages:')
    for (const page of state.pages) lines.push(`- ${page.path}: ${page.title}`)
    lines.push('')
  }

  if (editedPages.length > 0) {
    lines.push(
      'These pages were manually edited by the user. Do NOT overwrite or delete them; keep their content intact and only reference them:',
      ...editedPages.map((page) => `- ${page}`),
      ''
    )
  }

  lines.push(
    'When finished, reply with a short summary of the pages created, updated or intentionally left untouched.'
  )

  return lines.join('\n')
}
