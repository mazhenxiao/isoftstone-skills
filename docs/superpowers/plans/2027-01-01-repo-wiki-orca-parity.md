# Orca Repo Wiki 1:1 复刻实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 `orca-repo-wiki/` 从"页面平铺列表 + 派发 Agent"升级为 Qoder Repo Wiki 的 1:1 复刻：多仓首页、概览 / 页面 / 知识卡片三视角、生成与增量、导入导出、团队同步。

**Architecture:** 四层。① 契约层 = `<repo>/.qoder/repowiki/` 官方导出 layout（唯一互通面）；② 生产者 = spawn `qoder wiki` / `qoder wiki sync` 并解析 NDJSON，CLI 缺失时降级 `agent.launch` 写同一套契约；③ 索引层 = 插件 `storage` 的 JSON 分片（不用 sqlite）；④ 呈现层 = 单 panel 的 `Tabs` 四视角 + 状态栏 + 命令。

**Tech Stack:** TypeScript（Orca 直接转译，无构建、无 `package.json`）、`node:fs` / `node:child_process`、Orca pluginApi 1（`ui: "components"`）、node:test。

**Spec:** `docs/superpowers/specs/2027-01-01-repo-wiki-orca-parity-design.md`

工作区：本仓库的 Orca worktree（分支 `mazhenxiao/bonefish`），插件目录 `orca-repo-wiki/`。

## Global Constraints

- `manifestVersion: 2`、`execution: "trusted-worker"`、`pluginApi: 1`、`engines.orca: ">=1.4.248"`（用到 `statusBarItems.alignment:"left"` 才提到 `>=1.4.300`）。
- 插件 id 保持 `repo-wiki`；不加 `publisher`；无 `package.json`、无构建步骤。
- `contributes` 只用合法键（`panels/commands/events/settings/statusBarItems/capabilities/keybindings/...`）；settings 类型只有 `string|number|integer|boolean`。
- 渲染上限：单篇 `Markdown` ≤ 65536 字符、`Tree` ≤ 2000 项 / 深 16、`maxNodes` 5000、`maxTextLength` 16384；`Markdown` 不渲染 mermaid。
- 面板↔worker：请求 ≤ 120s、应答 ≤ 1 MiB、`panels.post` ≤ 256 KiB 且 ≤ 200 次/10s。
- **不打开、不写入 `~/.qoder/**`**（含 `qoder-knowledge/*.v1.db`），即使 `node:fs` 能读到。
- CLI 探测只允许 `--version` / `--help`；禁止任何试探性生成调用（实测 `qoder wiki -f /nonexistent` 会进入生成）。
- 生成/重新生成/上传/导入必须由显式点击 + 二次确认发起；worker 永不自动触发。
- UI 文案中文，术语对齐 Qoder（未生成 / Wiki 未生成 / 知识卡未生成 / 正在生成 / 部分完成 / 生成失败 / 有可用更新 / 已是最新 / 读取失败）。
- 提交遵循 Conventional Commits 中文，只 `git add <具体文件>`，禁止 `git add -A` / `--no-verify`。
- 临时产物写 `/tmp/repo-wiki-orca/`，不进 `~/.qoder`。
- 每步测试命令：`orca plugin test orca-repo-wiki`（期望 `code 0`）；面板改动加跑 `orca plugin check orca-repo-wiki`（期望 `"ok": true`）。

## Review Focus

规格没写、但用的人一定会撞到的五类输入，逐条在对应 Task 里钉测试：

1. **CLI 不在 PATH 或未登录时点"生成"** —— 期望：按钮可用但立即给出"未检测到 qoder / 请先 `qoder login`"的可执行提示，并自动改走 Agent 兜底；绝不能静默失败，也绝不能把一次探测当成生成。→ Task 11、Task 19。
2. **非标准导出**（现网 legacy `pages[]` 形状、或完全没有 `knowledge/` 目录）—— 期望：页面视角降级可读并标注"非标准导出"，卡片视角显示"知识卡未生成"空态，不崩、不把整个仓库判成读取失败。→ Task 4、Task 6、Task 18。
3. **标题里的路径分隔符与非 ASCII** —— `content/a:b?c*.md` 之类必须清洗后落在 `content/` 内，拼接结果不得越出 `<repo>/.qoder/repowiki/`（防目录穿越），中文与 80 字以上目录名不截断成正好重复。→ Task 3。
4. **worker 在生成途中被 Orca 停掉** —— 期望：重启后按落盘 `pid` 判存活，标记为"生成已中断（可重试）"，界面上不出现永远转圈的"正在生成"。→ Task 12。
5. **仓库数量多 + 大文档** —— 30 个仓时首屏只详扫当前工作区、其余排队增量推送（不得撞 post 限速）；单篇正文 > 64 KiB 时截断并给"在编辑器打开"，不得吞掉整页。→ Task 10、Task 16。

---

## Phase 0 · 官方样本

### Task 1: 取得 Qoder 官方导出样本并定稿字段面

先跑**不消耗 Credits** 的 `qoder wiki sync --export`：smartpark 的 `cards.v1.db` 里有 94 卡 / 31 模块的真实数据，导出即可拿到权威的 `knowledge/<lang>/` 布局；wiki 域本机 0 行，拿不到正文样本 —— 是否再花 Credits 跑一次全量生成，由样本结果决定并交用户批准。

**Files:**
- Create: `/tmp/repo-wiki-orca/sample/README.md`（记录命令、输出、字段清单）
- Create: `test/fixtures/official-repo/.qoder/repowiki/...`（由样本裁剪成最小可用夹具）

**Interfaces:**
- Produces: 本计划后续所有解析/序列化步骤所依据的"权威字段表"，写进 `src/repowiki-fs.ts` 顶部注释块（字段名 + 实际类型 + 是否必填）。

- [ ] **Step 0：把将要执行的完整命令报给用户确认**（含目标仓库绝对路径、以及"会覆盖该仓库现有 `.qoder/repowiki` 导出"这一句；已确认 smartpark 的 `.qoder/*` 命中 `.gitignore:36`，不会污染 git 工作树）。未获yes不执行。

- [ ] **Step 1：免费导出卡片样本**

```bash
qoder wiki sync --repo "<本地仓库绝对路径>" --export -o json 2>&1 | tee /tmp/repo-wiki-orca/sample/sync-export.ndjson
find "<本地仓库绝对路径>/.qoder/repowiki" -maxdepth 4 | sort > /tmp/repo-wiki-orca/sample/tree.txt
```

Expected: `ndjson` 里出现 `level:"success"` 或 `status` 字段；`tree.txt` 里出现 `knowledge/zh/_index.yaml` 与至少一个 `knowledge/zh/<dir>/_module.yaml`。

- [x] **Step 2：逐字段比对并写权威字段表**

对样本里的 `repowiki-metadata.json` / `_index.yaml` / `_module.yaml` / `.export-hash` 逐个 `python3 -I -c 'import json,sys;print(sorted(json.load(open(sys.argv[1]))))'`（或 `jq keys`）列出键与值的实际类型，特别确认三件事：`parent_id` 是 `""` 还是 `null`、`dependent_files` 是 `string` 还是 `string[]`、正文路径是否真的按层级嵌套（`content/<祖先>/<自身>.md`）。结论写进 `sample/README.md`。

- [ ] **Step 3：判定是否需要付费样本**

若 Step 1 未产出 `knowledge/`，或 `tree.txt` 显示正文为平铺（与逆向结论矛盾），停下来把差异报告给用户并申请一次受控全量生成（`qoder wiki --repo <用户指定小仓> --language zh -o json`）；否则继续。

- [x] **Step 4：裁剪成 `official-repo` 夹具**

从样本取 2 层以上目录嵌套、含中文标题、含至少 3 个卡片类别的最小集合，复制进 `test/fixtures/official-repo/`；把样本里的邮箱/绝对路径/时间戳换成固定值。原始样本留在 `/tmp`，不入库。

- [x] **Step 5：提交**

```bash
git add orca-repo-wiki/test/fixtures/official-repo
git commit -m "test(repo-wiki): 增加 Qoder 官方导出 layout 夹具"
```

**实测修正（Task 1 收尾时补记）：** Step 0/1/3 没有按计划字面执行 —— 对 `qodercli-1.2.9` 做字符串面提取后确认当前 CLI **不提供** `qoder wiki generate|sync`，`sync --export` 这条免费样本路径根本跑不起来（也因此没有产生任何 Credits 消耗）。权威字段表与 `official-repo` 夹具改由两处证据反推并入库：已解包的 `qoder-context` bundle 里的 `render*` / `parse*` 源码，以及真实仓库现存的 `.qoder/repowiki` 产物。原始探测件留在 `/tmp/repo-wiki-orca`，Task 24 Step 6 清理。

---

## Phase 1 · 契约层（M0）

### Task 2: 轻量 YAML 子集

契约层的 `wiki_plan.yaml` / `_index.yaml` / `_module.yaml` 都是 YAML，插件无 `package.json` 装不了依赖，必须自带解析器。

**Files:**
- Create: `src/yaml-mini.ts`
- Test: `src/yaml-mini.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type YamlNode = string | YamlNode[] | { [key: string]: YamlNode }
  export function parseYaml(text: string): YamlNode
  export function toYaml(value: YamlNode, opts?: { indent?: number }): string
  export function asString(value: YamlNode | undefined): string        // undefined/null/非串 → ''
  export function asArray(value: YamlNode | undefined): YamlNode[]     // 非序列 → []
  export function asRecord(value: YamlNode | undefined): Record<string, YamlNode>
  ```

- [x] **Step 1：写失败测试** —— 覆盖：两层 map、序列 of map（`- text: "..."`）、inline list（`scope: [a, b]`）、带引号含 `:` 的串、`null`/空值、`#` 注释行、块标量 `|` 与 `>`（读到即保留换行/折成空格）、CRLF。

- [x] **Step 2：跑测试确认失败** —— `orca plugin test orca-repo-wiki`，期望报 `yaml-mini` 模块/函数不存在。

- [x] **Step 3：实现** —— 按缩进栈解析；键值只在"行首非 `- ` 且含 `:`"时切分，值里的 `:` 不切；序列化时含 `:`、`#`、前后空格、以 `- ` 开头的字符串必须加双引号（转义 `\` 与 `"`）。

- [x] **Step 4：跑测试确认通过**，再补一个 `parseYaml(toYaml(x))` 的往返断言。

