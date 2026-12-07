# share-task 自动接力（auto relay）设计

> 日期：2026-12-03
> 基于：push-mode-v2 之后新增能力；与现有 start/set/get/consume/clear 五命令并行
> 状态：已按 fresh-context 评审修订一轮（并发取号、水位推进、退出码契约、wipe 边界与 blocked 出口）；余两条待拍板见 §十四

## 一、目标 · 非目标 · 反目标

**目标**：让两个（或多个）AI CLI 会话在同一块黑板上**无人值守地接力完成一个任务**。典型场景是前后端双端修 bug：前端发现缺接口 → 留言并交柄 → 后端轮询发现留言 → 改接口 → 留言交柄 → 前端联调 → 终验方验收通过 → 全员停止轮询 → 主任务方延时确认后擦黑板。

三条硬约束（需求方明确强调，优先级高于一切便利性）：

1. **绝不死循环**——任何异常路径都要收敛到终态，不存在"原地无限重试"分支
2. **无任务时不留定时任务**——不允许残留孤儿 job / 孤儿进程 / 孤儿锁
3. **终态必擦黑板**——任务结束即清除该任务的全部数据，不留残条目

**非目标**：

- 不做跨机器同步（黑板仍是单机文件目录）
- 不做消息重投 / 断点续传（接力断了靠人重启，见"反目标"）
- 不改造现有 pull / push 两条链路
- 不追求"关掉终端也能跑完任务"（那是无头模式，明确不进默认路径）

**反目标**（做对了但方向错的东西）：

- ❌ AI 在没人看着的时候自己改代码（无人值守改码 = 事故源）
- ❌ 往现有 topics 队列里塞接力指令（会被 hook 当摘要注入无关会话）
- ❌ 用"留言数组长度"当介入判据（可变文档并发写会静默吞留言）

## 二、物理边界（诚实声明）

接力要"自动"，前提是**会话能被唤醒**。现有 hook 机制（SessionStart / UserPromptSubmit）只在人打字时触发；而接力的本质是双方都在等对方动、谁都不打字——**光有 hook 永远不会接力**。这是本功能存在的根本原因。

本设计采用的唤醒手段：**后台任务退出通知**。`waiter.sh` 以 `run_in_background` 启动，自己静默采样黑板，只在"有事发生"时退出；宿主 CLI 在后台任务退出时通知会话，AI 因此被唤醒。

平台支持矩阵（实施第一步必须实测确认，不要照抄本表）：

| 平台 | 后台任务退出即通知会话 | 降级方案 |
|---|---|---|
| QoderCLI | **已实测确认**（见下） | — |
| Claude Code | 待验证 | 指令模板改为 `waiter.sh --timeout 120` **阻塞等待**，语义一致但占住会话 |
| OpenCode | 待验证 | 同上 |

降级方案是完整的：阻塞式 waiter 每 120s 返回一次，AI 拿到结果继续判断，接力语义不变，代价是会话不能 concurrently 干别的。**功能不因平台能力缺失而残缺，只在意自动程度上分档。**

### 实测记录（2026-12-03，QoderCLI）

探针：`run_in_background` 启动 `sleep 6 && echo "WAKEUP-PROBE-9521"`。约 6 秒后会话收到一条 `<task-notification>`，携带 `status: completed`、`summary: Background command "..." completed (exit code 0)`、以及输出文件绝对路径；通知被显式标注为"自动后台事件，不是用户输入"。因此 §二 的唤醒前提在本平台成立，且**退出码原样出现在摘要里**——§八 的 1/3/4/5/6 契约在宿主侧是可判别的，不需要 AI 猜。

两条实测出来的限制，直接改写 §八 的 waiter 契约：

1. **通知摘要不含 stdout**，只给退出码和一个文件路径，而宿主明确劝阻去读那个文件。所以"waiter 可以完全静默"是不成立的：唤醒后 AI 只知道"某个后台任务以码 N 退出了"，看不出是哪个 token、哪个平台、该走哪个分支。→ waiter 退出前必须往 stdout 打一行决策摘要（见 §八），让"读一次输出文件"就能定位现场。
2. **后台命令超过 10 分钟会被宿主强停**。原定默认 `--timeout 600` 正好压在这条线上，等于把接力链的存续交给宿主的计时器。→ 默认值下修为 **540s**（见 §八），让 waiter **自己先于宿主超时退出**（返回码 4），并且 SKILL.md 要把"重挂 waiter"写成显式动作，否则链条会静默断在这里——这比任何一道闸都更像真实的死循环反面（活循环的对偶：无人继续的死链）。

## 三、方案取舍

| 载体 | 接力自动 | 无 job 残留 | 无人值守改码风险 | 结论 |
|---|---|---|---|---|
| **等待器 + 后台通知唤醒** | ✅ | ✅ 进程退出即消失，压根没有 job | 低（AI 在自己会话里干活） | **选用** |
| 会话内 cron 自唤醒（`/loop` 类） | ✅ | ❌ 要显式注册与删除 job | 低 | 落选：约束 2 变成额外负担 |
| 系统 crontab + 无头 `claude -p` | ✅ 且可关电脑 | ❌ crontab 行残留 | **高** | 落选：撞反目标 ❌；留 `--unattended` 开关不进默认 |

