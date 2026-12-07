---
name: clear
description: "清除共享黑板上的指定任务或全部任务，也可压缩归档（--compact）或按保留期回收残留（--reap）。当用户提到'share-task:clear'、'清除任务'、'清空黑板'、'回收残留'、'清理归档'时触发。"
---

# share-task:clear — 清除任务

清除黑板上的指定条目或全部任务数据，并同步清理对应的消息队列（topics/）；全量模式另清接力区（relay.json + relay/）；`--compact` 模式仅压缩队列归档；`--reap` 模式按保留期分级回收归档、死信、无引用摘要与空 topic 骨架。

## 参数格式

- `share-task:clear {token}.{platform}` — 清除指定条目（点号地址格式）
- `share-task:clear {token} {platform}` — 清除指定条目（旧两参格式）
- `share-task:clear` — 清除全部（需二次确认）
- `share-task:clear --compact` — 仅压缩消息队列：清除各 topic 的 done/ 与 failed/，保留 queue
- `share-task:clear --reap` — 按保留期回收：done/ 超 14d、failed/ 超 90d、无引用摘要超 90d、全空 topic 超 30d、崩溃临时残留超 1h；**queue 未读消息一律不动**

参数解析规则（四个命令统一）：

| 输入 | 解析 |
|------|------|
| 1 个参数且含点号 | 按最后一个点拆分：token=前段, platform=后段（platform 不含点号） |
| 2 个参数 | 旧格式：token=$1, platform=$2 |
| 0 个参数 | 进入全量清除流程（Phase 2B，需二次确认） |

点号示例：`share-task:clear report.oc` 等价于 `share-task:clear report oc`。`--compact` 与 `--reap` 为模式开关，不带地址单独使用。

## 执行流程

### Phase 1: 校验与读取

1. 读取 `{plugin-dir}/config.json` 获取黑板路径
   - **取不到（config 缺失 / 字段为空 / 目录不存在）就停手并报告，不许拼空路径继续**：`{blackboard}` 为空时，下面的 `rm -rf "{blackboard}/{token}/{platform}/"` 会塌成 `rm -rf "/{platform}/"` 这类顶层删除
2. 读取 `{blackboard}/index.json`

### Phase 2A: 清除指定条目（有 token + platform）

1. 执行 `rm -rf "{blackboard}/{token}/{platform}/"`（**整段加引号**：三个占位符拼出来的路径可能含空格，未引号时一次 `rm -rf` 会收到多个参数、连带删到不该删的顶层目录；`{blackboard}` 为空还会塌成 `rm -rf "/{platform}/"`——见 Phase 1 的停手条款）
2. 从 index.json 中移除 `tasks.{token}.{platform}` 条目
3. 如果 `tasks.{token}` 下已无子条目：
   - 删除 `{blackboard}/{token}/` 目录
   - 从 index.json 中移除 `tasks.{token}` 键
4. 用 `{plugin-dir}/scripts/sync-index.sh` 原子写入 index.json
5. 静默成功，输出：`已清除 口令: {token}, 平台: {platform}`

（v2 追加）同步删除该条目的消息队列整目录（不存在则跳过，幂等）：

```bash
rm -rf "{blackboard}/topics/{token}.{platform}/"
```

### Phase 2B: 清除全部（无参数）

1. 提示用户确认：`将清空黑板下所有任务数据，仅保留配置。确认？`
2. 用户确认后：
   - 删除 `{blackboard}/` 下除 index.json 外的所有内容：
     ```bash
     find "{blackboard}" -mindepth 1 ! -name index.json -delete
     ```
   - 清理空子目录：
     ```bash
     find "{blackboard}" -type d -empty -delete
     ```
     （两条 `find` 的 `{blackboard}` **整段加引号**，口径同 Phase 2A 第 1 步：未引号时含空格的黑板路径会被 bash 词切成多个顶层参数，实测见本节末"含空格黑板"那条）
   - index.json 重置为 `{"blackboard": "...", "tasks": {}}`
   - 用 `sync-index.sh` 原子写入
3. 输出确认：`黑板已清空，配置已保留`

（v2 追加）全量清空包含 `topics/` 消息队列：所有 topic 的 queue/done/failed 一并清除（上述 find 命令已覆盖，topics/ 不存在时跳过）。