- [x] **Step 5：提交** `git add orca-repo-wiki/src/yaml-mini.ts orca-repo-wiki/src/yaml-mini.test.ts && git commit -m "feat(repo-wiki): 增加无依赖 YAML 子集解析器"`

### Task 3: 正文路径规则与目录树构建

**Files:**
- Create: `src/paths.ts`
- Modify: `src/wiki-core.ts`（`titleFromPath` 保留为兜底，不动行为）
- Test: `src/paths.test.ts`

**Interfaces:**
- Consumes: Task 1 权威字段表里 `wiki_catalogs` 的形状。
- Produces:
  ```ts
  export function sanitizeName(name: string): string                      // 官方写入器实测：name.replace(/[/\\:*?"<>|]/g,'_').trim()，空格保留、中文保留
  export function contentRelPath(ancestors: readonly string[], name: string): string
  export interface WikiCatalog { id: string; name: string; parentId: string | null; order: number
    description?: string; prompt?: string; dependentFiles: string[]; relatedCommits?: string[] }
  export interface WikiNode { id: string; parentId: string | null; ordinal: number; title: string
    relPath: string | null; summary: string; dependentFiles: string[]; relatedCommits: string[] }
  export function buildWikiTree(catalogs: readonly WikiCatalog[]): { nodes: WikiNode[]; truncated: boolean }
  ```

- [x] **Step 1：写失败测试** —— 断言：`sanitizeName('a/b:c*d?e"f<g>h|i') === 'a_b_c_d_e_f_g_h_i'`；中文标题原样保留；`contentRelPath(['架构','公共模块'],'Redis 封装') === 'content/架构/公共模块/Redis 封装.md'`（已按 `knowledge-background-worker.mjs` 里的 `replace(/[/\\:*?"<>|]/g,"_").trim()` 定稿：空格不改写，Orca 侧只对控制字符、点号开头、>80 字符加防护）；父链存在环时不死循环（返回 `truncated:true`）；同一父下 `order` 相同则按 `name` 稳定排序；`nodes.length > 2000` 时 `truncated:true` 且不抛。

- [x] **Step 2：跑测试确认失败**。

- [x] **Step 3：实现** —— 树用 `Map<id, node>` 两趟（先建索引再挂 `depth`）；`parentId` 归一化：`''`/`null`/`undefined`/不在 id 集合内 → 根（对齐 Qoder"未知 parent 降级"）；有子节点的目录节点自身也产出 `relPath`（`…/<name>/<name>.md`）。

- [x] **Step 4：加防穿越断言测试** —— 对 20 组随机标题（含 `..`、绝对路径、`%2e%2e`、超长 300 字）断言 `contentRelPath(...)` 以 `content/` 开头、不含 `..` 路径段、总长 ≤ 200 字符（超长时按 `sanitizeName` 后截断并加 8 位哈希后缀）。

- [x] **Step 5：跑测试确认通过** 并 **提交** `git commit -m "feat(repo-wiki): 按层级嵌套规则解析 Wiki 正文路径"`

### Task 4: `repowiki-metadata.json` 读写

**Files:**
- Create: `src/repowiki-fs.ts`
- Test: `src/repowiki-fs.test.ts`
- Test data: `test/fixtures/legacy-repo/.qoder/repowiki/zh/meta/repowiki-metadata.json`（从现有 smartpark 那份裁剪，重命名目录）

**Interfaces:**
- Consumes: Task 3 `WikiCatalog` / `buildWikiTree`，Task 2 `asString`。
- Produces:
  ```ts
  export interface RepowikiMeta { baselineCommit: string | null; catalogs: WikiCatalog[]
    items: Array<{ catalogId: string }>; nonStandard: boolean }
  export function parseRepowikiMeta(raw: unknown): RepowikiMeta | null   // 官方优先，退化 legacy，都无法识别 → null
  export function serializeRepowikiMeta(meta: RepowikiMeta): string      // 写端 = 权威形状（Task 1 字段表）
  export function isWikiProduced(repoPath: string, lang: string): boolean
  ```

- [x] **Step 1：写失败测试** —— 三组夹具输入：官方样本、legacy（顶层 `version/language/pages[{id,title,path,summary,sourceFiles[]}]`）、损坏 JSON。断言：官方 → `baselineCommit` 与 `catalogs.length` 正确、`nonStandard === false`；legacy → 同样能出 `catalogs`（`sourceFiles → dependentFiles`）且 `nonStandard === true`；损坏 → `null` 不抛。

- [x] **Step 2：跑测试确认失败**。

- [x] **Step 3：实现读取** —— 全程"未知字段忽略、已知字段类型宽容"：`dependent_files` 接受 `string | string[]`（串按 `,` 切并 `trim`），`parent_id` 接受 `"" | null | 缺失`，数值字段接受字符串数字。序列化输出用 Task 1 定稿的权威形状（不是 legacy）。

- [x] **Step 4：跑测试确认通过**；补 `parseRepowikiMeta(JSON.parse(serializeRepowikiMeta(x)))` 的往返断言（`baselineCommit` 与 `catalogs` 的 `id/name/parentId/order` 必须等值）。

- [x] **Step 5：提交** `git commit -m "fix(repo-wiki): 按官方形状解析并序列化 repowiki-metadata"`

### Task 5: `wiki_plan.yaml` 读写与校验

修掉反目标①：现有 `buildGenerationPrompt` 让 Agent 写 `documents[{id,title,path,summary}]` + `scope`，Qoder 会丢弃缺 `goal` 的条目。

**Files:**
- Create: `src/wiki-plan.ts`
- Modify: `src/wiki-core.ts`（删除 `parsePlanTemplate`，调用点改到本模块）
- Test: `src/wiki-plan.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface PlanDoc { title: string; goal: string; parent?: string; hints?: string; template?: string }
  export interface WikiPlan { version: 1; template: string; notes: Array<{ text: string; author?: string }>
    documents: PlanDoc[]; cardNotes: Array<{ text: string; author?: string }> }
  export interface PlanIssue { level: 'error' | 'warn'; path: string; message: string }
  export function parseWikiPlan(yaml: string): WikiPlan | null
  export function serializeWikiPlan(plan: WikiPlan): string
  export function validateWikiPlan(plan: WikiPlan): PlanIssue[]
  export function detectTemplate(yaml: string): string | null   // 兼容旧调用点的轻量读取
  ```

- [x] **Step 1：写失败测试** —— 断言 `validateWikiPlan` 命中：`documents[*].goal` 为空 → `error`；`documents.length > 500` → `error`；某 doc 的 `parent` 不在任何 `title` 中 → `warn`（"会被降级为根节点"）；同一 `parent` 子项 > 80 → `warn`；`notes.length > 50` → `warn`；整体序列化 > 2 MB → `error`；标题 > 100 字符 → `warn`（截断）。

- [x] **Step 2：跑测试确认失败**。

- [x] **Step 3：实现** —— 解析必须同时接受 `notes: [{text: ...}]`（官方）与 `notes: ["..."]` / 裸串（现网 agent 写法）并归一化成 `{text}`；序列化**不写 `scope`**（官方声明不支持）。

- [x] **Step 4：跑测试确认通过**；再加一条：`parseWikiPlan(serializeWikiPlan(plan))` 与原对象深度相等。

- [x] **Step 5：提交** `git commit -m "fix(repo-wiki): wiki_plan 契约改为 title/goal/parent 并去掉 scope"`

### Task 6: 知识卡片布局解析

**Files:**
- Create: `src/repowiki-cards.ts`
- Test: `src/repowiki-cards.test.ts`
- Test data: 复用 Task 1 的 `official-repo`（若样本缺失，先用按 Task 1 字段表手写的 `knowledge/zh/` 最小夹具，并在文件顶注明待样本替换）

**Interfaces:**
- Consumes: Task 2 YAML。
- Produces:
  ```ts
  export type RelationKind = 'depends_on' | 'related_to' | 'version_of' | 'similar_to'
  export interface CardModule { path: string; dirName: string; title: string; scope: string[]
    parentPath: string | null; ordinal: number }
  export interface CardItem { id: string; modulePath: string | null; cardType: string; title: string
    relPath: string; summary: string; entityKey?: string }
  export interface CardRelation { from: string; to: string; kind: RelationKind; reason?: string }
  export interface CardsDomain { commit: string | null; branch: string | null; exportedAt: string | null
    modules: CardModule[]; cards: CardItem[]; repoCards: CardItem[]; relations: CardRelation[] }
  export const CARD_CATEGORY_NAMES: Record<string, string>   // zh/en 对照 5 类
  export function parseCategoryAnchor(line: string): string | null   // '## X <!-- category:abc -->'
  export function readCardsDomain(repoPath: string, lang: string): CardsDomain | null
  export function isCardsProduced(repoPath: string, lang: string): boolean
  ```

- [x] **Step 1：写失败测试** —— 断言：`_index.yaml` 的 `modules` map 按 `path` 建索引、`children` 挂成 `parentPath`；`_module.yaml` 的四种关系读成 `CardRelation`（含 `reason` 可选）；类别文件名映射回 `card_type`（`架构设计 → architecture_design`，`tech_stack → 架构设计` 反向同理，中文环境给中文显示名）；自定义锚点 `<!-- category:my_slug -->` 被识别、非法 slug（大写/含空格/超 64）返回 `null`；`_unnamed` 目录仍能被解析。

- [x] **Step 2：跑测试确认失败**。

- [x] **Step 3：实现 `readCardsDomain`** —— 从 `knowledge/<lang>/_index.yaml` 起步，模块目录用 `fs.readdir` 递归但**深度上限 6**（对齐"6 层内找 `_module.yaml`"）；单模块解析失败不影响其余（收集进返回值的 `scanError` 字段或写日志，由实现者择一，测试只断言"部分坏不影响整体"）。

- [x] **Step 4：`isCardsProduced`** —— 有 `_index.yaml` **且**至少一个 `_module.yaml` 才算有产物；只有目录没有索引 → `false`（对应"知识卡未生成"）。跑测试确认通过。

- [x] **Step 5：提交** `git commit -m "feat(repo-wiki): 解析 knowledge 卡片导出布局"`

### Task 7: 兜底生成的契约提示词

**Files:**
- Create: `src/prompt.ts`
- Modify: `src/wiki-core.ts`（移除 `buildGenerationPrompt` 及其导出，调用点改 `src/worker.ts`）
- Test: `src/prompt.test.ts`

**Interfaces:**
- Consumes: Task 5 `WikiPlan`/`PlanDoc`，Task 3 `WikiNode`。
- Produces:
  ```ts
  export function buildGenerationPrompt(args: {
    language: string; template: string; kind: 'full' | 'update'
    changedFiles: readonly string[]; nodes: readonly WikiNode[]
    editedPages: readonly string[]; cardNotes: readonly string[]
  }): string
  ```