选等待器的决定性理由：它是唯一同时满足"全自动"和"无 job 残留"的形状。约束 2 在这里**由构造方式自动成立**，而不是靠代码小心维护——不需要"删除定时任务"这段逻辑，因为没有定时任务可删。

## 四、隔离原则：现有功能不被污染

需求方的核心诉求。四条：

1. **现有实现零 diff**——`produce.sh` / `consume.sh` / `sync-index.sh` / `watcher.sh` 与 start/set/get/consume 四个 SKILL.md 全部不改（`clear/SKILL.md` 是唯一被放行的，见 §十一）；`install.sh` 不新增 hook，内容只被 P0-6 放行一处（注册版本号改取 `package.json`）。新逻辑全在新文件。
   - 追加放行一处（需求方 2026-12-07 指令，见 §十一 与 `test/isolation.test.sh` 豁免记录 9）：`sync-index.sh` 加"内容闸门 + 上一版 `.index.bak`"。它守的是 v2 自身的资产安全（一次拼串错误就把注册表清成 0 字节），与接力无关；接力依旧不得使用它写 `index.json`。其余三个脚本仍严格零 diff。
2. **不写 index.json**——`sync-index.sh` 是整文件覆盖写（`printf > tmp; mv`，无锁无 CAS）。豁免记录 9 给它加的是"内容形状闸门 + 上一版备份"，不改变"后写整体覆盖前写"这件事，接力若也走"读 index → 改 → 整体写回"，仍会把 `get`/`clear` 依赖的 index.json 打烂。接力状态独立存 `relay.json`。
3. **不走 topics 队列**——接力指令若写进 `topics/{token}.{platform}/queue/`，claude 的 UserPromptSubmit hook 会把"请修改 /api/x"当对端摘要注入用户正在进行的**无关会话**。这条不是洁癖，是正确性要求。
4. **原有 pull / push 模式互不感知**，可并行使用。

**唯一例外**：现有 `clear` 的全量模式不认识 relay 命名空间，人工"清空全部"会残留 `relay.json`。处理方式见 §十一（给 clear 全量模式加一行，或由 `auto --wipe` 承担，二选一）。

## 五、数据结构

```
{blackboard}/
├── relay.json                          # 投影：当前状态，可从日志重建
└── relay/{token}/
    └── log/000000007.json              # 流痕：append-only，写完不可变
```

### relay.json（投影）

```json
{
  "version": 1,
  "relays": {
    "report": {
      "status": "handoff",
      "owner": "claude",
      "verifier": "claude",
      "turn": "oc",
      "seq": 7,
      "round": 3,
      "maxRounds": 12,
      "createdAt": "2026-12-03T10:00:00+08:00",
      "updatedAt": "2026-12-03T10:20:31+08:00",
      "participants": {
        "claude": { "role": "owner", "phase": "waiting", "lastSeenSeq": 7,
                    "joinedAt": "…", "updatedAt": "…" },
        "oc":     { "role": "peer",  "phase": "working", "lastSeenSeq": 5,
                    "joinedAt": "…", "updatedAt": "…" }
      }
    }
  },
  "tombstones": [
    { "token": "login-fix", "wipedAt": "…", "wipedBy": "claude",
      "rounds": 5, "finalStatus": "approved" }
  ]
}
```

参与者记录**不存 waiter 进程号**（Task 6/7 修订，原稿写的 `waiterPid` 已删）：waiter 被 kill -9 或崩溃时
来不及清投影字段，于是"投影里有个 pid"既可能是假的（pid 已回收给别人的进程，wipe 照它杀就误杀），
也可能藏着一个真活着的孤儿（wipe 看不到它，直接违反约束 2）。唯一的真相是 waiter.sh 自己用
`trap EXIT` 维护的 `relay/{token}/.waiter-<platform>.pid`：写它的只有 waiter 本人，wipe 删整目录时连带
清掉，投影里再存一份只会是两个会互相说谎的副本。

### log/{seq}.json（流痕，一条记录承载一次事件）

```json
{
  "seq": 7, "at": "2026-12-03T10:20:31+08:00",
  "actor": "claude", "kind": "msg", "to": "oc",
  "round": 3, "from": "handoff", "to_status": "handoff",
  "text": "需 GET /api/list?kw= 支持前缀匹配，返回 items[]"
}
```

**统一 9 键**：每条记录都带 `seq/at/actor/kind/to/round/from/to_status/text` 这 9 个键，不适用的填空值（`join` 的 `to` = 自己、`text` = `""`；`approve` 的 `to` = `""`）。读侧只需一套解析，不需要按 `kind` 分支猜键名——这是 `check`/`status`/`rebuild` 能共用一个重放器的原因。

`kind == "join"` 且**首次建条目**的那条记录额外带 3 个键：`turn`、`verifier`、`maxRounds`。原因是条目创建信息在日志里没有别的载体，少了它们，`rebuild` 重放出来的条目就丢终验方与轮次上限。后入者不夺柄，因此它们的 `join` 记录不带这 3 个键。

