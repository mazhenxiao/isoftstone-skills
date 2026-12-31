# Repo Wiki Orca 插件设计（方案 B）

日期：2026-12-31
状态：已确认，进入实施

## 意图

把 Qoder 的 Repo Wiki 能力带进 Orca：在 Orca 侧边栏浏览仓库的 `.qoder/repowiki` 文档，检测文档是否过期，并一键把"重新生成 Wiki"派发给工作区里的编码 Agent（Qoder / Claude / Codex 等）。插件本身不调用模型、不联网，生成工作由 Agent 在仓库内完成，产物仍落在 Qoder 兼容的 `.qoder/repowiki/` 目录里，可与 Qoder Repo Wiki 互通。

## 目标 / 非目标

目标：

- 兼容 `.qoder/repowiki/` 目录结构：`wiki_plan.yaml`、`<lang>/content/*.md`、`<lang>/meta/repowiki-metadata.json`。
- 只读展示页面，支持多语言目录切换（按设置 `language`，缺省回退到首个可用语言）。
- 基于 git 状态与页面内容哈希判断过期 / 人工修改，展示状态并在过期时提示重新生成。
- 通过 `agent.launch` 派发生成任务，监听 `agent.status.changed` 完成后刷新状态并通知。
- 在编辑器标签页打开页面原文（`editor.open`）。

非目标：

- 不在插件内直接生成 Wiki 内容（无模型、无网络）。
- 不实现自动定时生成（只支持手动/命令触发）。
- 不提供页面在线编辑（人工编辑走 Orca 编辑器，插件只识别并保护）。
- 不修改仓库内 `skills` 注册面（`*-skill` 目录与 `marketplace.json`）。

## 约束

- Orca 插件：`manifestVersion: 2`、`execution: "trusted-worker"`、`pluginApi: 1`、`engines.orca: ">=1.4.248"`（使用 `statusBarItems`/`Tabs` 等 1.4.247+ 能力）。
- 插件 id `repo-wiki`（`orca-` 前缀为官方保留），不放 `publisher`。
- 面板为 `ui: "components"`，不使用 DOM；worker 为可信 Node 代码，可读写工作区文件与调用 git。
- 仓库 lint（`scripts/skill_lint.py`）仅扫描 `*-skill` 目录，但全仓 tracked 文件卫生规则仍适用：不得出现用户家目录绝对路径、缓存噪声。
- 无 `package.json`、无构建步骤，源码为 `src/*.ts(x)`，由 Orca 直接转译。
- 临时产物一律写 `/tmp/repo-wiki-orca/`。

## 方案

### 候选与取舍

- **A 纯看板**：只展示已有 Wiki。实现最简单，但用户还需要跳回 Qoder 手动生成，插件价值有限。
- **B 面板 + 派发 Agent 生成（采用）**：面板负责浏览、过期检测与状态反馈；生成通过 `agent.launch` 交给工作区 Agent，产物直接写回 `.qoder/repowiki`，与 Qoder 互通。不依赖模型 API，离线框架内可行。
- **C MCP 工具**：把读写 Wiki 暴露成 MCP 工具给 Agent 用。对"人看 Wiki"场景路径太长，且要额外维护 MCP server；拒绝。

### 数据契约（`.qoder/repowiki/`）

```
<workspace>/.qoder/repowiki/
├── wiki_plan.yaml                       # version, repowiki.template / notes / documents, scope
├── <lang>/
│   ├── content/*.md                     # 页面正文
│   └── meta/repowiki-metadata.json      # 元数据（原样保留，不强行改写结构）
└── <lang2>/...
```

读取规则：

- `wiki_plan.yaml` 只做轻量解析：提取 `template`（`architecture` | `product_requirement`）以及可选的文档标题，不引入 YAML 依赖。
- 页面集合来自 `<lang>/content/**/*.md`；标题优先取首个 `# ` 一级标题，其次文件名。
- `repowiki-metadata.json` 仅按 UTF-8 读取用于存在性判断与容错展示，不依赖其内部结构。
- 写入动作只由 Agent 完成；插件不直接改写内容文件。

### 插件结构

```
orca-repo-wiki/
├── orca-plugin.json
├── tsconfig.json
├── .gitignore / .gitattributes
├── README.md
├── src/
│   ├── node.d.ts          # node:fs / path / child_process / crypto 最小类型声明
│   ├── protocol.ts        # panel <-> worker 请求与事件契约
│   ├── wiki-core.ts       # 纯函数：解析、哈希、过期判定、生成提示词
│   ├── worker.ts          # 文件系统/git 读取、生成派发、事件与命令
│   ├── panel.tsx          # 侧边栏组件面板
│   ├── panel.check.ts     # 面板检查场景
│   ├── wiki-core.test.ts
│   ├── worker.test.ts
│   └── panel.test.tsx
└── test/fixtures/sample-repo/.qoder/repowiki/...   # 面板 check 用样例仓库
```