- [x] **Step 1：写失败测试** —— 断言提示词里逐字出现：`version: 1`、`documents:`、`goal:`、`knowledge/<lang>/_index.yaml`、`schema_version: 1`、以及"只允许改动 `.qoder/repowiki/` 下的文件"；断言 `editedPages` 非空时出现"不得覆盖"清单；断言提示词中**不含** `scope:`、不含 `path:` 作为 documents 字段、不含任何家目录绝对路径。

- [x] **Step 2：跑测试确认失败**。

- [x] **Step 3：实现** —— 内嵌一段 `wiki_plan.yaml` 与 `repowiki-metadata.json` 的最小可用样例（从 Task 5 / Task 4 的序列化函数真实生成，而不是手写字符串 —— 用 `serializeWikiPlan` 拼进模板，保证契约单改一处即可）。

- [x] **Step 4：跑测试确认通过**，并手工核对 `orca plugin test` 输出里打印出的提示词可读（把样例 prompt 写进 `--` 注释，不进仓库）。

- [x] **Step 5：提交** `git commit -m "fix(repo-wiki): 兜底生成提示词改用 Qoder 官方契约"`

> 实测修正（Task 7 执行时发现）：`agent.launch` 的 `prompt` 参数被宿主限制在 **4096 字符**以内，
> 直接把字段级样例塞进提示词会挤掉变更文件/人工编辑清单。因此提示词只保留必读要点与动态清单，
> 完整契约（wiki_plan / metadata / knowledge 三段样例，由序列化函数生成）由 worker 落盘到
> `.qoder/repowiki/.orca/generation-guide.md`，提示词用相对路径引用它。
> 相应导出：`buildGenerationGuide({ language, template })`、`guidePath(repoPath)`、`GUIDE_REL_PATH`。

---

## Phase 2 · 索引层（M1）

### Task 8: storage 分片与 mtime 缓存

**Files:**
- Create: `src/index-store.ts`
- Test: `src/index-store.test.ts`

**Interfaces:**
- Consumes: `host.call('storage.get'|'storage.set')`（现有 worker 已在用 storage）。
- Produces:
  ```ts
  export interface Stamp { mtime: number; size: number }
  export function keyOf(path: string, branch: string | null, lang: string): string
  export function fileStamp(filePath: string): Stamp | null        // 不存在 → null
  export function isFresh(stamp: Stamp | null, cached: Stamp | null): boolean
  export class IndexStore {
    constructor(private kv: { get<T>(k: string): T | undefined; set(k: string, v: unknown): void })
    repos(): Record<string, RepoSummary>; putRepo(s: RepoSummary): void
    tree(key: string): WikiNode[] | null; putTree(key: string, nodes: WikiNode[]): void
    cards(key: string): CardsDomain | null; putCards(key: string, c: CardsDomain): void
    hashes(key: string): Record<string, string>; putHashes(key: string, h: Record<string, string>): void
    run(key: string, domain: 'wiki' | 'cards'): RunView | null; putRun(key: string, domain: 'wiki' | 'cards', r: RunView | null): void
    pinned(): string[]; setPinned(ids: string[]): void
  }
  ```

- [x] **Step 1：写失败测试** —— 用内存 `kv` 假件断言：`keyOf` 对 `branch === null` 生成稳定且与有分支时不同的键；`isFresh` 在 mtime 或 size 任一变化时为 `false`；`putRun(..., null)` 能清除键；`repos()` 读空存储返回 `{}` 而不是抛。

- [x] **Step 2：跑测试确认失败**。

- [x] **Step 3：实现** —— 所有写入走"整片覆盖"，键名与 spec 的 `repos` / `pinned` / `tree:` / `cards:` / `snapshot:` / `runs:` 前缀一致；单片体积超过 900 KiB 时按模块/目录再拆（键加 `:N`，读时按 N 升序合并）。

- [x] **Step 4：跑测试确认通过**，补一条拆片往返断言（写入 3000 个节点，读回长度一致）。

- [x] **Step 5：提交** `git commit -m "feat(repo-wiki): 增加插件侧 JSON 索引分片与 mtime 缓存"`

**实测修正（已完成）**：分片按 JSON 文本的 UTF-8 字节切成 ≤900 KiB 的 `key:N`（片数记在 `key` 的 `{parts}` 头里，`parts:0` 表示已清除），而不是"按模块/目录"语义拆——读侧只需拼文本，省掉每类切片各自的拆合规则，3000 节点往返测试同样过。片数变少时把多余的 `key:N` 写成 null，storage.json 不残留。`DomainSummary`/`RepoSummary`/`GitRunner` 的形状先落在 `src/scan.ts`（本任务与 Task 10 都要用，Task 10 再补 `discoverRepos`/`scanRepo`）。

### Task 9: 分域状态机与错误码文案

**Files:**
- Create: `src/status.ts`
- Test: `src/status.test.ts`
- Modify: `src/wiki-core.ts`（删除 `deriveStatus`）

**Interfaces:**
- Produces:
  ```ts
  export type DomainStatus = 'missing' | 'ready' | 'stale' | 'partial' | 'failed' | 'unreadable' | 'generating'
  export type RunState = 'idle' | 'queued' | 'running' | 'cancelling' | 'cancelled' | 'failed' | 'interrupted'
  export type RunStage = 'initializing' | 'catalogue' | 'content' | 'ancestors' | 'relations' | 'repository_cards' | 'finalizing'
  export type Operation = 'generate' | 'update' | 'regenerate' | 'export' | 'import' | 'upload' | 'download'
  export interface RunView { state: RunState; operation: Operation; domain: 'wiki' | 'cards'
    stage: RunStage | null; done: number; total: number | null; percent: number | null
    errorCode: string | null; retriable: boolean; startedAt: number; message: string | null }
  export interface ErrorCopy { text: string; hint: string; action: 'retry' | 'regenerate' | 'login' | 'none' }
  export function deriveDomainStatus(a: { produced: boolean; baselineCommit: string | null
    head: string | null; changedCount: number; run: RunView | null; failedCount: number }): DomainStatus
  export function stageLabel(stage: RunStage | null, domain: 'wiki' | 'cards'): string
  export function errorCopy(code: string | null): ErrorCopy | null
  export const STATUS_LABEL: Record<DomainStatus, string>
  ```

- [x] **Step 1：写失败测试** —— 断言优先级：`run.state` 为 `queued|running|cancelling` → `'generating'`；其次 `run.state==='failed'` 且 `failedCount>0` 且 `done>0` → `'partial'`；`!produced` → `'missing'`；`produced && baselineCommit===null` → `'unreadable'`；`baselineCommit !== head && changedCount>0` → `'stale'`；否则 `'ready'`。再断言 `errorCopy('creditsInsufficient').action === 'regenerate'` 且文案含"Credits"、`errorCopy('incrementalBaselineUnavailable').action === 'regenerate'`、`errorCopy('signedOut').action === 'login'`、未知 code 返回 `null`（界面退回通用"生成失败"）。

- [x] **Step 2：跑测试确认失败**。

- [x] **Step 3：实现** —— `errorCopy` 表覆盖 spec 列出的码：`creditsInsufficient / creditsCheckFailed / planRestricted / teamsSubscriptionExpired / signedOut / unauthorized / operationConflict / modelUnavailable / daemonUnavailable / network / timeout / protocolMismatch / unsupportedMethod / repoWikiAutoUpdateRequiresGit / incrementalCommitLimit / incrementalFileLimit / incrementalBaselineUnavailable / nonGitUpdateUnavailable / regenerateRequired / repoWikiPullNoGitRemote / repoWikiPullAccessDenied / repoWikiPullUnrelated / importInterrupted / disk_space / homeDirectory`。

- [x] **Step 4：跑测试确认通过**；断言 `stageLabel(null,'cards') === ''`（无阶段时界面只显示状态词）。

- [x] **Step 5：提交** `git commit -m "feat(repo-wiki): 分域状态机与 Qoder 错误码文案表"`

**实测修正（已完成）**：除计划列出的 API 外另导出 `ERROR_CODES`（供测试与文档核对码面）与 `LegacyStatus`/`deriveLegacyStatus`——`src/worker.ts:545` 的整体状态口径在协议升级（Task 12）前仍只有 4 值，先由 status.ts 接管而不是留在 wiki-core。错误码查表做了归一化（去掉 `_`/`-`/大小写），因为 NDJSON 与旧日志里的写法不统一（`disk_space` / `DISK-SPACE` 都要命中）。

### Task 10: 多仓发现与摘要扫描

**Files:**
- Create: `src/scan.ts`
- Test: `src/scan.test.ts`
- Test data: `official-repo` / `legacy-repo` 夹具

**Interfaces:**
- Consumes: Task 4 `isWikiProduced`/`parseRepowikiMeta`，Task 6 `isCardsProduced`/`readCardsDomain`，Task 8 `IndexStore` + `fileStamp`/`isFresh`/`keyOf`，Task 9 `deriveDomainStatus`。
- Produces:
  ```ts
  export interface DomainSummary { status: DomainStatus; baselineCommit: string | null; pageCount: number
    changedFiles: string[]; run: RunView | null; nonStandard: boolean }
  export interface RepoSummary { path: string; name: string; branch: string | null; gitAvailable: boolean
    languages: string[]; wiki: DomainSummary; cards: DomainSummary; cardModuleCount: number
    cardCount: number; updatedAt: number | null; scanAt: number; scanError: string | null; pinned: boolean }
  export function discoverRepos(lists: Array<{ path: string; branch?: string | null }>): Array<{ path: string; branch: string | null }>
  export function scanRepo(repoPath: string, opts: { branch: string | null; git: GitRunner; store: IndexStore; lang: string }): Promise<RepoSummary>
  ```

- [x] **Step 1：写失败测试** —— 用夹具目录 + `git` 假件断言：`discoverRepos` 按绝对路径去重并保留首次出现的 branch、对 `.qoder/repowiki` 不存在的目录仍然返回（状态会是 missing）；`scanRepo` 对 `legacy-repo` 返回 `wiki.nonStandard === true`、`cards.status === 'missing'` 且 `scanError === null`；对 `official-repo` 返回 `cardCount === 样本卡数`；`languages` 来自 `<lang>/meta/` 与 `knowledge/<lang>/` 的并集去重排序。

- [x] **Step 2：跑测试确认失败**。

