---
name: Repo Wiki 插件产物被 Qoder 拒收（契约漂移）
description: 自研插件"看起来能读能写"的 repowiki 产物为什么进不了 Qoder，以及按写入器源码对齐的做法
tags: [repowiki, orca, 契约漂移, 联调]
---
# Repo Wiki 插件产物被 Qoder 拒收（契约漂移）

## 问题

Orca 侧第一版 Repo Wiki 插件（骨架计划，2026-12-31）自己写的 `.qoder/repowiki/` 产物，插件面板里看着一切正常：目录树出得来、正文能渲染、状态能刷新。但同一份产物交给 Qoder 消费时不对：正文层级丢失/平铺、`wiki_plan.yaml` 里写的东西 Qoder 不认、"生成基线"跟当前分支对不上，Qoder 侧要么显示未生成要么把页面读成一层。

## 原因

1. **凭直觉定字段，没对着写入器源码**。插件用了 `title` 当文件名、`sourceFiles: string[]`、顶层 `{version, language, pages[]}` 这套自造形状；官方写入器（`qoder-context 1.0.157` 的 `GTe.render/parse`）实际写的是 `wiki_repo / wiki_catalogs / wiki_items / knowledge_relations`，其中 **`name` 决定文件名、`description` 才是展示标题、`dependent_files` 是逗号串、`parent_id` 用 `""` 表示顶层**，父子关系另存在 `knowledge_relations`。字段名与语义错一位，Qoder 就还原不出嵌套路径（`content/<祖先>/<自身>.md`）。
2. **`wiki_plan.yaml` 写了官方不支持的 `scope`，条目形状用 `pages` 而非 `documents[*].{title, goal, parent}`** → Qoder 侧计划等于没读。
3. **把主工作区的导出当成自己的产物**（`syncWikiFromMainWorktree` 直接拷贝），baseline commit 与 branch 错位，两边互相"看到对方就该更新"。
4. **状态是仓库级布尔**（`deriveStatus` 只出 missing/ready/stale/generating），掩盖了 wiki 与 cards 是**两个独立域**这一事实：卡片没生成完却被报成"已是最新"。
5. **探测越界**：早期用 `qoder wiki --help` / 真跑子命令去判断 CLI 能力，既有副作用又可能触发消耗。

## 解决方案

- **以官方写入器源码为唯一权威**，逐字段列权威表并写进 `src/repowiki-fs.ts` 顶部注释；读取端"未知字段忽略、已知字段类型宽容"（`parent_id` 接受 `""|null|缺失`，`dependent_files` 接受 `string|string[]`），写入端只输出官方形状。
- **官方形状做成仓库夹具**（`test/fixtures/official-repo/`），所有解析/序列化测试都对着它跑，另留 `legacy-repo`、`broken-repo`、`cards-index-only-repo` 等夹具把"能读旧数据"和"标 nonStandard"钉住。
- **契约漂移要有显式标记**：`nonStandard = true` 在界面上说清"元数据不是官方写入器格式，目录按页面文件推断"，不要假装兼容。
- **分区与状态**：索引键一律 `path#branch#lang`，运行态再加 `#domain`；wiki / cards 各跑一份状态机。
- **绝不代用户跑生产命令**：探测只 `<cmd> --version`（5 s 超时）；导出是纯文件层打包；团队上传/全量生成必须二次确认。
- **交换包导入语义要保守**：只覆盖同名文件、不删目标多余文件、拒绝仓库内部的 source。

## 可复用的判断

跨产品对接"对方目录格式"时，先证明**写入器怎么写**（源码字符串面 / 真实仓库现存产物），再定自己的读取器；把自己的产物拿去让对方读一次，是这类契约唯一有效的验收。凭 UI 能渲染就认为格式正确，是这次踩坑的根因。
