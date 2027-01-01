// Minimal YAML subset for the Repo Wiki contract files (wiki_plan.yaml, _index.yaml, _module.yaml).
// Scalars are always returned as strings; an empty value becomes null. Block scalars keep their folds.

export type YamlNode = string | null | YamlNode[] | { [key: string]: YamlNode }

const TAB_WIDTH = 2

function findKeyColon(body: string): number {
  let quote = ''
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i]
    if (quote) {
      if (char === '\\' && quote === '"') i += 1
      else if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === '#' && (i === 0 || /\s/.test(body[i - 1] ?? ''))) return -1
    if (char === ':' && (i === body.length - 1 || body[i + 1] === ' ')) return i
  }
  return -1
}

function stripTrailingComment(value: string): string {
  let quote = ''
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i]
    if (quote) {
      if (char === '\\' && quote === '"') i += 1
      else if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === '#' && /\s/.test(value[i - 1] ?? '')) return value.slice(0, i).trimEnd()
  }
  return value
}

function unquote(value: string): string {
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
    const inner = value.slice(1, -1)
    if (value.startsWith('"')) return inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\')
    return inner.replace(/''/g, "'")
  }
  return value
}

function splitInline(inner: string): string[] {
  const parts: string[] = []
  let quote = ''
  let current = ''
  for (const char of inner) {
    if (quote) {
      current += char
      if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      current += char
      continue
    }
    if (char === ',') {
      parts.push(current)
      current = ''
      continue
    }
    current += char
  }
  if (current.trim() || parts.length > 0) parts.push(current)
  return parts.map((part) => unquote(part.trim())).filter((part, index) => part !== '' || index < parts.length - 1)
}

function parseScalar(raw: string): YamlNode {
  const value = stripTrailingComment(raw.trim())
  if (!value || value === '~' || value === 'null') return null
  if (value.startsWith('[') && value.endsWith(']')) return splitInline(value.slice(1, -1))
  if (value.startsWith('{') && value.endsWith('}')) {
    const out: { [key: string]: YamlNode } = {}
    for (const part of splitInline(value.slice(1, -1))) {
      const colon = findKeyColon(part)
      if (colon > 0) out[unquote(part.slice(0, colon).trim())] = parseScalar(part.slice(colon + 1))
    }
    return out
  }
  return unquote(value)
}

class Reader {
  private readonly lines: string[]
  private index = 0

  constructor(text: string) {
    this.lines = text
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/^[\t ]+/, (lead) => lead.replace(/\t/g, ' '.repeat(TAB_WIDTH))))
  }

  private indentOf(line: string): number {
    return line.length - line.trimStart().length
  }

  private peek(): number {
    for (let i = this.index; i < this.lines.length; i += 1) {
      const trimmed = this.lines[i].trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      this.index = i
      return i
    }
    this.index = this.lines.length
    return -1
  }

  private blockScalar(parentIndent: number, header: string): string {
    const folded = header.startsWith('>')
    const explicit = Number.parseInt(header.replace(/[^\d]/g, ''), 10)
    const baseIndent = Number.isFinite(explicit) ? parentIndent + explicit : -1
    const collected: string[] = []
    let strip = baseIndent
    while (this.index < this.lines.length) {
      const line = this.lines[this.index]
      const blank = !line.trim()
      if (!blank && this.indentOf(line) <= parentIndent) break
      if (blank && this.index + 1 < this.lines.length) {
        const ahead = this.lines[this.index + 1]
        if (!ahead.trim() || this.indentOf(ahead) <= parentIndent) {
          collected.push('')
          this.index += 1
          continue
        }
      }
      if (strip < 0 && !blank) strip = this.indentOf(line)
      collected.push(blank ? '' : line.slice(strip))
      this.index += 1
    }
    while (collected.length > 0 && !collected[collected.length - 1].trim()) collected.pop()
    if (!folded) return collected.join('\n')
    let foldedOut = ''
    for (const line of collected) {
      if (!line.trim()) {
        foldedOut += '\n'
        continue
      }
      if (!foldedOut) foldedOut = line.trim()
      else if (foldedOut.endsWith('\n')) foldedOut += line.trim()
      else foldedOut += ' ' + line.trim()
    }
    return foldedOut
  }

  private parseNode(indent: number): YamlNode {
    const i = this.peek()
    if (i < 0) return null
    const body = this.lines[i].trimStart()
    return body === '-' || body.startsWith('- ') ? this.parseSequence(indent) : this.parseMapping(indent)
  }

  private parseMapping(indent: number): { [key: string]: YamlNode } {
    const out: { [key: string]: YamlNode } = {}
    for (;;) {
      const i = this.peek()
      if (i < 0) break
      const lineIndent = this.indentOf(this.lines[i])
      if (lineIndent !== indent) break
      const body = this.lines[i].trimStart()
      if (body === '-' || body.startsWith('- ')) break
      const colon = findKeyColon(body)
      if (colon <= 0) break
      const key = unquote(body.slice(0, colon).trim())
      const rest = body.slice(colon + 1).trim()
      this.index = i + 1
      if (!rest) {
        const j = this.peek()
        const childIndent = j >= 0 ? this.indentOf(this.lines[j]) : -1
        const childBody = j >= 0 ? this.lines[j].trimStart() : ''
        const isSequenceItem = childBody === '-' || childBody.startsWith('- ')
        // 序列既可以缩进一级、也可以与键同列（Qoder 导出用后者）
        if (childIndent > lineIndent) out[key] = this.parseNode(childIndent)
        else if (childIndent === lineIndent && isSequenceItem) out[key] = this.parseSequence(childIndent)
        else out[key] = null
      } else if (rest[0] === '|' || rest[0] === '>') {
        out[key] = this.blockScalar(lineIndent, rest)
      } else {
        out[key] = parseScalar(rest)
      }
    }
    return out
  }

  private parseSequence(indent: number): YamlNode[] {
    const out: YamlNode[] = []
    for (;;) {
      const i = this.peek()
      if (i < 0) break
      const lineIndent = this.indentOf(this.lines[i])
      const body = this.lines[i].trimStart()
      if (lineIndent !== indent || !(body === '-' || body.startsWith('- '))) break
      const content = body === '-' ? '' : body.slice(2).trim()
      const contentColumn = this.indentOf(this.lines[i]) + (body.length - body.trimStart().length === 1 ? 2 : 2)
      this.index = i + 1
      if (!content) {
        const j = this.peek()
        if (j >= 0 && this.indentOf(this.lines[j]) > lineIndent) out.push(this.parseNode(this.indentOf(this.lines[j])))
        else out.push(null)
        continue
      }
      if (findKeyColon(content) > 0) {
        this.lines[i] = ' '.repeat(contentColumn) + content
        this.index = i
        out.push(this.parseMapping(contentColumn))
        continue
      }
      out.push(parseScalar(content))
    }
    return out
  }

  read(): YamlNode {
    const i = this.peek()
    if (i < 0) return null
    return this.parseNode(this.indentOf(this.lines[i]))
  }
}