`kind` 全集（8 种）：

| kind | 产生于 | 含义 |
|---|---|---|
| `join` | `auto {token}.{platform}` | 参与登记 |
| `msg` | `auto --post` | 留言 + 交柄给 `to` |
| `approve` | `auto --approve` | 终验通过 |
| `reject` | `auto --reject` | 终验打回 + 交柄给 `to` |
| `timeout` | `auto --stop` / 超时计数 | 等待超时事件 |
| `blocked` | 任一闸触发 | 转终态阻塞，等人介入 |
| `exit` | 读到终态后 | 本方确认退出接力 |
| `phase` | `auto --phase` | 阶段进度快照（不参与介入判据） |

**为什么留言和流转合成一条流**：两条流要各记各的水位，"我读到哪了"变成两个变量，是未来 bug 的温床。单一 `seq` 水位 + `kind` 标签，介入判据退化成一句话（见 §六）。

### 事件溯源性质

**日志为准，投影可重建。** `log/*.json` 写完不可变；`relay.json` 只是投影，若被争抢写坏，`auto --rebuild` 重放日志即恢复。这比给可变文档上悲观锁可靠。

**并发写必须解决，不能照抄 produce.sh。** `produce.sh:92-93` 的取号是 `while (exists(id)) id+=1` 后 `renameSync`——两个并发写者能同时通过探号检查，而 `rename` 会**静默覆盖输家**。对 push 模式（`set` 串行、单会话投递）这个竞态窗口小到可以接受，但接力的本质是**双方同时想留言**，正好撞在窗口上；一旦丢一条流痕，水位与 `turn` 全部错位，接力静默卡死。

因此 relay 写入路径是：

```
1. mkdir relay/{token}/.lock        ← POSIX 原子；占用则退避重试；mtime > 10s 视为死锁抢占
2. 目标文件用 O_EXCL 创建：fs.writeFileSync(f, data, { flag: "wx" })
   → 已存在直接抛 EEXIST，seq+=1 重试。不存在"覆盖"这条路
3. 同一次锁内更新 relay.json 投影（读→改→tmp/mv）
4. rmdir .lock
```

即：**取号靠 O_EXCL 保证不覆盖，靠 mkdir 锁保证 `seq` 与投影一致**。日志区与投影在任何时刻都不会出现"两条同 seq 的记录"或"投影 seq 落后于日志"。

## 六、状态机与介入判据

```
idle ──全员join──> running ──post交柄──> handoff ──接手干活──> running   ← 接力主循环
                     │                       │
                     │                       └─post --submit─> verifying
                     │                                            │
                     │                          approve ──> approved ──┐
                     │                          reject  ──> handoff    │
                     └─ 任一闸触发 / auto --stop ──> blocked ────────> wipe
                                                          (人确认后)
```

- `status` 枚举：`idle | running | handoff | verifying | approved | blocked`
- `participants.*.phase` 枚举：`idle | working | waiting | done | exited`
- `--post` 不带 `--submit` → `status=handoff, turn=<to>`；带 `--submit` → `status=verifying, turn=verifier`（"我这侧做完了，交终验方"）
- `--approve` / `--reject` 仅当 `actor == verifier && status == verifying` 合法
- **写侧同样校验持柄**：`--post` / `--submit` 要求 `actor == turn`，否则拒绝并返回 `ERR=not_your_turn`。闸 1 若只约束读侧，非持柄方仍能抢着留言、把 `turn` 覆盖掉，正在干活那位的留言就丢了
- **水位由 `--ack` 推进**：`relay.sh` 是 `relay.json` 唯一写者，`waiter.sh` 只读不写。AI 读完流痕后必须 `auto --ack`（`--post` 隐含一次 ack）把 `lastSeenSeq` 推到当前 `maxSeq`；不 ack 则判据永远重新满足，AI 会对同一条留言反复开工——这是接力版死循环最常见形态
- **终态不可回退**：进入 `approved` / `blocked` 后，任何写日志请求一律拒绝。防"擦完又被写回来"。

### 介入判据（确定性，不靠约定）

```
我该动手 ⟺ status ∈ {handoff, verifying}
         && turn == 我
         && maxSeq > my.lastSeenSeq
         && 区间 (my.lastSeenSeq, maxSeq] 内存在一条 kind ∈ {msg, reject}
            且 (kind == reject || to == 我) 的记录
```

**为什么是"区间内存在"而不是"看尾部那一条"**（2026-12-03 Task 3 评审实测改定的判据）：只看尾记录会造出一条真实的死链，而它恰好是约束 1 的反例。复现：`claude join`(1) → `oc join`(2) → `claude post --to oc`(3) → 第三方 `bob join`(4)。此时 `oc check` 的尾记录是 `kind=join`，判据不成立 → `REASON=no_new`；oc 只会 ack，把水位一口气推到 4，**那条给它的留言 (3) 就此永久遮蔽**，而其他方全部 `not_my_turn`，没有人会再动——§二 自己点名的"无人继续的死链"由判据自身制造，不需要任何损坏。同一形状也能由 0 字节尾文件触发。区间扫描把"我还没读到的、给我的事"这件事定义完整，`TAIL_KIND`/`TAIL_TO` 仍如实回显尾记录（给人看的现场），只是不再参与判定。

