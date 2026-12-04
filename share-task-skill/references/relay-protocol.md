# 自动接力跨平台协议（OpenCode / QoderCLI / Claude Code）

> 适用对象：**任何**想加入一块共享黑板上做自动接力的 AI CLI 平台，尤其是没有 hook、由"指令驱动"的 OpenCode（`oc`）/ QoderCLI（`qodercli`）。
> 对应设计：`docs/2026-12-03-auto-relay-design.md`（本文引用其章节号；冲突处以设计与脚本内注释为准）。
> 姊妹文档：`references/cross-platform-protocol.md` 讲 **push/pull（摘要投递与消费）**，本文讲 **relay（交柄接力）**。两者共用同一块黑板、互不感知（§四）。
> 会话侧入口是 `/share-task:auto`（`skills/auto/SKILL.md`）；本文是它下面的**线协议规范 + 外平台接入模板**，把整段贴进对方平台的全局指令文件即可，不需要读源码。

本文定义四件事：

1. **数据规范**：`relay.json` 投影字段表（§二）、流痕记录与 8 种 `kind`（§三）
2. **判据规范**：介入判据、回合归属、水位语义（§四）—— 外平台自己实现 waiter 时必须照抄这一节
3. **命令与错误面**：`relay.sh` 的 13 个 verb、成功 `KEY=VALUE`、写侧 `ERR=` 与读侧 `REASON=` 两个命名空间（§五、§六）
4. **唤醒与退出码**：`waiter.sh` 契约 + 两档接入模板（§七～§九）

约定：下文 `<PLUGIN_ROOT>` = 插件源码目录（本机或 clone 均可），`$BB` = 黑板绝对路径。**所有命令一律用 `bash` 跑，且路径必须加引号**（黑板路径可能含空格或中文，已有回归测试覆盖）。本文每条命令与输出都是在 macOS 自带 **bash 3.2.57** + node v24.13.0 上实测转录，不是设想。

## 〇、前置约定

| 项 | 值 |
|---|---|
| 黑板路径来源 | `<PLUGIN_ROOT>/skills/start/config.json` 的 `blackboard` 字段；`relay.sh` / `waiter.sh` **自己不读配置**，黑板路径是**第一个位置参数** |
| 本平台身份 | `config.json` 的 `platform` 字段；点号地址里的后缀（`auto report.oc` = 我是 oc） |
| 运行依赖 | bash（3.2 即可）+ node（JSON 解析，见 §十）；**零第三方依赖**：不用 jq、不用 flock（macOS 无 flock，锁用 `mkdir`） |
| 唯一写者 | `scripts/relay.sh` → `scripts/relay-core.cjs`。任何平台**不得**直接编辑 `relay.json` 或 `relay/*/log/*.json` |
| 只读轮询者 | `scripts/waiter.sh`：除自己的 `relay/{token}/.waiter-<platform>.pid` 外不写黑板、不改投影 |
| 平台数量 | 接力至少 **2 个参与方**；单人会被拒（`ERR=no_peer` / `ERR=solo_relay`） |

## 一、命名空间与文件布局（§五）

```
{blackboard}/
├── relay.json                          # 投影：当前状态，可从日志重建（+ tombstones）
└── relay/{token}/
    ├── log/000000003.json              # 流痕：append-only，写完不可变，9 位零填充 seq
    └── .waiter-{platform}.pid          # waiter 单实例锁（闸 6），由 waiter 自己维护
```

与 push/pull 的三套命名空间**互不感知**：接力**永不写 `index.json`、永不碰 `topics/`**（§四）。因此同一 token 上可以并行跑普通 `set`/`get`/`consume`，接力期间它们的行为与没有接力时一致。

## 二、`relay.json`（投影）字段表

实测原文（`{blackboard}` = 临时黑板）：

```json
{
  "version": 1,
  "relays": {
    "report": {
      "status": "handoff",
      "owner": "claude",
      "verifier": "claude",
      "turn": "oc",
      "seq": 3,
      "round": 1,
      "maxRounds": 12,
      "createdAt": "2026-12-04T11:11:28+0800",
      "updatedAt": "2026-12-04T11:11:29+0800",
      "participants": {
        "claude": { "role": "owner", "phase": "waiting", "lastSeenSeq": 3,
                    "joinedAt": "2026-12-04T11:11:28+0800", "updatedAt": "2026-12-04T11:11:29+0800" },
        "oc":     { "role": "peer",  "phase": "waiting", "lastSeenSeq": 2,
                    "joinedAt": "2026-12-04T11:11:28+0800", "updatedAt": "2026-12-04T11:11:28+0800" }
      }
    }
  },
  "tombstones": []
}
```

| 字段 | 类型 | 写入者 | 说明 |
|---|---|---|---|
| `version` | number | `relay-core.cjs` | 恒 `1` |
| `relays.{token}` | object | 首次 `join` | 键 = 任务口令；**token 不能含 `/`、不能以点开头、不能是 `__proto__`**（会撞 `relay/{token}/.lock` 等系统名，入参一律退码 2） |
| `.status` | enum | 各写动词 | `idle \| running \| handoff \| verifying \| approved \| blocked`；后两者是**终态**，不可回退（闸 5） |
| `.owner` | string | 首次 `join` | = 发起方（谁先 join 谁是 owner）；只有 owner 负责收尾擦黑板 |
| `.verifier` | string | 首次 `join` | 终验方，缺省 = 发起方自己；`--verifier <p>` 只在**建条目那一次**生效 |
| `.turn` | string | `post` / `reject` | **当前持柄方**。同一时刻只有一个；`-` 表示条目没有持柄方（手工损坏的投影）= 谁都不能写 |
| `.seq` | number | 每次写 | 不变式：**恒等于日志区最大 seq** |
| `.round` | number | `post` | 一次交柄 +1（`reject` 不涨轮次）；与 `maxRounds` 比较即闸 3 |
| `.maxRounds` | number | 首次 `join` | 缺省 `12`；运行期无出口改，要改只能 `--wipe` 后重开 |
| `.createdAt` / `.updatedAt` | string | — | ISO8601 本地时区。实测格式是 `+0800`（**offset 不带冒号**，解析方别按 `+08:00` 硬编码） |
| `.participants.<p>.role` | string | `join` | `owner`（= owner 自己）/ `peer` |
| `.participants.<p>.phase` | enum | `phase` | `idle \| working \| waiting \| done \| exited`；`exited` 是收尾计数的依据 |
| `.participants.<p>.lastSeenSeq` | number | `ack` / `post` / `approve` / `reject` / `join` | **本平台的水位**，只前进不回退；介入判据的右端点 |
| `.participants.<p>.joinedAt` / `.updatedAt` | string | `join` | 重复 join 只 bump `updatedAt`，不落痕、不重置 phase、不推水位 |
| `tombstones[]` | array | `wipe` | `{ token, wipedAt, wipedBy, rounds, finalStatus }`，上限 20 条滚动淘汰；用来拦住迟到 `join` 复活已擦的任务（§九） |