- [x] **Step 3：实现 `scanRepo`** —— 缓存优先：`fileStamp(metadata)` + `fileStamp(_index.yaml)` 与索引里存的 stamp 一致时直接返回缓存的 `RepoSummary`（只更新 `run`/`pinned` 两个易变字段）；git 调用复用现有 `execFile` 封装（`rev-parse HEAD`、`rev-parse --abbrev-ref HEAD`、`status --porcelain --untracked-files=all`、`diff --name-only <baseline>..HEAD`），非 git 目录 → `gitAvailable:false` 且 `changedFiles` 只取 `status` 不可用时的空数组。

- [x] **Step 4：Review Focus ② 的扫描面测试**：新增一条断言 —— 把 `official-repo` 的 `zh/meta/repowiki-metadata.json` 换成 `"{}"`（损坏 JSON）后 `scanRepo` 返回 `wiki.status === 'unreadable'`、`scanError` 非空、且进程不抛。

- [x] **Step 5：跑测试确认通过** 并 **提交** `git commit -m "feat(repo-wiki): 多仓发现与摘要扫描（带 mtime 缓存）"`

---

**实测修正（已完成）**：`RepoSummary` 多了一个可选 `cache: { branch, lang, meta, cards }`——stamp 缓存判据要跟摘要一起过索引层，另开键位反而多一处失效逻辑。`scanError` 只记仓库级失败（metadata 解析不出），单个模块目录坏掉留在 `CardsDomain.scanErrors` 里，否则 official 夹具会一直报"扫描失败"。损坏用例改用现成的 `broken-repo` 夹具（metadata 是半截 JSON），不去改写 official 夹具。缓存命中时会重写 `run`/`pinned`/`scanAt`，其余字段原样复用；`opts.branch` 与缓存分支不一致时强制重扫。

## Phase 3 · 生产者（M2）

### Task 11: CLI 探测、spawn 与 NDJSON 解析

**Files:**
- Create: `src/cli.ts`
- Modify: `src/node.d.ts`（补 `spawn` / `ChildProcess` 最小声明）
- Test: `src/cli.test.ts`

**Interfaces:**
- Consumes: Task 9 `RunView`/`RunStage`。
- Produces:
  ```ts
  export interface CliInfo { available: boolean; command: string; version: string | null; checkedAt: number }
  export interface WikiCliEvent { level: 'info'|'step'|'success'|'warning'|'error'; category: string
    message: string; data: Record<string, unknown> }
  export function parseWikiEvent(line: string): WikiCliEvent | null      // 非 JSON / 空行 → null
  export function eventToRunView(e: WikiCliEvent, base: RunView): RunView
  export function detectQoder(command: string): Promise<CliInfo>
  export function startWikiRun(argv: readonly string[], handlers: {
    onEvent: (e: WikiCliEvent) => void; onError: (message: string) => void; onExit: (code: number | null) => void
  }): { pid: number | null; kill: () => void }
  ```

- [x] **Step 1：写失败测试** —— 用真实 NDJSON 行样本（从 Task 1 的 `sync-export.ndjson` 摘 6 行，含 `level:"step"` 带 `index/total`、`level:"error"` 带 `errorCode`、一行非 JSON 噪声、一行空行）断言：`parseWikiEvent` 对噪声返回 `null` 不抛；`eventToRunView` 在 `total>0` 时给出 `percent = Math.round(index/total*100)`，`total` 缺失时 `percent === null` 且 `done` 仍递增；`level:"error"` 时 `state==='failed'`、`retriable` 由 `errorCopy(...).action` 决定；`data.status === 'NO_FILE_FAILED'` → `errorCode` 透传。

- [x] **Step 2：跑测试确认失败**。

- [x] **Step 3：实现 `detectQoder`** —— 仅 `spawn(cmd, ['--version'])`，超时 5 s kill；**不得**调用任何带 `wiki` 子命令的探测。`available` 判定要求 exit 0 且 stdout 匹配 `/^\d+\.\d+/`。

- [x] **Step 4：实现 `startWikiRun`** —— `spawn` + `stdout` 按 `\n` 切行（半行留缓冲区，进程退出时把残留行也交付一次）；`kill()` 先 `SIGTERM`，1.5 s 未退再 `SIGKILL`；`pid` 透出给上层落盘。

- [x] **Step 5：跑测试确认通过** 并 **提交** `git commit -m "feat(repo-wiki): 接入 qoder wiki CLI 与 NDJSON 事件流"`

**实测修正（已完成）**：对 `~/.qoder/bin/qodercli/qodercli-1.2.9` 做了字符串面提取，`wiki` 子命令的 usage/flag 字面量一个都没有（`repowiki` 只出现在 AI 代码统计字段里）——也就是说当前 CLI 版本不提供 `qoder wiki generate|sync`，Task 1 设想的 `sync-export.ndjson` 实测样本无法产出。`detectQoder` 因此常态返回 `available:false`，生产者路径实际是"IDE 写文件层 + Agent 兜底"，CLI 通道保留但按宽容解析处理（NDJSON 字段面 `level/category/message/data{index,total,stage,errorCode,status}` 沿用计划约定）。另：`percent` 只按**本次事件**带的 `total` 算（计划 Step 1 的口径），`RunView.total` 继续保留已知的分母给进度条用。

### Task 12: 运行编排（互斥、孤儿恢复、推送限速）

**Files:**
- Modify: `src/worker.ts`（新增 `runManager` 段，替换现有 `startGenerationNow` 的 CLI 优先路径）
- Create: `src/run-manager.ts`
- Test: `src/run-manager.test.ts`

**Interfaces:**
- Consumes: Task 11 `startWikiRun`/`eventToRunView`，Task 8 `IndexStore.putRun`，Task 9 状态机，Task 10 `RepoSummary`。
- Produces:
  ```ts
  export interface RunKey { path: string; branch: string | null; lang: string; domain: 'wiki' | 'cards' }
  export function runKeyOf(k: RunKey): string
  export class RunManager {
    constructor(deps: { store: IndexStore; onPatch: (key: string, run: RunView | null) => void
      cli: { available: boolean; command: string } })
    start(key: RunKey, op: 'generate' | 'update' | 'regenerate', extraArgs?: readonly string[]):
      { ok: true } | { ok: false; reason: 'conflict' | 'no-cli' | 'bad-args' }
    cancel(key: RunKey): { ok: boolean }
    recover(): RunView[]                     // 启动时把 pid 已死的 run 标 interrupted
    activeKeys(): string[]
  }
  ```

- [x] **Step 1：写失败测试** —— 注入假 `startWikiRun`，断言：同键二次 `start` 返回 `{ok:false, reason:'conflict'}`（Review Focus ④ 前半）；`cli.available === false` 时返回 `{ok:false, reason:'no-cli'}` 且不 spawn 任何进程；`cancel` 后 `onPatch` 收到 `state:'cancelled'`；`recover()` 对存储里 `pid` 不存在的 run 返回 `state:'interrupted'` 并落盘 —— 且 `run.state` 为 `interrupted` 时 `deriveDomainStatus` 不再返回 `'generating'`。

- [x] **Step 2：跑测试确认失败**。

- [x] **Step 3：实现** —— pid 存活检测用 `process.kill(pid, 0)` 的 try/catch；`onPatch` 合并推送：同一键 400 ms 窗口内的多次事件只发最后一次（对齐 ≤200 次/10s），测试里断言 10 次连续 `onEvent` 只触发 ≤1 次 `onPatch`。

- [x] **Step 4：跑测试确认通过**，再跑 `orca plugin validate orca-repo-wiki` 期望通过。

- [x] **Step 5：提交** `git commit -m "feat(repo-wiki): 生成运行编排（互斥锁、孤儿恢复、限速）"`

**实测修正（已完成）**：storage 没有枚举键的能力，所以运行态不再按 `runs:<key>#<domain>` 散着放，改成单片 `runs` 注册表（`IndexStore.runs()`），Task 8 的 `run/putRun` 签名不变、`recover()` 也能遍历。`RunView` 增加可选 `pid`（孤儿判定要用它，spec §存储里本来就要求落 pid）。`cancel` 会先即时推 `cancelling`、进程真退出后再推 `cancelled`——按钮点了没反馈是最容易被当成 bug 的地方。可重试判定复用 `errorCopy(...).action`，不再另立一张码表。

### Task 13: Agent 兜底生成

**Files:**
- Modify: `src/worker.ts`（现有 `agent.launch` / `submitPromptWhenReady` 路径改为仅在 `reason:'no-cli'` 且设置 `fallbackToAgent` 为真时使用）
- Test: `src/worker.test.ts`（扩展已有用例）

**Interfaces:**
- Consumes: Task 7 `buildGenerationPrompt`，Task 12 `RunManager.start` 的失败原因。
- Produces:
  ```ts
  // worker.ts
  export function dispatchAgent(args: { path: string; prompt: string }): Promise<{ terminalId: string | null }>
  export function regeneratePage(args: { path: string; lang: string; node: WikiNode; current: string }): Promise<{ dispatched: boolean; reason: string | null }>
  ```
  `regeneratePage` 是 Qoder `SingleItemRegeneration` 的等价物（CLI 无对应 flag）：只喂该节点的 `dependentFiles` + 现有正文，走 Agent 派发，并登记一条 `operation:'generate'` 的 `RunView`。

- [x] **Step 1：写失败测试** —— 断言：`cli.available === true` 时 `wiki.generate` 走 CLI，**不**调用 `agent.launch`；`available === false && fallbackToAgent === true` 时调用 `agent.launch` 且 prompt 来自 `buildGenerationPrompt`（断言其中含 `goal:`）；`fallbackToAgent === false` 时返回 `{ok:false}` 且带 `errorCopy('daemonUnavailable')` 之外的新文案（提示"未检测到 qoder CLI"）；`regeneratePage` 的 prompt 中**只**出现该节点的 `dependentFiles`，且含"保留其他页面不改动"。

- [x] **Step 2：跑测试确认失败**。

- [x] **Step 3：实现** —— 兜底路径同样登记 `RunView{state:'running', operation, percent:null}`（Agent 路径拿不到百分比，只显示阶段文案）；`agent.status.changed` 收到 `done` 后强制重扫该仓并使 `wiki`/`cards` 两域各产出一条 `DomainSummary` 更新。

- [x] **Step 4：跑测试确认通过** 并 **提交** `git commit -m "refactor(repo-wiki): 生成优先走 qoder wiki CLI，Agent 仅作兜底"`

---