扫描方向从 `maxSeq` 往回退到 `lastSeenSeq+1`，命中即停（正常情况第一条就命中，成本与尾记录读同阶）。

### 全景时序

```
 claude (owner/verifier)              黑板                    oc (peer)
 auto report.claude  ──────────────> relays.report 建条目     auto report.oc ──────>
                                     owner=verifier=claude    participants.oc 登记
                                     turn=claude running        log #2 join
   auto --post "前端已改,需 GET /api/list?kw=" ──> log #3 msg to=oc, turn=oc
        │                                          │                   │
   起 waiter(后台) ─────────────────────────────> 5s 采样 <───────── 起 waiter(后台)
        │  闲置                                    │  tail: to==oc ────┘
        │                                          │        oc waiter 退出 码1
        │                                          │   校验 turn==oc 通过
        │                                          │   读 #3 → 改接口 → 自测
        │                                          │   auto --post --submit "接口就绪"
        │                                          │     → log #4, status=verifying, turn=claude, round=2
   waiter 退出 码1 <───────────────────────────────┘
   联调发现问题 → auto --reject "kw 未 encode" → log #5, turn=oc, status=handoff
        │                                          │   oc 修 → auto --post --submit → log #6, round=3
   waiter 退出 码1 → 联调通过 → auto --approve → log #7, status=approved
        │                                          │
        │              各方 waiter 退出 码3 → phase=exited，不再自唤醒
   owner 延时确认（≤120s）：全员 exited 或 seq/status 无变化 → auto --wipe
```

## 七、命令接口：`/share-task:auto`

参数解析复用 README §4.1 的点号地址规则（1 参含点按最后一点拆 / 2 参旧格式）。**后缀始终是自己**，与 `start report.oc` 同义。多方参与 = 各方各自执行一次 `auto {token}.{platform}`，延续"注册即参与"，无需列举谁参与。

**§4.1 的"0 参回落 lastToken+lastPlatform"规则对本命令不适用**——这是有意的例外：`auto` 免参必须**严格只读**。若免参沿用上次的 token 隐式 join，就会出现"任务已 wipe、用户随手敲一个 `auto` 又把条目重建出来"的复活事故（约束 3 被反向击穿）。要加入任务必须显式带地址。

| 调用 | 作用 |
|---|---|
| `auto {token}.{platform}` | 发起 / 加入自动任务；登记参与方（幂等） |
| `auto {token}.{platform} --verifier {platform}` | 发起时指定终验方（缺省 = 发起方兼任） |
| `auto {token}.{platform} --max-rounds N` | 发起时设轮次上限（缺省 12） |
| `auto`（免参） | **只读**状态视图：参与方计数、各方阶段、当前持柄方、最后流痕、我的水位（不写任何文件） |
| `auto --post "…"` | 留言 + 交柄（缺省轮流，`--to` 覆盖） |
| `auto --post "…" --submit` | 留言 + 提交终验 |
| `auto --approve` / `auto --reject "…"` | 终验通过 / 打回 |
| `auto --phase working\|done` | 更新自己阶段（长活儿中途留痕） |
| `auto --log [N]` / `--log --all` | 倒序看流转史（缺省 20 条） |
| `auto --rebuild` | 重放日志重建投影 |
| `auto --stop` | 急停本方 waiter，标 blocked |
| `auto --wipe` | 擦除本任务接力数据（见 §十） |

状态视图输出样例：

```
自动任务 report  |  参与 2 方  |  状态 handoff  |  轮次 3/12
  claude  owner   waiting   已读到 #7
  oc      peer    working ★ 已读到 #5          ← 当前持柄：oc
最后流痕  #7 claude → oc | msg | 需 GET /api/list?kw= 支持前缀匹配
```

## 八、脚本接口

```
relay.sh  <blackboard> <token> <platform> <subcommand> [args]
          # relay.json 与 log/ 的唯一写者；mkdir 锁、取号、水位推进集中在此
          subcommand: join | post | submit | approve | reject
                      | ack | phase | status | log | rebuild | wipe
          输出单行机器可读结果（KEY=VALUE），AI 据此决定下一步

waiter.sh <blackboard> <token> <platform> [--interval 5] [--timeout 540]
          # 带退出条件的后台轮询器；除自己的单实例 pid 文件外不写黑板、不改投影
          # --parent-pid N：N 不存在即自杀退出，防宿主 CLI 退出后留孤儿
          # 退出前必须往 stdout 打一行（见下"退出摘要"）
```

### waiter 退出码契约（★ 整个 SKILL.md 指令模板的骨架）