（v3 追加，自动接力）全量清空同样抹掉接力命名空间（find 已覆盖，这里显式列出以免误以为要保留）：`rm -f "{blackboard}/relay.json" && rm -rf "{blackboard}/relay/"`——**三段占位符拼出来的路径一律整段加引号**，与 Phase 2A 第 1 步、上面两条 `find` 同一口径。
> **含空格黑板的改前/改后实测**（`/bin/bash` 3.2.57 与 bash 5.3.0 结果相同）：现场 `BB="$(mktemp -d)/有 空 格"`（内含 `relay.json` + `relay/t/1`），同级放两个**无关**目录 `空/keep.txt`、`空/inner/deep.txt`、`格/keep.txt` 当哨兵，`cd` 到那个 mktemp 目录再跑本节命令。
> **改前（裸拼）**：`find $BB -mindepth 1 ! -name index.json -delete` → `find: …/有: No such file or directory`、rc 1，顺手把 `空/` 里的 keep.txt 与 inner/deep.txt、`格/keep.txt` 全删了（`空`、`格` 被当成独立顶层参数）；接着 `rm -f $BB/relay.json` → 只吐一句 `rm: 空: is a directory`、rc **1**（实测），本节的 `&&` 链就此断掉——**所以 `rm -rf $BB/relay/` 在这条链里一个字都没执行**，`{blackboard}/relay.json` 与 `{blackboard}/relay/` 双双留在原地（实测 KEEP）。`rm -rf` 的越界只在两条命令写成**独立语句**（或用 `;` 串起来）时才发生：那时它收到 `$BB/有`、`空`、`格/relay/` 三个参数，`$BB/有` 不存在被 `-rf` 静默放过，`空` 是 find 刚清空的同级目录、被整目录删掉，`格/keep.txt` 也随之没命，而真正的目标 `有 空 格/relay/` 一个字都没动（实测 `rm -rf` 退码 **0**、stderr 空，`空/` GONE、`格/keep.txt` GONE、`有 空 格/relay/` KEEP）。**净结果（两种写法都一样）：该删的 `有 空 格/relay.json` 和 `有 空 格/relay/` 一个都没删掉，不该删的同级文件先被 `find` 清空、`&&` 一断就是空目录，写成独立语句则连目录本身一起没命。**
> **改后（整段加引号）**：`find "$BB" … -delete` rc 0（只清空 `{blackboard}` 之内）、`rm -f "$BB/relay.json" && rm -rf "$BB/relay/"` rc 0，`空/keep.txt`、`空/inner/deep.txt`、`格/keep.txt` 三项哨兵**全部完好**，删除面精确落在 `{blackboard}` 内。
条目级 `clear {token}.{platform}` **不动 relay**——平台粒度 ≠ token 粒度，接力区按 token 整体存续；单个 token 的收尾走 `share-task:auto --wipe {token}`，它**只认终态条目**：`approved` 直接可擦，`blocked` 必须带 `--force`（二次确认），`running`/`handoff`/`verifying`/`idle` 一律 `ERR=not_terminal` 拒绝且 `--force` 越不过这道闸——非终态先 `share-task:auto --stop` 把条目转成 `blocked`，再 wipe。**不要用手工 `rm -rf {blackboard}/relay/{token}/` 代替 wipe**：裸删只是把日志区抹掉（`.lock`/`.waiter-*.pid` 就在该目录里，一起消失；waiter 会在一个 interval 内自己以码 5 退出），条目本身还留在 `relay.json` 里且**没有 tombstone**，实测一个迟到的 `join` 就能把它悄悄复活成 `STATUS=running`，而 `rebuild` 此时只能回 `ERR=no_log`；随后 `wipe` 又会因 `not_terminal` 拒绝，得先 `--stop` 再 `wipe --force` 才收得掉。wipe 的顺序（杀 waiter → 摘条目 + 写 tombstone → 删目录）才是 §十 的收尾（见 `docs/2026-12-03-auto-relay-design.md` §十）。

### Phase 2C: compact 模式（--compact）

1. 遍历 `{blackboard}/topics/` 下所有 topic 目录
2. 删除各 topic 的 `done/` 与 `failed/` 归档目录（produce.sh / consume.sh 会按需重建）：
   ```bash
   find "{blackboard}/topics" -mindepth 2 -maxdepth 2 -type d \( -name done -o -name failed \) -exec rm -rf {} +
   ```
3. **保留全部 `queue/`（待消费消息不动）**；不涉及摘要区（`{token}/{platform}/`）与 index.json
4. 输出确认：`消息队列已压缩 — done/failed 归档已清理，queue 保留`

### Phase 2D: reap 模式（--reap）

`--compact` 是"现在就清空归档"，`--reap` 是"按保留期分级回收"——它同时管摘要区与骨架目录，且**默认不碰 queue**，所以可以在任何会话里安全重复执行。

1. 先看计划再动手（`--dry-run` 一字节不改，计划走 stderr）：
   ```bash
   bash "{plugin-dir}/scripts/reaper.sh" "{blackboard}" --dry-run
   ```
2. 用户确认要回收后真实执行（阈值要改就在这一条上加 `--archive-days/--dlq-days/--summary-days/--topic-days/--tmp-hours/--queue-days`）：
   ```bash
   bash "{plugin-dir}/scripts/reaper.sh" "{blackboard}"
   ```
3. 把脚本 stderr 的最后汇总行转述给用户（`回收完成：动作 N 项，跳过 M 项`）；stdout 是干净的，**不要**把回收输出注入任何会话上下文——`consume.sh` 的 stdout 才是注入通道。
4. 边界（脚本自身已保证，这里只是别绕开它）：
   - 号头保护：一个 topic 里 id 最大的消息文件永不**单独**删（`produce.sh` 的 maxId 是现扫三目录得出的，删掉号头会让号回退、之后新投递可与滞留文件撞名 = 静默丢消息）。整目录回收不受此限。
   - 要清 queue 必须显式给 `--queue-days N`（0 = 关闭）；到期也只是移入 `failed/` 并标注 `deadReason: ttl-expired`，不是直接删——未读消息是别人的信。
   - 永不写 `index.json` / `relay.json` / `relay/`。摘要只有在"不被 index.logs 与任何 queue/done/failed 引用"且超期时才删；有消息体 JSON 读不出时，引用面证不全，本轮跳过摘要回收并 WARN。
   - 需要立刻彻底清归档时用 `--compact`，别拿 `--reap` 当它用。

## 错误处理

| 场景 | 处理 |
|------|------|
| 条目不存在 | 静默成功（幂等操作） |
| 黑板目录不存在 | 提示未初始化 |
| 用户取消全部清除 | 不执行，静默返回 |
| topics/ 不存在 | 静默跳过队列清理（幂等操作） |
| `--reap` 时环境无 node | reaper.sh 退 1 并 `ERROR: 未找到 node`；不动任何文件，改用 `--compact` 的 find 路径 |
| `--reap` 时黑板目录不存在 | reaper.sh 报 WARN 退 0（未初始化不算失败） |
