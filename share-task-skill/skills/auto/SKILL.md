---
name: auto
description: "多平台 AI 自动接力：留言交柄、后台等待器唤醒、终验与擦黑板。当用户提到'share-task:auto'、'自动任务'、'自动接力'、'接力'、'auto'时触发。"
---

# share-task:auto — 自动接力

让两个（或多个）AI CLI 会话在同一块黑板上无人值守地把一个任务推下去：留言 → 交柄 → 对方被唤醒 → 干活 → 交回 → 终验 → 全员退出 → 擦黑板。

本文件是接力的**唯一入口**，也是执行模板。照下面的分支机械执行即可，不需要理解状态机内部；权威设计见 `docs/2026-12-03-auto-relay-design.md`（本文引用其章节号）。

三条硬约束（任何动作前先过这三关）：

1. **绝不死循环**——异常路径一律收敛到终态，不存在"原地重试"分支
2. **无任务时不留定时任务/进程**——waiter 是短命进程，退出即消失；被杀时自己清 pid 文件
3. **终态必擦黑板**——`approved` 由 owner 自动收尾，`blocked` 必须由人显式确认后 `--wipe --force`

## 0. 前置条件（不满足就停手并说明，不要猜）

| 条件 | 检查方式 | 不满足时 |
|------|----------|----------|
| 黑板已配置 | 读 `{plugin-dir}/skills/start/config.json` 有 `blackboard` 且目录存在 | 提示先执行 `/share-task:start`（脚本侧会退码 2） |
| 至少 2 个参与方 | `auto` 免参视图的"参与 N 方"，或 `join` 输出的 `PARTICIPANTS=` | **接力至少 2 个参与方**；只 join 了自己就 `auto --stop` 或 `auto --wipe {token} --force` 收尾（单人接力是 v1 非目标，见 §5 的 `solo_relay`） |
| node 可用 | 脚本自检 | 报错给人，relay 依赖 node 解析 JSON |
| 本平台身份明确 | `config.json` 的 `platform`，或地址里的点号后缀 | 问人，不要替用户编平台名 |

## 1. 参数格式与调用映射

### 1.1 点号地址（与 start/set/get/consume 同一套规则）

| 输入 | 解析 |
|------|------|
| 1 个参数且含点号 | 按**最后一个点**拆分：token=前段，platform=后段（platform 不含点号） |
| 2 个参数 | 旧格式：token=$1，platform=$2 |
| 0 个参数 | **严格只读**状态视图，见下 |

点号后缀始终是**自己**：`auto report.oc` = "我是 oc，加入/发起 report 这个接力"。多方参与 = 各方各自执行一次 `auto {token}.{platform}`（注册即参与），不需要列举谁参与。

**免参是 §4.1 那条"回落 lastToken+lastPlatform"规则的有意例外**：`auto` 不带地址时**绝不 join、绝不建条目**，只读。若沿用上次的 token 隐式 join，就会出现"任务已 wipe、用户随手敲一个 `auto` 又把条目重建出来"的复活事故（击穿约束 3）。要加入任务必须显式带地址。

- 免参且 config.json 里有 `lastToken`/`lastPlatform` → 执行只读的 `status`
- 免参且没有这两个键 → 输出 `未记录上次地址，请显式执行 auto {token}.{platform}`，**到此为止**

### 1.2 黑板路径来源

`relay.sh` / `waiter.sh` 的**第一个位置参数就是黑板绝对路径**，它们不自己读配置。执行前：

```bash
# 读 {plugin-dir}/skills/start/config.json → blackboard / platform / lastToken / lastPlatform
BB="<blackboard 字段原值>"          # 必须加引号：路径可能含空格或中文（已有回归测试覆盖）
bash {plugin-dir}/scripts/relay.sh "$BB" <token> <platform> <verb> [args...]
```

- 不要把黑板路径拼进 CWD 相对路径；脚本按自身位置找 `relay-core.cjs`，但**不信 CWD**
- 脚本没有 `--blackboard` 选项，别用 `--blackboard`（那是 `consume.sh` 的选项）

### 1.3 会话侧 flag → 脚本 verb

CLI 是位置参数（`relay.sh <blackboard> <token> <platform> <verb> [args]`），而会话里你收到的调用带 flag。映射如下（`$BB` = blackboard，`<p>` = 本平台）：

