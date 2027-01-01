# Orca Repo Wiki 1:1 复刻设计（混合分层）

日期：2027-01-01
状态：已实施（`docs/superpowers/plans/2027-01-01-repo-wiki-orca-parity.md` 24 个 Task 全部落地，`orca-repo-wiki` 165 测试全绿）
取代：`2026-12-31-repo-wiki-orca-plugin-design.md` 的非目标部分（"不提供页面在线编辑""不实现自动定时生成""不做多仓"在本设计中不再是非目标）

## 意图

在 Orca 侧边栏插件里复刻 Qoder Repo Wiki 的用户可观察行为：多仓首页、三视角（概览 / Repo Wiki 页面 / 知识卡片）、生成与增量更新、暂停态展示、导入导出、团队上传下载、过期与人工修改提示。

不做的事：不重造 Qoder 的 atlas 生成引擎，不读 Qoder 的私有 SQLite 库。以 `<repo>/.qoder/repowiki/` 这个**文件目录**作为唯一契约边界：生产者写它，Orca 插件解析它、为它建索引、把它渲染成 Qoder 那套界面。

为什么这样切：Qoder 的真实存储在 `~/.qoder/qoder-knowledge/knowledge-<repo>-<hash16>/{wiki,cards,digest,vectors}/*.v1.db`（writer `@ali/qoder-knowledge-db` 0.6.0），schema 未文档化、随版本漂移、旧版还有 `EncryptWikiItem` 加密路径；而 `.qoder/repowiki/` 是 Qoder 自己用来做团队交换的导出格式，被真实仓库使用（smartpark、smartpark-web），格式不一致会导致数据不兼容。绑文件层，既拿到 1:1 的信息量，又不把插件命脉交给别人的库表。

## 目标

- 首页：多仓卡片墙（名称 / 分支 / 页数 / 知识卡数 / 状态标签 / 最近更新）+ 搜索 + 视图切换（卡片|列表）+ 状态筛选（全部/已生成/未生成/读取失败带重试）+ 固定。
- 三视角 tab：概览（仓库摘要、双进度条、知识卡片构成、最新更新）、Repo Wiki 页面（目录树 + Markdown/源码 + 引用文件 + 打开编辑器）、知识卡片（模块树 + 卡片列表 + 详情含父级/包含知识与关系）。
- 生成：全量 / 增量 / 重新生成，按 `branch × language` 分区；进度以 NDJSON 事件流映射成双进度条与阶段文案；取消；失败态按错误码全集呈现。
- 过期：仓库级以产物里的基线 commit 判定（wiki 取 `wiki_repo.last_commit_id`，卡片取 `knowledge/<lang>/_index.yaml` 的 `commit`），**页面级**再按各 catalog 的 `dependent_files` / `related_commits` 细化（有 `related_commits` 时优先），不再是整个仓库一个布尔；页面详情显示"本页依赖的 N 个文件已变更"。
- 导入导出：`.qoder/repowiki` 双向，官方 layout；有 Qoder CLI 时同步让它进 Qoder 本地库。
- 团队同步：经 `qoder wiki sync --upload/--download`。
- 人工编辑保护：识别、标注、派发时要求跳过；并可编辑导出目录里的 `.md`（编辑后需显式"导入回 Qoder"）。
- 状态栏 + 命令面板 + 快捷键。

## 非目标

- 不实现 atlas/wiki_article 生成流水线本体，不在插件里调模型、不联网。
- 不复用 IDE 的进程内 MCP（`plugin.json` 声明 `mcp.registerInProcess`，Orca 经 socket 不可达）与 daemon RPC（`knowledge.*` 61 个方法）。
- 不做"知识卡片对我的帮助"的服务端口径数据（依赖服务端 session 评估 + 企业双开关）；本地只有等价统计，界面上如实标注口径。
- 不做企业策略落地页、Credits 额度校验、降价横幅。
- 不写 `~/.qoder/qoder-knowledge/**`、不写 Qoder 任何本地库（红线，见约束）。

## 反目标（做对了才算失败的情形）

