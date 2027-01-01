// Agent 兜底生成时投喂的提示词。契约样例由 serializeWikiPlan / serializeRepowikiMeta 生成，
// 字段面改了这里会跟着变，不会出现"提示词教旧格式、面板读新格式"的分裂。
// 硬约束：host.call('agent.launch') 的 prompt 上限是 4096 字符。字段级样例放进
// .qoder/repowiki/.orca/generation-guide.md（worker 落盘），提示词只留必读要点 + 动态清单，
// 这样页面树再大也不会把变更文件清单挤掉。
// 正文与卡片两套命名规则不同（正文保留空格与中文，卡片目录删非法字符并截 80），两段规则分开写。

import { join } from 'node:path'
import { repowikiRoot, serializeRepowikiMeta } from './repowiki-fs'
import type { RepowikiMeta } from './repowiki-fs'
import type { WikiNode } from './paths'
import { serializeWikiPlan } from './wiki-plan'
import type { WikiPlan } from './wiki-plan'

const LANGUAGE_NAMES: Record<string, string> = {
  zh: '简体中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어'
}

export const GUIDE_REL_PATH = '.qoder/repowiki/.orca/generation-guide.md'

/** 契约文档落盘位置：由 worker 在派发前写出，提示词只引用相对路径 */
export function guidePath(repoPath: string): string {
  return join(repowikiRoot(repoPath), '.orca', 'generation-guide.md')
}

const MAX_PROMPT_CHARS = 4000
const MARKER_RESERVE = 32
const BLOCK_SLACK = 64

function languageLabel(language: string): string {
  return LANGUAGE_NAMES[language.split('-')[0].toLowerCase()] ?? language
}

function samplePlan(template: string): WikiPlan {
  return {
    version: 1,
    template,
    notes: [{ text: '只写仓库里真实存在的约束' }],
    documents: [
      { title: '项目概览', goal: '仓库定位与模块划分' },
      { title: '架构设计', goal: '分层与跨模块边界', parent: '项目概览' }
    ],
    cardNotes: []
  }
}

function sampleMeta(template: string): RepowikiMeta {
  const documents = samplePlan(template).documents
  return {
    baselineCommit: null,
    nonStandard: false,
    repoId: '',
    repoName: '',
    items: documents.map((_, index) => ({ catalogId: `c${index + 1}` })),
    catalogs: documents.map((doc, index) => ({
      id: `c${index + 1}`,
      name: doc.title,
      title: doc.goal,
      parentId: doc.parent ? 'c1' : null,
      order: index,
      prompt: '',
      dependentFiles: index === 0 ? ['src/main.ts'] : [],
      relatedCommits: []
    }))
  }
}

function fenced(language: string, body: string): string {
  return '```' + language + '\n' + body.replace(/\s+$/, '') + '\n```'
}

const CARDS_INDEX_SAMPLE = [
  '# 知识卡导出索引文件',
  'schema_version: 1',
  'locale: zh',
  'commit: ""',
  'modules:',
  '    common:',
  '        dir_name: 公共模块',
  '        title: 公共模块',
  '        scope:',
  '            - src/common',
  '        children:',
  '            - common/redis',
  '        depends_on:',
  '            - path: system',
  '              reason: 复用配置读取',
  'kk_relations:',
  '    - a_id: common',
  '      b_id: system',
  '      kind: version_of'
].join('\n')

interface PromptArgs {
  language: string
  template: string
  kind: 'full' | 'update'
  changedFiles: readonly string[]
  nodes: readonly WikiNode[]
  editedPages: readonly string[]
  cardNotes: readonly string[]
}

function normalize(args: PromptArgs): { lang: string; template: string } {
  return { lang: args.language || 'zh', template: (args.template || 'architecture').trim() }
}