参与者记录里**没有 waiter 进程号**（§五 修订）：唯一的 waiter 真相是 `relay/{token}/.waiter-<platform>.pid`，由 waiter 自己用 `trap EXIT` 维护。外平台实现者不要往投影里塞 pid。

## 三、流痕记录与 8 种 `kind`（§五）

### 3.1 恒 9 键

`relay/{token}/log/{seq:09d}.json`，实测原文：

```json
{
  "seq": 3,
  "at": "2026-12-04T11:11:29+0800",
  "actor": "claude",
  "kind": "msg",
  "to": "oc",
  "round": 1,
  "from": "running",
  "to_status": "handoff",
  "text": "需 GET /api/list?kw= 支持前缀匹配"
}
```

| 键 | 说明 |
|---|---|
| `seq` | 全 token 单调递增、连续、无重复；取号靠 `O_EXCL`（`flag: "wx"`），已存在就 seq+1 重试，**不存在"覆盖输家"这条路** |
| `at` | 与投影同一时间戳来源（`date +%Y-%m-%dT%H:%M:%S%z`） |
| `actor` | 写这条痕的平台 = 调用方自己 |
| `kind` | 见 §3.2 |
| `to` | 收件人；不适用的填**空串**（`approve` 的 `to` 是 `""`，`join` / `phase` 的 `to` 是自己） |
| `round` | 落痕那一刻的轮次快照（**不是**"这次是第几轮"） |
| `from` / `to_status` | 这次事件前后的 `status`；`join` 不改状态，故 `from == to_status` |
| `text` | 正文；不适用时填 `""`（`join` / `approve` 无正文，实测 `log` 视图里显示为空） |

**统一 9 键是硬约定**：不适用的键也要填值，这样 `check` / `status` / `rebuild` 能共用一套重放器，读侧不需要按 `kind` 分支猜键名。`kind == "join"` 且**首次建条目**的那一条额外带 3 个键 `turn` / `verifier` / `maxRounds`（实测），否则 `rebuild` 重放会丢终验方与轮次上限；后入者的 `join` 记录不带这 3 个键。

### 3.2 `kind` 全集 —— 从代码枚举，共 8 种

下表是从 `scripts/relay-core.cjs` 里**每一个 `makeRecord(...)` 调用点**数出来的（`grep -n 'makeRecord(' relay-core.cjs` 出 8 行，其中一行是函数定义，即 **7 个调用点**；`phase` 那一个调用点按 `want === "exited"` 三元分流成 `phase` / `exit` 两种 kind ⇒ **8 个字面 kind**），与设计 §五"kind 全集（8 种）"**一致**。

| kind | 产生于 | 含义 | 参与介入判据 | 推进自己水位 |
|---|---|---|---|---|
| `join` | `join`（**仅首次登记**；已登记再过一次 join 不落痕） | 参与登记 | ❌ | ✅（把自己刚写那条算已读） |
| `msg` | `post` / `submit` | 留言 + 交柄给 `to` | ✅ 当 `to == 我` | ✅（推到本次 seq） |
| `approve` | `approve` | 终验通过 → `status=approved` | ❌（终态） | ✅ |
| `reject` | `reject` | 终验打回 + 交柄给 `to` | ✅ **不要求 `to == 我`**（被打回的就是持柄方） | ✅ |
| `phase` | `phase idle\|working\|waiting\|done` | 阶段进度快照 | ❌ | ❌（**写痕但不推水位**） |
| `exit` | `phase exited` | 本方确认退出接力（收尾数人靠它） | ❌ | ❌ |
| `timeout` | `stop`（连续超时急停） | 等待超时事件，`to_status=blocked` | ❌ | ❌ |
| `blocked` | `post` 命中闸 3（`max_rounds`）或闸 4（`ping_pong`） | 转终态阻塞、等人介入 | ❌ | ✅（`blockAndReject` 顺带推水位） |

**刻意不落痕的动词**（实测：跑完 `log --all` 条数不变）：

- `ack` —— 只改投影水位，**§五 的 8 种 kind 里没有 ack**；但它是 `relay.json` 的读-改-写，所以与 `join`/`post` 抢同一把 `mkdir` 锁
- `check` / `status` / `log` —— 纯只读，不加锁、不建目录、不写盘
- `rebuild` —— 只读日志重放，不写流痕、不动别人的条目

`blocked` 与 `timeout` 是两个不同的 kind（实测文本：`max_rounds: 3>2` / `ping_pong: claude->oc` vs `stop` 的理由原文），`rebuild` 靠 `to_status` 复原，不要合并。

### 3.3 seq 不变式

- 投影 `seq` == 日志最大 seq（同一次锁内更新）
- `seq` 连续无重复；两方同一秒各 `post` 也**不丢痕**（实测：`3 claude → oc | msg` + `4 oc → claude | msg` 俱在）
- 单条痕文件坏了/读不出 → 读侧**跳过它**继续扫，绝不抛栈（脏尾文件不得吞掉区间里未读的留言）

## 四、介入判据、回合归属与水位（§六）

外平台最不能猜的三条规则都在这里。

### 4.1 介入判据（整条链只有这一条，只在 `check` 里实现）

```
我该动手 ⟺ STATUS ∈ {handoff, verifying}
         && TURN == 我
         && MAX_SEQ > MY_SEQ
         && 区间 (MY_SEQ, MAX_SEQ] 内存在一条 kind == reject 或 (kind == msg && to == 我) 的记录
```

**是"区间内存在"，不是"看尾部那一条"**（§六 实测改定）。反例复现（实测）：`claude join`(1) → `oc join`(2) → `claude post --to oc`(3) → 第三方 `bob join`(4)。此时 `oc check` 的尾记录是 `kind=join`，但判据仍成立：