| 码 | 含义 | AI 必须做什么 | 可否重启 waiter |
|---|---|---|---|
| 1 | 有该我看的流痕（判据成立） | `--ack` → 读区间 `(MY_SEQ, MAX_SEQ]` 内该我看的流痕（Task 9 校正：不是"尾部那一条"，判据是区间存在，见 §六）→ 干活 → `--post` → 重启 | ✅ 必须重启 |
| 3 | 终态到达（`approved` / `blocked`） | 写 `--phase exited`，然后**停手** | ❌ 禁止 |
| 4 | 本轮超时，无新流痕 | 记一次 timeout；连续 <3 次→重启，≥3 次→`--stop` | ⚠️ 有条件 |
| 5 | 条目/日志区已消失 | **立刻停，不解释、不重启、不重建** | ❌ 绝对禁止 |
| 6 | 同平台已有 waiter 在跑 | 停手，说明已有实例；**不得**再起一个 | ❌ 禁止 |
| 2 | 参数或黑板配置错误 | 报错给人，不自动恢复 | ❌ 禁止 |

原稿写的"1 之外均不得重启"与超时分支自相矛盾，以此表为准：`4` 是**有界**可重启，`1` 是无条件可重启，`3/5/2` 一律不可。全表只有一个例外出口，就是码 1 和码 4(<3)，因此接力必然在 `maxRounds` 内收敛。

码 3 / 码 5 下"谁标 `phase=exited`"：**码 3 由 AI 显式 `--phase exited` 标**（owner 靠它判断全员退出）；**码 5 无人标**——条目已经没了，无处可写，这也是它作为终局的证据。

### 退出摘要（由 §二 的实测结论倒推出来的硬要求）

```
RELAY_EXIT=<码> TOKEN=<token> PLATFORM=<p> REASON=<check 的 REASON> ROUND=<n>/<max>
```

通知摘要只带退出码，不带 stdout，也看不出是哪个 token。缺这一行时，唤醒后的 AI 必须再跑一次 `check` 才能定位现场——多一次进程、多一个可能读到不同状态的窗口。有了这一行，读一次输出文件即可决策，且 `REASON` 直接对上 §八 表格的动作列，SKILL.md 的模板就是"按码分支、按 REASON 取细节"。`--confirm-exited` 模式下同样打这一行（`REASON` 取 `all_exited` / `waiting_peers`）。

waiter 原本的默认 `--timeout 600` 与宿主对后台命令的 10 分钟强停线**重合**，等于把"谁结束这一轮"交给宿主：宿主强停不产生摘要行，AI 拿到的通知与真实超时无法区分。所以默认值下修为 **540s**，让 waiter 自己先到点返回码 4；SKILL.md 必须把"重挂 waiter"写成显式动作，否则链条会静默断在这里——这比任何一道闸都更像真实的死循环反面（活循环的对偶：无人继续的死链）。

`waiter.sh` 每轮检查顺序（顺序即优先级）：**条目是否存在 → status 是否终态 → 是否有我该看的流痕**。条目不存在排第一，是为了让"擦黑板"成为最强急停信号。

## 九、防死循环六道闸

```
                    waiter.sh 后台运行
             （5s 采样 · 硬超时 540s · mkdir 锁单实例）
                              │
        ┌─────────┬───────────┼────────────┬──────────┐
      码1       码3         码4          码5        (无)
    有新流痕   终态到达     超时         条目消失    继续挂起
        │        │            │              │
        ↓        ↓            ↓              └──> 静默退出，绝不重启 ★急停
   校验turn  标phase=     连续TIMEOUT
   ==我?     exited        计数+1
    ├否 →    不再启动         ├ <3 → 重启 waiter（受 maxRounds 封顶）
    │  auto --ack             └ ≥3 → auto --stop → status=blocked
    │  后继续挂起 ★闸1防抢跑
    └是 ↓
   读区间内该我看的流痕 → 干活 → --phase done
        ↓
   auto --post → round+1 → relay.sh 写前检查：
        ├ actor != turn          → ERR=not_your_turn ★闸1写侧
        ├ round > maxRounds      → status=blocked ★闸3
        ├ 指纹与上条同向重复      → status=blocked ★闸4
        ├ status ∈ 终态          → 拒绝写入      ★闸5
        └ 通过 → 写 log + 推进 turn → 重启 waiter
```