/** 字段级契约文档，交给 worker 落盘后用提示词引用 */
export function buildGenerationGuide(args: { language: string; template: string }): string {
  const { lang, template } = normalize(args)
  const contract = [
    `1) .qoder/repowiki/wiki_plan.yaml（字段面必须一致）`,
    fenced('yaml', serializeWikiPlan(samplePlan(template))),
    '- 每条形如 `- title: 页面名` 紧跟 `- goal: 这一页要回答什么`；goal: 不能为空，缺 goal 的条目会被 Qoder 丢弃。',
    '- 层级用 `parent: <父条目 title>` 表达；计划文件没有扫描范围块，写了会被忽略。',
    '',
    `2) .qoder/repowiki/${lang}/content/ 正文按章节层级嵌套`,
    '- 有子章节的父章节：content/<父链>/<章节名>/<章节名>.md（自身文件与同名目录并列）。',
    '- 叶子章节：content/<父链>/<章节名>.md。',
    '- 章节名保留空格与中文，只把 / \\ : * ? " < > | 换成下划线，单段不超过 80 字符。',
    '- 顶级概述文件为 content/概述.md，English 版用 content/Overview.md。',
    '',
    `3) .qoder/repowiki/${lang}/meta/repowiki-metadata.json（骨架）`,
    fenced('json', serializeRepowikiMeta(sampleMeta(template))),
    '- gmt_* 是毫秒时间戳字符串；extend_info 是 JSON 字符串而不是对象。',
    '- dependent_files 用逗号分隔，同时给 kk_dependent_files 数组；子章节写 parent_id + layer_level，order 只在非 0 时出现。',
    '',
    `4) .qoder/repowiki/knowledge/${lang}/_index.yaml 卡片索引（模块目录下再写 _module.yaml）`,
    fenced('yaml', CARDS_INDEX_SAMPLE.replace('locale: zh', `locale: ${lang}`)),
    '- 模块 _module.yaml 用 kk_cards.<card_type> 声明卡片，正文写成同目录下的类别文件：概述.md / 架构设计.md / 技术栈.md / 编码规范.md / 特殊配置与命令.md。',
    '- 自定义类别在二级标题行尾加锚点：`## 缓存策略 <!-- category:cache_policy -->`。',
    '- 卡片目录名与正文规则不同：`/` 换成 `_`，删掉 \\ : * ? " < > |，按码点截断 80，重名追加 _2。',
    ''
  ].join('\n')

  const boundaries = [
    '五、边界',
    '- 只允许改动 `.qoder/repowiki/` 下的文件；不改业务代码、不加依赖、不做 git 提交。',
    '- 路径一律写仓库内相对路径，不要出现本机绝对路径。',
    '- 内容必须来自仓库里真实存在的代码与配置，无法确认的小节直接省略。',
    '- 只改本次语言目录（`<lang>/`）与对应卡片目录，其它语言目录保持不动。'
  ].join('\n')

  return [
    '# Repo Wiki 生成契约（' + languageLabel(lang) + '）',
    '',
    '本文件由 Orca Repo Wiki 插件按 Qoder 写入器实测字段面生成，是本次生成的唯一格式依据。',
    '',
    contract,
    '',
    boundaries,
    ''
  ].join('\n')
}

