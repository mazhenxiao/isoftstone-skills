---
name: Repo Wiki 官方导出 layout 与字段权威表
description: Qoder Repo Wiki 文件层（.qoder/repowiki）的目录布局、metadata 字段面与交换包形状，第三方生产者/消费者对接时的唯一契约
tags: [repowiki, qoder, 契约, 字段表]
---
# Repo Wiki 官方导出 layout 与字段权威表

## 结论：目录布局

```
<repo>/.qoder/repowiki/
├── wiki_plan.yaml                        # documents[*]: {title, goal, parent}；官方不写 scope
├── <lang>/
│   ├── content/**/*.md                   # 正文按目录层级嵌套：<祖先>/<自身>/<自身>.md
│   └── meta/repowiki-metadata.json       # baseline_commit + wiki_catalogs + wiki_items
├── knowledge/
│   └── <lang>/
│       ├── _index.yaml                   # modules: [{path, children, ...}]
│       └── <模块目录>/_module.yaml        # relations: depends_on / version_of / ...
└── .knowledge/exports                    # 官方导出根目录（Qoder 自己用，第三方不要占）
```

- `content` 的文件名取自 catalog 的 **`name`（sectionName）**，展示标题是 `description`；`name` 会被 `replace(/[/\\:*?"<>|]/g, "_").trim()` 清洗，**空格保留**。
- 正文嵌套是真的按层级（不是平铺）：`content/架构设计/公共模块/Redis 封装.md`。
- 卡片有 `_index.yaml` 且至少一个 `_module.yaml` 才算"卡片已产出"。

## 字段权威表（`repowiki-metadata.json`）

来源：Qoder 写入器 `qoder-context 1.0.157 runtime/knowledge-background-worker.mjs` 的 `GTe.render / GTe.parse`。

| 对象 | 字段 | 实际类型 | 注意 |
| --- | --- | --- | --- |
| `wiki_repo` | `id,name,progress_status,wiki_present_status,recovery_checkpoint,last_commit_id,last_commit_update,gmt_create,gmt_modified,extend_info` | `extend_info` 是 **JSON 字符串** `{language, active, branch}` | 整个 `extend_info` 可缺失 → 按未知处理 |
| `wiki_catalogs[]` | `id!`, `repo_id`, `name`(=文件名), `description`(=展示标题), `prompt`, `progress_status`, `dependent_files`, `gmt_*` | `dependent_files` 是 **逗号串** `"a,b"` | `parent_id` 用 `""` 表示顶层；`layer_level`/`order` 可选，`order` 仅在 `ordinal!==0` 时写 |
| `wiki_items[]` | `id`, `catalog_id!`, `title`, `description`, `extend`, `progress_status`, `repo_id`, `reference_count`, `gmt_*` | — | **只收录有正文的段落** |
| `knowledge_relations[]` | `id`, `source_id`, `target_id`, `source_type:"WIKI_ITEM"`, `target_type:"WIKI_ITEM"`, `relationship_type:"PARENT_CHILD"`, `gmt_*` | — | 目录父子关系在这里，不在 catalog 里 |
| `.export-hash` | — | — | **当前版本导入侧不校验**（bundle 内 `export-hash/exportHash/export_hash` 0 命中），第三方手写交换包不会被静默拒绝 |

## 读取端规则

未知字段忽略、已知字段类型宽容：`parent_id` 接受 `""|null|缺失`；`dependent_files` 接受 `string | string[]`（串按 `,` 切并 trim）；数值字段接受字符串数字；段落次序按文档出现顺序，`order` 只作展示。非官方形状（顶层 `version/language/pages[{id,title,path,summary,sourceFiles[]}]`）要能读出来，但要标 `nonStandard = true`。

## 交换包（团队/跨机互传）

形状 = `<pkg>/<lang>/{meta,content}` + `<pkg>/knowledge/<lang>`；缺 `wiki` 元数据不可用，缺 `knowledge/<lang>/_index.yaml` 可用但"部分完成"。导入语义：**只覆盖同名文件、不删目标多余文件、拒绝仓库内部的 source**（否则会自我覆盖成嵌套目录）。

## 红线

- `qoder wiki sync` **永不触发生成**；生成入口只有 `qoder wiki`（`requiresAuth: true`，走 `QODER_AUTH_STDIN` + `~/.qoder/.auth`），第三方无法独立鉴权。
- 一切对接都走文件层，**不要读** `~/.qoder/qoder-knowledge/knowledge-<repo>-<hash16>/*.v1.db`（schema 未文档化、随版本漂移、旧版有 `EncryptWikiItem` 加密路径）。