| 会话侧写法 | 展开为脚本调用 | 读/写 |
|------|------|------|
| `auto report.claude` | `relay.sh "$BB" report claude join` | 写 |
| `auto report.claude --verifier oc --max-rounds 4` | `... join --verifier oc --max-rounds 4` | 写 |
| `auto`（免参） | `... status` | 只读 |
| `auto --check` | `... check` | 只读 |
| `auto --log` / `--log 5` / `--log --all` | `... log` / `log 5` / `log --all` | 只读 |
| `auto --post "…"` | `... post "…"` | 写 |
| `auto --post "…" --to oc` | `... post "…" --to oc` | 写 |
| `auto --post "…" --submit` | `... post "…" --submit` | 写 |
| `auto --submit "…"` | `... submit "…"` | 写 |
| `auto --ack` | `... ack` | 写（只改投影水位） |
| `auto --approve` | `... approve` | 写 |
| `auto --reject "…" [--to oc]` | `... reject "…" [--to oc]` | 写 |
| `auto --phase working` | `... phase working` | 写 |
| `auto --stop ["理由"]` | `... stop ["理由"]` | 写 |
| `auto --rebuild` | `... rebuild` | 写 |
| `auto --wipe [--force] [--all]` | `... wipe [--force] [--all]` | 删 |
| （起等待器，见 §4） | `waiter.sh "$BB" <token> <p> [--interval 5] [--timeout 540] [--parent-pid N] [--confirm-exited]` | 只读轮询 |

动词共 13 个：`join / post / submit / check / ack / approve / reject / phase / stop / wipe / rebuild / status / log`。未知子命令退码 2（实测：`ERROR: 未知子命令: [frobnicate]（当前支持: …）`）。

`submit` 是 `post --submit` 的别名，**收件人恒为 verifier**：给它 `--to` 只会 WARN 后忽略（实测 `WARN: --submit 的收件人恒为 verifier(claude)，本次忽略 --to=bob`）。verifier 已持柄时再 submit 会被拒（`ERR=verifying_use_reject`）——那时该 `--approve`/`--reject`，不是再交一次柄。

正文本身以 `--` 开头时写成 `post -- "<正文>"`（实测可行）。注意此时**不能再带 `--to`**：`post -- "正文" --to oc` 退码 2（`多余参数: --to`），所以既要字面 `--` 开头又要显式收件人时，请改写正文措辞（两方场景本就可省 `--to`）。

### 1.4 成功输出（单行 KEY=VALUE，实测原样）

```
join    JOINED=claude SEQ=1 PARTICIPANTS=1 TURN=claude STATUS=running
post    POSTED=3 TURN=oc ROUND=1 STATUS=handoff
check   PENDING=1 REASON=new_msg MAX_SEQ=3 MY_SEQ=2 TURN=oc STATUS=handoff TAIL_KIND=msg TAIL_TO=oc ROUND=1 MAX_ROUNDS=12
ack     ACKED=5
approve APPROVED=5 STATUS=approved
reject  REJECTED=6 TURN=oc STATUS=handoff
phase   PHASE=working SEQ=5            （exited 记 kind=exit，其余记 kind=phase）
stop    STOPPED=oc STATUS=blocked
wipe    WIPED=pp DELETED=relay.json#relays.pp relay/pp/.lock relay/pp/log
rebuild REBUILT=3 PARTICIPANTS=2 TURN=oc STATUS=handoff ROUND=1 OWNER=claude VERIFIER=claude MAX_ROUNDS=12
```

`check` 的十个键**每次调用都在**（缺值给 `-` / 空串 / `0`），解析方不需要判键存在。`TURN=-` 表示条目没有持柄方（手工损坏或从未交柄的投影）：无人持柄 = 谁都不能 post。

## 2. 发起与加入

1. 发起（建条目）：
   ```bash
   bash {plugin-dir}/scripts/relay.sh "$BB" report claude join
   ```
   缺省 `verifier = 发起方自己`、`owner = 发起方`、`maxRounds = 12`（设计 §十五）。想拆开终验方或收紧轮次上限，在**建条目的那一次** join 上带：
   ```bash
   bash {plugin-dir}/scripts/relay.sh "$BB" report claude join --verifier oc --max-rounds 4
   ```
2. 加入：
   ```bash
   bash {plugin-dir}/scripts/relay.sh "$BB" report oc join
   ```
   幂等；已存在条目上重复 join 只登记自己，**不夺柄**。
3. `--verifier` / `--max-rounds` 只在"首次建条目"那次 join 生效。后入者带这两个参数会被忽略并打一行 WARN（实测）：
   ```
   WARN: 条目已存在，--verifier / --max-rounds 只在发起时生效，本次忽略
   JOINED=oc SEQ=2 PARTICIPANTS=2 TURN=claude STATUS=running
   ```
   要改轮次上限没有运行期出口——`--wipe` 收尾后重新发起。