**实测修正（已完成）**：
- CLI 通道改成显式开启：设置项 `wikiCliCommand` 默认为空，为空就直接判 `no-cli`。Task 11 已实测 qodercli 1.2.9 没有 `wiki` 子命令，若按"默认命令名 qoder + `--version` 探测"来实现，探测会真的成功而把生成派到一个不存在的子命令上；探测只在用户填了路径后才跑（且只跑 `--version`）。
- `dispatchAgent` 实际签名多一个可选 `kind`：终端起来到提交回车之间要落 `snapshot.generating`，沿用原 `startGeneration` 的时序才不让"已 launch 未提交"这段可恢复。
- `buildPageRegenerationPrompt` 落在 `src/prompt.ts` 而不是 worker：提示词长度上限（4000 字符）与相对路径过滤本来就是那一层的职责。
- 兜底关闭时的失败面统一走 `pluginError('action_failed', ...)`（面板按 code 渲染），文案新增错误码 `cliNotDetected`，`wiki.generate` 不返回 `{ok:false}`；`regeneratePage` 按计划返回 `{dispatched:false, reason}`。
- `IndexStore` 增加 `syncKv()`（宿主 storage 异步、索引层同步读，按片预取 `runs`）与 `splitRunId()`；`RunManager` 的 `publish` 改为直接吃运行键 id 并新增 `dispose()`，worker 的 `deactivate` 调它——重载后不留孤儿进程。
- `computeState` 的 `active` 现在也认落盘的运行态（`store.run(key,'wiki'|'cards')` 处于 queued/running/cancelling），否则 CLI 运行期间状态仍是 ready；Agent 收活（`agent.status.changed` → done）时只清 `pid` 为空的运行条目。

## Phase 4 · 呈现层（M3 + M4）

### Task 14: 协议扩展与请求路由

**Files:**
- Modify: `src/protocol.ts`
- Modify: `src/worker.ts`（请求注册）
- Test: `src/protocol.test.ts`（新建，仅测类型守卫函数）

**Interfaces:**
- Produces:
  ```ts
  // protocol.ts 新增（沿用 Task 9/10 的类型，re-export 而非重复定义）
  declare module 'orca' {
    interface PluginRequests {
      'wiki.home': { output: { repos: RepoSummary[]; scanning: boolean; cli: CliInfo } }
      'wiki.state': { input: { path?: string } | undefined; output: WikiState }      // 旧名保留，形状改为单仓详情
      'wiki.page': { input: { path: string; lang: string; nodeId: string }; output: WikiPageContent }
      'wiki.card': { input: { path: string; lang: string; cardId: string }; output: CardContent }
      'wiki.run': { input: { path: string; op: Operation; domain: 'wiki' | 'cards' }; output: { started: boolean; reason: string | null; state: WikiState } }
      'wiki.cancel': { input: { path: string; domain: 'wiki' | 'cards' }; output: { cancelled: boolean } }
      'wiki.exchange': { input: { path: string; action: 'export' | 'import' | 'upload' | 'download'; source?: string }; output: { ok: boolean; message: string } }
      'wiki.pin': { input: { path: string; pinned: boolean }; output: { repos: RepoSummary[] } }
      'wiki.rescan': { input: { path?: string } | undefined; output: { repos: RepoSummary[] } }
      'wiki.openPage': { input: { path: string; relPath: string }; output: { opened: boolean } }
    }
    interface PluginPanelEvents { 'wiki.home': { repos: RepoSummary[]; scanning: boolean }
      'wiki.state': WikiState; 'wiki.run': { key: string; run: RunView | null } }
  }
  export function pageContentFits(text: string): { body: string; truncated: boolean }   // 65536 上限
  ```
  `WikiPageContent` 增加 `truncated: boolean; dependentFiles: string[]; stale: boolean; nonStandard: boolean`；新增 `CardContent { id, title, cardType, categoryLabel, body, truncated, parents: string[], children: string[], relations: CardRelation[] }`。

- [x] **Step 1：写失败测试** —— `pageContentFits`：输入 70000 字符 → `truncated===true` 且 `body.length <= 65536`；输入 1000 字符 → `truncated===false` 且原样返回（不得在 UTF-16 代理对中间切——断言 `body` 末尾不是孤立高位代理：`!/[\uD800-\uDBFF]$/.test(body)`）。

- [x] **Step 2：跑测试确认失败** → **Step 3：实现 `pageContentFits`** → **Step 4：跑测试确认通过**。

- [x] **Step 5：worker 侧注册全部请求**，逐个先返回"未接线"错误对象以外的一次真实实现（本 Task 只接 `wiki.home`、`wiki.state`、`wiki.pin`；其余留给对应 Task）；跑 `orca plugin validate` + `orca plugin test` 通过。

- [x] **Step 6：提交** `git commit -m "feat(repo-wiki): 扩展 panel-worker 协议并接入首页状态请求"`

> **实测修正（Task 14）**：
> - 形状保持向后兼容，不一刀切改面板：`wiki.state`/`wiki.rescan` 收 `{path?}`，`wiki.page` 仍收页面相对路径 `{path, lang?, nodeId?}`（按焦点仓库解析），`wiki.openPage` 收 `{path, relPath?}`；只有新请求（`wiki.home/wiki.pin/wiki.regeneratePage`）按计划用 `path` 入参。
> - `WikiState` 增加必填 `summary: RepoSummary | null` 与可选 `run`/`domains`，让概览页一次请求拿到"文件层扫描 + 运行态"，不必再发 `wiki.home`。
> - 本 Task 真实接线：`wiki.home / wiki.state / wiki.refresh / wiki.rescan / wiki.pin / wiki.page / wiki.generate / wiki.regeneratePage / wiki.openPage`；`wiki.card / wiki.run / wiki.cancel / wiki.exchange` 统一 `notWired()` 抛 `action_failed`，留给 Task 18/19/21/22。
> - `PAGE_LIMIT = 65536`；代理对保护是"末位若是高位代理就退一格"，所以整页正好压线时 `body.length` 会是 `PAGE_LIMIT - 1`。
> - 首页扫描在 `wiki.home` 里现扫（`discoverRepos` 只取焦点仓 + `workspace.list`），并把 `cli` 探测结果一起回传；`home.scanning` 由 `homeScanning` 闸门保证并发只扫一次。

### Task 15: Panel Tabs 骨架与概览视角

**Files:**
- Modify: `src/panel.tsx`（重写为 `Tabs` 容器）
- Create: `src/panel-views.tsx`
- Modify: `src/panel.check.ts`
- Test: `src/panel.test.tsx`

**Interfaces:**
- Consumes: Task 14 全部请求名；Task 9 `STATUS_LABEL`/`stageLabel`。

- [x] **Step 1：写失败测试（组件层）** —— 断言渲染出的树里存在 tab 组且四个标签文案依次为 `首页 / 概览 / Repo Wiki 页面 / 知识卡片`；`repos` 为空时首页区渲染空态文案（含"打开本地项目后"）；`run.state === 'running'` 时出现两条 `Progress`（wiki 与 cards）。

- [x] **Step 2：跑 `orca plugin check orca-repo-wiki` 确认失败**（check 会挂载每个 components 面板）。

- [x] **Step 3：实现 `src/panel.tsx`** —— 只留 `Tabs` 外壳 + 顶部条（仓库下拉、语言切换 `zh/en`、状态徽标、刷新按钮）；四个视角实现放 `src/panel-views.tsx` 导出 `HomeView/OverviewView/PagesView/CardsView`。若 Orca 转译拒绝跨文件 import（check 报模块解析失败），退化为把 `panel-views.tsx` 内容并入 `panel.tsx` 并在两处注释说明 —— 这是本 Task 唯一允许的替代路径。

- [x] **Step 4：实现 `OverviewView`** —— 仓库摘要 `Markdown`（`pageContentFits` 截断）；双进度条区块：`stageLabel(stage,domain)` + `percent ?? '—'` + `{done}/{total ?? '?'}`；知识卡片构成用 `Table`（列 `类别 / 数量`，数据来自 `cardCount` 按 `cardType` 分组）；"最新更新"列表：由 Task 8 的 `snapshot` 哈希 diff 自算（新增/更新/删除三类，条目数 ≤10，旁边标注"口径：本地快照差异"）。

- [x] **Step 5：跑 `orca plugin check` 期望 `"ok": true, "issues": []`**，补 `panel.check.ts` 场景：`missing` / `generating` / `stale` / `unreadable` 四种状态各渲染一次。

- [x] **Step 6：提交** `git commit -m "feat(repo-wiki): 面板改为四视角 Tabs 并实现概览页"`

> **实测修正（Task 15）**：
> - missing/stale/generating 三个告警块放在 Tabs 外层（任何视角都能直接生成或重生成），概览视角只放仓库信息、双进度、摘要、卡片构成与最新更新。
> - 协议补了可选入参：`wiki.page{repo?,lang?}`、`wiki.openPage{repo?,relPath?,lang?}`、`wiki.generate{path?}`、`wiki.state/refresh{lang?}`——首页选中非聚焦仓库时，摘要与"打开原文"才不会被打到聚焦工作区上。
> - `RepoSummary` 新增 `cardTypes: Record<string, number>`（概览"知识卡片构成"表的数据源），`WikiState` 新增 `recent: RecentChange[]`（口径：本地快照差异；首轮扫描没有基线，不把整仓报成"新增"）。
> - 面板文案改中文，旧用例断言随之更新；跨文件 import 在 `orca plugin check` 下正常，`panel-views.tsx` 不必并回 `panel.tsx`。
> - `panel.check.ts` 没有 stale 场景：stale 需要宿主 git 工作区真有变更，巡检里不可复现，改用 `unreadable`（新夹具 `test/fixtures/unreadable-repo`）+ `failedRun`（预置 `runs` 注册表片）两个场景，stale 由 `panel.test.tsx` 的组件用例覆盖。
### Task 16: 页面视角

**Files:**
- Modify: `src/panel-views.tsx`（`PagesView`）
- Modify: `src/worker.ts`（`wiki.page` 实现：按 `relPath` 从磁盘读正文）
- Test: `src/panel.test.tsx`、`src/worker.test.ts`

**Interfaces:**
- Consumes: Task 3 `WikiNode`，Task 4 解析结果，Task 14 `wiki.page`。