| # | 闸 | 机制 | 兜住什么 |
|---|---|---|---|
| 1 | **令牌单写权** | 读侧：`turn==我` 才动手，否则只 `--ack` 推进水位；写侧：非持柄方 `--post` 直接拒绝 | 自问自答、双方同时改、抢柄覆盖留言 |
| 2 | **租约即条目** | 条目/日志区被删 → 退出码 5 → 码 3/5/2 永不重启（§八表） | 逻辑写错时仍可外部急停；**最硬的一道** |
| 3 | **轮次上限** | `round` 计数，超限 → `blocked`。只在 `post` 路径判定：`round` 由交柄的 msg 痕涨，进 `verifying` 必经一次 `submit`，所以 `submit↔reject` 来回每圈都在计轮，闸不会绕开；给 `reject` 再加一道判定反而会**吞掉终验方的打回理由**（判 `round+1` 却不涨 `round`，痕文本与痕的 `round` 字段自相矛盾） | 无限来回 |
| 4 | **ping-pong 指纹** | 同方向连续 2 次 `text` 的 hash 相同 → `blocked`。序列只取 `kind=msg`（`reject` 正文不入序列：同一句理由打回两次是常态）；倒扫**遇到读不出的记录即判"不重复"**——写侧误判的代价是终态、只能人工 wipe，漏判只多走一跳且由闸 3 兜住，这与读侧 `pendingInWindow` 跳过脏记录（为不丢活）方向相反，是故意的 | 内容没推进的空转 |
| 5 | **终态不可回退** | `approved`/`blocked` 后拒绝一切**写流痕**；终态下只豁免 `ack` 推水位与 `phase exited`——`ack` 是纯投影写（不碰 `status/turn/round`、不落痕），`phase exited` **会落一条 `kind=exit` 痕**（收尾要靠它数人）但同样不碰 `status/turn/round`。见 §六、§八码 3 | 擦完被复活 |
| 6 | **单实例锁 + 父进程探活** | `relay/{token}/.waiter-{platform}.pid` 起前探活；`--parent-pid` 宿主已退出即自杀 | 同平台多会话重复接力；宿主 CLI 退出后的孤儿 waiter |

孤儿窗口上限 = `--timeout`（默认 540s）：即便 CLI 退出时后台子进程未被回收，waiter 最迟 9 分钟自行消失（刻意留在宿主 10 分钟强停线之前，见 §二 实测记录），且期间没有 AI 会话消费它的通知 → 不会推进任何状态。满足约束 2（无残留 job）。

锁用 `mkdir`（POSIX 原子，含 macOS），**不用 `flock`——macOS 没有 flock**。

## 十、终态与擦黑板

```
auto --wipe {token} [--all]   （全程持 relay/{token}/.lock mkdir 锁）
  1  确认 status ∈ {approved, blocked}；非终态 → 拒绝（防误擦进行中的任务）
     blocked 且未带 --force → ERR=confirm_required + ROUNDS + LAST（现场摊给人看，一条都不删）
  2  杀 relay/{token}/.waiter-*.pid 记录的 waiter        ← 按文件名扫，不按 participants 名单：
     名单会漏掉"起了 waiter 却没 join"的平台，那正是约束 2 最怕的残留形状
  3  删投影条目 relays.{token}，写 tombstone             ← { token, wipedAt, wipedBy, rounds, finalStatus }
  4  rm -rf relay/{token}/                              ← 整目录：log/ + .lock + .pid 一次带走
  5  --all 时连带删 {token}/*/ 摘要区与 topics/{token}.* 队列
  6  输出已删清单，供人核对
```

步骤 3、4 的顺序与原稿对调（Task 7 实施裁定）：`writeProjection` 要靠 `.lock` 仍在来断言"我确实持锁"
（§九 的并发守卫），先删锁会让那次写响亮失败。对调后最坏情况变成"条目已摘、目录还在"的孤儿日志区，
这条路径由 wipe 的**崩溃复原**分支收尾：条目不存在 + 有 tombstone + `log/` 还在 → 补删目录并回显
`NOTE=residue_cleaned`。三个条件缺一不可——只有"没擦过却丢了条目"的现场不能删日志（日志是唯一真相，
那种情况该跑 `rebuild`），否则 wipe 会把一个还在跑的活悄悄销毁。

**删除边界（已拍板）**：默认**只擦 relay 命名空间**，守住 §四"三套命名空间互不感知"；`--all` 才越界带走摘要区与 topics 队列，对齐"删除整个任务"的字面要求。默认不越界的理由是同一 token 可能还在跑普通 push/pull，误删别人数据比留一份摘要严重得多。

要点修订（原稿三处漏洞）：

- **删整目录而非只删 `log/`**：`relay/{token}/` 下还有 `.waiter-*.pid` 与 `.lock`，逐个删必然漏，漏了就违反约束 2（残留锁与 pid 文件）。
- **不会"边删边有人写"**：waiter 锁内第 1 步就要求已进终态，而终态下写侧一律拒绝（闸 5），所以 racing `--post` 根本写不进来，也就不存在"被拒的 post 重新 mkdir log/"。删除在锁内完成，与任何并发 waiter 互斥。
- **`relay.json` 不由 wipe 删除**：原稿"relays 为空即删 relay.json"会顺手把刚写的 tombstone 删掉——而 tombstone 的用途恰恰是拦住迟到 `join` 重建条目。`relay.json` 只由 `clear` 全量模式删除。
- **tombstone 拦的是新建条目那一条路**：`join` 只在"投影里没有本 token 条目"时才查案底，命中即 `ERR=resurrect_denied`（已存在的条目说明没擦过，重复 join 本来就走幂等分支）。上限 20 条滚动淘汰最旧的，所以极端情况下老 token 若干次擦除后仍可复用——要的是"别悄悄复活"，不是"永久拉黑"。

tombstone 只含元信息、不含留言正文，不算污染黑板。

**自动擦除路径（approved）**：`--approve` 后 owner 起一次 `waiter --confirm-exited --timeout 120`；全员 `phase=exited` 或超时且 `seq`/`status` 无变化 → 判定可清理 → 自动 wipe。**超时是"对端已死"的证据，而不是继续等下去的理由**——这是约束 1 与约束 3 的交点。