export function parseYaml(text: string): YamlNode {
  return new Reader(text).read()
}

function needsQuotes(value: string): boolean {
  if (value === '') return true
  if (/^[\s>|@`&*!%'"[\]{}#-]/.test(value)) return true
  if (/[:]\s/.test(value) || value.endsWith(':')) return true
  if (/\s#/.test(value)) return true
  if (/\s$/.test(value) || /\s{2,}/.test(value)) return true
  return /^(true|false|null|~|[-+]?\d+(\.\d+)?)$/i.test(value)
}

function encodeScalar(value: string): string {
  if (!needsQuotes(value)) return value
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function encodeValue(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return encodeScalar(String(value))
}

function isPlainObject(value: YamlNode): value is { [key: string]: YamlNode } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function serialize(value: YamlNode, indent: number): string[] {
  const pad = ' '.repeat(indent)
  if (value === null) return [`${pad}null`]
  if (Array.isArray(value)) {
    if (value.length === 0) return [`${pad}[]`]
    const lines: string[] = []
    for (const item of value) {
      if (isPlainObject(item)) {
        const nested = serialize(item, indent + 2)
        if (nested.length === 0) {
          lines.push(`${pad}- {}`)
          continue
        }
        lines.push(`${pad}- ${nested[0].slice(indent + 2)}`)
        for (const extra of nested.slice(1)) lines.push(extra)
      } else if (Array.isArray(item) || item === null) {
        lines.push(`${pad}-`)
        lines.push(...serialize(item, indent + 2))
      } else {
        lines.push(`${pad}- ${encodeValue(item)}`)
      }
    }
    return lines
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value)
    if (keys.length === 0) return [`${pad}{}`]
    const lines: string[] = []
    for (const key of keys) {
      const entry = value[key]
      const encodedKey = needsQuotes(key) ? encodeScalar(key) : key
      if (Array.isArray(entry)) {
        if (entry.length === 0) lines.push(`${pad}${encodedKey}: []`)
        else {
          lines.push(`${pad}${encodedKey}:`)
          lines.push(...serialize(entry, indent))
        }
      } else if (isPlainObject(entry)) {
        const nested = serialize(entry, indent + 2)
        if (nested.length === 0) lines.push(`${pad}${encodedKey}: {}`)
        else {
          lines.push(`${pad}${encodedKey}:`)
          lines.push(...nested)
        }
      } else if (entry === null) {
        lines.push(`${pad}${encodedKey}:`)
      } else {
        lines.push(`${pad}${encodedKey}: ${encodeValue(entry)}`)
      }
    }
    return lines
  }
  if (typeof value === 'string' && value.includes('\n')) {
    const lines = [`${pad}|-`]
    for (const line of value.split('\n')) lines.push(`${pad}  ${line}`)
    return lines
  }
  return [`${pad}${encodeValue(value)}`]
}

export function toYaml(value: YamlNode, opts?: { indent?: number }): string {
  return serialize(value, opts?.indent ?? 0).join('\n') + '\n'
}

export function asString(value: YamlNode | undefined): string {
  if (typeof value === 'string') return value
  return ''
}

export function asNumber(value: YamlNode | undefined): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())) return Number(value)
  return null
}

export function asArray(value: YamlNode | undefined): YamlNode[] {
  return Array.isArray(value) ? value : []
}

export function asRecord(value: YamlNode | undefined): { [key: string]: YamlNode } {
  return isPlainObject(value) ? value : {}
}