export function buildGenerationPrompt(args: PromptArgs): string {
  const { lang } = normalize(args)
  const root = '.qoder/repowiki'

  const head = [
    `按 Qoder Repo Wiki 官方契约为本仓库${args.kind === 'update' ? '增量刷新' : '全量生成'}「${languageLabel(lang)}」知识库。`,
    args.kind === 'update'
      ? '增量刷新：只重写与变更文件相关的页面，其余页面与目录结构保持原样。'
      : '全量生成：按计划里的章节重建正文与元数据。',
    `动手前先完整阅读生成契约：\`${GUIDE_REL_PATH}\`（本插件刚写出，含字段级样例），严格按它落盘。`,
    ''
  ].join('\n')

  const targets = [
    '产出四个位置（键名与层级照契约）：',
    `- \`${root}/wiki_plan.yaml\`：每条形如 \`- title: 页面名\` 紧跟 \`- goal: 这一页写什么\`；goal: 为空会被 Qoder 丢弃。`,
    `- \`${root}/${lang}/content/\`：有子章节的父章节写 \`content/<父链>/<章节名>/<章节名>.md\`，叶子章节写 \`content/<父链>/<章节名>.md\`；章节名保留空格与中文，只把 / \\ : * ? " < > | 换成下划线。`,
    `- \`${root}/${lang}/meta/repowiki-metadata.json\`：顶层键 wiki_catalogs / wiki_items / knowledge_relations / wiki_repo。`,
    `- \`${root}/knowledge/${lang}/_index.yaml\` + 模块目录下 \`_module.yaml\` 与中文类别文件（概述.md / 架构设计.md / 技术栈.md / 编码规范.md / 特殊配置与命令.md）。`,
    ''
  ].join('\n')

  const tail = [
    '边界：',
    `- 只允许改动 \`${root}/\` 下的文件（含上面的契约文件本身）；不改业务代码、不加依赖、不做 git 提交。`,
    '- 路径一律写仓库内相对路径，不要出现本机绝对路径。',
    '- 内容必须来自仓库里真实存在的代码与配置，无法确认的小节直接省略。',
    '',
    '完成后用一段话汇报新建/更新/有意保留的页面清单。'
  ].join('\n')

  const fixed = `${head}

${targets}

${tail}`
  let remaining = MAX_PROMPT_CHARS - fixed.length - BLOCK_SLACK
  const blocks: string[] = []

  // 逐条按剩余预算填充：绝对路径对 Agent 无意义（宿主目录不该出现在提示词里），直接丢掉。
  // 每个清单另有 cap，避免变更文件太多把用户补充要求或页面树整块挤掉。
  const pushList = (title: string, lines: readonly string[], unit: string, cap: number): void => {
    const usable = lines.filter((line) => line && !line.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(line))
    const limit = Math.min(cap, remaining) - MARKER_RESERVE
    const taken: string[] = []
    let used = title.length + 1
    for (const line of usable) {
      if (used + line.length + 1 + MARKER_RESERVE > limit) break
      taken.push(line)
      used += line.length + 1
    }
    if (taken.length === 0) return
    if (taken.length < usable.length) taken.push(`- ... 另有 ${usable.length - taken.length} 个${unit}`)
    const block = [title, ...taken].join('\n')
    if (block.length + 2 > remaining) return
    remaining -= block.length + 2
    blocks.push(block)
  }

  // 人工编辑清单最先占预算：漏掉它等于覆盖掉人手写的正文；页面树最末（Agent 自己能列目录）
  pushList('以下页面被人工编辑过，不得覆盖、不得删除，只允许在其它页面引用：', args.editedPages, '页面', 900)
  pushList('卡片补充要求：', args.cardNotes.map((note) => `- ${note}`), '条', 600)
  const shared = Math.max(0, remaining - 200)
  pushList('自上次生成后变更的文件（优先覆盖这些页面）：', args.changedFiles, '文件', Math.floor(shared / 2))
  pushList(
    '现有页面（保持路径不变，缺失的按契约新建）：',
    args.nodes.filter((node) => node.relPath).map((node) => `${'  '.repeat(Math.max(0, node.depth))}- ${node.relPath}`),
    '页面',
    remaining
  )

  const assemble = (list: string[]): string =>
    list.length === 0
      ? fixed
      : `${head}

${targets}

${list.join('\n\n')}

${tail}`

  // 预算估算按近似值走，装配后仍超限就砍最不重要的一段（清单顺序即优先级）
  let body = assemble(blocks)
  while (body.length > MAX_PROMPT_CHARS && blocks.length > 0) {
    blocks.pop()
    body = assemble(blocks)
  }
  return body
}

const PAGE_SOURCE_LIMIT = 40
const PAGE_EXCERPT_CHARS = 1500

function repoRelative(list: readonly string[]): string[] {
  return list.filter((file) => file && !file.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(file))
}

/**
 * Qoder 的 SingleItemRegeneration 等价物：CLI 没有对应 flag，只能喂给 Agent 单页重写。
 * 只给这一页的 dependentFiles 与现有正文摘要，避免 Agent 顺手改掉其它页面。
 */
export function buildPageRegenerationPrompt(args: {
  language: string
  node: WikiNode
  current: string
}): string {
  const lang = args.language || 'zh'
  const relPath = args.node.relPath ?? ''
  const files = repoRelative(args.node.dependentFiles ?? []).slice(0, PAGE_SOURCE_LIMIT)
  const excerpt = String(args.current ?? '').slice(0, PAGE_EXCERPT_CHARS)
  const sources =
    files.length > 0
      ? ['依据这些源文件重写（其余文件不要读进这一页）：', ...files.map((file) => `- ${file}`)].join('\n')
      : '元数据没有登记该页的依赖文件：先按页面主题在仓库里自行定位相关源码，再重写。'
  const body = [
    `按 Qoder Repo Wiki 契约为本仓库重写单个页面的正文（${languageLabel(lang)}）。`,
    '',
    `目标文件：.qoder/repowiki/${lang}/content/${relPath}`,
    `页面主题：${args.node.title || args.node.sectionName || relPath}`,
    '',
    sources,
    '',
    '保留其他页面不改动：只写上面这一个文件，不新建/删除/重命名其它页面，不改 `meta/repowiki-metadata.json`、`wiki_plan.yaml` 与 `knowledge/` 目录。',
    '',
    '现有正文（沿用其中仍然成立的事实，改掉与代码不符的部分，标题层级保持不变）：',
    '```markdown',
    excerpt,
    '```',
    '',
    '边界：内容必须来自仓库里真实存在的代码与配置，无法确认的小节直接省略；路径一律写仓库内相对路径；不做 git 提交。',
    '',
    '完成后用一两句话说明改了哪些段落。'
  ].join('\n')
  return body.length > MAX_PROMPT_CHARS ? body.slice(0, MAX_PROMPT_CHARS) : body
}