```
PENDING=1 REASON=new_msg MAX_SEQ=4 MY_SEQ=2 TURN=oc STATUS=handoff TAIL_KIND=join TAIL_TO=bob ROUND=1 MAX_ROUNDS=12
```

只看尾记录会让那条给 oc 的留言被永久遮蔽、其余各方全是 `not_my_turn` —— 一条谁都不会再动的死链。`TAIL_KIND`/`TAIL_TO` 只是给人看的现场，不参与判定。自己实现判据时**必须照抄区间扫描**（从 `MAX_SEQ` 倒扫到 `MY_SEQ+1`，命中即停）。

### 4.2 回合归属（闸 1）

- **只有 `TURN` 持柄方能写**：`post` / `submit` / `approve` / `reject` 都先过持柄校验。非持柄方 `post` → `ERR=not_your_turn`（实测）
- `approve` / `reject` 同样守柄：终验方持柄时 `oc approve` 得 `ERR=not_your_turn`（实测，先于 `not_verifier`）。守卫顺序是 **条目存在 → 非终态 → 持柄 → 动词专属**
- `TURN=-` 一律 fail-closed（无人持柄 = 谁都不能写），不要兜底铸一个默认持柄方
- 任何路径都不会把柄交给自己（含 `--submit` 且 `verifier` 就是自己）→ `ERR=self_delivery`（实测）
- **`stop` 是唯一不要求持柄的写动词**：攒满超时、需要急停的那一方恰恰是等不到对端的非持柄方。实测 `claude` 持柄时 `oc stop "等不到对端"` → `STOPPED=oc STATUS=blocked` 成功；但它要求**自己已 join**，且终态排在前面（已 blocked 的条目上再 stop → `ERR=terminal`）

### 4.3 水位语义（最容易做成死循环的地方）

| 动作 | 落痕 | 推水位 | 参与判据 |
|---|---|---|---|
| `post` / `submit` | ✅ `msg` | ✅ 推到自己那条痕的 seq（无并发时即 `MAX_SEQ`） | ✅ |
| `ack` | ❌ | ✅ 推到当前 `MAX_SEQ`，只前进不回退 | — |
| `phase` / `exit` | ✅ `phase` / `exit` | ❌ **不推** | ❌ |
| `check` / `status` / `log` | ❌ | ❌ | — |

实测（token `wait1`）：`oc phase working` 落痕 #4 之后，状态视图仍是 `oc peer working ★ 已读到 #2`，而 `MAX_SEQ` 已经是 4 —— `phase` 写痕但**不推水位**，也不参与判据。同理实测 `stop` 之后 `check` 给出 `MAX_SEQ=3 MY_SEQ=2`。其余动词的水位口径见 §3.2 最后一列（`approve` / `reject` 与 `post` 同口径：自己刚写的痕算已读）。

**合法顺序只有一条：`check` → 记下 `MY_SEQ`/`MAX_SEQ` → `log` 读痕正文 → `ack` → 干活 → `post`。**（与 `skills/auto/SKILL.md` §3 的顺序铁律同一口径）

- **读痕之前不 ack**：`ack` 把水位一把推到 `MAX_SEQ`，而 waiter 的摘要行**不带任何 seq**，先 ack 就把"这一轮该读哪几条痕"永久抹掉，只能退回被明令禁止的"看尾记录"姿势。实测同一 token 上：ack 前 `PENDING=1 REASON=new_msg MY_SEQ=2 MAX_SEQ=3`，`ACKED=3` 之后再 check 变 `PENDING=0 REASON=no_new MY_SEQ=3 MAX_SEQ=3`
- **读完痕不 ack 不放行**：收到码 1 后跳过 `ack` 直接重挂 waiter，同一个 seq 会反复命中（§十三 验收项 9）——这是接力版死循环最常见的形态
- **`log` 是唯一能读到痕正文的动词**：`check` 的 10 个键里没有任何正文键，`status` 只打印"最后流痕"那一条；区间 `(MY_SEQ, MAX_SEQ]` 里每条留言写了什么，只能靠 `log [N|--all]` 拿。外平台自实现读侧时，别指望从 `check` 里读到正文
- **`N` 是"最新几条"，不是 seq**。水位只落后于 `MAX_SEQ`，所以未读区间恰好就是最新的 `MAX_SEQ - MY_SEQ` 条——把差值喂给 `log` 即可精确取到区间，bash 3.2 纯内建、零依赖（实测）：

  ```bash
  out=$(bash "$R" "$BB" report oc check)          # $R = scripts/relay.sh
  my=0; max=0
  for kv in $out; do
    case $kv in
      MY_SEQ=*)  my=${kv#MY_SEQ=} ;;
      MAX_SEQ=*) max=${kv#MAX_SEQ=} ;;
    esac
  done
  bash "$R" "$BB" report oc log $(( max - my ))
  # MY_SEQ=4 MAX_SEQ=5 现场 → 流痕 report  共 5 条  显示 1 条 / 5 claude → oc | msg | msg-C
  ```

### 4.4 事件溯源

`log/*.json` 写完不可变，是**唯一真相**；`relay.json` 只是投影。投影可疑就 `rebuild`（实测从日志完全复原 `TURN/ROUND/STATUS/PARTICIPANTS/OWNER/VERIFIER/MAX_ROUNDS`，且保留各方 `lastSeenSeq`），**绝不要手工编辑 `relay.json`**——手工改坏会让 `post` 拿 `not_your_turn`、`reject` 拿 `no_recipient`。

## 五、命令面：`relay.sh`（§七 / §八，权威 = `relay.sh --help`）

```
bash '<PLUGIN_ROOT>/scripts/relay.sh' <blackboard> <token> <platform> <subcommand> [args...]
```

13 个 verb：`join / post / submit / check / ack / approve / reject / phase / stop / wipe / rebuild / status / log`。未知子命令 → stderr `ERROR: 未知子命令: [x]（当前支持: …）` + 退码 2（实测）。

成功输出是**单行 `KEY=VALUE`**（实测原样）：