- 产出的 `wiki_plan.yaml` / `repowiki-metadata.json` Qoder `--import` 校验不通过 → 互通性归零。**这是现状**：smartpark 里那份 metadata.json 顶层是 `version/language/pages[]`，与官方 `wiki_repo/wiki_catalogs/wiki_items` 无一同名。
- 界面上出现"暂停成功"这类其实做不到的承诺。
- 用户没点生成，插件自己触发了 `qoder wiki`（烧 Credits，不可逆）。

## 约束

来自 Orca 插件面（实测，Orca 1.4.328 / pluginApi 1 / Host API 1.11）：

- `manifestVersion: 2`、`execution: "trusted-worker"`、无 `package.json`、无构建；`contributes` 合法键 18 个，**没有** `views/menus/webviews/agents`；settings 只有 string/number/integer/boolean（无 array）。
- 事件只有 5 个（`workspace.created/removed/changed`、`agent.status.changed`、`editor.typography.changed`）；hooks 8 个（含 `agent.tool.after`、`editor.save.before`）。文件变更只能靠 hook 或轮询。
- worker 无任何宿主文件 API，全靠 `node:fs` + `node:child_process`；`capabilities` 只 gate `host.call`，不限路径 → 技术上能读 `~/.qoder/**`，本设计**明令禁止**。
- `node:sqlite` 不可假设存在（Bun AOT 运行时 `No such built-in module`）→ 索引用 JSON 分片落 `storage`，如需 SQL 再 spawn `/usr/bin/sqlite3`（本机 3.43.2）。
- 渲染上限：单篇 `Markdown` ≤ 65536 字符、`Tree` ≤ 2000 项 / 深 16、`maxNodes` 5000、`maxTableRows` 5000、`maxTextLength` 16384；`Markdown` 的 `renderMermaid:false`。
- 面板↔worker：请求默认 30s / 上限 120s，应答 ≤ 1 MiB，`panels.post` ≤ 256 KiB 且 200 次/10s。
- 无文件选择器；导出只有 `files.saveAs`（≤ 64 MiB，需真实点击）；无 diff API；面板只有右栏。
- worker 空闲会被停；有 `main` + `statusBarItems` 时常驻 → 现 manifest 已满足。

来自 Qoder 侧（实测）：

- 生成入口只能是 `qoder wiki`（`requiresAuth: true`，走 `QODER_AUTH_STDIN` + `~/.qoder/.auth`），第三方无法独立鉴权；`qoder wiki sync` **永不触发生成**。
- `-o json` 是 NDJSON：`{timestamp,level(info|step|success|warning|error),category(config|wiki|wiki-service|auth),message,data{repos,source,mode,branch,languages,step,attempt,index,total,projectName,projectPath,language,errorCode,status}}`。进度百分比字段是否存在未实测（见开放问题）。
- 生成消耗 Credits 且耗时；暂停/继续/取消是 IDE 内部 catalog action（`REPO_WIKI_CATALOG_ACTIONS`），CLI 无对应 flag。

## 方案

### 候选与取舍

- **复用 Qoder 引擎（读它的本地 SQLite）**：最接近 1:1，能拿到 `last_run.progress`、`run_control`、`section.meta`。取舍：schema 未文档化、版本一升级就碎、wiki 域本机 0 行（从没生成过）证明它并不总是有数据。拒。
- **完全自建引擎**：独立可分发给没有 Qoder 的团队。取舍：atlas 流水线、embedding、团队服务端全要自己造，质量与成本无法自证，且和"1:1 与 Qoder 互通"这个诉求相反。拒。
- **混合分层（采用）**：文件层为契约、CLI 为生产者、索引与 UI 自建。拿到 1:1 的信息量与互通性；代价是"暂停""效果评估""模型下拉"这类只在 Qoder 私有通道里存在的能力只能降级或代之以等价物，且没有 CLI 时生成质量取决于兜底 Agent。

### 分层

```
① 契约层  <repo>/.qoder/repowiki/            ← 唯一互通面，插件可读写
② 生产者  qoder wiki / qoder wiki sync（spawn，NDJSON）
          └ 缺失或失败 → agent.launch 兜底，写同一套契约
③ 索引层  插件 storage 的 JSON 分片（仓库摘要 / 页面树 / 卡片图 / 运行态 / 快照）
④ 呈现层  单 panel Tabs：首页 · 概览 · 页面 · 知识卡片 + 状态栏 + 命令
```