4. **参与方少于 2 个时接力无法成立**：`--post` 得 `ERR=no_peer`，`--submit` 得 `ERR=solo_relay`。此时不要重试，按 §0 收尾。
5. 至少确认 `PARTICIPANTS>=2` 再起 waiter（`auto` 免参视图第一行就写着"参与 N 方"）。

## 3. 介入判据（整条链只有这一条，且只在 `check` 里实现）

```
我该动手 ⟺ STATUS ∈ {handoff, verifying}
         && TURN == 我
         && MAX_SEQ > MY_SEQ
         && 区间 (MY_SEQ, MAX_SEQ] 内存在一条 kind == reject 或 (kind == msg && to == 我) 的记录
```

- 判据成立时 `PENDING=1 REASON=new_msg`；否则 `PENDING=0`，`REASON` 说明为什么（见 §5 读侧表）
- **看的是区间，不是尾记录**。`TAIL_KIND`/`TAIL_TO` 只是给人看的现场。实测：`claude join`(1) → `oc join`(2) → `claude post --to oc`(3) → 第三方 `bob join`(4) 之后，`oc check` 尾记录是 join，但仍然是 `PENDING=1 REASON=new_msg TAIL_KIND=join TAIL_TO=bob`——只看尾记录会让那条给 oc 的留言永久遮蔽，形成没人会再动的死链
- **水位只由 `--ack` 推进**（`--post` 隐含一次 ack：实测 post 之后 `MY_SEQ == MAX_SEQ`）。收到码 1 后跳过 `--ack` 直接重挂 waiter，同一个 seq 会反复命中——这是接力版死循环最常见的形态。规则：**读完痕就 `--ack`，不 ack 不放行**
- `--phase` 会落一条痕但**不推水位**，也不参与介入判据；`--post` 要求 `actor == turn`，否则 `ERR=not_your_turn`（写侧也守柄，非持柄方抢着留言会把对方刚写的留言覆盖掉）

## 4. 决策循环（waiter 退出码 → AI 动作）★

唤醒机制：`waiter.sh` 是**只读**后台轮询器（每 `--interval` 跑一次 `check`，每 0.5s 用 bash 内置探一次"条目/日志区还在不在"）。它以 `run_in_background` 起，退出时宿主通知会话，你因此被唤醒。**除自己的 pid 文件外它不写黑板、不改投影。**

起法（QoderCLI 等有后台通知的平台；其他平台见 §7 的阻塞档）：

```bash
PARENT=$(ps -o ppid= -p $$ | tr -d ' ')     # 宿主 CLI 进程号，防止宿主退出后留孤儿
bash {plugin-dir}/scripts/waiter.sh "$BB" report claude --parent-pid "$PARENT"
```

拿不到可靠的宿主 pid 就省略 `--parent-pid`——waiter 仍受 `--timeout`（默认 540s）兜底自灭。

**退出摘要（stdout 单行，任何退出码都会打）**：

```
RELAY_EXIT=<码> TOKEN=<token> PLATFORM=<p> REASON=<check 的 REASON> ROUND=<n>/<max>
```

按码分支，按 `REASON` 取细节。实测样例：`RELAY_EXIT=1 TOKEN=wt PLATFORM=oc REASON=new_msg ROUND=1/12`。

| 码 | 含义 | AI 必须做什么 | 可否重启 waiter |
|----|------|--------------|-----------------|
| **码 1** | 有该我看的流痕（`REASON=new_msg`） | `auto --ack` → 读区间 `(MY_SEQ, MAX_SEQ]` 内给自己的痕 → 干这批活 → `auto --phase done` → `auto --post "…"`（或 `--submit`）→ 重启 waiter | ✅ 必须重启 |
| **码 3** | 终态到达（`REASON=terminal`：`approved` / `blocked`）；`--confirm-exited` 下 `REASON=all_exited` 含义换成"全员已退出" | 执行 `auto --phase exited`，然后**停手**：不重启、不再写任何痕、把结论一句话报给用户 | ❌ **禁止重启** |
| **码 4** | 本轮 `--timeout`（默认 540s）到点且无新流痕（`REASON=no_new` / `waiting_peers` / `check_unavailable`） | 自己在会话里记一次 timeout 计数（**脚本不持久化这个计数**）：连续 <3 次 → 重启 waiter（这是显式动作，不是自动发生）；**连续 3 次 → `auto --stop`**，让条目转 `blocked` 交人，不许继续无限等 | ⚠️ 仅有界重启 |
| **码 5** | 条目/日志区已消失（`REASON=missing`）、宿主已退出（`parent_gone`）、或投影损坏（`REASON=projection_corrupt`，见下） | **立刻停手**：不解释、不重启、不重建、不 `join`。把"接力已断/已被擦除"告诉用户，等用户决定 | ❌ **绝对禁止重启**（条目消失时连写 `--phase exited` 的地方都没有，这本身就是终局的证据） |
| **码 6** | 同平台已有 waiter 在跑（`REASON=already_running`，闸 6 单实例） | 停手，说明"本平台已有等待器实例"，**不得**再起一个，也不要 kill 那个 | ❌ **禁止重启** |
| **码 2** | 参数或黑板配置错误（`ERROR: …` 在 stderr；**修复后的契约里 stdout 同样会打一行 `RELAY_EXIT=2 …` 摘要**） | 报错给用户，不自动恢复、不改 config、不重试 | ❌ **禁止重启** |