| verb | 输出 |
|---|---|
| `join` | `JOINED=claude SEQ=1 PARTICIPANTS=1 TURN=claude STATUS=running` |
| `post` | `POSTED=3 TURN=oc ROUND=1 STATUS=handoff` |
| `submit` | `POSTED=4 TURN=claude ROUND=2 STATUS=verifying`（= `post --submit` 的别名） |
| `check` | `PENDING=1 REASON=new_msg MAX_SEQ=3 MY_SEQ=2 TURN=oc STATUS=handoff TAIL_KIND=msg TAIL_TO=oc ROUND=1 MAX_ROUNDS=12` |
| `ack` | `ACKED=3` |
| `approve` | `APPROVED=5 STATUS=approved` |
| `reject` | `REJECTED=6 TURN=oc STATUS=handoff` |
| `phase` | `PHASE=working SEQ=5`（`exited` 记 `kind=exit`，其余记 `kind=phase`） |
| `stop` | `STOPPED=oc STATUS=blocked` |
| `wipe` | `WIPED=report DELETED=relay.json#relays.report relay/report/.lock relay/report/log` |
| `rebuild` | `REBUILT=3 PARTICIPANTS=2 TURN=oc STATUS=handoff ROUND=1 OWNER=claude VERIFIER=claude MAX_ROUNDS=12` |
| `status` | 多行**非** KEY=VALUE 视图（见 §5.2） |
| `log` | 多行**非** KEY=VALUE 视图（见 §5.2） |

### 5.1 `check` 的键集（10 个键，每次调用都在）

`PENDING REASON MAX_SEQ MY_SEQ TURN STATUS TAIL_KIND TAIL_TO ROUND MAX_ROUNDS`

缺值给 `-` / 空串 / `0`（实测无条目时：`PENDING=0 REASON=missing MAX_SEQ=0 MY_SEQ=0 TURN=- STATUS=- TAIL_KIND= TAIL_TO= ROUND=0 MAX_ROUNDS=0`）。解析方**不需要判键存在**，按固定 10 键解析即可。

`MAX_SEQ` / `TAIL_*` 来自日志（日志为准），`STATUS` / `TURN` / `MY_SEQ` 来自投影。

### 5.2 两个人读视图

```
$ relay.sh "$BB" report claude status
自动任务 report  |  参与 2 方  |  状态 approved  |  轮次 2/12
  claude  owner  waiting ★ 已读到 #5
  oc      peer   exited   已读到 #4
最后流痕  #6 oc → oc | exit | exited

$ relay.sh "$BB" report claude log 3
流痕 report  共 6 条  显示 3 条
6 oc → oc | exit | exited
5 claude →  | approve |
4 oc → claude | msg | 接口就绪
```

`log` 的 `N` 是**条数**不是 seq：缺省 20 条、倒序，`log --all` 全给；传多个数字时**后一个覆盖前一个**（实测 `log 2 3` → `共 5 条  显示 3 条`），非法值 → `ERROR: log 条数需正整数（或 --all）: [abc]` + 退码 **2**（实测）。无条目时 `status` 单行 `自动任务 ghost  |  无条目（未发起或已 wipe）` + 退码 **0**（实测，读侧只降级）。★ 标当前持柄方。

### 5.3 参数细节（外平台会踩的）

- `post` 正文是**第一个位置参数**：`post "正文" [--to <p>] [--submit]`
- 正文本身以 `--` 开头时写 `post -- "--max-rounds 没透传"`（实测可行）；此时**不能再带 `--to`**：`post -- "带收件人" --to claude` → `ERROR: post 只接受一条留言正文，多余参数: --to` + 退码 2（实测）
- `submit` 的收件人**恒为 verifier**，给 `--to` 只会 WARN 后忽略（实测：`WARN: --submit 的收件人恒为 verifier(claude)，本次忽略 --to=bob`）
- `reject` 缺省打回给"最近一次把柄交给我的人"（倒扫日志得出，投影里没有这个字段）
- 两方场景 `post` 可省 `--to`（自动给对方）；**≥3 方必须显式 `--to`**，否则 `ERR=to_required`（实测）
- 参数/环境错误走 **stderr `ERROR: …` + 退码 2**，且一个文件都不写：blackboard 为空/不存在、token/platform 非法、未知子命令、verb 参数个数不对、非法 phase 值（实测 `ERROR: phase 需要一个阶段值（idle|working|waiting|done|exited）: sprinting`）、`relay-core.cjs` 缺失（退码 1）、无 node（退码 1）

## 六、写侧 `ERR=` 与读侧 `REASON=` 是两个命名空间（§八）

- **写侧**：`ERR=<code>` 出现在 **stdout 首行**，退出码 **1**；除 `max_rounds` / `ping_pong` 会补写一条 `kind=blocked` 痕并推成终态外，日志与投影**零新增**（实测拒绝行统一附 `TURN=` / `STATUS=` / `ROUND=` 现场，`no_peer`/`to_required` 还附 `PARTICIPANTS=`）
- **读侧**：`REASON=<value>` 出现在 `check` 的 KEY=VALUE 行里（或 waiter 的退出摘要里），退出码仍是 **0**
- 同一个"条目不存在"，写侧是 `ERR=no_entry`、读侧是 `REASON=missing`——**同一件事的两个出口，不要混进一张表查**

### 6.1 写侧 `ERR=`（`relay.sh`，共 18 个码，从 `relay-core.cjs` 的出口逐个核过）