### ① 契约层：必须照抄的 layout

```
<repo>/.qoder/repowiki/
├── wiki_plan.yaml
├── <lang>/meta/repowiki-metadata.json
├── <lang>/content/<名称>/<名称>/<名称>.md          # 按目录层级嵌套，不是平铺
└── knowledge/<lang>/
    ├── _index.yaml
    └── <dir ≤80字，未知=_unnamed>/
        ├── _module.yaml
        └── <类别名>.md
```

- `lang` = `locale.split('-')[0]`，如 `zh`。
- **正文文件路径规则**（逆向自 Qoder 写入端，M0 必须实测比对再定）：路径 = `content/` + 祖先 catalog 的 `name` 逐层拼接 + `<自身 name>.md`；`name` 落盘前做字符清洗 `[/\:*?"<>|]` → `_`，中文保留。**有子节点的目录节点自己也有一篇正文**（`…/<name>/<name>.md`）。
- 因此页面 → 文件的映射**不能靠文件名猜标题**：以 `wiki_catalogs` 的 `id/parent_id/order` 为树，按同一条拼接规则算出文件路径去取正文。现有 `titleFromPath()`（把文件名转 Title Case）只能作为缺 metadata 时的兜底。
- ~~卡片目录里的 `.export-hash` 由 Qoder 在导出时写入，`--import` 可能校验它~~ —— **Task 20 实测已否**：解包的 `qoder-context`（`bg.mjs` / `daemon.mjs` / `main.cjs`）里 `export-hash` / `exportHash` / `export_hash` 零命中，官方样本与 `test/fixtures/official-repo/` 也没有这个文件；默认配置只有 `import:{layout:"repowiki",refuseWhenPending:false}`。插件手写的交换包可以被直接导入，不需要"只让 Qoder 自己 `sync --export`"的退路。

`wiki_plan.yaml`（v1，硬约束：`documents[*].goal` 为空会被 Qoder 丢弃；未知 `parent` 会被降级；长标题截断；单父节点 ≤ 80 子；整体 ≤ 2MB、50 notes/域、500 docs、10k/100/5000 字符）：

```yaml
version: 1
repowiki:
  template: architecture            # architecture | product_requirement
  notes:
    - text: "..."                   # 可选 author
  documents:
    - title: "..."
      goal: "..."                   # 必填，不能为空
      parent: "..."                 # 上一级 title
      hints: "..."
      template: "..."               # 覆盖 repowiki.template
knowledgecard:
  notes:
    - text: "..."
```

- **不写 `scope.include/exclude`**：官方 skill 声明不支持，现有插件写了 → 删。范围意图改用 `repowiki.notes` 表达。
- 现有插件提示词里的 `documents[{id,title,path,summary}]` 是错的，必须换成上面的 `title/goal/parent/hints`。

`<lang>/meta/repowiki-metadata.json`（官方形状，页面树的唯一权威来源）：

```json
{
  "wiki_repo": { "last_commit_id": "<基线 commit>", "repo_id": "..." },
  "wiki_catalogs": [
    { "id": "...", "name": "...", "description": "...", "prompt": "...",
      "parent_id": "", "order": 0, "layer_level": 1, "progress_status": "...",
      "dependent_files": "a.ts,b.ts", "kk_dependent_files": [], "kk_meta": {},
      "related_commits": [], "gmt_create": 0, "gmt_modified": 0 }
  ],
  "wiki_items": [ { "catalog_id": "..." } ]
}
```

- **权威来源是 Qoder 的写入端代码，不是任何一份现存文件**。已确认的分歧点（M0 实测前一律按"读取端宽容、写入端跟权威"处理）：

| 字段 | 读取端（zod schema） | 写入端实际值 | 插件策略 |
| --- | --- | --- | --- |
| `parent_id` | `string.default("")`，根节点是 `""` | 同 | 两者都认（`""`/`null`/缺字段 = 根） |
| `dependent_files` | 数组 | `array.join(",")` → **逗号串** | 读：`string \| string[]`；写：以实测为准 |
| `related_commits` | 未见 | 字符串面出现 | 页面级 stale 的依据，读到就用 |
| `layer_level/progress_status/gmt_*` | 可选 | 会写 | 透传，不猜语义 |