强约束（逐条都是硬要求，不是建议）：

1. **码 3 / 码 5 / 码 2 一律禁止重启 waiter**。只有码 1 和"码 4 且连续不足 3 次"允许重启；全表再无第三个出口，所以接力必然在 `maxRounds` 内收敛
2. **每次 `--post` 之后才允许起下一个 waiter**：收到码 1 → ack → 干活 → `--post`（或 `--approve`/`--reject`）→ 才重挂。没 `--post` 就重挂 = 同一个 seq 再命中一次，等于原地打转
3. **连续 3 次码 4 → `auto --stop`**（不是第 4 次，也不是"再等等看"）。这是"对端永久沉默"的出口；`--stop` 会杀本方 waiter、写一条 `kind=timeout` 痕并把条目推成 `blocked`（实测：`STOPPED=oc STATUS=blocked`）
4. **重挂 waiter 是显式动作**。宿主对后台命令有 10 分钟强停线，waiter 默认 540s 自己先到点返回码 4；如果你把码 4 当成"没事发生"就略过，接力链会静默断在这里
5. 同一时间本平台只允许存在一个 waiter（闸 6 用 `relay/{token}/.waiter-<platform>.pid` 拦你）。被 `--stop` / `--wipe` kill 时退出码是 143、`REASON=killed`，处置同码 3/5：**停手，不重启**
6. 永远不要用 `auto {token}.{platform}` 去"恢复"一条断了链路。join 只在显式加入时用；条目没了就是没了（见 §6 的 tombstone）

`--confirm-exited` 模式（只给 owner 收尾用，判据换成"全员 `phase=exited`"）：

```
RELAY_EXIT=3 TOKEN=wt PLATFORM=claude REASON=all_exited ROUND=2/12     # 齐人
RELAY_EXIT=4 TOKEN=cf PLATFORM=claude REASON=waiting_peers ROUND=0/12  # 120s 到点未齐
```

## 5. 错误码表：写侧 `ERR=` 与读侧 `REASON=` 是两个命名空间

- **写侧**：`ERR=<code>` 出现在 stdout 首行，退出码 **1**，且除 `max_rounds`/`ping_pong` 会补写一条 `kind=blocked` 痕之外，日志与投影**零新增**
- **读侧**：`REASON=<value>` 出现在 `check` 的 KEY=VALUE 行里（或 waiter 的退出摘要里），退出码仍然是 **0**（读侧只降级、永不重建）
- 同一个"条目不存在"条件，在写侧是 `ERR=no_entry`，在读侧是 `REASON=missing`——它们是同一件事的两个出口，**不要混进一张表查**

### 5.1 写侧 `ERR=`（来自 `relay.sh`，权威）