| ERR | 触发条件 | 外平台该做什么 |
|---|---|---|
| `no_entry` | 该 token 条目不存在（未 join 或已 wipe） | 报告"条目不存在/已被擦除"；**绝不自动 join 重建** |
| `terminal` | 已 `approved`/`blocked`（闸 5） | 不重试、不改状态；只有 `ack` 与 `phase exited` 在终态下仍合法（实测两者都成功） |
| `not_your_turn` | 调用方不持柄（闸 1 写侧，含 `TURN=-` fail-closed） | 先 `check`：`PENDING=1` 才干活，否则只 `ack` 推水位后继续等 |
| `self_delivery` | 收件人 = 自己（含 `--submit` 且 verifier 是自己） | 终验方持柄时应 `approve` / `reject`，不是再交一次柄 |
| `to_required` | 参与方 ≥3 且没显式 `--to` | 向人确认下一棒给谁，再带 `--to` 重发同一条 |
| `no_peer` | 除自己外没有参与方时 `post` | **叫同伴先 join**，别改发别人、别硬等 |
| `no_such_participant:<p>` | `<p>` 不是参与方。两个语境：① `post/reject --to` = 收件人没加入；② `ack/phase/stop` 复用此码 = **你自己还没 join**（实测 `bob ack` → `ERR=no_such_participant:bob`，它不会静默建参与者） | ①叫该同伴先 join；②先带地址 join 一次再重跑 |
| `verifying_use_reject` | `status=verifying` 下 `post` 交柄 | 终验阶段只有 `approve` / `reject` 两个出口 |
| `max_rounds` | 闸 3：这次交柄会让 `round > maxRounds` → 同时写 `kind=blocked` 痕转终态 | **停手交人**，把 `rounds` 与最后流痕复述给人；不要降轮次重试 |
| `ping_pong` | 闸 4：同方向上一条 `kind=msg` 正文指纹与本次相同 → 同上转 blocked | 补新的实质信息，或承认卡住交人；**不要换个措辞骗过指纹** |
| `not_verifier` | 非终验方 `approve`/`reject`（且它恰好也持柄） | 把结论交给终验方会话，由它执行 |
| `not_verifying` | 终验方持柄但还没人 `submit` | 等一次提交（挂 waiter），或先把柄交回去；不要空批 |
| `no_recipient` | `reject` 找不到"最近把柄交给我的人"（手工改坏投影才会出现） | 显式带 `--to <p>` 重发，不要猜 |
| `solo_relay` | `participants < 2` 就 `submit`（检查点排在 `self_delivery` 之前） | 单人接力是 v1 非目标：`stop` 或 `wipe --force` 收尾，叫同伴 join 后重开 |
| `not_terminal` | `wipe` 时 status 还是 `idle/running/handoff/verifying` | `--force` **也越不过**这道闸（实测）；先把接力推到终态 |
| `confirm_required` | `blocked` 上 `wipe` 没带 `--force`（同行回显 `ROUNDS=` / `STATUS=blocked` / `LAST="<最后流痕正文>"`，实测其后还有一行中文提示） | 把现场原样复述给人，**得到确认后**再 `wipe --force`；未经确认不得自行补 `--force` |
| `no_log` | `rebuild` 时 `log/` 不存在或一条痕都没有 | 没有真相可复原，**绝不建空条目**；改走显式重开或交人 |
| `resurrect_denied` | `join` 命中 tombstone（实测附一行 `WARN: token all 已于 … 被 claude wipe，请换新 token，或人工从 relay.json 的 tombstones 里删掉这条`） | 换新 token 重开；复用旧 token 必须由人手工删 tombstone（§九） |

### 6.2 读侧 `REASON=`

`check` 只会给这 5 个值（实测逐个复现）：

| REASON | 含义 | 码 |
|---|---|---|
| `new_msg` | 区间内有该我看的痕（`PENDING=1`） | 1 |
| `not_my_turn` | `status ∈ {handoff,verifying}` 但 `TURN != 我`（**没 join 过的平台也走这一档**，实测 `bob check` → `not_my_turn`） | 4 |
| `no_new` | `MAX_SEQ == MY_SEQ`，看过都看完 | 4 |
| `terminal` | `status ∈ {approved, blocked}`（实测 blocked 时 `TAIL_KIND=timeout`） | 3 |
| `missing` | 条目或日志区已消失，**或投影读不出**（实测坏 JSON 时另往 stderr 打 `WARN=projection_unreadable …（复原请跑 rebuild）`，rc 仍 0） | 5 |

`waiter.sh` 摘要行额外会出现这几档（`check` 给不出，是 waiter 自己判的）：

| REASON | 码 | 含义 |
|---|---|---|
| `projection_corrupt` | 5 | `missing` 的分档：`relay.json` 坏但 `log/` 还在 = **真相还在**，跑一次 `rebuild` 就救得回（实测 waiter 靠 stderr 的 `projection_unreadable` 分档；`check` 本身仍回 `missing`） |
| `parent_gone` | 5 | `--parent-pid` 指向的宿主已退出（防孤儿自杀，不是任务被擦） |
| `already_running` | 6 | 本平台已有 waiter（闸 6 单实例） |
| `all_exited` / `waiting_peers` | 3 / 4 | 仅 `--confirm-exited` 模式：全员 `phase=exited` / 到点未齐 |
| `killed` | 143 | 被 `stop` / `wipe` / 信号 kill |
| `check_unavailable` | 4 | `check` 没跑出可解析的 `PENDING=` 行（脚本坏了/权限问题），按超时档处理 |

**码 2 的 `REASON` 是第三套命名空间**（按出错位置点名，与上面两张表都不通用；实测值）：`empty_blackboard`（blackboard 传空）、`no_blackboard`（目录不存在）、`bad_name`（token/platform 以点开头或含 `/`）、`unknown_arg`（未知 flag）、`bad_interval` / `bad_timeout` / `bad_parent_pid`（不是正整数）、`missing_args`（位置参数不足 3 个）、`no_relay_sh`（waiter 同目录缺 `relay.sh`）。

## 七、`waiter.sh` 退出码契约（§八）

```
bash '<PLUGIN_ROOT>/scripts/waiter.sh' <blackboard> <token> <platform> \
     [--interval 5] [--timeout 540] [--parent-pid <宿主pid>] [--confirm-exited]
```

| 选项 | 缺省 | 说明 |
|---|---|---|
| `--interval` | 5 | `check` 判据的采样间隔（它要起 node，5s 是 §八 定的成本下限）。另有 **0.5s 一级急停探针**用 bash 内置 `test`，不起进程 |
| `--timeout` | **540** | 本轮最长等待。刻意小于宿主对后台命令的 10 分钟强停线，让 waiter 自己先到点返回码 4（实测 `--timeout 120`、`2`、`3` 均可用） |
| `--parent-pid` | 无 | 宿主进程号，每轮 `kill -0` 探活，宿主已退即以码 5 自杀。拿不到可靠值就省略，仍受 `--timeout` 兜底 |
| `--confirm-exited` | 关 | owner 收尾模式：判据换成"全员 `phase=exited`" |

**退出摘要（stdout 恰好一行，任何码都会打，实测包含 2 与 143）**：

```
RELAY_EXIT=<码> TOKEN=<token> PLATFORM=<p> REASON=<check 的 REASON> ROUND=<n>/<max>
```