- 页面 = catalog（`parent_id` + `order` 组树）；正文按上面的路径规则取；`dependent_files` 是"引用文件"面板与页面级 stale 的依据。
- **兼容读取**：现网存在旧形状（顶层 `version/language/pages[{id,title,path,summary,sourceFiles[]}]`）。解析器先认官方形状，退化到旧形状（`pages[].sourceFiles` → `dependent_files`），并在 UI 上标注"非标准导出"。旧形状不能当官方夹具。

`knowledge/<lang>/_index.yaml`：`schema_version: 1, locale, commit, branch, exported_at, modules{<module_path>: {dir_name, title, scope, source_files, children, depends_on, related_to, version_of, similar_to}}, kk_relations[]`。

`<dir>/_module.yaml`：`module_path, title, scope[], depends_on/related_to/version_of/similar_to: [{path, reason?}], kk_module_id, kk_ordinal, kk_meta, kk_cards{<type>: {id, title, entity_key, meta}}, kk_repo_cards[]`。

类别文件名（也是卡片 `card_type` 的显示名）：

| zh | en |
| --- | --- |
| 概述 | overview |
| 架构设计 | architecture_design |
| 技术栈 | tech_stack |
| 编码规范 | coding_conventions |
| 特殊配置与命令 | unique_setup_and_commands |

自定义类别靠锚点 `## 标题 <!-- category:<slug> -->`，slug 必须匹配 `^[a-z0-9_]{1,64}$`。

"有产物"的判定：wiki 域 = 存在 `<lang>/meta/repowiki-metadata.json`；cards 域 = 存在 `_index.yaml` 且 6 层内能找到 `_module.yaml`。两域独立 → 才有 Qoder 的"Wiki 未生成 / 知识卡未生成 / 部分完成"三态。

### ② 生产者层

派发优先级，每个动作都先问"有没有 CLI"：

| 动作 | 首选 | 兜底 |
| --- | --- | --- |
| 全量生成 | `qoder wiki --repo <abs> --language <l> --branch <b> --regenerate -o json` | `agent.launch` + 契约提示词 |
| 增量更新 | `qoder wiki ... --update -o json` | `agent.launch`，只喂 `git diff` 文件清单 |
| 导出 | `qoder wiki sync --repo <abs> --export` | 生成时本就落盘（`autoExport` 语义） |
| 导入回 Qoder | `qoder wiki sync --repo <abs> --import` | 提示"仅文件已变更，Qoder 库未更新" |
| 团队上传/下载 | `qoder wiki sync --repo <abs> --upload / --download` | 明示需 Qoder 登录 + git remote；否则禁用并给原因 |
| 取消 | `child.kill('SIGTERM')` → `terminal.close`（兜底路径） | — |
| 暂停 | CLI 未暴露：`pause_requested`/`paused` 只存在于 IDE 内部 run 协议与 `run_lease` 属主 | UI 上只出现"取消（保留已生成内容）"，不伪装暂停 |

要点：

- 生成必须由**显式用户点击**发起，二次确认弹层写明"会消耗 Qoder Credits，可能需要数十分钟"。CLI 路径下 `--disable-team-sync-upload` 由设置项控制，默认不关（保持与 Qoder 行为一致）。
- worker 持有子进程句柄，逐行解析 NDJSON → 索引层运行态 → `panels.post`。`level:'step'` 的 `index/total` 折算百分比；拿不到 total 时只显示阶段文案，不假装有进度。
- 环境探测**只允许** `which qoder` / `qoder --version` / `qoder wiki --help`。红线：实测 `qoder wiki -f /nonexistent` 会真的进入生成流程（"Starting Wiki generation… Waiting to start"），任何"试一下参数对不对"的调用都禁止；探测结果在 worker 启动与聚焦时各算一次，进设置区展示。无 CLI 时首页与三视角照常，生成走 Agent 兜底。
- 增量能力的前置条件不在插件手里：`qoder wiki --update` 在本地没有一次完整生成结果时会失败，而"有没有完整结果"记在 Qoder 私有库里（本设计不去读）。做法：照常发起，把 CLI 返回的 `incrementalBaselineUnavailable` / `regenerateRequired` 映射成"改跑全量"的可执行建议，不在 UI 里预判并禁用按钮。
- 页面级"只重新生成这一页"（Qoder 的 `SingleItemRegeneration`）：CLI 无对应 flag → 归入可等价替代，用 `agent.launch` 只喂该页的 `dependent_files` + 现有正文实现，按钮放在页面详情而非顶部操作区。
- 兜底 Agent 的提示词内嵌上面整套契约（含官方 `wiki_plan.yaml` / metadata 形状 + 卡片 layout），并附一段最小可用样例——这是修复反目标①的主战场。