- [x] **Step 1：写失败测试** —— `worker` 侧：请求一个 `nodeId` → 返回正文且 `path` 落在 `<repo>/.qoder/repowiki/<lang>/content/` 内；对 `relPath === null` 的纯目录节点返回 `{ content: '', emptyDir: true }`；对越界 `relPath`（夹具里塞一个 `content/../../evil.md`）返回错误而不是读文件（路径必须先 `path.resolve` 再断言 `startsWith(wikiRoot)`）。面板侧：`Tree` 项数超过 2000 时显示"仅展示前 2000 项"而不是渲染失败。

- [x] **Step 2：跑测试确认失败**。

- [x] **Step 3：实现 worker `wiki.page`**（含上面那条越界防护，Review Focus ③ 的磁盘面）与 `PagesView`：左 `Tree`（`buildWikiTree` 结果）+ 右上工具条（`渲染 / 源码` 切换、`在编辑器打开`、`复制引用`、`作为上下文派发`）+ 右下 `Markdown`；`truncated` 时正文下方显示"内容已截断，点击在编辑器查看"；mermaid 代码块保留为源码 + 同一按钮（文案："图表需在编辑器预览"）；`dependentFiles` 列表每项点击 → `editor.open` 到源码路径；`stale` 节点在树里加 `Badge`。`作为上下文派发` = 把 `title + relPath + dependentFiles` 拼成 prompt 片段交给 Task 13 的 Agent 派发路径（不新增网络调用）。

- [x] **Step 4：跑 `orca plugin test` + `orca plugin check` 通过**（Review Focus ⑤ 后半：>64 KiB 夹具页显示截断而非空白）。

- [x] **Step 5：提交** `git commit -m "feat(repo-wiki): 页面视角（目录树 / 正文渲染 / 引用文件 / 路径防穿越）"`
> **实测修正（Task 16 落地时确认）**
> - 命令必须在插件目录 `orca-repo-wiki/` 里跑（`orca plugin test|validate|check`）：mockHost 的默认可用能力取自 cwd 下的 `orca-plugin.json`，在仓库根跑会让全部 worker 用例以 `capability_denied` 失败——此前计划里"从仓库根执行"的记录是错的。
> - 测试面没有 `TreeItem` 查询能力（`findAll({type:'TreeItem'})` 恒为 0），目录结构断言改走 `Tree` 元素的 `props.items` 与 `view.summary()` 的 `Tree "…": N top-level item(s)`；`TreeItem.description` 不进 `find({ text })` 命中面。
> - `TreeItem` 没有 `Badge` 槽位，计划原文"stale 节点在树里加 Badge"降级为 `description: '待更新'`（正文区另有 `已手动编辑 / 引用文件有变更` Badge）。
> - Orca 面板 API 没有剪贴板写入，"复制引用"实现为渲染一块 `CodeView` 引用文本并提示手动复制。
> - `emptyDir` 语义修正：`repowiki-fs` 的 catalog 名称有 `name → description → id` 三级兜底，`buildWikiTree` 因此几乎不会产出 `relPath === null`；真实的"目录节点"表现为 **relPath 指向的 .md 尚未落盘**。`readNodePage` 改为"读不到正文即 `{content:'', emptyDir:true}`"，`relPath === null` 分支保留为防御。
> - `wiki.tree` 不读 `IndexStore` 的 tree 缓存（该键从未 prime 落盘，且缓存里的 relPath 属不可信输入），一律按官方元数据现建；顺带修掉 `wiki.regeneratePage` 恒返回"找不到该页面"的死路。
> - 路径防穿越落在 `repowiki-fs.pageFilePath(repoPath, lang, relPath)`：先 `resolve` 再断言结果在 `<lang>/content/` 下且以 `.md` 结尾；`wiki.openFile` 用同样的 resolve+前缀断言防越出仓库根。
> - `orca plugin check` 只渲染默认 tab，页面视角由 `src/panel.test.tsx` 的 5 个用例覆盖。

### Task 17: 知识卡片视角

**Files:**
- Modify: `src/panel-views.tsx`（`CardsView`）
- Modify: `src/worker.ts`（`wiki.card`）
- Test: `src/panel.test.tsx`、`src/worker.test.ts`

- [x] **Step 1：写失败测试** —— 断言 `wiki.card` 返回的 `parents`（`version_of`/`depends_on` 的上游）、`children`（`module_card` 反向）、`relations` 按 `kind` 分组；卡片正文里的自定义锚点不进正文而在 `categoryLabel` 呈现；`cards.status === 'missing'` 时 `CardsView` 渲染"知识卡未生成"空态（Review Focus ②）。

- [x] **Step 2：跑测试确认失败**。

- [x] **Step 3：实现** —— 模块 `Tree`（`parentPath` 组树）+ 卡片 `List`（标题 + 摘要 + 类别 `Badge`）+ 详情区自绘 tab 条（可开多个卡片、逐个关闭）；关系区显示 `depends_on / related_to / version_of / similar_to` 四组，`reason` 存在时以 `Text tone:"muted"` 附注；顶部保留 `SearchInput`（本地过滤标题+摘要，未生成时 `disabled`）。

- [x] **Step 4：跑 `orca plugin test` + `check` 通过**。

- [x] **Step 5：提交** `git commit -m "feat(repo-wiki): 知识卡片视角（模块树 / 卡片详情 / 关系）"`

**实测修正（Task 17 落地时确认）**

- 计划只列了 `wiki.card`，但模块树与卡片列表需要整份文件层快照，故新增 `wiki.cards`
  （`{path?, lang?}` → `CardsViewResult`）；`wiki.card` 仍按 `{path, lang, cardId}` 取单张卡片正文。
- 状态口径与首页/概览一致：`wiki.cards` 先跑 `scanRepo` 取 `summary.cards.status`，正文数据一律现读
  `readCardsDomain`，不取索引缓存（缓存里的 `dir_name`/`relPath` 是仓库自带内容，不可信）。
- `dir_name` 不可信 ⇒ 新增 `repowiki-fs.knowledgeFilePath()`，relPath 先 resolve 再断言落在
  `knowledge/<lang>/` 内；跨语言目录（zh 视角指 en）也判为越界，宁可显示"正文缺失"。
- 宿主没有 `SearchInput` 组件，用 `Input type="search"`；`Text` 也没有 `tone:"muted"`，附注一律 `muted` 属性。
- 自定义类别锚点（`## 标题 <!-- category:my_aspect -->`）从正文剔除，只并进 `categoryLabel`
  （如 `概述 · my_aspect`）；`truncated` 只表示正文超预算，正文文件缺失另有文案，两个口径不混用。
- `parents`/`children` 只收能在模块表里解析到的路径，悬空目标（`unknown-target`）留在 `relations` 中如实展示。
### Task 18: 首页多仓卡片墙

**Files:**
- Modify: `src/panel-views.tsx`（`HomeView`）
- Modify: `src/worker.ts`（`wiki.home` 后台扫描队列 + `wiki.rescan` + `wiki.pin`）
- Test: `src/panel.test.tsx`、`src/worker.test.ts`

- [x] **Step 1：写失败测试** —— 断言 `wiki.home` 首屏返回：当前工作区条目已详扫、其余条目 `scanAt === 0`（待扫）而不是同步扫全部；队列每完成一个仓 `post` 一次合并补丁（一次 `wiki.home` 事件里携带 ≥1 个条目，禁止每仓一事件）；`pinned` 条目排序在最前；`scanError` 非空的条目状态标签为"读取失败"并带重试动作。

- [x] **Step 2：跑测试确认失败**。

- [x] **Step 3：实现 `HomeView`** —— `SearchInput`（按 name/path 过滤）+ `Segmented`（卡片/列表）+ 状态 `Select`（全部/已生成/未生成/读取失败）；卡片用 `Card` + `KeyValue`（分支、页数、知识卡数、最近更新）+ `Badge`（状态标签取 `STATUS_LABEL`，两域不一致时显示更"差"的那个并加副标签）；hover 显示固定图标，固定态显示 ★。

- [x] **Step 4：跑 `orca plugin test` + `check` 通过**（Review Focus ⑤ 前半：30 仓夹具下首屏请求耗时断言 `< 300 ms`，用假 `git` 计时）。

- [x] **Step 5：提交** `git commit -m "feat(repo-wiki): 首页多仓卡片墙（搜索/筛选/固定/懒扫描）"`

**实测修正（Task 18 落地时确认）**

- 懒扫描落在 worker 侧：首屏只 `scanRepo` 聚焦仓，其余条目命中索引缓存直接复用、否则给占位摘要
  （`scanAt === 0` ⇒ UI 显式标"待扫描"，不谎报"未生成"），未扫条目进共享队列 `homePending`。
- 队列由单个 drain 消费，同一仓不会被重复排队；每完成 `HOME_BATCH = 3` 个仓才 `post` 一次，收口再补一次；
  `postHome` 先比对签名，内容没变不推事件（30 仓全程 ≤ 13 条事件，`< 30` 即"禁止每仓一事件"的实测口径）。
- 事件载荷仍是**整份合并后的列表**而非增量补丁：面板 `plugin.on('wiki.home')` 直接替换 `homeAtom`，
  省掉面板侧合并逻辑；测试因此只断言事件数远小于仓数、且每次载荷至少带一个条目。
- `wiki.rescan` 区分两种：带 `path` ⇒ 只详扫该仓（卡片墙"重试"）；不带 ⇒ 全量重扫并等队列扫完再返回。
- 宿主没有 `Segmented`，展示方式（卡片/列表）用 `RadioGroup`；面板层没有 hover 态，固定图标常驻 + 标题 ★ 前缀。
- 主标签取 `worseStatus(wiki, cards)`（`status.ts` 新增按严重度排序），`scanError` 非空时最高优先判"读取失败"，
  另加 `文档 X · 知识卡 Y` 副行；列表态用 `Table` + `onSelectionChange`/`onRowAction` 切仓库作用域。
- `Button` 的文本要用 `{text}` 定位、`IconButton`/`ListItem` 才走 `{label}`；顶部条已有的状态 `Badge`
  会干扰"过滤后不再出现某标签"这类断言，首页过滤一律按 `Card`/`Table` 行断言。

### Task 19: 操作区、二次确认、状态栏与 manifest

**Files:**
- Modify: `src/panel-views.tsx`（`ActionsBar`）
- Modify: `src/worker.ts`（commands + `statusBar.update`）
- Modify: `orca-repo-wiki/orca-plugin.json`
- Test: `src/worker.test.ts`、`src/panel.test.tsx`