| 码 | 含义 | AI 必须做什么 | 可否重启 waiter |
|---|---|---|---|
| **1** | 有该我看的流痕（`REASON=new_msg`） | `check` 记下 `MY_SEQ`/`MAX_SEQ` → `log` 读区间 `(MY_SEQ, MAX_SEQ]` 内给自己的痕 → `ack` → 干活 → `phase done` → `post`（或 `submit`/`approve`/`reject`）→ 重启 waiter | ✅ 必须重启 |
| **3** | 终态到达（`REASON=terminal`）；`--confirm-exited` 下 `REASON=all_exited` = 全员已退出 | `phase exited`，然后**停手**：不重启、不再写任何痕、把结论报给用户 | ❌ 禁止 |
| **4** | 本轮 `--timeout` 到点且无新流痕（`REASON=no_new` / `not_my_turn` / `waiting_peers` / `check_unavailable`） | 自己记 timeout 计数（**脚本不持久化**）：连续 <3 次 → 重启；**连续 3 次 → `stop`** 转 `blocked` 交人 | ⚠️ 仅有界重启 |
| **5** | 条目/日志区消失（`missing`）、宿主已退出（`parent_gone`）、投影损坏（`projection_corrupt`，可 `rebuild` 救） | **立刻停手**：不解释、不重启、不重建、不 `join`；`projection_corrupt` 是唯一可复原的一档 | ❌ **绝对禁止重启** |
| **6** | 同平台已有 waiter 在跑（`already_running`，闸 6） | 停手说明"本平台已有等待器"，不再起、也不 kill 那个 | ❌ 禁止 |
| **2** | 参数或黑板配置错误（stderr `ERROR: …`，stdout 同样打摘要行，实测 `REASON=unknown_arg` / `no_blackboard`） | 报错给人，不自动恢复、不改 config、不重试 | ❌ 禁止 |
| **143** | 被 `stop` / `wipe` / `kill -TERM` 中止（`REASON=killed`） | 处置同码 3/5：**停手，不重启**（实测 pid 文件已被自己清掉） | ❌ 禁止 |

强约束（不是建议）：

1. **只有码 1、以及"码 4 且连续不足 3 次"允许重启**。全表再无第三个出口，所以接力必然在 `maxRounds` 内收敛
2. **每次 `post` 之后才允许起下一个 waiter**。没 `post` 就重挂 = 同一个 seq 再命中一次（实测：`ack` 后不 `post` 直接重挂 → 码 4 `REASON=no_new`）
3. **重挂 waiter 是显式动作**，不会自动发生；把码 4 当"没事发生"就略过，链条会静默断在这里
4. 同一时间本平台只允许一个 waiter：闸 6 用 `relay/{token}/.waiter-<platform>.pid` 拦（实测第二个立刻 `RELAY_EXIT=6`）
5. **退出码本身就是裁决，不要用 `check` 去"复核"码 5**。码 5 的三个 `REASON` 来自 waiter 的 0.5s 内置探针，而 `check` 在同一现场会给出**相反**的答案（实测：`rm -rf relay/c2/log` 后 waiter 立刻 `RELAY_EXIT=5 … REASON=missing`，同一现场的 `oc check` 却是 `PENDING=0 REASON=no_new`、rc 0）。"看到码 5 再 check 一下决定要不要重挂"会被 `no_new`（读作"继续挂"）或 `new_msg`（读作"重启"）送进闸 2 要拦的那条路。`check` 只在你要读现场细节（水位、谁持柄）时跑
6. 永远不要用 `join` 去"恢复"一条断掉的链（见 §九）

`--confirm-exited` 实测两档：`RELAY_EXIT=3 … REASON=all_exited ROUND=2/12`（齐人）/ `RELAY_EXIT=4 … REASON=waiting_peers ROUND=2/12`（到点未齐）。齐人判定按 `participants` **键数**算，`TOTAL=0` 不算齐（§十）。

## 八、平台能力矩阵（§二）—— **需实测确认，勿照抄**

| 平台 | 后台任务退出即通知会话 | 本模板采用 |
|---|---|---|
| QoderCLI | **已实测确认**（2026-12-03）：`run_in_background` 起 `sleep 6` → 约 6s 后会话收到 `<task-notification>`，摘要含 `exit code` 但**不含 stdout**；后台命令超 10 分钟被宿主强停 | 后台档（§九 A） |
| Claude Code | **未验证**（本环境无法在它自己的会话里做该实验） | 阻塞档（§九 B） |
| OpenCode | **未验证**（同上） | 阻塞档（§九 B） |

- **"已实测"只有一格。** 未验证 ≠ 不支持：接入前请按下面探针在自己平台里跑一次，再决定用哪档，并把结论记回这张表（**记在自己平台的副本里，不要外推给别的平台**）。设计 §二 的"实施第一步必须实测确认，不要照抄本表"是对**读者**说的，不是对本文说的装饰话。
- 探针做法：用你平台的后台任务机制起一条 `sleep 6 && echo WAKEUP-PROBE-9521`，然后**不要打字**，看会话是否被自动唤醒、通知里是否带退出码。被唤醒且能看到退出码 → 走 A 档；否则 → 走 B 档。
- 两条实测限制已写进契约，不要绕过：① 通知只带退出码不带 stdout → 所以退出摘要那一行必须读；② 后台命令 10 分钟被强停 → 所以 `--timeout` 默认 540 且码 4 必须显式重挂。
- **B 档不是残缺方案**：阻塞式 waiter 每 `--timeout` 秒返回一次，AI 拿结果继续判断，**接力语义与退出码表完全不变**，代价只是会话不能 concurrently 干别的。功能不因平台能力缺失而残缺，只在意自动程度上分档。

## 九、接入模板（贴进对方平台的全局指令文件）

`<PLUGIN_ROOT>` 换成插件实际路径，`<p>` 换成本平台标识（`oc` / `qodercli` / …），`report` 换成任务口令。两份模板都只依赖 §八 表里的一项能力，用哪份取决于实测结果。

### A. 有后台通知能力（平台能"后台命令退出即唤醒会话"）