### ③ 索引层

存 `storage`（物理上是 `~/Library/Application Support/Orca/plugins-data/repo-wiki/storage.json`），键：

- `repos` → `Record<path, RepoSummary>`：`{name, path, branch, gitAvailable, languages[], pageCount, cardCount, moduleCount, wikiStatus, cardsStatus, baselineCommit, contentStatus, updatedAt, scanAt, scanError}`；缓存有效性靠 `metadata.json` / `_index.yaml` 的 `mtime+size`，命中即不重读。
- `pinned` → `string[]`，元素 `path#branch`（对齐 Qoder 的 `qoder.knowledge.wiki.pinnedRepoWikiIds`）。
- `tree:<path>#<branch>#<lang>` → 页面节点数组（扁平存 `{id,parentId,ordinal,title,slug,dependentFiles,bytes,edited}`，呈现时组树，≤2000 项断言）。
- `cards:<path>#<branch>#<lang>` → 模块数组 + 卡片数组 + 关系数组（`depends_on/related_to/version_of/similar_to`）。
- `snapshot:<path>#<branch>#<lang>` → 每页内容哈希，用于"人工编辑"识别。
- `runs:<path>#<branch>#<lang>` → 运行态 `{state, operation, domain, stage, index, total, errorCode, retriable, startedAt, pid}`；`pid` 已不存在 → 标记 `interrupted`（对齐 Qoder 的 `worker_interrupted`）。
- `effects` → 本地引用计数（P3，见下）。

互斥：同一 `path#branch#lang` 只允许一个活动运行（内存锁 + `runs` 落盘），冲突时按钮禁用并提示"操作进行中"（对齐 `operationConflict` / `run_lease`）。

状态机（每分区、wiki 与 cards 各一份）：

```
missing(idle) ──run.start──▶ queued ─▶ running(stage: initializing|catalogue|content |
                                          initializing|ancestors|content|relations|repository_cards|finalizing)
  ├─ admission 失败 ─▶ failed{errorCode, retriable}   13 个 admission 原因 + creditsInsufficient /
  │                           modelUnavailable / operationConflict / signedOut / daemonUnavailable …
  ├─ 取消 ─▶ cancelled（已写出的文件保留）
  ├─ 部分条目失败 ─▶ partiallyGenerated（正文可读，failed 计数可见）
  ├─ worker 掉线 ─▶ interrupted（重启后按 pid 判定）
  └─ 完成 ─▶ ready；基线 = 产物里的 last_commit_id
HEAD ≠ 基线 且 diff 非空 ─▶ stale（"有可用更新"）
   ├─ 提交/文件数超限（incrementalCommitLimit | incrementalFileLimit）─▶ 只给"重新生成"
   ├─ 本地没有可续的完整基线（incrementalBaselineUnavailable）─▶ 只给"重新生成"
   └─ 页面级：dependent_files ∩ diff ≠ ∅ 或 related_commits 落后 ─▶ 该节点标"已过期"
编辑导出目录中的 .md ─▶ edited 标记；不自动改基线
```

UI 状态标签集合照抄 Qoder：未生成 / Wiki 未生成 / 知识卡未生成 / 正在生成 / 部分完成 / 生成失败 / 有可用更新 / 已是最新 / 读取失败（带重试）。

### ④ 呈现层

单 panel `Tabs`（`contributes.panels` 只留一个，避免右栏拥挤）：

