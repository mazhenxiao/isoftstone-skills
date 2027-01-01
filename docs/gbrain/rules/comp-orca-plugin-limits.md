---
name: Orca 插件面实测限制与红线
description: 写 Orca 侧边栏插件（manifestVersion 2 / trusted-worker）前必须知道的硬上限、缺失 API 与探测红线
tags: [orca, 插件, 平台限制, 红线]
---
# Orca 插件面实测限制与红线

实测环境：Orca 1.4.328 / pluginApi 1 / Host API 1.11。

## manifest 与能力

- `manifestVersion: 2`、`execution: "trusted-worker"`、**无 `package.json`、无构建步骤**；`main` 指 `.ts`，面板入口在 `contributes.panels[].entry`。
- `contributes` 合法键 18 个，**没有** `views / menus / webviews / agents`；settings 只支持 string/number/integer/boolean（**无 array**）。
- `capabilities` 只 gate `host.call`，**不限文件路径** —— worker 技术上能读 `~/.qoder/**`，这属于越权，必须由设计明令禁止。
- worker 空闲会被停；声明了 `main` + `statusBarItems` 才会常驻。

## 事件与文件变更

只有 5 个事件：`workspace.created / workspace.removed / workspace.changed / agent.status.changed / editor.typography.changed`（hooks 8 个，含 `agent.tool.after`、`editor.save.before`）。**没有文件系统事件** → 监听仓库变更只能靠 hook 或轮询 + mtime 缓存。

## 渲染上限（超了会静默不出内容）

| 项 | 上限 |
| --- | --- |
| 单篇 `Markdown` | 65 536 字符，且 `renderMermaid: false`（mermaid 不画，要提示"在编辑器预览"） |
| `Tree` | 2 000 项 / 深度 16 |
| `maxNodes` / `maxTableRows` | 5 000 / 5 000 |
| `maxTextLength` | 16 384 |
| 应答体 | 1 MiB；`panels.post` ≤ 256 KiB 且 200 次/10 s |
| 请求超时 | 默认 30 s，上限 120 s |

对策：长正文一律"截断 + `editor.open` 打开原文"；大列表分页/懒加载；正文预算与截断标记要在协议里显式传出（`truncated`）。

## 缺失的宿主 API（别再找）

- **无文件/目录选择器**，导出只有 `files.saveAs`（≤ 64 MiB，需真实点击）→ 导入路径靠输入框。
- **无剪贴板 API** → "复制引用"要落到可见文本框让用户手动复制。
- **无 diff API**；面板只有右栏。
- 面板不能传二进制，所以打包/解压必须在 worker 里做（macOS 用 `ditto -ck/-x -k`，其他平台回退 `zip`/`unzip`）。
- `node:sqlite` 不可假设存在（Bun AOT 运行时 `No such built-in module`）→ 索引用 JSON 分片写 `storage`，真要 SQL 再 spawn `/usr/bin/sqlite3`。

## storage 的两个坑

1. 宿主只有一个 `storage.json` 且**不能枚举键** → 读之前必须显式 prime 这个键；新加 blob 键忘了 prime 会永远读到空值。
2. 大值要自己分片（约定 900 KiB/片，键加 `:N`，读时按 N 升序合并；片数变少要清掉旧片），写入一律整片覆盖，不做增量 patch。

## 测试面

`orca/testing` 的 `assert` 只有 `equal/deepEqual/match/ok/rejects/doesNotMatch`（**没有 `include`**）。面板测试里 `view.summary()` 只吐 `Heading / Tabs / Table / Callout / EmptyState / Spinner`，**纯 `Text` 节点不在里面**，`Table` 只显示行数不显示单元格 → 断言文案一律用 `view.find({ text: /.../ })`。

## 探测红线

判断外部 CLI 是否支持某子命令，**只准跑 `<cmd> --version`**（带超时 kill），绝不能用 `qoder wiki ...` 去"试一下"：那些命令可能真的开始干活（写文件、动共享空间、烧 Credits）。同理，任何消耗 Credits 或改共享状态的动作（生成、`sync --export/--import`、团队上传）必须由用户点击确认，插件内部流程不得自行触发。

## 衍生物

`~/.qoder` 是配置目录不是 scratch；插件临时产物落 `$TMPDIR/<插件名>/`。给 MCP 类工具传路径时用绝对路径，否则按宿主进程 cwd 解析会把垃圾堆进配置目录。