"全员"按 `participants` 的**键数**算（一个平台最多登记一次，重复 `--phase exited` 不会虚增分子），且**键数为 0 时不算齐**——一个参与方都没登记就放行 wipe，等于把"没人确认"当成"所有人都确认了"。

**`blocked` 的擦除路径**（原稿缺失，导致非 approved 出口全都违反约束 3）：`blocked` 不自动擦，需人显式 `auto --wipe {token}` 并二次确认；确认文案必须带 `rounds` 与最后一条流痕，让人看清"卡在哪"再决定删不删。选这个而不是自动擦，是因为 `blocked` 意味着任务没做完，自动擦会销毁排查现场。

## 十一、改动文件清单

| 文件 | 动作 | 说明 |
|---|---|---|
| `skills/auto/SKILL.md` | 新增 | 唯一命令入口 |
| `scripts/relay.sh` | 新增 | CLI 外壳：参数解析、`mkdir` 锁、信号与退出码 |
| `scripts/relay-core.cjs` | 新增 | 状态机原语，relay.json 唯一写者（从 relay.sh 的 `node -e` 抽出以便 `node --check` 与 diff 可读；必须 `.cjs`，因为 `package.json` 是 `"type": "module"`） |
| `scripts/waiter.sh` | 新增 | 带退出条件的后台轮询器 |
| `references/relay-protocol.md` | 新增 | 协议规范 + oc/qodercli 接入模板 |
| `README.md` | 小改 | 加一节 + 命令速查一行 + 目录树 |
| `skills/clear/SKILL.md` | **+2 行** | 全量清除时顺带删 relay 命名空间（已拍板：加）+ 首段范围句同步 |
| `package.json` | 版本号 | 1.1.0 → 1.2.0（`.claude-plugin/plugin.json` 没有 version 字段，不动） |
| `install.sh` | **P0-6（自动补）** | 注册进 `installed_plugins.json` 的 `version` 从硬编码 `1.1.0` 改为读 `package.json`，否则升版后装出来的插件被登记成旧版本 |
| `scripts/sync-index.sh` | **追加放行（2026-12-07，不属于接力实施）** | 入参 `$#` 检查 + 内容闸门（空/非法 JSON/缺对象 `tasks` 一律拒写）+ 覆盖前 `.index.bak`；落盘手法与 schema 未变。基线换值见 `test/isolation.test.sh` 豁免记录 9 |
| `scripts/reaper.sh` | **新增（2026-12-07 需求方指令，不属于接力实施）** | 黑板定长回收：done/ 14d、failed/ 90d、无引用摘要 90d、全空 topic 骨架 30d、崩溃临时残留 1h。三条硬判据——号头保护（id 最大的消息永不单独删，否则 `produce.sh` 现扫取号会回退重号）、queue 默认不动（`--queue-days` 显式开启也只是移入 failed/ 标注死因，不直接删）、消息体读不出时本轮跳过摘要回收（证不出"无引用"就不删）。永不出黑板根目录、永不写 index.json/relay |
| `test/reaper.test.sh` | 新增 | 34 条断言钉上述判据：`--dry-run` 用整树 sha256 指纹证零副作用；index/relay 隔离；幂等；非法 topic 名只 WARN；夹具形状对齐 `produce.sh` 真实产物（数字 id + 相对黑板的 summaryFile + 无冒号时区） |
| `skills/clear/SKILL.md` | 追加 `--reap` 模式（Phase 2D） | 用的正是 §四.1 预先放行的那个文件；`--compact` 的既有语义（一刀切删归档、不动 queue）一字未改，`--reap` 是它的分级版本 |
| `package.json` | 版本号 | 1.2.0 → 1.3.0（reaper 与 sync-index 闸门都是向后兼容的新增能力） |

**改到现有文件的地方只有两处**：`clear/SKILL.md` 全量模式加删 relay 命名空间的说明（+2 行），以及 `install.sh` 的 P0-6 版本号取值（仅这一行来源变更，hook 注册与其余逻辑不动）。其余 4 个 SKILL.md（start/set/get/consume）与 4 个既有脚本严格零 diff——`test/isolation.test.sh` 的 (d) 块按内容 md5 + mode 钉住它们，`install.sh` 的基线改值走该文件里记录的豁免流程。
> 上句在 2026-12-07 之后有一条例外：`sync-index.sh` 按上表追加放行（豁免记录 9），守的是 v2 资产安全而非接力需求；`produce.sh` / `consume.sh` / `watcher.sh` 与四个 SKILL.md 仍是零 diff。同日的回收工作没有触碰冻结面：`reaper.sh` 与 `reaper.test.sh` 是新文件，挂载点 `clear/SKILL.md` 本就是唯一被放行的那个。

### 已拍板项

- **`clear` 加 1 行**（需求方确认）：全量模式 `rm -f relay.json && rm -rf relay/`。注意**只在全量模式加**——`clear {token}.{platform}` 是平台粒度，relay 是 token 粒度，条目级 clear 不该顺手删掉别人的整个接力现场。
- **`wipe` 删除边界**（需求方确认）：默认只擦 relay 区，`--all` 连带摘要区与队列。见 §十。