- **首页**：`SearchInput` + `Segmented`(卡片/列表) + 状态筛选 `Select`；卡片用 `Card`/`KeyValue`/`Badge`，固定项置顶（★）。仓库来源 = `workspace.list` ∪ `project.list` 按 path 去重；首屏只详扫当前工作区，其余进后台队列逐个扫并 `post` 增量更新（受 200 次/10s 限速，改为合并推送）。
- **概览**：仓库摘要正文（`Markdown`，≤4000 字截断）、双进度条（`Progress`×2 + 阶段文案 + `{planned/completed/processing/failed}`）、知识卡片构成（按类别计数条形，`Table` 或 `Box` 自绘）、最新更新（页签 全部/Wiki/知识卡片，条目 新增/更新于/已删除 + 基线 commit）。来源 = 索引层 + 文件 mtime 差异；Qoder 的 `digest/version_changelog` 我们拿不到 → 用"两次快照的 diff"自己算，并在标题旁标注口径。
- **页面**：左 `Tree`（catalog 组树）+ 右 `Markdown`/源码切换；`content` 超 64 KiB 时截断并给"在编辑器打开"（`editor.open` 走 Orca 原生预览，**支持 mermaid**）；mermaid 在本面板降级为代码块 + 同一按钮，工具条文案如实写"图表需在编辑器预览"；"引用文件"列表点击 → `editor.open` 到源码 `path`。
- **知识卡片**：模块 `Tree` + 卡片 `List`（标题 + 摘要 + 类别 `Badge`）+ 详情（父级知识 / 包含知识 / 关系，关系按 `depends_on/related_to/version_of/similar_to` 分 outgoing/incoming）。Qoder 支持多卡片同时开 tab —— Orca 面板内用自绘 tab 条（`Tabs` 嵌套）实现，另提供"在编辑器打开"。
- **详情页操作区（按钮矩阵）**：`生成 / 更新 / 重新生成 / 取消 / 重试 / 导出 / 导入到 Qoder / 从团队拉取 / 上传到团队 / 打开目录`。可见性由状态机 + 环境探测共同决定；不可用时禁用并给 tooltip 原因（对齐 `repoWikiActionUnavailable`）。
- **设置**（只 string/boolean/number）：`agent`、`language`(zh/en)、`template`、`autoCheck`(bool, 默认 true)、`checkIntervalMinutes`(number, 默认 30, 5–1440)、`uploadAfterGenerate`(bool, 默认 true)、`qoderCommand`(string, 默认 `qoder`)、`fallbackToAgent`(bool, 默认 true)。
- **自动更新**语义：只做"检测到 HEAD 变化 → 状态置 `stale` + 状态栏提示 + 通知"，**不自动跑生成**（Credits）。定时器用常驻 worker 的 `setInterval`；需要跨会话可靠时用 `automation.create`（cron，需 `automation:write`，≥1.4.259）。
- **智能体引用**：Orca 无 mention provider，等价物 = 页面/卡片详情里的「作为上下文派发」（把 `title + path + dependent_files` 拼进 prompt 并 `agent.launch`）与「复制引用」。
- **效果评估**：P3，只做本地计数（本插件派发中被引用过多少次），空态文案写明"非服务端口径"。

### 与现有代码的差距

| 文件 | 现在 | 改成 |
| --- | --- | --- |
| `src/wiki-core.ts` | `parsePlanTemplate` 只取 template；提示词 schema 错误；无 metadata/catalog/card 解析 | 官方 layout 全量解析器 + 序列化器（含旧形状兼容）+ 契约常量（类别名/slug 正则/limits）+ 分域 stale 判定 |
| `src/worker.ts` | `syncWikiFromMainWorktree` 把主仓导出当自己的；`deriveStatus` 仓库级布尔；`agent.launch` + 轮询 `terminal.sendText('\r')` 提交 | 多仓扫描与缓存、`spawn` CLI + NDJSON 流、运行态与互斥锁、导入导出/团队同步、事件收尾 |
| `src/protocol.ts` | `WikiStatus` 4 值、`pages` 平铺 | `RepoSummary`/`WikiNode`/`CardModule`/`CardItem`/`RunState`/`ActionKind`，状态扩到 Qoder 标签集 |
| `src/panel.tsx` | 平铺 `List` + `Badge` + `EmptyState` | `Tabs` 四视角 + `Tree` + 双 `Progress` + 操作按钮矩阵 + 首页卡片墙 |
| `orca-plugin.json` | 2 commands / 3 settings | 补 commands（导入/导出/团队拉取/上传/打开目录）、settings、`automation:write`、`notifications:show` 保持 |
| `test/fixtures/` | 一份非标准 metadata 样例 | 新增官方 layout 夹具（`official-repo/`），旧夹具改名 `legacy-repo/` 只验兼容读取 |