```markdown
## share-task 自动接力（relay）

黑板路径：读 '<PLUGIN_ROOT>/skills/start/config.json' 的 blackboard 字段，记为 BB（可能含空格/中文，必须加引号）。
本平台标识：<p>。任务口令：report。

【加入】只做一次，必须显式带地址：
bash '<PLUGIN_ROOT>/scripts/relay.sh' "$BB" report <p> join

【等待对端】用本平台的后台任务机制启动下面命令（不要前台等），它退出时把退出码交回会话：
bash '<PLUGIN_ROOT>/scripts/waiter.sh' "$BB" report <p> --parent-pid <宿主CLI进程号>

【被唤醒后】读该命令 stdout 的 RELAY_EXIT=<码> … REASON=<值> 一行，按码分支，绝不另发明规则：
1   → relay.sh "$BB" report <p> check    # 记下 MY_SEQ / MAX_SEQ
      relay.sh "$BB" report <p> log      # 读区间 (MY_SEQ,MAX_SEQ] 内给自己的痕正文
      → relay.sh "$BB" report <p> ack    # 读过痕才放行；跳过 ack 会重复命中同一条
      → 干活
      → relay.sh "$BB" report <p> phase done → relay.sh "$BB" report <p> post "…"（或 --submit）
      → 重新挂 waiter
3   → relay.sh "$BB" report <p> phase exited，然后停手（不重启、不再写任何痕）
4   → 我自己记 timeout 连续计数：不足 3 次重挂 waiter；满 3 次执行 stop
5/6/2/143 → 立刻停手，把现场报给用户，禁止重挂、禁止 join 重建（码 5 不要用 check 复核，见下）

细节看 '<PLUGIN_ROOT>/references/relay-protocol.md'（判据、错误码、wipe 语义）。
```

- 假设的能力：后台命令**退出会主动通知会话**，且通知里带得到退出码；能拿到宿主 CLI 的进程号（拿不到就省略 `--parent-pid`，waiter 仍受 `--timeout 540` 兜底自灭）。
- 取宿主 pid 的写法（实测 bash 3.2 可用）：`PARENT=$(ps -o ppid= -p $$ | tr -d ' ')`。
- 通知里若拿不到 stdout，就 `cat` 该后台命令的输出文件——只读那一行 `RELAY_EXIT=` 即可决策，不要重跑 `check` 猜现场。
- **码 5 是终局，不是"待复核"**：同一现场 `check` 可能给你相反的答案（实测条目日志区被删后 waiter 码 5 `missing`，而 `oc check` 是 `REASON=no_new`）。看到码 5 就停手。

### B. 无后台通知能力（退化为前台阻塞轮询）

```markdown
## share-task 自动接力（relay，阻塞档）

黑板路径与身份同 A 档。加入同 A 档，只做一次。

【等待对端】在当前会话回合里前台执行（最多 120 秒必定返回）：
bash '<PLUGIN_ROOT>/scripts/waiter.sh' "$BB" report <p> --timeout 120

返回后读 stdout 最后一行 RELAY_EXIT=<码> … REASON=<值>，走与 A 档**完全相同**的分支表：
1 → check 记 MY_SEQ/MAX_SEQ → log 读痕正文 → ack → 干活 → phase done → post
    → 立刻再执行一次上面这条命令
3 → phase exited，停手，不再执行
4 → 连续计数不足 3 次就再执行一次；满 3 次 stop 转 blocked 交人
5/6/2/143 → 停手报用户，禁止再执行、禁止 join 重建、禁止用 check 复核码 5

"重启 waiter" 在 B 档里 = 同一回合里再跑一次这条命令，仍然是显式动作，不会自动发生。
```

- 假设的能力：**只有**"能执行一条 bash 并读到 stdout"——任何指令驱动的 AI CLI 都满足。这是设计 §二 的降级方案。
- `--timeout 120` 是建议值（会话不被长时间占死），不是契约：码 4 的语义与 540 完全一致。实测端到端：挂 `--timeout 120` 期间对端 `post`，约 1s 内即以码 1 返回 `RELAY_EXIT=1 TOKEN=blk PLATFORM=oc REASON=new_msg ROUND=1/12`。
- B 档期间会话不能 concurrently 干别的，这是唯一代价；接力语义、状态机、闸、错误码一律不变。

## 十、依赖与兼容性（诚实版）

| 依赖 | 用途 | 要求 |
|---|---|---|
| bash | `relay.sh` / `waiter.sh` | **3.2 兼容**（macOS 自带即可）。本文全部命令实测在 GNU bash 3.2.57(1)-release 上跑通；不用关联数组、不用 `mapfile`、不用 `${var,,}` |
| node | `relay-core.cjs` 解析/写 JSON、`waiter.sh` 的收尾探针 | CommonJS 文件后缀 `.cjs`（`package.json` 是 `"type": "module"`）；用到 `fs.rmSync`，故需 **node ≥ 14.14**；实测版本 v24.13.0。缺失时 `relay.sh` 报 `ERROR: 未找到 node，relay 依赖 node 处理 JSON` + 退码 1 |
| 系统自带命令 | `mkdir`（当锁用）、`stat`、`date`、`sleep`、`ps`（探 pid 身份） | BSD/GNU 双写兜底（`stat -f %m` 失败退 `stat -c %Y`）。**不用 flock**——macOS 没有 |
| jq / 其他第三方 | 不需要 | 全仓 grep 无 `jq`、无 `flock`；JSON 一律走 node |
| osascript | 只有 `watcher.sh`（push 模式的系统通知兜底）用，与接力无关 | 缺失时降级为日志行 |

## 十一、wipe、tombstone 与"不可复活"（§十）

```
relay.sh "$BB" <token> <p> wipe [--force] [--all]
```

1. **只允许终态**：`approved` / `blocked`。非终态 → `ERR=not_terminal`，`--force` 也越不过（实测）
2. **`blocked` 要二次确认**：不带 `--force` → `ERR=confirm_required ROUNDS=0 STATUS=blocked LAST="对端 3 次超时未响应"`，一条都不删。把轮次与最后流痕复述给人、得到确认后才是 `wipe --force`
3. 杀本 token 下**所有**在跑的 waiter（按 `relay/{token}/.waiter-*.pid` **文件名**扫，不按 participants 名单——名单会漏"起了 waiter 却没 join"的平台），所以不需要先手工 kill
4. 摘投影条目 + 写 tombstone → 删 `relay/{token}/` 整目录（含 `log/`、`.lock`、pid 文件）。实测回显：`WIPED=all DELETED=relay.json#relays.all relay/all/.lock relay/all/log`
5. **不删 `relay.json` 本身**——tombstone 要在里面拦住迟到 join 把已擦的任务悄悄复活。擦完后黑板上只剩 `relay.json`（实测 `find` 结果）
6. `--all` 才越界带走 `{blackboard}/{token}/` 摘要区（实测 `DELETED` 里多出 `all/claude`）与 `topics/{token}.*` 队列；默认不越界，因为同一 token 可能还在跑普通 push/pull