**Interfaces:**
- Produces: manifest 新增 commands `repo-wiki.generate` / `repo-wiki.update` / `repo-wiki.regenerate` / `repo-wiki.cancel` / `repo-wiki.export` / `repo-wiki.import` / `repo-wiki.pull` / `repo-wiki.upload` / `repo-wiki.openDir` / `repo-wiki.refresh`；settings 新增 `autoCheck`(boolean, true) / `checkIntervalMinutes`(number, 30) / `uploadAfterGenerate`(boolean, true) / `qoderCommand`(string, "qoder") / `fallbackToAgent`(boolean, true)；`keybindings` ≤ 2 条；capabilities 补 `automation:write`。

- [x] **Step 1：写失败测试** —— `ActionsBar` 的可见性矩阵（用一个纯函数 `availableActions(state, cli, settings)` 承担，测试它）：`missing + cli.available` → 只有"生成"；`ready + changedCount>0` → "更新"+"重新生成"；`generating` → 只有"取消"；`failed + retriable` → "重试"；`failed + !retriable` → "重新生成"；`cards.missing && wiki.ready && cli.available` → 仍显示"生成"（生成会同时产出两域）；`cli.available === false` → "导出/导入到 Qoder/团队上传下载"全部禁用且 `hint` 非空（Review Focus ①）。

- [x] **Step 2：跑测试确认失败** → **Step 3：实现 `availableActions` + `ActionsBar`**（`Dialog` 二次确认文案含"会消耗 Qoder Credits，可能需要数十分钟"，确认按钮需真实点击）。

- [x] **Step 4：worker 接 commands**，状态栏文本 `Wiki: <当前仓 wiki 状态>[ · <cards 状态>]`，多仓时取当前工作区；点击状态栏 → 面板切到首页并 `wiki.rescan`。`keybindings` 只给两个：`repo-wiki.refresh` 与 `repo-wiki.generate`（Qoder 面板本身无快捷键，除通知中心 `alt+T`，不凭空造一套）。

- [x] **Step 5：自动检查（不自动生成）** —— `autoCheck` 为真时按 `checkIntervalMinutes`（夹到 5–1440）用常驻 `setInterval` 复查当前工作区 HEAD，变化则把状态置 `stale` + `notifications.show` 一次（同一 commit 只提示一次，去重键 `notified:<repo>#<commit>`）；worker 需跨重启可靠时用 `automation.create`（cron）。测试断言：定时器回调**永不**调用 `RunManager.start`。

- [x] **Step 6：跑 `orca plugin validate orca-repo-wiki`（期望通过，注意 `automation:write` 与 `engines.orca` 下限）+ `check`**（新增"未生成/生成中/失败"三个 `panel.check.ts` 场景）。

- [x] **Step 7：提交** `git commit -m "feat(repo-wiki): 操作按钮矩阵、二次确认、自动检查与状态栏"`

**实测修正（Task 19 完成后补记）：**
1. 二次确认用面板内联 `Callout tone="warning"` + `确认开始`/`先不` 两个按钮，不是 `Dialog` —— 组件面（`.orca/types/orca/index.d.ts`）没有 Dialog/Modal；测试断言首次点击后 `wiki.run` 调用数为 0，必须真实二次点击才发请求。
2. `availableActions` 落在新文件 `src/actions.ts`，由 `src/protocol.ts` 再导出，面板按钮 / 命令面板 / `wiki.run` 共用同一份判定。矩阵在计划之外补了 `generateCards`（wiki 已就绪、只缺卡片时不再重复跑整域生成）与 `openDir`。
3. 未加 `automation:write` capability，也未用 `automation.create`：自动检查由 worker 内 `setInterval`（`checkIntervalMinutes` 夹到 5–1440、`unref()`）实现，避免新增能力声明；代价是 worker 不常驻时不跑，靠 `repo-wiki.check` 命令手动补。
4. 通知只带文案 —— `notifications.show` 无 action/command 字段，点通知不能直达 Tab；跳面板走状态栏点击（`repo-wiki.refresh`）。
5. `terminal.close` 需 Orca ≥1.4.259，`validate` 会警告：取消 Agent 生成前用 `orca.host.has('terminal.close')` 守门，`engines.orca` 下限保持 1.4.248。
6. `openDir` 实现为在工作区终端 `ls -la .qoder/repowiki/<lang>`：`terminal.create` 无 `cwd` 参数，宿主也没有 reveal/show-panel API；语言段用 `/^[a-z0-9-]{1,16}$/i` 白名单过滤，防命令注入。
7. 多加一条命令 `repo-wiki.check`（共 11 条），让自动检查可手动触发、可被测试覆盖。
8. settings 键沿用既有 `wikiCliCommand`（不是计划里写的 `qoderCommand`），避免同一含义两个键；`fallbackToAgent` 为 false 时 `wiki.run` 直接返回原因文案。
9. Task 20/21 未实现前，`repo-wiki.export/import/pull/upload` 四个命令与 `wiki.exchange` 显式回 `notWired`（不静默成功）。
10. 修状态栏暴露的两个既有缺陷：`deriveLegacyStatus(state.status)` 传字符串恒返回 `missing`（新增 `legacyToDomain` 做单值→分域映射，`actions.ts` 同步复用）；`deriveDomainStatus` 原来要求 `baselineCommit !== head` 才算 stale，导致工作区未提交变更被判"已是最新"，现按 `changedCount > 0` 判 stale，并补测试钉住。
11. 测试夹具补 `stampOfficialMeta()`：`seedWiki` 写的 `{version:1,pages:[]}` 被 `parseLegacy` 判成空目录 → 分域状态 `unreadable`，与 stale 场景不符，故按官方 `wiki_catalogs` + `wiki_repo.last_commit_id` 形状补一份带基线的 metadata。

---

## Phase 5 · 交换与团队（M5）

### Task 20: 导出与导入

**Files:**
- Create: `src/exchange.ts`
- Modify: `src/worker.ts`（`wiki.exchange`）
- Test: `src/exchange.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface ExchangeResult { ok: boolean; message: string; files?: number; bytes?: number }
  export function exportViaCli(cli: CliInfo, repoPath: string, lang: string): Promise<ExchangeResult>
  export function copyExportFrom(repoPath: string, sourceDir: string, lang: string): Promise<ExchangeResult>
  export function validateExportDir(dir: string, lang: string): { ok: boolean; reason: string | null }
  export function zipExport(repoPath: string, outPath: string): Promise<ExchangeResult>
  ```

- [x] **Step 1：写失败测试** —— `validateExportDir`：缺 `meta/repowiki-metadata.json` → `{ok:false, reason:'wiki-metadata-missing'}`；缺 `knowledge/<lang>/_index.yaml` → `reason:'cards-index-missing'` 但仍允许"只导 wiki"（返回 `partial:true`）；`copyExportFrom` 对 `sourceDir` 位于 `repoPath` 内部时拒绝（防自我覆盖成嵌套目录）；`copyExportFrom` 只覆盖同名文件、**不删除**目标里多余文件，并返回改动文件数。

- [x] **Step 2：跑测试确认失败** → **Step 3：实现**（zip 用 `spawn('ditto','-ck',...)`，非 darwin 回退 `zip -r`；`files.saveAs` 由面板发起，worker 只产出 `/tmp` 里的 zip 路径）。

- [x] **Step 4：`.export-hash` 实测**：对 `official-repo` 样本跑 `qoder wiki sync --repo <样本仓库副本> --import` 前先记录 `sync --export` 产物里是否含 `.export-hash`；若插件手写的目录缺该文件导致导入失败，则把"导入到 Qoder"实现改为**只走 `sync --export`**（Qoder 自产自销）并在 UI 文案改为"导出（让 Qoder 重新导入）"。把结论写进 `src/exchange.ts` 顶部注释与 `sample/README.md`。

- [x] **Step 5：跑测试确认通过** 并 **提交** `git commit -m "feat(repo-wiki): 导出与导入（CLI 优先，node:fs 兜底）"`

**实测修正（Task 20 完成后补记）：**
1. Step 4 用**零 Credits** 方式实测（grep 已解包的 `qoder-context` bundle，不跑 `qoder wiki sync`）：`bg.mjs` / `daemon.mjs` / `main.cjs` 里 `export-hash`、`exportHash`、`export_hash` 全部 0 命中，默认配置是
   `export:{root:".knowledge/exports",layout:"repowiki",repowikiRoot:".qoder/repowiki",localeStyle:"short"}` + `import:{layout:"repowiki",refuseWhenPending:false}`。
   → 当前版本导入侧不做每模块哈希校验，插件手写的交换包不会被静默拒绝，"改为只走 `sync --export`" 的退路**不需要**；设计文档 §文件树里的 `.export-hash` 一条已按证据标注作废。
2. **没有实现 `exportViaCli`**：把"让 Qoder 自己导出"塞进"导出"按钮，等于用户点一下就代他跑 `qoder wiki sync --export`，越过了"消耗性 CLI 动作必须先点头"的边界。导出因此是纯文件层打包；`validateExportDir` 改为返回 `{ ok, partial, reason }`（`reason` 取 `lang-invalid` / `package-missing` / `wiki-metadata-missing` / `cards-index-missing`）。
3. 动作文案 `导出到 Qoder` → **`导出交换包`**（实现就是打包，不碰 Qoder 进程）；交换包根＝`<repo>/.qoder/repowiki` 的副本，形状为 `<pkg>/<lang>/{meta,content}` + `<pkg>/knowledge/<lang>`。
4. Orca 只有 `files.saveAs`（写盘对话框）、没有目录选择器，面板也传不了二进制 → 新增 `importPackage(repo, lang, source?)` + `newestPackage(lang)`：zip 也能直接导入（`ditto -x -k`，非 darwin 回退 `unzip -q`），不填 source 时取 `$TMPDIR/repo-wiki-exchange` 里最近的 `*-<lang>.zip`，就是"导出"刚产出的那个。
5. 导出包落 `$TMPDIR/repo-wiki-exchange/<repo>-<lang>.zip`，不占官方 `.knowledge/exports`；导入只覆盖同名文件、**不删**目标多余文件，并拒绝仓库内部的 source（防自我覆盖成嵌套目录）——两条都有测试钉住。
6. 测试加了 zip→另一仓的往返用例，证明 `ditto -ck` 多包的一层 `repowiki/` 目录能被 `importPackage` 正确剥掉。

### Task 21: 团队上传与下载

**Files:**
- Modify: `src/exchange.ts`、`src/worker.ts`
- Test: `src/exchange.test.ts`