Manifest 贡献点：

- `panels`: `repo-wiki`（icon `book`, entry `src/panel.tsx`, ui `components`）
- `commands`: `repo-wiki.generate`（生成/刷新，workspace）、`repo-wiki.refresh`（重新检测，workspace）
- `events`: `workspace.changed`、`agent.status.changed`
- `settings`: `agent`（qoder / claude / codex，默认 qoder）、`language`（zh / en，默认 zh）、`template`（architecture / product_requirement，默认 architecture）
- `statusBarItems`: `repo-wiki.status`（显示状态，点击触发 `repo-wiki.refresh`）
- `capabilities`: `workspace:read`、`workspace:write`、`agent:read`、`agent:launch`、`notifications:show`、`storage:own`、`settings:own`

### 面板 <-> Worker 协议

请求：

- `wiki.state` → `WikiState`（当前工作区、状态、语言目录、页面列表、变更文件、生成中信息）
- `wiki.page` `{ path }` → `{ path, title, content, edited }`
- `wiki.refresh` → `WikiState`（强制重读文件与 git 状态）
- `wiki.generate` → `{ terminalId, state: WikiState }`（派发 Agent）
- `wiki.openPage` `{ path }` → `{ opened: true }`（`editor.open` 打开原文）

事件：worker 在状态变化后 `panels.post('wiki.state', state)`。

`WikiState`：

```ts
{
  workspace: { id, name, branch, path } | null
  status: 'missing' | 'ready' | 'stale' | 'generating'
  language: string
  languages: string[]
  template: string | null
  pages: { path, title, edited, bytes, modifiedAt }[]
  changedFiles: string[]
  head: string | null
  generating: { terminalId, startedAt, kind: 'full' | 'stale' } | null
  lastGeneratedAt: number | null
}
```

### 过期检测与人工修改保护

按工作区 id 在私有存储保存快照 `snapshot:<workspaceId>`：`{ head, pageHashes, edited, lastGeneratedAt, generating }`。

- **人工修改**：每次读取计算页面内容哈希；与快照哈希不同且不是生成中/刚生成完成，则记入 `edited` 集合并持久化。生成提示词要求 Agent 跳过这些页面。
- **过期**：`changedFiles` = `git diff --name-only <snapshot.head>..HEAD` ∪ `git status --porcelain` 中未跟踪/已修改文件，剔除 `.qoder/repowiki/` 自身路径。非空即 `stale`。
- **缺失**：没有任何页面且无 `wiki_plan.yaml` → `missing`。
- **生成中**：记录 `generating.terminalId` 与启动前页面哈希；`agent.status.changed` 收到该 terminal 且 `state === 'done'` 时收尾：刷新快照 `head`、页面哈希、`lastGeneratedAt`，清空 `generating`，发送桌面通知并广播新状态。
- 首次观察（无快照）：记录当前 `head` 与页面哈希，状态按文件存在与否给 `ready`/`missing`。

### 生成流程

1. 面板/命令调用 `wiki.generate`。
2. worker 读取当前状态与设置，组装提示词（内置 Repo Wiki 规范）：目标模板、语言、页面清单（编辑过的页面标注"保留，不覆盖"）、过期说明、必须写入的目录结构、不得改动 `.qoder/repowiki/` 之外的文件。
3. `host.call('agent.launch', { workspaceId, agent, prompt })` 启动 Agent，记录 `generating`。
4. worker 广播 `generating` 状态并更新状态栏；Agent 完成后依据 `agent.status.changed` 收尾。

### 面板 UI

- 顶部：标题 `Repo Wiki`、工作区名、状态徽标（Ready / Stale / Missing / Generating）、刷新按钮。
- 状态区：
  - `missing`：`EmptyState` + "Generate wiki" 按钮。
  - `stale`：`Callout` 显示变更文件数（折叠列出前若干文件）+ "Regenerate" 按钮。
  - `generating`：`Callout` + `Spinner`，提示 Agent 正在写入 `.qoder/repowiki`。
- 页面区：页面列表（标题、路径、Edited 徽标），选中后用 `Markdown` 渲染正文；提供"Open in editor"按钮。
- 状态栏：`Wiki: ready / stale·N / missing / generating`，点击刷新。

## 实施里程碑

- M0：manifest、tsconfig、protocol、worker 骨架；`orca plugin types` 生成类型。
- M1：数据层 `wiki-core.ts` + worker 读取/git/快照/过期检测 + worker 单测。
- M2：生成派发、事件收尾、命令、设置、状态栏。
- M3：面板 UI + 面板单测 + `panel.check.ts` 场景 + 样例夹具。
- M4：`orca plugin validate / test / check` 全绿，仓库 `scripts/skill-lint.sh` 通过，README 登记。