| ERR | 触发条件 | AI 处置动作 |
|-----|----------|-------------|
| `no_entry` | 该 token 的条目不存在（未 join 或已 wipe） | 停手报告"接力条目不存在/已被擦除"；**绝不自动 join 重建**，要重开必须由用户显式 `auto {token}.{platform}` |
| `terminal` | 条目已 `approved` / `blocked`（闸 5，终态不可回退） | 不重试、不改状态。按码 3 的动作走 `--phase exited` 收尾；`ack` 与 `phase exited` 在终态下仍允许 |
| `not_your_turn` | 调用方不持柄（闸 1 写侧；含投影 `TURN=-` 的 fail-closed） | 别抢柄。先 `--check`：`PENDING=1` 才干活，否则只 `--ack` 推进水位后继续等 |
| `self_delivery` | 收件人 = 自己（含 `--submit` 且 verifier 就是自己） | **终验方持柄时应 `--approve` / `--reject`**，不是再交一次柄。非终验方拿到它说明 `--to` 写错成了自己 |
| `to_required` | 参与方 ≥3 且没显式 `--to` | 三方以上没有"缺省轮流"的正确答案：向用户确认下一棒给谁，再带 `--to <p>` 重发同一条留言 |
| `no_peer` | 除自己外没有任何参与方（`participants == 1`）时 `--post` | **叫同伴先 join**（`auto {token}.{他的platform}`），别改发别人、别硬等；没人要 join 就 `--stop` 收尾 |
| `no_such_participant:<p>` | `<p>` 不是参与方。**两个语境**：① `post/reject --to <p>` = 收件人没加入；② `ack/phase/stop` 复用此码 = **你自己还没 join**（它不会静默建参与者） | 语境①：**叫 verifier/该同伴先 join，别改发别人**（改发会把柄交给不在名单上的人，接力静默断）；语境②：先执行一次带地址的 `auto {token}.{platform}`，再重跑该动作 |
| `verifying_use_reject` | `status=verifying` 下用 `post` 交柄 | 终验阶段只有两个出口：`--approve` 或 `--reject "<理由>"` |
| `max_rounds` | 闸 3：这次交柄会让 `round > maxRounds` → 同时写一条 `kind=blocked` 痕转终态 | **停手交人**：把 `rounds` 和最后流痕复述给用户（实测痕文本如 `max_rounds: 3>2`），不要降轮次重试。收尾走 §6 的 blocked 路径 |
| `ping_pong` | 闸 4：同方向（actor→to）上一条 `kind=msg` 的正文指纹与本次相同 → 写 `kind=blocked` 痕转终态 | 内容没推进就别重发原话。要么补新的实质信息（实测痕文本 `ping_pong: claude->oc`），要么承认卡住交人。**不要**换个措辞骗过指纹 |
| `not_verifier` | 非终验方执行 `approve` / `reject` | 只有 verifier 能裁决。把结论交给终验方会话，由它执行 |
| `not_verifying` | 终验方持柄但还没人 `--submit` | 先等一次提交（挂 waiter），或本轮先 `--post` 交回去；不要空批 |
| `no_recipient` | `reject` 找不到"最近把柄交给我的人"（只有手工改坏投影才会出现） | 显式带 `--to <p>` 重发；不要猜收件人 |
| `solo_relay` | **`participants < 2` 就 `--submit`**（检查点排在 `self_delivery` 之前，否则单人场景永远只出 `self_delivery`，没有出口） | 单人接力是 v1 非目标：`auto --stop` 或 `auto --wipe {token} --force` 收尾，然后叫同伴 join 后重开。**这与 `no_peer`/`to_required` 是两回事**：`no_peer` 是"一个同伴都没有"，`to_required` 是"有 ≥2 同伴但没指定 `--to`"，`solo_relay` 是"只有你自己还想交终验" |
| `not_terminal` | `wipe` 时 status 还是 `idle/running/handoff/verifying` | 不许擦进行中的活（`--force` **越不过**这道闸）。先把接力推到 `approved`/`blocked` |
| `confirm_required` | `blocked` 上 `wipe` 没带 `--force`（同行回显 `ROUNDS=` / `STATUS=blocked` / `LAST="<最后流痕正文>"`） | 把这一行的现场原样复述给用户（轮次 + 最后一条流痕），**得到确认后**再执行 `wipe --force`；未经确认不得自行补 `--force` |
| `no_log` | `rebuild` 时 `relay/{token}/log/` 不存在或一条痕都没有 | 没有真相可复原，**绝不建空条目**。改走 `auto {token}.{platform}` 显式重开或交人 |
| `resurrect_denied` | `join` 命中 tombstone：该 token 已被 wipe（实测附一行 `WARN: token pp 已于 … 被 claude wipe，请换新 token，或人工从 relay.json 的 tombstones 里删掉这条`） | 已结束的活不能靠重新 join 悄悄复活。**换新 token 重开**；确实要复用旧 token 必须由人手工删掉 `relay.json` 里那条 tombstone |

参数/环境错误（不是守卫拒绝）走 **stderr `ERROR: …` + 退出码 2**，且一个文件都不写：blackboard 为空或不存在、token/platform 非法（空 / 以点开头 / `__proto__` / 含 `/`）、未知子命令、verb 参数个数不对、`relay-core.cjs` 缺失（退码 1）。

### 5.2 读侧 `REASON=`（来自 `check` 与 waiter 摘要）

