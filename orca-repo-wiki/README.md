# Repo Wiki (Orca plugin)

Orca 侧边栏插件，按 Qoder Repo Wiki 的用户可观察行为复刻：多仓首页 + 概览 / 页面 / 知识卡片三个视角，读同一份 `.qoder/repowiki/` 文件层。

边界只有一条：**`<repo>/.qoder/repowiki/` 是与 Qoder 的互操作契约**。插件不读 Qoder 的私有 SQLite（`~/.qoder/qoder-knowledge/*.v1.db`），也不重造它的 atlas 生成引擎。

## 四个视角

| 视角 | 内容 |
| --- | --- |
| 首页 | 多仓卡片墙：扫描范围可选（默认只看聚焦仓所在目录，可切 Orca 全部工作区或指定目录）、搜索、按状态筛选、固定常用仓、懒扫描 |
| 概览 | 仓库信息、分域状态、生成进度、摘要正文、卡片构成、作用分布、最新更新 |
| 页面 | 按官方 `repowiki-metadata.json` 建目录树（可按标题或路径过滤，stale 节点标「待更新」）；只展示列表，点击页面直接在 Orca 中间编辑区打开正文 |
| 知识卡片 | `knowledge/<lang>/` 的一棵模块树：模块是分支、卡片是叶子（叶子写类别），搜索框按标题/摘要/类别剪枝并保留命中分支；点击叶子直接在 Orca 中间编辑区打开正文 |

面板跟随 Orca 的聚焦仓：`wiki.state` 里仓库或语言换了就重拉目录与卡片，不会拿上一个仓的相对路径去新仓开文件；`wiki.openFile` 打开前先确认文件确实在该仓内，缺失时报"不在 X 仓中"，而不是让宿主弹 ENOENT。

## 目录契约

```
<repo>/.qoder/repowiki/
├── wiki_plan.yaml                        # title/goal/parent，官方不写 scope
├── <lang>/
│   ├── content/**/*.md                   # 正文按目录层级嵌套：<祖先>/<自身>/<自身>.md
│   └── meta/repowiki-metadata.json       # baseline_commit + wiki_catalogs + wiki_items
├── knowledge/
│   └── <lang>/
│       ├── _index.yaml                   # modules: [{path, children, ...}]
│       └── <模块目录>/_module.yaml        # 关系：depends_on / version_of / ...
└── .orca/generation-guide.md             # 只有 Agent 兜底生成时写，给生产者看的契约提示
```

字段面（含 `parent_id` 允许 `""`/`null`、`dependent_files` 允许 `string | string[]`）见 `src/repowiki-fs.ts` 顶部注释块。`.export-hash` 一条已按实测作废：当前 Qoder 导入侧不做每模块哈希校验。

## 状态机

`missing / ready / stale / partial / failed / unreadable / generating`（界面文案：未生成 / 已是最新 / 有可用更新 / 部分完成 / 生成失败 / 读取失败 / 正在生成）。

wiki 与 cards 各跑一份，`deriveDomainStatus` 的优先级：活动中的运行 > 部分完成 > 未生成 > 读取失败 > 有可用更新 > 已是最新。错误码文案在 `src/status.ts` 的 `COPY_TABLE`，未知码退回通用文案。

"有可用更新"的顶部提示默认只列前 6 个变更文件（避免把面板顶长），点"展开全部 N 个变更文件"看全部。

## 生产者分层

1. **文件层为准**：只要 `.qoder/repowiki/` 是好的，插件就能读、能索引、能展示 —— Qoder IDE 自己写的产物与插件兜底生成的产物同等对待。
2. **`qoder wiki` CLI 优先**：`qoder wiki generate|update --repo <path> --lang <lang> [--force] [--cards]`，stdout 按 NDJSON 解析成运行态（阶段、`done/total`、`percent`、`errorCode`）。当前 CLI 版本（1.2.9 实测）不带 `wiki` 子命令，所以这条通道常态不可用，`detectQoder` 只跑 `--version`，不拿 `wiki` 去试探。
3. **`agent.launch` 兜底**：派发工作区 Agent（Qoder / Claude Code / Codex），提示词受 4096 字符预算约束，并显式声明"以下页面被人工编辑过，不得覆盖、不得删除"。
4. 运行态互斥按 `path#branch#lang#domain`；worker 重启后按 `pid` 判活回收孤儿运行。

## 交换包与团队同步

- **导出交换包**：纯文件层打包，落 `$TMPDIR/repo-wiki-exchange/<repo>-<lang>.zip`（macOS 用 `ditto -ck`），不占官方 `.knowledge/exports`，**不会**代你跑 `qoder wiki sync --export`。
- **导入交换包**：目录或 zip 均可；只覆盖同名文件、不删目标多余文件；拒绝仓库内部的 source（防自我覆盖成嵌套目录）；缺 `wiki` 元数据不放行，缺卡片索引则提示"部分完成"。
- **团队上传 / 下载**：`qoder wiki sync --repo <path> <upload|download> --branch <branch> --language <lang>`，需要 git 分支；上传会改共享空间，必须点确认（或设置里开了"生成后自动上传"）。

## 人工编辑保护

页面哈希基线存在插件快照里；基线之后的正文差异即判定"已手动编辑"，进入重新生成提示词。正文一律在 Orca 中间编辑区里改，改动同样算人工编辑。

## 本地作用计数

概览页的"作用分布"统计页面/卡片被查看与被用作上下文的次数，走 `effects:<repo>` 分片、攒 5 秒合并落盘。**口径是本地统计，非服务端口径** —— Qoder 的服务端效果评估数据拿不到。

## 设置

| key | 默认 | 说明 |
| --- | --- | --- |
| `agent` | `qoder` | 派发生成所用的 Agent（qoder / claude / codex） |
| `language` | `zh` | 展示与生成的语言目录（zh / en） |
| `template` | `architecture` | `wiki_plan.yaml` 中的模板类型 |
| `wikiCliCommand` | `""` | `qoder wiki` CLI 路径；留空表示只用 Agent 兜底 |
| `fallbackToAgent` | `true` | CLI 不可用时改为派发工作区 Agent |
| `autoCheck` | `true` | 按间隔复查 HEAD 是否前移，只提示不自动生成 |
| `checkIntervalMinutes` | `30` | 检查间隔，实际取值夹在 5–1440 分钟 |
| `uploadAfterGenerate` | `true` | 生成成功后自动上传团队空间（需要 CLI） |

命令面板提供 11 条 `repo-wiki.*` 命令；快捷键 `Ctrl+Alt+W` 刷新状态、`Ctrl+Alt+Shift+W` 生成；状态栏 `Wiki` 徽标显示当前分域状态。

## 红线

- 任何消耗 Credits 或代用户跑 CLI 的动作（全量生成、`sync --export/--import`、团队上传）都必须先由用户点确认，插件内部动作不得自行触发。
- 不读、不写 Qoder 私有 SQLite；`storage:own` 里只放插件自己的索引与快照。
- 索引只是缓存，删掉可以重扫；`.qoder/repowiki/` 才是事实来源。
- 页面与知识卡片正文都不在面板里渲染，一律交中间编辑区（Orca 面板窄、没有剪贴板 API）；概览页的摘要正文有渲染预算，超长截断并提示"打开原文"。

## 开发

```bash
cd orca-repo-wiki
orca plugin types .            # 生成 .orca/types（不提交）
orca plugin test               # 单元/集成测试（含 test/fixtures 下的官方样本）
orca plugin check              # 六个场景的渲染门禁
orca plugin validate .         # manifest 校验
orca plugin dev watch .
```
