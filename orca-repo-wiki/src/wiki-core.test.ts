import { assert, test } from 'orca/testing'
import {
  buildGenerationPrompt,
  collectChangedFiles,
  deriveStatus,
  firstHeading,
  hashText,
  pageTitle,
  parseNameOnly,
  parsePlanTemplate,
  parsePorcelainPaths,
  titleFromPath
} from './wiki-core'
import type { WikiState } from './protocol'

test('parses template from wiki_plan.yaml', () => {
  const yaml = ['version: 1', 'repowiki:', '  template: architecture', 'scope:', '  include: []'].join(
    '\n'
  )
  assert.equal(parsePlanTemplate(yaml), 'architecture')
  assert.equal(parsePlanTemplate('repowiki:\n  template: "product_requirement"\n'), 'product_requirement')
  assert.equal(parsePlanTemplate('version: 1\n'), null)
})

test('derives page titles from headings or file names', () => {
  assert.equal(firstHeading('\n# Overview\n\nbody'), 'Overview')
  assert.equal(firstHeading('no heading here'), null)
  assert.equal(pageTitle('# Auth Flow\n\ntext', 'content/auth.md'), 'Auth Flow')
  assert.equal(pageTitle('text only', 'content/api-gateway.md'), 'Api Gateway')
  assert.equal(titleFromPath('content/index.md'), 'Overview')
})

test('hashes text deterministically', () => {
  assert.equal(hashText('hello'), hashText('hello'))
  assert.notEqual(hashText('hello'), hashText('hello!'))
  assert.match(hashText('hello'), /^[0-9a-f]+-[0-9a-f]+$/)
})

test('parses porcelain and name-only git output', () => {
  const porcelain = [' M src/app.ts', '?? src/new.ts', 'R  src/old.ts -> src/renamed.ts', '?? .qoder/repowiki/zh/content/a.md', ''].join('\n')
  assert.deepEqual(parsePorcelainPaths(porcelain), [
    'src/app.ts',
    'src/new.ts',
    'src/renamed.ts',
    '.qoder/repowiki/zh/content/a.md'
  ])
  assert.deepEqual(parseNameOnly('docs/a.md\n\nsrc/b.ts\n'), ['docs/a.md', 'src/b.ts'])
})

test('collects changed files and ignores the wiki directory', () => {
  const changed = collectChangedFiles([
    ['src/app.ts', '.qoder/repowiki/zh/content/a.md', '.qoder/repowiki/wiki_plan.yaml'],
    ['src/app.ts', './docs/readme.md', '.qoder/repowiki']
  ])
  assert.deepEqual(changed, ['docs/readme.md', 'src/app.ts'])
})

test('derives wiki status', () => {
  assert.equal(deriveStatus({ hasWiki: false, changedFiles: [], generating: false }), 'missing')
  assert.equal(deriveStatus({ hasWiki: true, changedFiles: [], generating: false }), 'ready')
  assert.equal(deriveStatus({ hasWiki: true, changedFiles: ['src/a.ts'], generating: false }), 'stale')
  assert.equal(deriveStatus({ hasWiki: false, changedFiles: ['src/a.ts'], generating: true }), 'generating')
})

test('builds a generation prompt compatible with Qoder Repo Wiki', () => {
  const state: WikiState = {
    workspace: { id: 'ws', name: 'repo', branch: 'main', path: '/repo' },
    status: 'stale',
    language: 'zh',
    languages: ['zh'],
    template: 'architecture',
    pages: [
      { path: 'content/overview.md', title: 'Overview', edited: true, bytes: 10, modifiedAt: 1 },
      { path: 'content/api.md', title: 'API', edited: false, bytes: 20, modifiedAt: 2 }
    ],
    changedFiles: ['src/api.ts'],
    head: 'abc',
    generating: null,
    lastGeneratedAt: 1
  }
  const prompt = buildGenerationPrompt({
    state,
    language: 'zh',
    template: 'architecture',
    kind: 'stale'
  })
  assert.match(prompt, /\.qoder\/repowiki\/wiki_plan\.yaml/)
  assert.match(prompt, /\.qoder\/repowiki\/zh\/content\/\*\.md/)
  assert.match(prompt, /\.qoder\/repowiki\/zh\/meta\/repowiki-metadata\.json/)
  assert.match(prompt, /repowiki\.template: architecture/)
  assert.match(prompt, /Simplified Chinese/)
  assert.match(prompt, /src\/api\.ts/)
  assert.match(prompt, /content\/overview\.md/)
  assert.match(prompt, /Do NOT overwrite/)
  assert.match(prompt, /Only create or modify files inside `.qoder\/repowiki\/`/)
})