| REASON | 出现处 | 含义 | AI 处置动作 |
|--------|--------|------|-------------|
| `new_msg` | check `PENDING=1` / 码 1 | 区间内有该我看的痕 | `--ack` → 读痕 → 干活 → `--post` → 重启 waiter |
| `not_my_turn` | check `PENDING=0` / 码 4 尾值 | `status ∈ {handoff,verifying}` 但 `TURN != 我` | 只 `--ack` 推进水位（闸 1 读侧：不抢跑），然后继续挂 waiter |
| `no_new` | check / 码 4 尾值 | `MAX_SEQ == MY_SEQ`，我看过的都看完了 | 什么都不做，继续挂 waiter（计入 timeout 计数） |
| `terminal` | check `PENDING=0` / 码 3 | `status ∈ {approved, blocked}` | **禁止重启**；`auto --phase exited` 后停手 |
| `missing` | check `PENDING=0` / 码 5 | **条目或日志区已消失**（被 wipe 或 `rm -rf`） | **禁止重启、禁止 rebuild、禁止重新 join**（有 tombstone 时 join 会 `resurrect_denied`）。停手报告 |
| `projection_corrupt` | 码 5（契约升级中：现版本仍回 `missing`，check 在 stderr 打 `WARN=projection_unreadable`） | `relay.json` 投影读不出，但日志区还在 = **真相还在** | 与 `missing` 同档：**禁止重启 waiter**。区别是可以复原——`relay/{token}/log/` 完好时执行 `auto --rebuild`（实测从日志完全复原 `TURN/ROUND/STATUS/PARTICIPANTS`）；若 `relay.json` 整文件是垃圾，rebuild 会拒绝按空投影覆盖，需人工先删 `relay.json` 再 rebuild。**绝不能靠重挂 waiter 来"恢复"**：条目状态是坏的，waiter 只会一直空转到超时 |
| `already_running` | 码 6 | 本平台已有 waiter | 停手，不再起、不 kill 别人 |
| `parent_gone` | 码 5 | `--parent-pid` 指向的宿主已退出 | 停手（这是防孤儿的自杀，不是任务被擦） |
| `all_exited` / `waiting_peers` | 仅 `--confirm-exited` 模式 | 全员 `phase=exited` / 到点未齐 | `all_exited` → 可以 wipe（§6）；`waiting_peers` 且 `seq`/`status` 无变化 → 超时即"对端已死"的证据，同样进入 wipe 判定 |
| `killed` | 码 143 | 本 waiter 被 `--stop`/`--wipe`/信号 kill | 停手，处置同码 3 |
| `check_unavailable` | 码 4 尾值 | `check` 没跑出可解析的 `PENDING=` 行（脚本坏了/权限问题） | 不动手，按码 4 计入 timeout 计数；连续命中就把 stderr 交给人排查 |

## 6. 终态与清理

### 6.1 approved（自动路径，只有 owner 动手）

1. 每个参与方读到码 3 → **只执行 `auto --phase exited` 然后停手**（非 owner 不做清理，不起 waiter，不碰 `--wipe`）
2. owner（=verifier，除非发起时拆开）在 `--approve` 后起一次**收尾等待器**：
   ```bash
   bash {plugin-dir}/scripts/waiter.sh "$BB" report claude --confirm-exited --timeout 120
   ```
3. 码 3 / `REASON=all_exited` → 全员确认退出 → `auto --wipe report`
4. 码 4 / `REASON=waiting_peers` 且对比 `--log 1` 确认 `seq`/`status` 没有变化 → **超时是"对端已死"的证据，不是继续等下去的理由** → 同样 `auto --wipe report`
5. 键数按 `participants` 算；**一个参与方都没登记时不算齐**（`TOTAL=0` 不会给码 3）

wipe 实测输出（删了什么必须看得见）：

```
WIPED=w3 DELETED=relay.json#relays.w3 relay/w3/.lock relay/w3/log
```

### 6.2 blocked（人工确认路径）

`blocked` **不自动擦**——它意味着任务没做完，自动擦会销毁排查现场。出口是人工两步：

```bash
bash {plugin-dir}/scripts/relay.sh "$BB" report claude wipe      # → ERR=confirm_required ROUNDS=2 STATUS=blocked LAST="max_rounds: 3>2"
```

把 `ROUNDS` 与最后一条流痕（`LAST`）原样复述给用户，说明"卡在哪一轮、最后一棒说什么"，用户确认后再：

```bash
bash {plugin-dir}/scripts/relay.sh "$BB" report claude wipe --force
```

### 6.3 删除边界