- [x] **Step 1：写失败测试** —— 断言 `teamAction(cli, repoPath, 'upload'|'download', branch, lang)` 拼出的 argv 严格为 `['wiki','sync','--repo',repoPath, action, '--branch',branch, '--language',lang]`；`branch === null`（非 git）时返回 `{ok:false, message: errorCopy('repoWikiPullNoGitRemote').text}` 且不 spawn；`upload` 前要求 `settings.uploadAfterGenerate` 或显式确认（测试断言未经确认时 `ok:false, message` 含"确认"）。

- [x] **Step 2：跑测试确认失败** → **Step 3：实现** → **Step 4：跑测试确认通过**（下载完成后强制 `wiki.rescan` 该仓）。

- [x] **Step 5：提交** `git commit -m "feat(repo-wiki): 团队上传与下载（经 qoder wiki sync）"`

**实测修正（Task 21 完成后补记）：**
1. `teamAction` 的守卫顺序定为 语言 → 分支 → CLI → 确认：非 git 仓库先回 `repoWikiPullNoGitRemote`（"仓库没有配置远端"），
   没配 `wikiCliCommand` 时回 `未检测到 … wiki 子命令，团队同步不可用`，两种情况都不起进程（测试用 `spawns.length === 0` 钉住）。
2. 团队动作真的接进 worker：`exchangeRequested` 把 `upload`/`download` 转给 `teamExchange(orca, action, path, confirmed)`，
   成功后先 `homeNow(orca, { wait: true, only: repo })`（就是 Step 4 要的强制重扫该仓）再 `refresh`，下载回来的文件层立刻反映到界面。
3. `wiki.exchange` 入参加 `confirmed?: boolean`，只有面板二次确认按钮会带 `true`；`availableActions` 给 `upload` 配了
   `TEAM_CONFIRM`（交代"会覆盖团队共享空间里别人拉到的那一版"），与 Credits 确认并列但文案不同口径。
4. **默认 `uploadAfterGenerate: true` 会让命令面板的 `repo-wiki.upload` 跳过确认直接上传**——这条按计划原文保留（命令是人主动敲的，
   视为授权），但 worker 测试把该设置显式关掉来验证"未经确认不放行"，避免默认值把确认逻辑测成哑谜。
### Task 22: 人工编辑保护与页面编辑

**Files:**
- Modify: `src/worker.ts`（`snapshot` 哈希维护、写正文）
- Modify: `src/panel-views.tsx`（`Edited` 徽标 + `编辑此页` 按钮）
- Test: `src/worker.test.ts`

- [x] **Step 1：写失败测试** —— 首次观察写入哈希后，改动正文 → 该节点 `edited === true`；`edited` 节点在 `buildGenerationPrompt` 的 `editedPages` 清单里；"编辑此页"仅允许写 `<lang>/content/**/*.md`（对 `wiki_plan.yaml` / `meta/*.json` 的写请求返回拒绝），且写入前把原内容快照到 `snapshot` 键的 `backup:<nodeId>`。

- [x] **Step 2：跑测试确认失败** → **Step 3：实现**（`editor.open` 打开原文为首选路径，面板内编辑用 `TextArea` 保存 → 复用 `safePagePath` 的替代：新函数 `assertEditableRelPath(relPath, lang)` 只放过 `content/**.md`）→ **Step 4：跑测试确认通过**。

- [x] **Step 5：提交** `git commit -m "feat(repo-wiki): 人工编辑识别、保护与页面编辑入口"`

**实测修正（Task 22 完成后补记）：**
1. `assertEditableRelPath(relPath, lang)` 放在 `src/worker.ts` 并导出（面板与 worker 同仓，不必新开文件）：
   接受 `content/x.md` 与 **当前语言前缀**的 `zh/content/x.md` 两种写法，反斜杠先归一；
   拒绝空串、无扩展名、非 `.md`、`meta/`、`wiki_plan.yaml`、`..`、绝对路径、以及**别的语言**前缀。
   `pageFilePath()` 本来就会把目标锁在 `<lang>/content` 内，写盘是双重校验。
2. 新增请求 `wiki.savePage { path, content, repo?, lang?, nodeId? } → { saved, message }`：
   写入前把原文快照进 snapshot 记录的 `backups['backup:<nodeId>']`（`Snapshot` 多一个可选字段，
   `asSnapshot` 只收 `backup:` 前缀的字符串项，避免被别的键污染）；正文上限 400k 字符，超过就让人去编辑器。
3. 插件自己保存的正文**也算人工编辑**：写完立刻 `refresh`，哈希比对把该页标成 `edited`，
   下一次生成的 prompt 里就会带上"不得覆盖、不得删除"清单——这条有 worker 测试钉住（断 `agent.launch` 的 prompt）。
4. 面板"编辑此页"是 `Textarea` 行内草稿（`onSubmit` = Cmd/Ctrl+Enter 保存），切换节点即退出编辑态，
   避免把上一页的草稿写到新页上；"在编辑器打开"仍是首选路径（`editor.open`），行内编辑只补 Orca 面板没有文件写入口的短板。
### Task 23: 本地作用计数（效果评估的降级等价物）

Qoder 的"知识卡片对我的帮助"是服务端口径，拿不到。这里只做本插件可自证的事实：页面/卡片被引用的次数，并在标题旁写明口径。

**Files:**
- Modify: `src/index-store.ts`（`effects` 键）
- Modify: `src/worker.ts`（`wiki.page` / `wiki.card` / `regeneratePage` 命中时计数）
- Modify: `src/panel-views.tsx`（`OverviewView` 的"作用分布"区块 + `PagesView`/`CardsView` 详情显示次数）
- Test: `src/index-store.test.ts`、`src/worker.test.ts`

- [x] **Step 1：写失败测试** —— 断言 `effects` 记录形如 `Record<"<kind>:<key>", { views: number; usedInPrompt: number; lastAt: number }>`，`kind ∈ {'page','card'}`；同一 key 连续请求两次 → `views === 2`；只有走 `regeneratePage` / `作为上下文派发` 才递增 `usedInPrompt`；面板区块文案含"本地统计，非服务端口径"，且全为 0 时显示"暂无作用统计"而不是空表。

- [x] **Step 2：跑测试确认失败** → **Step 3：实现**（计数写入走 Task 8 的分片，不在每次读正文时同步落盘 —— 攒 5 s 或面板失焦时合并写）→ **Step 4：跑 `orca plugin test` + `check` 通过**。

- [x] **Step 5：提交** `git commit -m "feat(repo-wiki): 本地知识作用计数（替代服务端效果评估）"`

**实测修正（Task 23 完成后补记）**

1. `EffectCount` 定在 `src/index-store.ts`，`WikiState.effects` 是可选字段——旧夹具不带它也不会变红；分片键 `effects:<keyOf(path,branch,lang)>`，`syncKv` 只认已 prime 的键，所以 `runStore` 拆出 `ensureStore` 把 `bridge.prime` 交出来，写之前先 prime。
2. 计数先进内存缓冲、攒 5 s 合并落盘；`computeState` 读取时把未刷出的部分折叠进来，界面立刻见数（否则刚点的页要等 5 s），`deactivate` 尽力再刷一次（异步不保证落盘，丢了也只是少几个计数）。
3. `views` 只在 `readPage` 真正取到正文时 +1，`readNodePage` 复用 `readPage` 所以不会重复计数；`usedInPrompt` 只在单页重生成 `dispatched === true` 时 +1，被拦下（已有运行/没有 CLI 且未开兜底）不算。
4. 键必须统一用目录树节点的 relPath：同一页面用英文文件名（`content/overview.md`）和元数据中文名（`content/概述.md`）两种入口会分裂成两条计数。测试因此改成按 `nodeId` 读正文，与重生成走同一个键。
5. 顺带修掉一处遗留缺陷：`OverviewView` 里用了 `onOpenPage` 却没在参数解构中取出（点击才报未定义，`check` 与 `test` 都不报）。
6. 面板文本断言一律走 `view.find({ text })`：`summary()` 只吐 Heading/Tabs/Table/Callout/EmptyState/Spinner，`Text` 节点不在里面；`Table` 的 `emptyText` 同理，所以"暂无作用统计"要自己渲染。

---

## Phase 6 · 收尾（M6）

### Task 24: 全绿、文档与知识沉淀

**Files:**
- Modify: `orca-repo-wiki/README.md`（四视角、契约 layout、CLI/兜底、设置项、红线）
- Modify: `docs/superpowers/specs/2027-01-01-repo-wiki-orca-parity-design.md`（状态改"已实施"，把 Task 1/20 实测结论回写进"需要实测但不阻塞定稿"）
- Modify: `docs/superpowers/plans/2026-12-31-repo-wiki-orca-plugin.md`（顶部加"被 2027-01-01 计划取代"链接）

- [x] **Step 1：跑全套** —— `orca plugin types orca-repo-wiki && orca plugin validate orca-repo-wiki && orca plugin test orca-repo-wiki && orca plugin check orca-repo-wiki`，期望全部 `code 0` / `"ok": true`。

- [x] **Step 2：跑仓库卫生** —— `bash scripts/skill-lint.sh`（期望 `0 FAIL`）；`git status --short` 确认无 `/tmp` 衍生物、无家目录绝对路径入库（`grep -rn "$HOME" orca-repo-wiki/src docs/superpowers` 期望无输出）。

- [x] **Step 3：更新 README 与两份文档链接**。

- [x] **Step 4：提交** `git commit -m "docs(repo-wiki): 记录 1:1 复刻的契约、能力边界与实测结论"`

- [ ] **Step 5：沉淀 gbrain（本机受阻，改为入库暂存）** —— 三页内容已写好并入库：`docs/gbrain/rules/api-repowiki-export.md`、`docs/gbrain/rules/comp-orca-plugin-limits.md`、`docs/gbrain/experiences/orca-repowiki-contract-drift.md`。`gbrain put` / `gbrain query` 在本机全部失败：PGLite 初始化 WASM runtime 报 `Aborted()`（gbrain 0.37.11.0，已知 macOS 26.3 bug，gbrain#223），不是内容问题。等引擎修好后一条命令即可入库：`gbrain import docs/gbrain`。 —— `rules/api-repowiki-export`（官方 layout + 字段权威表）、`rules/comp-orca-plugin-limits`（渲染上限 / 无 sqlite / 事件只有 5 个 / 探测红线）、`experiences/orca-repowiki-contract-drift`（旧插件产物 Qoder 拒收的根因与修法）。

- [x] **Step 6：清理** —— `rm -rf /tmp/repo-wiki-orca`（已确认 `orca-repo-wiki/test/fixtures/official-repo` 在 `git ls-files` 里，随 `852b9a1` / `f4e2796` 入库；探测件 295 MB 已删除）。
