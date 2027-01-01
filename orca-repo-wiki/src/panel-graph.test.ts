// 面板模块图必须保持"无 node 依赖"：插件 frame 里加载不到 node: 模块，
// 而 Orca 只会报 src/panel.tsx 这个入口 Failed to fetch dynamically imported module，
// 不告诉你是哪个下游模块拖垮了整张图（v0.1.1 就栽在 protocol re-export repowiki-cards 上）。
import { assert, test } from 'orca/testing'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 只取"值导入"的相对路径：`import type` / `export type` 会被转译擦除，不构成运行时依赖 */
function valueImports(source: string): string[] {
  const found: string[] = []
  let buffer = ''
  let typeOnly = false
  for (const raw of source.split('\n')) {
    const line = raw.trim()
    if (!buffer) {
      if (!/^(import|export)\b/.test(line)) continue
      typeOnly = /^(import|export)\s+type\b/.test(line)
      buffer = line
    } else if (line === '') {
      buffer = ''
      typeOnly = false
      continue
    } else {
      buffer += ` ${line}`
    }
    const match = buffer.match(/from\s+'(\.[^']+)'/)
    if (match) {
      if (!typeOnly) found.push(match[1])
      buffer = ''
      typeOnly = false
    }
  }
  return found
}

function moduleGraph(entry: string, seen = new Set<string>()): Set<string> {
  if (seen.has(entry)) return seen
  seen.add(entry)
  for (const spec of valueImports(readFileSync(entry, 'utf8'))) {
    const base = resolve(dirname(entry), spec)
    const target = existsSync(`${base}.tsx`) ? `${base}.tsx` : `${base}.ts`
    if (existsSync(target)) moduleGraph(target, seen)
  }
  return seen
}

test('the panel module graph stays free of node builtins', () => {
  const here = fileURLToPath(new URL('.', import.meta.url))
  const graph = [...moduleGraph(resolve(here, 'panel.tsx'))].sort()

  assert.ok(graph.length > 3, `面板图只解析出 ${graph.length} 个模块，解析正则该修了`)
  for (const file of graph) {
    const offenders = readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => /^\s*(import|export)\b.*from\s+'node:/.test(line))
    assert.deepEqual(
      offenders,
      [],
      `${file.split('/').pop()} 引了 node: 模块，面板在 frame 里会整块加载失败：${offenders.join(' | ')}`
    )
  }
})