- 默认 **只擦 relay 命名空间**：`relay/{token}/` 整目录（含 `log/`、`.lock`、`.waiter-*.pid`）+ 投影条目 → 写 tombstone
- **不删 `relay.json` 本身**：tombstone 要在里面拦住迟到 join 把已擦的任务悄悄复活（上限 20 条滚动淘汰；要复用 token 只能人工删那条 tombstone）
- `--all` 才越界带走 `{blackboard}/{token}/` 摘要区与 `topics/{token}.*` 队列，对齐"删除整个任务"的字面要求。默认不越界，因为同一 token 可能还在跑普通 push/pull
- wipe 会顺手 kill 本 token 下**所有**在跑的 waiter（按 `relay/{token}/.waiter-*.pid` 文件名扫，不按参与方名单——名单会漏掉"起了 waiter 却没 join"的平台）；所以不需要先手工 kill 再擦
- 崩溃复原：条目已摘但 `log/` 还在 → 再跑一次 wipe 会补删目录并回显 `NOTE=residue_cleaned`。条目不存在 + **没有** tombstone + `log/` 还在 ⇒ 那不是残留，是没擦过的活数据，wipe 绝不删（那种现场该跑 `rebuild`）
- 接力期间不要跑 `clear {token}.{platform}` 之外的"全量 clear"来收尾；`auto --wipe` 才是接力自己的出口

## 7. 模板选择依据（平台能力，勿外推）

| 平台 | 后台任务退出即通知会话 | 本模板采用 |
|------|------------------------|------------|
| QoderCLI | **已实测确认**（2026-12-03）：`run_in_background` 起 `sleep 6` → 约 6s 后会话收到 `<task-notification>`，摘要含 `exit code` 但**不含 stdout**；后台命令超 10 分钟被宿主强停 | 后台档：`waiter.sh --timeout 540`（默认值即可） |
| Claude Code | **未验证** | 阻塞档：`waiter.sh --timeout 120` 前台调用 |
| OpenCode | **未验证** | 阻塞档：`waiter.sh --timeout 120` 前台调用 |

- 未验证 → 默认阻塞档 `--timeout 120`：每 120s 返回一次，AI 拿结果继续判断，接力语义完全不变，代价只是会话不能 concurrently 干别的。**功能不因平台能力缺失而残缺，只在"自动程度"上分档**
- **禁止把 QoderCLI 的实测结论外推成"所有平台都支持后台通知"**。本环境无法在 Claude Code / OpenCode 的会话里做该实验，那两格就是未验证
- 阻塞档同样适用 §4 的退出码表（读 stdout 的 `RELAY_EXIT=` 行即可），唯一区别是"重挂 waiter"发生在同一次会话回合里而不是被通知唤醒
- 实测的两条限制已经写进契约，不要绕过：通知只带退出码 → 所以退出摘要那行必须读；后台命令 10 分钟被强停 → 所以 `--timeout` 默认 540 且码 4 必须显式重挂

## 8. 六道闸（AI 侧会看到什么）

| # | 闸 | 你会看到的信号 | 你的动作 |
|---|-----|----------------|----------|
| 1 | 令牌单写权 | 读侧 `REASON=not_my_turn`；写侧 `ERR=not_your_turn` | 只 `--ack`，不抢柄、不代对方留言 |
| 2 | 租约即条目（最硬） | 码 5 / `REASON=missing` | 立刻停，**禁止重启**；条目被删 = 全局急停 |
| 3 | 轮次上限 | `ERR=max_rounds` + `STATUS=blocked` | 交人，走 §6.2 |
| 4 | ping-pong 指纹 | `ERR=ping_pong` + `STATUS=blocked` | 内容没推进就交人，别换措辞骗指纹 |
| 5 | 终态不可回退 | `ERR=terminal` | 终态下只有 `ack` 与 `phase exited` 合法，别试图"再补一条痕" |
| 6 | 单实例 + 父进程探活 | 码 6 / `REASON=already_running`；码 5 / `REASON=parent_gone` | 不再起第二个，不 kill 已有的 |

## 9. 隔离承诺（为什么接力不会污染现有链路）

- 接力只写 `relay.json` 与 `relay/{token}/`：**永不碰 `index.json`、永不写 `topics/`**（`sync-index.sh` 是无锁整文件覆盖写，接力进去就会打烂 `get`/`clear`；留言进 topics 又会被 hook 当摘要注入无关会话）
- 因此接力运行期间，`get` / `consume` / `set` 的行为与接力不存在时一致；在别的会话里做无关对话，上下文里不会出现接力留言
- 你可以放心在同一 token 上并行跑普通 push/pull；但 `auto --wipe --all` 会连摘要区和队列一起带走，用之前想清楚
- 流痕是事件溯源形状：`log/*.json` 写完不可变，`relay.json` 只是投影。投影可疑就 `auto --rebuild`（日志是唯一真相），不要手工编辑 `relay.json`
- 双方几乎同时 `--post` 不会丢痕：取号靠 `O_EXCL`、`seq` 连续无重复，实测两条留言俱在（`3 claude → oc | msg` + `4 oc → claude | msg`）。写入由 mkdir 锁串行化，**同一时刻只有当时的持柄方写得进去**，另一方拿 `ERR=not_your_turn`——拿到它就说明对方已经交了柄，`--check` 一下再决定动作，不要重发