**wiped token 不能被复活（外平台最该记住的一条）**：

```
$ relay.sh "$BB" all oc join          # 该 token 已 wipe
WARN: token all 已于 2026-12-04T11:15:45+0800 被 claude wipe，请换新 token，或人工从 relay.json 的 tombstones 里删掉这条
ERR=resurrect_denied                  # 退出码 1
$ relay.sh "$BB" all oc check
PENDING=0 REASON=missing …            # 退出码 0（读侧只降级、永不重建）
```

- tombstone 只在"投影里没有本 token 条目"时才查案底（即拦住**新建条目**这条路）；已存在条目上的重复 join 走幂等分支
- 上限 20 条滚动淘汰最旧的——要的是"别悄悄复活"，不是"永久拉黑"
- 实现方**不得**用"自动 join"来恢复断链；`join` 只在人显式加入时用
- 崩溃复原：条目已摘但 `log/` 还在 → 再跑一次 wipe 会补删目录并回显 `NOTE=residue_cleaned`。条目不存在 + **没有** tombstone + `log/` 还在 ⇒ 那不是残留，是没擦过的活数据，wipe 绝不删（那种现场该跑 `rebuild`）

## 十二、终态与收尾（外平台该做的动作序列）

- `approved`（自动路径，只有 owner 动手）：各方读到码 3 → 各自 `phase exited` 后停手；**owner** 起一次 `waiter.sh … --confirm-exited --timeout 120` → 码 3 `all_exited` 才 `wipe`；码 4 `waiting_peers` 且前后两次 `log 1` 的首行 `共 N 条` 不变（N 就是 `MAX_SEQ`）→ 超时是"对端已死"的证据，同样 `wipe`（§十）
- `blocked`（人工路径）：连续 3 次码 4 → `stop`（实测 `STOPPED=claude STATUS=blocked`，日志落一条 `kind=timeout`）→ 走 §十一 的两步确认
- 非 owner **不做清理**：不起收尾 waiter、不碰 `--wipe`

## 十三、一次完整接力（实测转录）

`relay.sh` 代指 `bash '<PLUGIN_ROOT>/scripts/relay.sh' "$BB"`。临时黑板由 `mktemp -d` 建，跑完即删。

```bash
$ relay.sh report claude join
JOINED=claude SEQ=1 PARTICIPANTS=1 TURN=claude STATUS=running
$ relay.sh report oc join
JOINED=oc SEQ=2 PARTICIPANTS=2 TURN=claude STATUS=running
$ relay.sh report claude post "前端已改，需 GET /api/list?kw= 支持前缀匹配，返回 items[]"
POSTED=3 TURN=oc ROUND=1 STATUS=handoff
# oc 侧 waiter 码 1 退出
$ relay.sh report oc check
PENDING=1 REASON=new_msg MAX_SEQ=3 MY_SEQ=2 TURN=oc STATUS=handoff TAIL_KIND=msg TAIL_TO=oc ROUND=1 MAX_ROUNDS=12
$ relay.sh report oc log                   # 读正文（N=MAX_SEQ-MY_SEQ 的取法见 §4.3）
流痕 report  共 3 条  显示 3 条
3 claude → oc | msg | 前端已改，需 GET /api/list?kw= 支持前缀匹配，返回 items[]
2 oc → oc | join |
1 claude → claude | join |
$ relay.sh report oc ack
ACKED=3
$ relay.sh report oc post "接口就绪" --submit
POSTED=4 TURN=claude ROUND=2 STATUS=verifying
$ relay.sh report claude approve
APPROVED=5 STATUS=approved
$ relay.sh report oc phase exited
PHASE=exited SEQ=6
# 两侧 waiter 各自码 3 退出 → 各自 phase exited → owner 的 --confirm-exited 给码 3 all_exited
$ relay.sh report claude wipe
WIPED=report DELETED=relay.json#relays.report relay/report/.lock relay/report/log
```

对应的 waiter 退出摘要实测样本（同一条链上采的）：

```
RELAY_EXIT=1 TOKEN=done1 PLATFORM=oc REASON=new_msg ROUND=1/12      # 对端留言，码 1
RELAY_EXIT=4 TOKEN=done1 PLATFORM=claude REASON=no_new ROUND=0/12   # 本轮无新痕
RELAY_EXIT=3 TOKEN=done1 PLATFORM=claude REASON=all_exited ROUND=2/12  # 收尾齐人
RELAY_EXIT=5 TOKEN=lim PLATFORM=bob REASON=missing ROUND=0/0        # 条目已被 wipe
RELAY_EXIT=6 TOKEN=done1 PLATFORM=bob REASON=already_running ROUND=0/0
RELAY_EXIT=143 TOKEN=st PLATFORM=claude REASON=killed ROUND=0/12    # 被 stop 杀
```

## 十四、端到端时序（两方）

```
 claude (owner/verifier)                 黑板                    oc (peer)
 auto report.claude  ──────────────> relays.report 建条目     auto report.oc ──────────>
                                     owner=verifier=claude    participants.oc 登记
                                     turn=claude running        log #2 join
   post "前端已改,需 GET /api/list?kw=" ──> log #3 msg to=oc, turn=oc, round=1
        │  挂 waiter（后台/阻塞档）        │  ≤ --interval 采样 <──────── 挂 waiter
        │                                 │  区间扫描命中 → oc waiter 退出 码1
        │                     oc 校验 turn==oc → log 读痕 → ack → 改接口 → 自测
        │                                 │   post --submit "接口就绪"
        │                                 │     → log #4, status=verifying, turn=claude, round=2
   waiter 码1 <───────────────────────────┘
   联调发现问题 → reject "kw 未 encode" → log #5, turn=oc, status=handoff
        │                          oc 修 → post --submit → log #6, round=3
   waiter 码1 → 联调通过 → approve → log #7, status=approved
        │                                 │
        │        各方 waiter 码3 → 各自 phase exited（exit 痕）→ 不再自唤醒
   owner: waiter --confirm-exited → all_exited → wipe（写 tombstone，删 relay/{token}/）
```