## 实施里程碑

- **M0 契约层**：官方 layout 解析 + 序列化 + 常量（含嵌套正文路径规则、字符清洗、metadata 字段宽容读取），官方/legacy 两套夹具与单测；把 metadata 字段面与 Qoder 写入端代码逐字比对并定稿；顺带修掉 `buildGenerationPrompt` 的 schema 错误（这一步单独就有价值：能让现有插件产物被 Qoder 接受）。
- **M1 索引层**：storage 分片、多仓扫描与 mtime 缓存、分域状态机、互斥锁。
- **M2 生产者**：CLI 探测 + `spawn` + NDJSON → 运行态；取消；Agent 兜底路径；admission/错误码映射。
- **M3 呈现（详情页）**：三视角 tab + 页面树 + 卡片模块树/关系 + 双进度条 + 按钮矩阵；`panel.check.ts` 场景。
- **M4 呈现（首页）**：多仓卡片墙、搜索/筛选/固定、后台扫描队列、状态栏。
- **M5 交换**：导入/导出（含无 CLI 的 node:fs 拷贝 + zip + `files.saveAs`）、团队上传下载、人工编辑保护与"导入到 Qoder"。
- **M6 收尾**：`orca plugin types/validate/test/check` 全绿；README 与设计文档登记；把契约与踩坑沉淀进 gbrain（`rules/api-repowiki-export`、`experiences/orca-plugin-render-limits`）。

## 风险

| 风险 | 影响 | 处置 |
| --- | --- | --- |
| **没有一份官方导出样本**：现网 smartpark 与 smartpark-web 两份都是 agent 写的 legacy 形状，且**都没有 `knowledge/` 目录** | M0 的"官方夹具"与整个卡片视角全靠逆向，互通性无法在 M5 前证明 | 见开放问题 1：要么批准一次受控真实生成，要么把 M0 的验收口径降为"按写入端代码逐字比对 + 读端宽容"，并把互通验证整体推到 M5 |
| 内容路径规则与 metadata 字段面（`dependent_files` 是串还是组、`parent_id` 是 `""` 还是 `null`）靠逆向代码判定 | 页面树与正文 join 全错 → 反目标① | 读端类型宽容 + 写端跟权威代码；M0 用真实生成样本或 `sync --export` 产物做一次逐字段比对后再定稿 |
| ~~`--import` 校验每模块目录的 `.export-hash`~~（Task 20 实测：bundle 无该字段，`refuseWhenPending:false`） | 已排除 | 导入直接走 node:fs 拼接，见 `src/exchange.ts` |
| `wiki sync --export` 是否包含 `knowledge/<lang>/` 未实测 | 卡片视角可能永远空 | M5 第一件事就是实测；不通则卡片只读 IDE 已导出的产物并在 UI 标注 |
| NDJSON 无进度百分比字段 | 进度条只能显示阶段 | 退化为阶段文案 + 已完成页面计数（读 `content/` 文件数增量） |
| 生成一次真实 Wiki 才有样本 | `section.meta`、changelog 细节无法预知 | 设计一个受控实测：用户同意、单仓、单语言、跑完即停（消耗 Credits，不可自动执行） |
| Qoder 升级改 layout | 解析失效 | 解析器全程"未知字段忽略 + 缺字段降级"，并加 `schemaVersion` 断言与"读取失败"态 |
| Credits 误触发 | 真实金钱损失 | 只允许显式点击 + 二次确认；worker 永不自动发起生成；探测只走 `--help`/`--version`（已实测 `qoder wiki -f /nonexistent` 也会进入生成流程） |
| 多仓扫描慢（每仓 git + 读 JSON） | 首屏卡 | 懒扫 + mtime 缓存 + 后台队列 + 应答体积分片 |
| 64 KiB 渲染上限 / mermaid 不画 | 长文档与图表看不全 | 截断 + `editor.open`；P2 再评估 HTML customEditor 内联 mermaid（参考 `pr1p.mermaid-editor`） |
| worker 重启丢子进程句柄 | 运行态悬挂 | `pid` 存活校验 + 启动时孤儿清理 → `interrupted` |
| 卡片/团队同步依赖 Qoder 登录 | 功能时好时坏 | 探测结果显式呈现在设置区，失败给可执行建议（`qoder login`） |