### 多方（>2）语义（我的裁定，两方场景不受影响）

目标写的是"两个（或多个）"，但 N 方会让"缺省轮流"变成需要额外规则。v1 取最保守形状：

- `--post` 在两方时可省 `--to`（自动给对方）；**≥3 方时 `--to` 必填**，缺省轮流在三方场景下没有正确答案
- `round` 按**一次交柄**计数（不按完整循环），N 方下上限语义才稳定
- `--approve` 要求 `verifier` 显式指定过；`--wipe` 只在**全员 `phase=exited`** 后执行
- `turn` 仍是唯一持柄者——N 方也不放宽，这是闸 1 的根基

## 十二、留给实施者自行决定的

- `waiter.sh` 采样实现细节（`find` 计数 vs 目录 mtime），只要满足"毫秒级、静默、无依赖"
- `relay.sh` 的 KEY=VALUE 输出字段名，以 SKILL.md 里 AI 好解析为准
- `--phase` 粒度：至少支持 `working/done`，更细的阶段名交给使用者
- 指纹算法（`cksum`/`md5` 首段皆可），要求是同一平台内稳定

## 十三、验收方案

按"约束优先"排序，逐条要有可复现证据：

1. **双端接力 e2e**：claude + oc 两个真实会话，`auto report.claude` / `auto report.oc` → 各 2 轮 `--post` → `--approve` → 观察双方 waiter 各自码3 退出、owner 自动 wipe、`relay.json` 只剩 tombstone
2. **急停有效性**：接力中途人工 `rm -rf relay/report/log/` → 两个 waiter 均 ≤6s 内码5 退出且不重启
3. **不死循环**：`--max-rounds 2` 后继续 `--post` 3 次 → 第 3 次落 `blocked` 且 waiter 全部退出
4. **ping-pong 拦截**：同方向连续两次完全相同 `--post` → 第二次即 `blocked`
5. **对端永久沉默**：一方 join 后 kill 掉其 waiter，另一方 → 连续 3 次 timeout → `blocked`，不无限等
6. **投影可重建**：手工把 `relay.json` 的投影改坏（seq 落后、phase 错乱）→ `auto --rebuild` 依日志完全复原
7. **不被污染**：接力运行期间，在 claude 正常会话里做无关对话 → 上下文里**不得**出现接力留言（验证 §四第 3 条）；`get`/`consume`/`set` 行为与改动前逐字节一致
8. **抢柄不丢言**：非持柄方 `--post` → 返回 `ERR=not_your_turn` 且日志无新增、`turn` 未变
9. **不 ack 不放行**：收到码 1 后跳过 `--ack` 直接重挂 waiter → 同一 seq 反复命中，证明 ack 是水位推进的唯一入口
10. **孤儿自灭**：起 waiter 后 kill 宿主 shell（`--parent-pid` 指向已死进程）→ waiter ≤1 个采样周期自杀，无残留 pid/lock 文件
11. **并发真不丢写**：两方同一秒各 `--post` → `seq` 连续无重复且两条俱在（验证 §五 O_EXCL + mkdir 锁，而非 rename 覆盖）

## 十四、决策记录

评审后仅剩的两条外部决策，需求方已拍板：

| 决策 | 结论 | 落点 |
|---|---|---|
| `wipe` 删除边界 | **默认只擦 relay 区**（`relay/{token}/` + 投影条目）；`--all` 才连带 `{token}/*/` 摘要区与 `topics/{token}.*` 队列 | §十 |
| `clear` 是否认识 relay | **加 1 行**：全量模式 `rm -f relay.json && rm -rf relay/`；条目级 `clear {token}.{platform}` 不加（平台粒度 ≠ token 粒度，不该顺手删别人整个接力现场） | §十一 |

选"默认不越界"的理由：同一 token 可能同时在跑普通 push/pull，误删别人的摘要比"残留一份自己的摘要"严重得多。想一次删干净有显式 `--all` 出口，且它同样要求已进终态。

## 十五、我自己拍的板（需求方未指定，按判断裁定，可推翻）

- **终验方与 owner**：发起方默认兼任两者，`--verifier {platform}` 可拆开
- **`--post` 缺省收件人**：两方时自动给对方；≥3 方必须显式 `--to`
- **默认阈值**：`maxRounds: 12`、waiter `--interval 5`、`--timeout 540`（刻意低于宿主 10 分钟强停线）、连续 3 次 timeout 转 blocked、锁死亡判定 10s、confirm 窗口 120s
- **多方语义**：见 §十一
- **`--unattended`（无头 CLI 代跑）**：只在文档里记为将来开关，v1 **不实现**——撞反目标 ❌
- **tombstone 保留上限**：最多 20 条，超出滚动删除最旧（防 relay.json 无界增长）
- **日志保留**：`log/` 不设 TTL，随 wipe 一次性消失（接力日志的价值只在任务进行中）
- **`--log` 缺省条数**：20，倒序