## 10. 一次完整接力（实测转录）

下面用 `relay.sh` 代指 §1.2 的完整调用 `bash {plugin-dir}/scripts/relay.sh "$BB"`；`$BB` 是黑板绝对路径。

```bash
$ relay.sh "$BB" report claude join
JOINED=claude SEQ=1 PARTICIPANTS=1 TURN=claude STATUS=running
$ relay.sh "$BB" report oc join --verifier claude --max-rounds 4
WARN: 条目已存在，--verifier / --max-rounds 只在发起时生效，本次忽略
JOINED=oc SEQ=2 PARTICIPANTS=2 TURN=claude STATUS=running
$ relay.sh "$BB" report claude post "前端已改，需 GET /api/list?kw= 支持前缀匹配，返回 items[]"
POSTED=3 TURN=oc ROUND=1 STATUS=handoff
# oc 侧被码 1 唤醒（RELAY_EXIT=1 … REASON=new_msg ROUND=1/12）
$ relay.sh "$BB" report oc check
PENDING=1 REASON=new_msg MAX_SEQ=3 MY_SEQ=2 TURN=oc STATUS=handoff TAIL_KIND=msg TAIL_TO=oc ROUND=1 MAX_ROUNDS=12
$ relay.sh "$BB" report oc ack
ACKED=3
$ relay.sh "$BB" report oc post "接口就绪" --submit
POSTED=4 TURN=claude ROUND=2 STATUS=verifying
# claude 侧被码 1 唤醒，联调通过
$ relay.sh "$BB" report claude approve
APPROVED=5 STATUS=approved
# 两侧 waiter 各自码 3 退出 → 各自 --phase exited
$ relay.sh "$BB" report oc phase exited
PHASE=exited SEQ=6
# owner 收尾：码 3 REASON=all_exited 后
$ relay.sh "$BB" report claude wipe
WIPED=report DELETED=relay.json#relays.report relay/report/.lock relay/report/log
```

状态视图（免参 `auto`，纯只读）实测：

```
自动任务 report  |  参与 2 方  |  状态 verifying  |  轮次 2/12
  claude  owner  waiting ★ 已读到 #3
  oc      peer   waiting  已读到 #4
最后流痕  #4 oc → claude | msg | 接口就绪
```

流痕视图 `auto --log 3` 实测：

```
流痕 report  共 4 条  显示 3 条
4 oc → claude | msg | 接口就绪
3 claude → oc | msg | 前端已改，需 GET /api/list?kw= 支持前缀匹配，返回 items[]
2 oc → oc | join |
```

## 11. 错误处理

| 场景 | 处理 |
|------|------|
| 未执行过 `/share-task:start`（无 blackboard） | 脚本 stderr `ERROR: 黑板目录不存在: … （先执行 /share-task:start）` + 退码 2；提示用户配置，不自动建目录 |
| 免参 `auto` 但无 lastToken/lastPlatform | 只提示需要显式地址，**不 join** |
| token/platform 含 `/` 或以点开头 | 退码 2（会撞 `relay/{token}/.lock`、`.waiter-*.pid` 系统名），要求改名 |
| 只 join 了自己（`PARTICIPANTS=1`） | `--post` → `no_peer`，`--submit` → `solo_relay`；按 §0/§2 收尾，不要挂着 waiter 干等 |
| 对端永久沉默 | 连续 3 次码 4 → `auto --stop` → `blocked` → §6.2 的人工 `wipe --force` |
| 投影损坏 | 码 5 `projection_corrupt`：**禁止重启 waiter**，用 `--rebuild` 复原（见 §5.2） |
| 条目被人为删掉 / 已 wipe | 码 5 `missing`：这是终局，**禁止重启**、禁止重建、禁止 join（会 `resurrect_denied`） |
| 同平台重复起 waiter | 码 6：说明已有实例，不再起、不 kill |
| 锁被占住超过 20s | `ERROR: 获取 relay 锁超时（对端进程可能卡死）` + 退码 1；交人排查，不要循环重试写操作 |
| 想"关掉电脑也能跑完" | 无头模式（`--unattended`）v1 **不实现**：无人值守改码是明确反目标 |