## 留给实施者的自由度

- NDJSON → 进度百分比的具体折算函数、阶段文案表（可参考 `/tmp/repo-wiki-orca/zh-view.txt` 的 504 条中文文案）。
- 首页扫描队列的并发度与合并推送节奏；storage 分片的实际粒度（可按仓拆键避免单文件膨胀）。
- 卡片关系图用 `Table` 列表还是自绘；多 tab 的自绘样式。
- 兼容 legacy metadata 的字段映射细节（只要不改变官方优先原则）。

## 唯一需要你定的

**是否批准跑一次受控真实生成，拿官方样本。** 现网两份导出（smartpark、smartpark-web）都是 agent 写的 legacy 形状、且都没有 `knowledge/` 目录，所以"官方 layout"目前只有逆向代码这一个来源。不跑真实生成，M0 的夹具、整个卡片视角、进度条口径都只能"按写入端代码逐字比对 + 读端宽容"来交付，互通性的最终验证要推迟到 M5。

受控做法（若批准）：单仓、单语言、`--repo` 指一个明确路径，跑前报出完整命令与预估，跑完立刻 `qoder wiki sync --export`，把产物路径交给你，之后作为只读夹具入库。消耗 Credits 且不可撤回，所以我不会自己发起。

## 我已自决的取舍（读文档时可顺手否掉）

- 正文路径按层级嵌套而非平铺，页面→文件靠 `wiki_catalogs` 计算而非猜文件名。
- metadata 写入端跟 Qoder 代码，读取端对所有未知字段/类型宽容。
- 不做暂停（CLI 未暴露），只给"取消并保留已产出"。
- ~~`--import` 是否校验 `.export-hash`~~：Task 20 已用解包 bundle 的字符串面否掉（零命中 + `refuseWhenPending:false`）；`sync --export` 是否含卡片目录仍未实测——插件不再依赖它（导出只打文件层的包），要实测需用户点头跑一次。
- 页面级"只重生这一页"用 Agent 兜底实现，不走 CLI。
- 效果评估降级为本地引用计数并标注口径；自动更新只提示不自动跑。
- 索引存插件自己的 `storage`，绝不在仓库里落 `.orca-*` 文件。

## 需要实测但不阻塞定稿（实施后回写）

1. **`qoder wiki sync --export` 未能实测**：对 `qodercli-1.2.9` 做字符串面提取，`wiki` 子命令的 usage/flag 字面量一个都没有（`repowiki` 只出现在 AI 代码统计字段里）—— 当前 CLI 版本根本不提供 `qoder wiki generate|sync`。因此 CLI 通道保留但按"宽容解析"实现，生产者的真实路径是"IDE 写文件层 + Agent 兜底"，`detectQoder` 只跑 `--version`。官方 layout 与字段面改由**已解包的 `qoder-context` bundle** 与真实仓库现存产物反推，固化成 `test/fixtures/official-repo`。
2. **进度百分比**：NDJSON 的 `level:"step"` 事件带 `data.index/total` 时用 `Math.round(index/total*100)`，`total` 缺失时 `percent === null` 而 `done` 继续递增，界面退化为"阶段文案 + 已完成计数"。字段面按约定实现，等真机 CLI 到位再校准。
3. **`documents[*].goal` 缺失**：本插件侧按 `error` 处理（`validateWikiPlan`），因为缺 goal 的条目在 Qoder 侧无法推断写作意图；`parent` 指向不存在的 title 才是 `warn`（降级为根节点）。`scope` 官方不支持，序列化不写。
4. 额外结论（原设计未列）：导入侧**不做**每模块哈希校验（bundle 里 `export-hash` 0 命中），所以插件手写的交换包不会被静默拒绝，`.export-hash` 相关设计作废；Orca 面板没有目录选择器与剪贴板 API，导入靠路径输入框、复制引用靠可见文本框。
