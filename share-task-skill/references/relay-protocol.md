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
└── relay/
    ├── .lock/pid                       # 全局投影锁（node 侧），保护 relay.json 的读-改-写
    └── {token}/
        ├── log/000000003.json          # 流痕：append-only，写完不可变，9 位零填充 seq
        ├── .lock/owner                 # token 锁（bash 侧），内容是持锁 shell 的 pid
        └── .waiter-{platform}.pid      # waiter 单实例锁（闸 6），由 waiter 自己维护
```

两把 `.lock` 的契约（自旋参数、抢占规则、超时出口）见 §5.4。第三方实现时**不要**把锁做成文件锁或 advisory lock——它们是 `mkdir` 目录，靠目录创建的原子性互斥。

与 push/pull 的三套命名空间**互不感知**：接力**永不写 `index.json`、永不碰 `topics/`**（§四）——任何接力的**运行期**动作都不写它们，唯一会读删 `topics/` 的是 `wipe --all` 这一条显式的人工收尾（§十一 第 7 条）。因此同一 token 上可以并行跑普通 `set`/`get`/`consume`，接力期间它们的行为与没有接力时一致。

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
| `relays.{token}` | object | 首次 `join` | 键 = 任务口令；**token / platform 走同一套白名单：只允许 `[A-Za-z0-9._-]`，不匹配即拒绝并退码 2**（口径以 `relay.sh` 的校验为准） |
| `.status` | enum | 各写动词 | `idle \| running \| handoff \| verifying \| approved \| blocked`；后两者是**终态**，不可回退（闸 5） |
| `.owner` | string | 首次 `join` | = 发起方（谁先 join 谁是 owner）；只有 owner 负责收尾擦黑板 |
| `.verifier` | string | 首次 `join` | 终验方，缺省 = 发起方自己；`--verifier <p>` 只在**建条目那一次**生效 |
| `.turn` | string | `post` / `reject` | **当前持柄方**。同一时刻只有一个；`-` 表示条目没有持柄方（手工损坏的投影）= 谁都不能写 |
| `.seq` | number | 每次写 | 不变式：**恒等于日志区最大 seq** |
| `.round` | number | `post` / `submit` | 一次交柄 +1（`reject` / `blocked` 都不涨轮次）；与 `maxRounds` 比较即闸 3。`rebuild` 重放时它**只由 `msg` / `reject` 痕的 `round` 赋值**，所以那两类痕写错方向会直接改变闸 3 的读数（见 §3.1 `round` 行） |
| `.maxRounds` | number | 首次 `join` | 缺省 `12`；运行期无出口改，要改只能 `--wipe` 后重开 |
| `.createdAt` / `.updatedAt` | string | — | ISO8601 本地时区。实测格式是 `+0800`（**offset 不带冒号**，解析方别按 `+08:00` 硬编码） |
| `.participants.<p>.role` | string | `join` | `owner`（= owner 自己）/ `peer` |
| `.participants.<p>.phase` | enum | `phase` | `idle \| working \| waiting \| done \| exited`；`exited` 是收尾计数的依据 |
| `.participants.<p>.lastSeenSeq` | number | `ack` / `post` / `approve` / `reject` / `join` | **本平台的水位**，只前进不回退；介入判据的右端点 |
| `.participants.<p>.joinedAt` / `.updatedAt` | string | `join` | 重复 join 只 bump `updatedAt`，不落痕、不重置 phase、不推水位 |
| `tombstones[]` | array | `wipe` | `{ token, wipedAt, wipedBy, rounds, finalStatus }`，上限 20 条滚动淘汰；用来拦住迟到 `join` 复活已擦的任务（§九） |

**入参名字的口径（token 与 platform 共用一套，第三方实现必须同锁）**：字符集白名单 `[A-Za-z0-9._-]`，不匹配一律拒绝，**口径以 `relay.sh` 的校验为准**；脏名有**两个退码档**，见本节末"两个退码档"。白名单之外还要单独排除会撞系统名的值：`.` 开头的名字（`relay/{token}/.lock`、`.waiter-<p>.pid` 就在同一层目录里）和 JS 对象保留名 `__proto__` / `constructor` / `prototype`（会破坏投影里的对象键，`relay.sh` 只拦 `__proto__`、另外两个由 `relay-core.cjs` 入口拦，见本节末第三条退码档）。这段不是洁癖而是 §4.3 读侧模板成立的前提：**白名单字符集里没有空白，所以判据行保证"一行一键、键值内绝不含空白"**。判据行只有三类：① `check` 的那 10 个键（§5.1）；② 写侧 `ERR=` 拒绝行连同它附带的 `TURN=` / `STATUS=` / `ROUND=` / `PARTICIPANTS=`（§6.1）；③ waiter 摘要行里由 ① 折出来的 `REASON=` / `ROUND=`（§七；同一行的 `TOKEN=` / `PLATFORM=` 是调用方原样传进来的名字，`waiter.sh` 的入参校验比这份白名单松，实测 `PLATFORM=oc evil` 会带着空格出现在摘要里——按位置取键值而不是按空格切词）。这三类按第一个 `=` 切一次就能拿到完整值；**这条保证的范围就到这三类，不是"任何 `KEY=VALUE` 输出"**——两个有意例外见下。反过来，只要名字里允许出现空格、`[`、`$(`，`check` 那 10 个键就成了攻击者可控的自由文本，"键值 = 数字"这种假设会在算术上下文里被执行（实测见 §4.3 的算术展开注记）。同理，别把 token / platform 直接当文件名拼进 `{blackboard}/{token}/{platform}/` 而不先过这层校验。

**判据行之外的两个有意例外**（形状不同、读法也不同，别按"键值内无空白"去解析）：

- `wipe` 的 `DELETED=`（§五 verb 表、§十一 第 5 步）：**值本身就带空格**——空格正是这份清单的分隔符（`relay.sh --help` 的 wipe 行原话"空格分隔的相对路径清单"，见 `relay.sh` 的 `usage()`），实测 `WIPED=t2 DELETED=relay.json#relays.t2 relay/t2/.lock relay/t2/log`。正确读法：先整行取 `DELETED=` 之后的全部正文，再按空格切成路径清单，不要逐词切 `KEY=VALUE`。每一项都由写侧 `oneLine()`（`relay-core.cjs` 的 `function oneLine`）单行化过，所以**这一行仍然只占一行**：实测往 `relay/report/` 放名字含 TAB / 真换行 / 反斜杠 / 双引号 / C0 的文件再 `wipe`，stdout 仍是一行——`WIPED=report DELETED=relay.json#relays.report relay/report/.lock relay/report/a\tb relay/report/c\\d\"e relay/report/f\u0001g relay/report/h\ni relay/report/log relay/report/sp ace`。`oneLine()` 的转义集（实测逐字节核过）：`\` → `\\`（先转反斜杠，所以 `\\n` 与真换行不会撞）、LF → `\n`、CR → `\r`、TAB → `\t`、其余 C0（U+0000–U+001F，含 ESC → `\u001b`）→ `\u00XX`、双引号 → `\"`；**空格、0x7F（DEL）与非 ASCII 原样保留**（实测同一行里 `sp ace` 与含裸 0x7F 的 `del…char` 都按原样出现）。要还原真实名字就按 `\` 反转义一次。
- `status` / `log` 两个人读视图（§5.2）：多行自由文本，本来就不是 `KEY=VALUE`，不参与任何解析契约。判据行里承载黑板正文的那一位靠引号而不是白名单守形状：`ERR=confirm_required … LAST="…"` 的 `LAST=` 同样只保证"行内无真换行"，值里可以有空格与 `\n` 字面量（实测 `LAST="第一行\n第二行\t带\"引号\"和 \\ 反斜杠 空格\u001bESC\u0001NUL"`——末尾那对 `\u001b` 与 `\u0001` 就是 ESC(0x1B) 与 SOH(0x01) 两个 C0 字符的落地形状）。

**两个退码档（同一件"名字脏"的事，两条出口，合并成一档就是错的）**：

- **入口位 `<token>` / `<platform>`**（`relay.sh` 的位置参数）：不匹配 `[A-Za-z0-9._-]` → **退码 2**、stdout 一个键都不出、黑板零写入。但**同一档退码在 `relay.sh` 的入参校验段（`for seg in "$TOKEN" "$PLATFORM"` 那个 case）分三条文案，按分支顺序择一命中**，第三方拿文案做精确匹配时三条都要认（实测双引擎逐字）：
  ```
  ERROR: token/platform 非法（只允许字母数字 . _ -）: [bad token]   ← ③ 白名单：空白 / = / * / $( …) 等
  ERROR: token/platform 不能含路径分隔符: [a/b]                     ← ② 含 /
  ERROR: token/platform 非法（空 / 以点开头 / __proto__）: []       ← ① 空串（.hidden、__proto__ 同条）
  ```
  实测 `relay.sh "$BB" "bad token" claude join` → `rc=2` + 第一条文案，跑完 `find "$BB"` 仍是空的；三条都是 `rc=2` + stdout 0 字节 + 黑板零写入（另实测 `a=b` / `a*b` / `a[$(touch${IFS}PWN)]` 全部落第一条，哨兵零落地），`platform` 位同理，`/bin/bash` 3.2.57 与 bash 5.3.0 输出逐字一致。
- **进单行契约的其他名字位**：`--to` / `--verifier`，以及从日志或投影里重放出来的参与方名，走 `relay-core.cjs` 的 `nm()`（`function nm`）→ **退码 1**（不是 2）+ stderr 一行 `ERROR: <槽位名> 含空白或 =（含 C0/DEL 控制字符同样拒绝），拒绝拼进单行 KEY=VALUE 契约（名字位请只用字母数字 . _ -；黑板里出现这种值说明是老数据或被改写的投影/流痕，请核对 relay/ 后跑 rebuild）: [<原值>]`，同样 stdout 空、日志与投影零写入（实测 `post --to "oc evil"` 前后 `log/` 条数与 `relay.json` 指纹都不变）。实测四种成因同一个形状，槽位名分别是 `--to`、`--verifier`、`TURN`（手工把投影 `turn` 改成 `oc evil` 后 `check`）、`TAIL_TO`（手工把 `log/000000002.json` 的 `to` 改成 `oc evil` 后 `check`）；**终审 I①（对裁决 C-3 的边界修正）**把 C0 与 DEL（`[\u0000-\u001f\u007f]`）也并进拒绝条件——此前 `TURN=a\u001b]0;pwn\u0007b` 这种"只脏在控制字符上"的值会原样爬上 `check` 的十键判据行（实测改前 stdout 一行里 ESC=1、BEL=1，`post --to bob` 的拒绝行走同一条通道同样带出），而这条通道**只过 `nm()`、不过 `oneLine()`**；改后同一现场 `check` 与 `post` 都是退码 1、stdout 零字节。`[<原值>]` 里的回显走 `safe()`：先按 §二 把 CR/LF/TAB 落成字面量 `\r`/`\n`/`\t`，再把其余 C0 与 DEL 落成 `\u00XX`，最后截 40 字符（改前是"CR/LF/TAB 折成 `\s`、其余控制字符裸着出来"）。实测 `--to` 传"oc + 真换行 + tab + evilvalue" → 实测回显 `…: [oc\nevil\tvalue]`；实测 `--to` 传 `a<ESC>b` → `[a\u001bb]`，既不伪判据也不送控制字符。仍然**不给** `[` / `$(` / 反引号 / `;` / `|` / `&` 加黑名单（维持 C-3 原裁决）：它们作为被引号包裹的数据惰性无害，加了会误杀真实任务名；被拒的是**终端**要消费的字符，终端不做引号语义。**这一档故意不是 2**：同一条通道要同时覆盖"调用方传了脏值"和"黑板里本来就是老数据 / 被改写的投影"，后者按 §6.1 的业务拒绝处置（交人核对、必要时 `rebuild`），不该被当成参数错误去改命令行。**这一档不发 `ERR=`**（复审 Q-1 的裁定，不是遗漏）：名字位一旦脏，§6.1 那行的 `TURN=` / `STATUS=` 本身就是不可信来源，再补一行 `ERR=<code> TURN=<脏值>` 等于用含脏值的行报告脏行；此时区分"业务拒绝"与"进程崩溃"请认这三件套——**退码 1 + stdout 零字节 + stderr 恰一行 `ERROR: `**（实测：`check` 在 `turn` 被改成含 ESC 的值时正是这个形状）。接入方不要把"`ERR=` 一定在 stdout"当唯一指纹。分诊口径：`rc=2` → 参数错，改参数重跑；`rc=1` 且 stderr 首词 `ERROR: … 含空白或 =` → 现场脏，停手交人（与 §5.3 那条"stderr 上的 `ERROR: …` 不等于退码 2"同理）。

- **JS 对象保留名 `__proto__` / `constructor` / `prototype`（终审 I④）**：这三个名字要进 `relays.{token}.participants` 的**键位**，落在普通 `{}` 上会走 `Object.prototype` 的 setter——成员静默蒸发，`rebuild` 还回一个看着正常的 `PARTICIPANTS` 数字（修复前实测：三条日志 `claude / __proto__ / prototype` 重放出 `REBUILT=3 PARTICIPANTS=2`，`hasOwnProperty("__proto__")=false`）。现在两道一起收：① 参与方容器一律 `Object.create(null)`；② **写侧**在 `relay-core.cjs` 入口拒收（`platform` 位与两处 `--to` 位），走 `rc=2` + 单行 `ERROR: platform 用了 JS 对象保留名 [constructor]：它会和 Object.prototype 撞名，投影里静默丢成员或改写原型（平台名请只用字母数字 . _ -）`、stdout 零字节、`relay.json` 都不建出来；**重放侧**（`replayInto` 对日志里的 `actor` 与 `to`）走 `rc=1` + 单行 `ERROR: 日志含非法参与方名 __proto__（#2）：它是 JS 对象保留名，重放会静默丢成员或改写原型，拒绝复原该条目（请核对 relay/report/log 后重试）`，不给 `REBUILT=` 也不给 `PARTICIPANTS=`。写侧与重放侧共用同一份判定，所以正常写下的日志永远不会在 `rebuild` 时被这道闸拒掉——命中重放档就说明流痕被人改写过。注意 `__proto__` 在 `relay.sh` 那一层就先拦（上面第 ① 条文案），`constructor` / `prototype` 要走到 node 这层才被拒：第三方实现不能只抄 bash 的四种形状。
- **同一把刀在 token 轴上的处置（复审 §3-1，与上面刻意不同）**：投影里 `relays` 的键位是 token，带原型的 `{}` 上 `relays["__proto__"] = 条目` 同样是原型赋值——修复前实测直调 `node relay-core.cjs <bb> __proto__ claude join` 回 **rc 0** + `JOINED=claude … TURN=-`、日志真落盘，而 `Object.keys(relays)` 是空的，此后 `rebuild` 恒 `rebuild_damaged`、`wipe` 恒 `no_such_participant`，同一块黑板自己擦不掉。现在 `relays` 与 `participants` 共用一份无原型容器（读写两侧都是），所以 `__proto__` 在 node 侧就是一个**普通 token 键**：join/check/stop/wipe/rebuild 全链路可用（双引擎 36 条钉子同果）。这里**不给 token 加保留名拒绝**，是刻意的：`relay.sh` 的入口已经因路径原因（`.lock` / `.waiter-*.pid` 同层撞名）拦掉它，node 侧再拦会让存量黑板里已有的 `relay/__proto__/` 连 `check` / `status` 都读不到，取证面反而变窄（复审 §3-5 同一动机）。`constructor` / `prototype` 作 token 从来就安全——它们在普通对象上是可写的**数据属性**，实测改前改后都正常，所以本支对三个保留名的处置按轴分档：**平台名 = 拒收，token = 容器无原型 + bash 侧路径禁名**。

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
| `round` | 落痕那一刻 `entry.round` 的值。**例外只有一个**：`kind == "msg"`（`post` / `submit`）的痕带的是**自增之后**的值——`doPost` 先 `entry.round += 1` 再 `makeRecord`（实测 seq3 `round=1`、seq4 `round=2`）。`join` / `approve` / `reject` / `blocked` / `phase` / `exit` / `timeout` 都是同值快照（`reject` 与 `blocked` 都不涨轮次，源码注释写明"这次交柄压根没发生"） |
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

- `ack` —— 只改投影水位，**§五 的 8 种 kind 里没有 ack**；但它是 `relay.json` 的读-改-写，所以与 `join`/`post` 抢同一把 `mkdir` 锁（两把锁的清单见 §5.4）
- `check` / `status` / `log` —— 纯只读，**两把锁都不加**、不建目录、不写盘
- `rebuild` —— 只读日志、不写流痕；但它**要写投影**（只覆盖本 token 的条目，其余 token 原样保留），所以与 `post` 同锁，且受 §4.4 的保真边界约束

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
- **免持柄的写动词只有 `stop` 和 `phase` 两个**：判据是 `guardWrite(entry, requireTurn, allowTerminal)` 的第二个实参——`relay-core.cjs` 里它只有 5 个调用点，`doPost()` / `doApprove()` / `doReject()` 传 `true`，**`doPhase()`（尾随注释"终态豁免只给 exited"）/ `doStop()` 传 `false`**。之所以留这两条口子：攒满超时、需要急停的那一方恰恰是等不到对端的非持柄方；而 §十二 的收尾序列要求**各方**都写得出自己的 `phase exited`。实测 `claude` 持柄时 `oc stop "等不到对端"` → `STOPPED=oc STATUS=blocked` 成功、`oc phase working` → `PHASE=working SEQ=4` 成功。两者仍要求**自己已 join**（否则 `ERR=no_such_participant:<p>`），且终态守卫排在前面（已 blocked 的条目上再 stop → `ERR=terminal`）；`phase` 的终态豁免只给 `exited` 一个值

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
  while IFS= read -r line; do                     # 逐行读 + 带引号参数切片，绝不 for kv in $out
    case "$line" in *MY_SEQ=*)  v="${line#*MY_SEQ=}";  my="${v%% *}"  ;; esac
    case "$line" in *MAX_SEQ=*) v="${line#*MAX_SEQ=}"; max="${v%% *}" ;; esac
  done <<<"$out"
  case "$my"  in ""|*[!0-9]*) my=0 ;; esac        # 形状闸门：非纯数字一律归零
  case "$max" in ""|*[!0-9]*) max=0 ;; esac
  n=$((10#$max - 10#$my))                         # 10# 前缀：绝不让 08/09 撞八进制
  [ "$n" -gt 0 ] || { echo "无可读区间"; exit 0; } # 空窗口（含脏值算出的负数）到此为止，不为一次无意义调用发命令
  bash "$R" "$BB" report oc log "$n"              # 走到这里 N 恒为正整数（0 也合法，只是只会回头部行）
  # MY_SEQ=4 MAX_SEQ=5 现场（上面这段新代码实测）→ 流痕 report  共 5 条  显示 1 条 / 5 claude → oc | msg | msg-C
  # MY_SEQ=2 MAX_SEQ=2 现场（同一段实测）→ 无可读区间（一条 log 命令都没发）
  ```

  这里提前退出是为了**少发一条命令**，不是为了绕开报错：终审 M① 之后 `log 0` 是合法调用（实测 `relay.sh "$BB" lg oc log 0` → 退码 **0** + stdout 只有头部行 `流痕 lg  共 0 条  显示 0 条`、stderr 0 字节），空窗口与"参数写错"两种现场从退码上就分得开；`log abc` / `log -1` 仍是退码 **2** + `ERROR: log 条数需非负整数（或 --all）: [...]`。改之前 `0` 落在退码 2 那一档，照抄上面这段的人算出 `n=0` 就会把一次正常的"本轮无事可读"读成调用失败。

  **这段的形状是安全边界，不是风格问题**（照抄旧写法 = 把执行权交给一条远端留言）。旧模板是
  `for kv in $out` + `bash … log $(( max - my ))`：未引号的 `$out` 先做词法切分，`my` 于是可能拿到
  参与方名的碎片；bash 3.2 在算术上下文里**再展开一次**，`a[$(…)]` 的数组下标会执行其中的命令替换。
  实测（`/bin/bash` 3.2.57，基线 `5de80cf` 的 `relay.sh` 只挡"空 / 以点开头 / `__proto__` / 含 `/`"）：
  参与方名取 `x MY_SEQ=a[$(touch${IFS}PWN_DOC)]`，`join` 之后 `oc check` 的 `TAIL_TO=` 原样带出它，
  旧模板一跑 **`PWN_DOC` 哨兵文件真的在当前目录落地**（且 `log` 收到的是 `3` 而不是正确值 `1`）；
  换成本节这段新模板跑同一载荷：哨兵不落地，`n` 仍是正确的 `1`。三条不变式请一并抄走——
  ① 取值只用**带引号**的参数切片（`${line#*KEY=}` / `${v%% *}`），永不裸展开 `$out`；
  ② 任何要进算术的值先过 `*[!0-9]*` 形状闸门，算术统一写 `10#`；
  ③ 结果喂给 `log` 前再判一次正负，`$n` 不许有机会长成 `-r` 这种被下游当 flag 的形状。
  前提是 §二 的入参白名单 + `nm()` 断言：**`check` 那 10 个键的键值内绝不含空白**（保证只覆盖判据行；`wipe` 的 `DELETED=` 是有意含空格的例外，见 §二），所以"一行一键"成立、`${v%% *}` 取到的就是完整值。

### 4.4 事件溯源

`log/*.json` 写完不可变，是**唯一真相**；`relay.json` 只是投影。投影可疑就 `rebuild`，但它**不是无损操作**，边界照 `replayInto` / `doRebuild` 说清：

- **重放复原得到的**：`TURN` / `STATUS` / `ROUND` / `PARTICIPANTS`（含各方 `phase`）/ `CREATEDAT` 由痕序列推出，实测与"没崩过的现场"逐字段一致（`REBUILT=3 PARTICIPANTS=2 TURN=oc STATUS=handoff ROUND=1 OWNER=claude VERIFIER=claude MAX_ROUNDS=5`——注意 `MAX_ROUNDS=5` 是原值，没被抬回默认 12）。
- **`OWNER` / `VERIFIER` / `MAX_ROUNDS` 只由"首次建条目那条 `join` 痕"携带**（`turn` / `verifier` / `maxRounds` 三键）。那条痕（`log/000000001.json`）读不出时 rebuild **拒绝兜底**：`ERR=rebuild_damaged` + 退码 1，绝不凭空把 `maxRounds` 抬回 12（那等于拆掉闸 3）。此时必须人工补参数：`rebuild --owner <p> --max-rounds <n> [--verifier <p>]`（`--verifier` 缺省 = owner），补了才落 `WARN=rebuild_facts_from_args`；反过来首条读得出时给这三个 flag 会被忽略（`WARN=rebuild_facts_from_log 首条流痕读得出条目事实…以日志为准`）。
- **`lastSeenSeq`（水位）只前进于"带痕的读"**：`join` / `msg` / `reject` / `approve` / `blocked` / `timeout` 会把作者的 `lastSeenSeq` 推到那条痕的 seq，`phase` / `exit` 不推。**纯由 `ack` 前进的水位复原不回来**——`ack` 一条痕都不落（§3.2），重放器无从得知。实测：`oc ack` 后 `MY_SEQ=3 REASON=no_new`，删掉 `relay.json` 再 `rebuild` → `MY_SEQ=2 PENDING=1 REASON=new_msg`，即**水位回退一格、下一次唤醒会重复**。所以把 rebuild 当修复手段之前先记好水位，或接受一次重复唤醒（这正是 §4.3 "读痕之前不 ack" 警告的反面现场）。
- **容器写成数组也算"形状不对"**（复审 §3-2）：`relays` 或 `relays.{token}.participants` 只要有一条是 `[]`，就是损坏投影而不是空表。改前实测两条静默假事实：`participants=[]` 时 `status` 报"参与 0 方"、随后一次普通 `join` 把另一位成员永久丢掉（落盘只剩 `["claude"]`，而日志里两条 join 痕都在）；`relays=[{t1:…}]` 时 `join t3` 回 **rc 0 + `JOINED=`**，但落盘的 `relays` 仍是只含下标 0 的数组——t3 条目从未存在过（`JSON.stringify` 丢掉数组上的非下标键）。现在写侧 `rc=1` + 一行 `ERROR: relay.json 容器形状不对（relays.t1.participants 是数组），拒绝按空投影覆盖（其他 token 的条目会静默丢失）。恢复三步：…`（判定排在容器收敛成无原型 map **之前**，否则数组被 `Object.keys` 一抄就变成 `"0"` 键、再也查不出来），读侧同一档 `WARN=projection_unreadable` + `REASON=missing` 降级，投影与磁盘**真零写**（实测 `cmp` 逐字节相同）。**空数组 `relays: []` 也拒**，这是选定的代价：CLI 分不清"这块板确实没有活"和"外部工具把空 map 编成了 `[]`"，放后者过去就等于把上面那条静默丢成员重新请回来；处置与普通损坏一样（有日志 → `mv` + 逐 token `rebuild`；确认板上没有任何 `relay/{token}/log` → 直接删 `relay.json` 让 CLI 重建）。
- **`relay.json` 整份读不出时 rebuild 自己也跑不动**：它第一步就要读这份文件，实测 `rc=1` + `ERROR: relay.json 已损坏，拒绝按空投影覆盖（其他 token 的条目会静默丢失）。恢复三步：① `mv relay.json relay.json.broken` 留住证据 ② 对每个还在跑的 token 逐个 `rebuild` ③ 与 `relay.json.broken` 核对后再删。
- 该区日志还在但 tombstone 已有案底 → `ERR=resurrect_denied`（那是 wipe 没收尾干净的残骸，正确动作是再跑一次 `wipe` 走 `NOTE=residue_cleaned`，不是把条目复原回去）。
- 重放只动本 token 的条目，其余 token 原样保留；期间它持全局投影锁（§5.4）。

**绝不要手工编辑 `relay.json`**——手工改坏会让 `post` 拿 `not_your_turn`、`reject` 拿 `no_recipient`。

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
| `wipe` | `WIPED=report DELETED=relay.json#relays.report relay/report/.lock relay/report/log`（`DELETED=` 的值**按设计含空格**：空格分隔的路径清单，读法见 §二 的例外清单） |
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

`log` 的 `N` 是**条数**不是 seq：缺省 20 条、倒序，`log --all` 全给；传多个数字时**后一个覆盖前一个**（实测 `log 2 3` → `共 5 条  显示 3 条`），非法值（`abc` / `-1`）→ `ERROR: log 条数需非负整数（或 --all）: [...]` + 退码 **2**（实测）；`0` 自终审 M① 起合法（退码 **0**，只出头部行）。无条目时 `status` 单行 `自动任务 ghost  |  无条目（未发起或已 wipe）` + 退码 **0**（实测，读侧只降级）。★ 标当前持柄方。

### 5.3 参数细节（外平台会踩的）

- `post` 正文是**第一个位置参数**：`post "正文" [--to <p>] [--submit]`
- 正文本身以 `--` 开头时写 `post -- "--max-rounds 没透传"`（实测可行）；此时**不能再带 `--to`**：`post -- "带收件人" --to claude` → `ERROR: post 只接受一条留言正文，多余参数: --to` + 退码 2（实测）
- `submit` 的收件人**恒为 verifier**，给 `--to` 只会 WARN 后忽略（实测：`WARN=submit_verifier_only --submit 的收件人恒为 verifier(claude)，本次忽略 --to=bob`）
- `reject` 缺省打回给"最近一次把柄交给我的人"（倒扫日志得出，投影里没有这个字段）
- 两方场景 `post` 可省 `--to`（自动给对方）；**≥3 方必须显式 `--to`**，否则 `ERR=to_required`（实测）
- 参数/环境错误走 **stderr `ERROR: …` + 退码 2**，且一个文件都不写：blackboard 为空/不存在、token/platform 非法（**仅入口那两个位置参数**）、未知子命令、verb 参数个数不对、非法 phase 值（实测 `ERROR: phase 需要一个阶段值（idle|working|waiting|done|exited）: sprinting`）、`relay-core.cjs` 缺失（退码 1）、无 node（退码 1）
- **但 stderr 上的 `ERROR: …` 不等于退码 2**：抢锁失败也走这一通道，退码是 **1**，既不在上面这份清单里、也不是 §6.1 的 `ERR=` 码——两把锁各有一条独立出口，见 §5.4。`nm()` 挡"进单行契约的名字位脏值"同样走 stderr `ERROR: …` 而退码 **1**（实测文案见 §二 的两个退码档），别按参数错去改命令行

### 5.4 两把锁与取锁顺序（互斥契约的参数，第三方照此可实现）

`relay.sh` 与 `relay-core.cjs` 各持一把 `mkdir` 锁（macOS 无 `flock`，`mkdir` 是 POSIX 原子操作）。**顺序恒为 token → global，绝不反向**：bash 先拿到 token 锁才起 node，node 持全局锁期间不再申请任何 token 锁（`relay-core.cjs` 里根本没有建 token 锁的代码）。等待图只有一条边 ⇒ 无死锁。

| | **① token 锁** | **② 全局投影锁** |
|---|---|---|
| 路径 | `relay/{token}/.lock` | `relay/.lock` |
| 实现处 | `relay.sh` 的 `needs_lock()` / `acquire_lock()` / `release_lock()`（bash） | `relay-core.cjs` 的 `acquireProjLock()` / `releaseProjLock()`（node） |
| 保护对象 | 同一个 token 的"写痕 + 改投影"整次调用 | `relay.json` 的**读→改→写回**整段（它是全局单文件，按 token 的锁防不住跨 token 的丢更新） |
| 取锁点 | `needs_lock` 命中的 **10 个 verb**：`join / post / submit / ack / approve / reject / phase / stop / wipe / rebuild` | `readProjection()` 一处（函数首行 `acquireProjLock()`，源码注释标 `C1-SEAM`），调用者正是上面那 10 个 verb 的 9 个 handler |
| 不取锁 | `check / status / log`（纯只读，不建目录、不写盘） | 同左：读侧走 `readProjectionForRead()`，**两把锁都不碰**，所以 waiter 的轮询不会被写者排队拖住 |
| 自旋 | 最多 `200` 次，每次 `sleep 0.1s`（`LOCK_RETRIES=200` / `LOCK_RETRY_SEC=0.1`）——**名义 20s 只是 sleep 下限**：每轮还要跑 `date`、`_dir_mtime` 的 `stat`、`_lock_owner_state` 的 `cat`/`ps`，所以白等时长**与引擎无关，取决于持有者状态与持锁时长**，实测量级按 **20–41s** 估（多次复跑落在 28s / 29s / 41s，差异来自机器负载与 `ps` 快慢，不是 bash 版本） | 有界等待 `15000ms`（`PROJ_LOCK_WAIT_MS`）；前 50 轮每轮 `20ms`，之后退避到 `100ms` |
| 陈旧抢占 | **两个条件都要满足**：锁目录 mtime 距今 **≥ 10s**（`LOCK_STALE_SEC=10`）**且** `_lock_owner_state` 探到 `.lock/owner` 里的进程**已死**（`dead`）→ 才 `rm -rf -- "$LOCK_DIR"` 后重试。owner 是活着的别人（`alive`）、或文件缺失/非数字（`unknown`）→ **不抢占**，继续自旋。`stat -f %m` 失败退 `stat -c %Y`，都拿不到则 mtime 视为 0（不抢占）。实测两条（双引擎同果）：owner 写一个**已退出**的 pid + mtime 拨到过去 → **0s** 抢到并 `JOINED=…` 退码 0；owner 写一个**活着**的 pid + 同样陈旧的 mtime → 一路自旋到超时（见上一行） | **与左列同一取向、阈值并不相同（终审 I③ 后的规则）**：`.lock/pid` 里的进程**已死**（`kill(pid,0)` 抛非 EPERM；EPERM = 进程在但不属于本用户）→ 抢占；pid **读不出来**（缺失/非数字，例如刚 `mkdir` 完还没写 pid、或锁被手工损坏）时才退到 mtime 兜底档（距今 **≥ 10000ms** → 抢占）。**主人活着就绝不抢，mtime 再旧也不抢** —— 旧实现里 mtime 那一档不看进程死活，一个"活着但慢"的持有者会在 10s 被偷，双方各做一次 read-modify-write 后把对方的条目静默盖掉。持锁方在每次实质进展（写投影前）用 `utimesSync` 刷新锁目录 mtime 当心跳。实测三条（双引擎同果）：主人是活的 `sleep` + mtime 拨到 2020 → 竞争者一路等到 **15s** 以退码 1 失败（**不再退码 0**）；主人 pid 已回收 → **0s** 接管并 `ACKED=` 退码 0；只建目录不写 pid + mtime 拨到 2020 → **1s 内**按兜底档接管。**两列的差别要说清**：node 侧"pid 已死"这一档**不看 mtime**（bash 侧要 mtime ≥10s 与"owner 已死"同时成立才抢），所以同一份"陈旧但主人已死"的现场，全局锁是 0s 接管、token 锁最坏等 10s；这是刻意的不对称——全局锁 protecting 的是一个文件的读→改→写回，死主人多占一秒就多一秒所有写者排队。pid 会被系统复用：一个"活着但已换人"的 pid 会让本节点永远判成"主人在"从而白堵满 15s，这是选定的代价（宁可失败也不猜），超时文案里因此直接把 `主人 pid=<n>` 与判活结果打出来并给出人工出口 `rm -rf relay/.lock`。自旋本身有界（复审 §4-1）：`rmSync` 删锁目录失败（如锁里有一个当前用户删不掉的条目，实测 `ENOTEMPTY`）时**不再空转越过 deadline**，超时出口照旧可达，并把最近一次接管失败原因附在文案里（`（接管失败: ENOTEMPTY）`） |
| 锁身份标记 | `.lock/owner` = 持锁 shell 的 `$$` | `.lock/pid` = 持锁 node 的 `process.pid` |
| 释放 | `trap EXIT/INT/TERM` → `release_lock`，且**只删自己那一把**（`owner` 为空或等于 `$$` 才 `rm -rf`；被抢占后 owner 已是别人，不碰）；INT/TERM 放锁后显式 `exit 130/143` | `process.on("exit")` + `SIGINT`→`exit 130` + `SIGTERM`→`exit 143` 都调 `releaseProjLock`；同样只删自己的（`pid` 读不出来时按"自己的"处理，避免一次写失败把锁挂满 10s） |
| 超时出口 | stderr `ERROR: 获取 relay 锁超时（对端进程可能卡死）: relay/{token}/.lock` + **退码 1**，stdout 0 字节（实测：活着不释放的持有者下 28s / 29s 复现，双引擎各一次；复审另一次 41s） | stderr `ERROR: 等待全局投影锁超时（15s，持锁进程可能卡死）: relay/.lock（主人 pid=<n>，判活结果=活 或 死）（接管成功，等下一轮 mkdir）` 或 `…（pid 全程读不出）（接管失败: <errno>）`，尾随一句 `。人工处置：确认该 pid 是不是本机 relay 写者——pid 会被系统复用，若它与本黑板无关，直接 rm -rf relay/.lock 再重试` + **退码 1**，stdout 0 字节、**没有 `ERR=` 码**（终审 I③ 之后这条在**最典型的卡死场景**下就可达：持有方进程活着但不再前进 → 实测 15s 命中、退码 1；`（接管失败: …）` 只在锁目录删不动时出现，实测见上一行末） |

**两条实测推论**（把上面两行连起来读，别只读一半）：

1. **token 锁不是"最多等 20s"**：一个**活着但不再前进**的写者能让同 token 的竞争者白等 20–41s 才拿到退码 1（`_lock_owner_state` 探到 `alive` 就不抢占）。所以 §十一 第 5 步 / §6.1 `lock_taken` 那类"锁被别人拿着"的现场，等待时间按这个量级估，不要按 20s。
2. **全局锁同样"宁可失败也不偷活人的锁"**：一个 stalled 的活持有者会把同黑板的**写类动词**阻塞满 `PROJ_LOCK_WAIT_MS=15s`，然后以退码 1 大声失败（不是退码 0 的"成功但丢痕"）。这是终审 I③ 有意选定的代价——静默丢一条接力痕迹比一次可重试的失败更难查。只读动词（`check / status / log`）不取锁，waiter 的轮询不受影响（`guard.test.sh` 有"别人持锁时 check 照常出判据"的钉子）。
> 上面两行是**对当前实现行为的实测描述**。两把锁的接管规则在终审 I③ 之后**取向一致**（都不许偷活人的锁，mtime 只在判不出主人时兜底），**阈值与是否叠加 mtime 并不一致**（token 锁要 mtime ≥10s 且 owner 已死，全局锁 pid 已死即接管、不看 mtime），第三方实现时若要照抄，请连同"活着就不许抢、代价是等满超时"这一取向和"pid 复用会白堵满 15s、人工处置走超时文案"这条运维出口一起抄，别只抄"10s 自动抢占"那半句。

配套的两条断言也要照抄：`appendLog()` 开头检查 `relay/{token}/.lock` 是否存在，不在就 `ERROR: 内部错误：未持锁即写流痕（该动词未登记进 needs_lock？）` + 退码 1（新加写动词却漏登记 `needs_lock` 时响亮失败，而不是静默无锁写）；`wipe` 删目录前核对 `.lock/owner`，主人是活着的别人就停在删目录之前，回 `ERR=lock_taken`（§6.1）。


## 六、写侧 `ERR=` 与读侧 `REASON=` 是两个命名空间（§八）

- **写侧**：`ERR=<code>` 出现在 **stdout 首行**，退出码 **1**；除 `max_rounds` / `ping_pong` 会补写一条 `kind=blocked` 痕并推成终态外，日志与投影**零新增**（实测拒绝行统一附 `TURN=` / `STATUS=` / `ROUND=` 现场，`no_peer`/`to_required` 还附 `PARTICIPANTS=`）
- **读侧**：`REASON=<value>` 出现在 `check` 的 KEY=VALUE 行里（或 waiter 的退出摘要里），退出码仍是 **0**
- 同一个"条目不存在"，写侧是 `ERR=no_entry`、读侧是 `REASON=missing`——**同一件事的两个出口，不要混进一张表查**

### 6.1 写侧 `ERR=`（`relay.sh`，共 20 个码，从 `relay-core.cjs` 的出口逐个核过）

| ERR | 触发条件 | 外平台该做什么 |
|---|---|---|
| `no_entry` | 该 token 条目不存在（未 join 或已 wipe） | 报告"条目不存在/已被擦除"；**绝不自动 join 重建** |
| `terminal` | 已 `approved`/`blocked`（闸 5） | 不重试、不改状态；只有 `ack` 与 `phase exited` 在终态下仍合法（实测两者都成功） |
| `not_your_turn` | 调用方不持柄（闸 1 写侧，含 `TURN=-` fail-closed） | 先 `check`：`PENDING=1` 才干活，否则只 `ack` 推水位后继续等 |
| `self_delivery` | 收件人 = 自己（含 `--submit` 且 verifier 是自己） | 终验方持柄时应 `approve` / `reject`，不是再交一次柄 |
| `to_required` | 参与方 ≥3 且没显式 `--to` | 向人确认下一棒给谁，再带 `--to` 重发同一条 |
| `no_peer` | 除自己外没有参与方时 `post` | **叫同伴先 join**，别改发别人、别硬等 |
| `no_such_participant:<p>` | `<p>` 不是参与方。**三个**语境：① `post/reject --to` = 收件人没加入；② `ack/phase/stop` 复用此码 = **你自己还没 join**（实测 `bob ack` → `ERR=no_such_participant:bob`，它不会静默建参与者）；③ **`wipe` 的身份闸门** = 调用方既不是 `owner`/`verifier` 也不在参与表里（实测 `bob wipe --force` 在 `running` 条目上 → `ERR=no_such_participant:bob TURN=claude STATUS=running ROUND=0 PARTICIPANTS=2` + 一行中文说明，日志/投影/tombstone **零写入**；`--force` 不是身份通行证，且这道闸排在 `not_terminal` 之前）。唯一不设身份的地方是"条目已摘 + tombstone 在 + 日志区还在"的残骸分支——那里没有条目可判身份，拦死就没人能收尾 | ①叫该同伴先 join；②先带地址 join 一次再重跑；③**交给 owner/verifier 去擦**，不要换个平台名硬试 |
| `verifying_use_reject` | `status=verifying` 下 `post` 交柄 | 终验阶段只有 `approve` / `reject` 两个出口 |
| `max_rounds` | 闸 3：这次交柄会让 `round > maxRounds` → 同时写 `kind=blocked` 痕转终态 | **停手交人**，把 `rounds` 与最后流痕复述给人；不要降轮次重试 |
| `ping_pong` | 闸 4：同方向上一条 `kind=msg` 正文指纹与本次相同 → 同上转 blocked | 补新的实质信息，或承认卡住交人；**不要换个措辞骗过指纹** |
| `not_verifier` | 非终验方 `approve`/`reject`（且它恰好也持柄） | 把结论交给终验方会话，由它执行 |
| `not_verifying` | 终验方持柄但还没人 `submit` | 等一次提交（挂 waiter），或先把柄交回去；不要空批 |
| `no_recipient` | `reject` 找不到"最近把柄交给我的人"（手工改坏投影才会出现） | 显式带 `--to <p>` 重发，不要猜 |
| `solo_relay` | `participants < 2` 就 `submit`（检查点排在 `self_delivery` 之前） | 单人接力是 v1 非目标：`stop` 或 `wipe --force` 收尾，叫同伴 join 后重开 |
| `not_terminal` | `wipe` 时 status 还是 `idle/running/handoff/verifying` | `--force` **也越不过**这道闸（实测）；先把接力推到终态 |
| `confirm_required` | `blocked` 上 `wipe` 没带 `--force`（同行回显 `ROUNDS=` / `STATUS=blocked` / `LAST="<最后流痕正文>"`，实测其后还有一行 `WARN=wipe_confirm_required blocked 需二次确认…` 的中文提示；`LAST=` 只按 §二 折叠 C0（0x7F 与空格是 §二 明文保留的取值），而 stderr 那一行过 `safe()`，C0 与 DEL 都不可能出现） | 把现场原样复述给人，**得到确认后**再 `wipe --force`；未经确认不得自行补 `--force` |
| `no_log` | `rebuild` 时 `log/` 不存在或一条痕都没有 | 没有真相可复原，**绝不建空条目**；改走显式重开或交人 |
| `resurrect_denied` | `join` 命中 tombstone（实测附一行 `WARN=resurrect_denied token all 已于 … 被 claude wipe，请换新 token，或人工从 relay.json 的 tombstones 里删掉这条`） | 换新 token 重开；复用旧 token 必须由人手工删 tombstone（§九） |
| `rebuild_damaged` | `rebuild` 时首条流痕（`log/000000001.json`，条目事实 `owner`/`verifier`/`maxRounds` 的唯一载体）读不出，且没同时给 `--owner` 与 `--max-rounds`（实测 rc 1 + 一行说明"凭空兜底会把 maxRounds 抬回默认 12（闸 3 就此失效）"；此时日志与投影零写入） | 先 `log --all` 核对现场，再显式补：`rebuild --owner <p> --max-rounds <n>`（`--verifier` 缺省 = owner）；**不要**为了跑通而随便填一个 |
| `lock_taken` | `wipe` 走到删目录那一步时发现 `relay/{token}/.lock/owner` 是**活着的别的进程**（§5.4 的锁身份核对）。此刻投影条目已摘、tombstone 已落，但**不删目录**——`rm -rf` 会连那位竞争者的锁一起抹掉，它还以为自己持锁 | 等那一位收尾后**重跑同一条 wipe**，会走残骸清理并回显 `NOTE=residue_cleaned`；急了就人工核对 `.lock/owner` 再删 |
| `reserved_token` | `wipe --all` 的删侧围栏命中（§十一 item 7）：token 撞上黑板根保留名（`relay` / `relay.json` / `index.json` / `topics` / 任意 `.json` 结尾）、或 `{blackboard}/{token}` 不是目录、或解析后不在黑板根内。**排在读投影之前**，所以是 `ERR=` + 退码 1 + 真零写（连条目与 tombstone 都没落） | 这个 token 名字本身不安全：**换个不带保留名含义的 token 重开**，别去手改 `relay.json` 绕过围栏；确实要清那块路径由人工核对后自己删 |

**stderr 上还有一条独立的 `WARN` 通道**——既不是 §6.1 的 `ERR=`，也不是 §6.2 的 `REASON=`。前 15 行从 `relay-core.cjs` 的出口数出来，最后一行来自 `waiter.sh` 自己的 stderr（不是 node 侧）。它们都只是一行 `werr(...)` / `printf … >&2`，**不参与退出码**，所以出现时退码仍是该动词／该轮自己的正常值。下表标 ★ 的是本轮在临时黑板里实跑复现过的，其余是源码读出的（触发条件要 `ps` 缺失 / 跨用户 pid / 权限异常，本机构不出来，**未实测**）：

| WARN | 出处 | 触发条件（一句话） |
|---|---|---|
| ★ `projection_unreadable` | `readProjectionForRead` | `check` 读到 `relay.json` 存在但解析失败/形状不对（含 `relays` 或某一格 `participants` 被写成数组，复审 §3-2，此时 WARN 里带出是哪一格）；文件**不存在**时不打（`rm relay.json` 现场实测静默） |
| ★ `log_missing` | `doCheck()` 里 `WARN=log_missing` 那一处 |  投影里有本 token 条目、但 `relay/{token}/log` **不存在**（`scanLogDir` 的 `ENOENT` 档）→ `REASON=missing`，rc 仍 0 |
| `log_unreadable` | `doCheck()` 里 `WARN=log_unreadable` 那一处 |  日志区**存在但读不出**（`readdirSync` 抛非 ENOENT，如被换成普通文件/权限异常）→ 同样 `REASON=missing`，rc 仍 0 |
| `skip_kill` | `killWaiter()` 里 `WARN=skip_kill` 那一处 |  pid 文件里的进程活着、但命令行不含"waiter.sh + 本黑板 + 本 token"三要素（多半是 pid 被回收给别人的进程）：**不杀**、只清 pid 文件并吵出来 |
| `stop_no_ps` / `wipe_no_ps` | `killWaiter()` 里 `WARN=" + via + "_no_ps` 拼接处 |  系统里找不到 `ps`，无法核对命令行 → 放弃杀进程（前缀就是触发它的动词） |
| `stop_kill_EPERM` / `wipe_kill_EPERM` | `killWaiter()` 里 `WARN=" + via + "_kill_" + e.code` 拼接处 |  `kill` 抛 EPERM（pid 属于别的用户）：未确认停止，既不删 pid 文件也不装作没事 |
| `wipe_summary_dir` | `removeTaskPeriphery()` 里 `WARN=wipe_summary_dir` 那一处 |  `--all` 删 `{blackboard}/{token}/` 摘要区失败（权限等）→ 只吵不阻断，调用方须自行兜底 |
| `wipe_topic_queue` | `removeTaskPeriphery()` 里 `WARN=wipe_topic_queue` 那一处 |  `--all` 删某个 `topics/{token}.*` 队列失败 → 同上（正常路径下目录已改递归删，见 §十一 第 7 条实测） |
| ★ `rebuild_ghost_participant` | `replayInto()` 里 `WARN=rebuild_ghost_participant` 那一处 |  重放遇到 `msg`/`reject` 把柄交给一个**从没 join 过**的平台（脏日志）：按 peer 登记（水位 0、不算已读），`PARTICIPANTS=` 会因此虚高 |
| ★ `rebuild_skip_record` | `replayInto()` 里 `WARN=rebuild_skip_record` 那一处 |  痕的 `kind` 不在 §3.2 的 8 种之内 → 跳过该条继续重放，不中断 |
| ★ `rebuild_unreadable` | `doRebuild()` 里 `WARN=rebuild_unreadable` 那一处 |  重放途中某条痕读不出 → **保守计一轮**（`round +1`）其余照常，所以复原出来的 `ROUND` 可能偏大（宁可提前撞闸 3，不可抬高它） |
| ★ `rebuild_facts_from_args` | `doRebuild()` 里 `WARN=rebuild_facts_from_args` 那一处 |  `rebuild_damaged` 的解除回执：`owner`/`maxRounds` 来自命令行人工输入而非日志 |
| ★ `join_flags_ignored` / `submit_verifier_only` / `rebuild_facts_from_log` | `doJoin`/`doPost`/`doRebuild` | 三种软忽略：重复 join 带 `--verifier`/`--max-rounds`、`--submit` 带 `--to`、首条读得出却仍给 `--owner/--max-rounds` —— 一律以日志/条目为准，本次忽略。**终审 C② 之前这三行是冒号式裸行 `WARN: …`**（不带码位、按前缀解析的接入方认领不到），现已收口成 `WARN=<码> `，正文一字未改 |
| ★ `resurrect_denied` | `doJoin()` 里 tombstone 命中处 | `join` 一个已被 wipe 的 token：stdout 同时回 `ERR=resurrect_denied`（§6.1），stderr 这行补作案底（何时、被谁 wipe）。案底两个字段都来自 `relay.json`，可被手写污染 → 走 `safe()`，所以行里不会出现裸 ESC 或第二条伪诊断 |
| ★ `wipe_confirm_required` | `doWipe()` 的 blocked 二次确认处 | `blocked` 条目上不带 `--force` 的 `wipe`：stdout 回 `ERR=confirm_required` + 现场键，stderr 这一行中文提示（**终审 C② 之前是不带任何前缀的裸行**）。退码仍是 1 |

**stderr 的形状契约（终审 C②）**：`relay-core.cjs` 里**只有一个** stderr 出口（`werr()`），每一行必然以 `WARN=<码> ` 或 `ERROR: ` 开头，正文里来自黑板的任何原文（投影字段、tombstone 的 `wipedAt`/`wipedBy`、日志里的名字、底层异常消息与路径）都先过 `safe()` —— `\n`/`\r`/`\t` 落成字面量、其余 C0 与 DEL 落成 `\u00XX`。因此"照行首前缀解析 stderr"的接入方**不可能**被黑板原文凭空喂出第二行、也拿不到一条伪造的诊断。表里 `ERR=` 行对应的中文说明同样收进 `ERROR: ` 前缀（此前 `wipe 拒绝：…`、`rebuild 拒绝：…`、`blocked 需二次确认…` 是不带前缀的裸行）。
| ★ `check_untrusted_output` | `waiter.sh` 的 `_withhold()`（**不是 node 侧**；同函数里那一行 `printf 'WARN=check_untrusted_output 已拦下 %s 行非判据输出、判据不可用 %s 轮（黑板原文不转给人，判据按不可信处理）\n' "$DROPPED" "$PROBE_FAILS" >&2`） | waiter 这一轮把 `check`／探针的 stdout 判成"不可采信"并且拦下过非判据行时打，两个数字都是 waiter 自己算的（拦下行数 `DROPPED`、判据不可用轮数 `PROBE_FAILS`），**一个进程生命周期内只报一次**。实测（给 `relay.sh` 套一层"check 之后多打一行 `JUNK=1 fixture-extra-line`"的壳）：waiter stdout **恰好一行** `RELAY_EXIT=4 TOKEN=ut PLATFORM=oc REASON=check_unavailable ROUND=0/12` + 退码 4，stderr 恰好这 140 字节一行 `WARN=check_untrusted_output 已拦下 1 行非判据输出、判据不可用 1 轮（黑板原文不转给人，判据按不可信处理）`，被拦下的原文在 stderr 上出现 **0 次**（`/bin/bash` 3.2.57 实测，bash 5.3.0 同） |

### 6.2 读侧 `REASON=`

`check` 只会给这 5 个值（实测逐个复现）：

| REASON | 含义 | 码 |
|---|---|---|
| `new_msg` | 区间内有该我看的痕（`PENDING=1`） | 1 |
| `not_my_turn` | `status ∈ {handoff,verifying}` 但 `TURN != 我`（**没 join 过的平台也走这一档**，实测 `bob check` → `not_my_turn`） | 4 |
| `no_new` | `MAX_SEQ == MY_SEQ`，看过都看完 | 4 |
| `terminal` | `status ∈ {approved, blocked}`（实测 blocked 时 `TAIL_KIND=timeout`） | 3 |
| `missing` | "判不了"的**唯一**读侧出口，四条现场都折成它，rc 恒 0：① 条目本来不存在（未发起 / 已 wipe）——**安静**，不打任何 WARN；② `relay.json` 存在但读不出 → `WARN=projection_unreadable`；③ 条目还在但 `relay/{token}/log` **不存在** → `WARN=log_missing`；④ 日志区存在但读不出（被换成普通文件等）→ `WARN=log_unreadable`。③④ 是同一件事的两级：`log_missing` 说"整体消失了"，`log_unreadable` 说"里面有东西但我读不出"。**终态优先于它们**：投影说得出口"已经结束了"就回 `terminal`，waiter 靠它干净退出 | 5 |

`check` 面对"日志区消失"为什么要**降级而不是拒绝**（③④ 仍退 0、只把 `REASON` 写成 `missing`）：`check` 每 `--interval` 秒被 waiter 调一次，它是 waiter 的唯一输入。退码非 0 会让 waiter 把"现场脏了"误读成"参数/环境错了"（那是码 2 的语义，要求人改配置），而 `REASON=no_new` 又会让它白等一轮超时——两条都不收敛。降级 + 一个能判据的词，waiter 才能走码 5 立刻停手并自删 pid 文件（约束 2）。**读侧永不重建投影**：顺手重建等于把"唯一写者"的位置让给读侧，那是并发写事故，复原是 `rebuild` 与人的职责。

`waiter.sh` 摘要行额外会出现这几档（`check` 给不出，是 waiter 自己判的）：

| REASON | 码 | 含义 |
|---|---|---|
| `projection_corrupt` | 5 | `missing` 的分档：`relay.json` **存在**但读不出而 `log/` 还在 = 真相还在、投影可复原（实测 waiter 靠 stderr 的 `projection_unreadable` 分档；`check` 本身仍回 `missing`）。但**不能直接跑 `rebuild`**：整份文件是垃圾时 rebuild 第一步就要读它，实测 `rc=1` `ERROR: relay.json 已损坏，拒绝按空投影覆盖`。正确次序是 `mv relay.json relay.json.broken` → 再逐 token `rebuild`（§4.4） |
| `parent_gone` | 5 | `--parent-pid` 指向的宿主已退出（防孤儿自杀，不是任务被擦） |
| `already_running` | 6 | 本平台已有 waiter（闸 6 单实例） |
| `all_exited` / `waiting_peers` | 3 / 4 | 仅 `--confirm-exited` 模式：全员 `phase=exited` / 到点未齐 |
| `killed` | 143 | 被 `stop` / `wipe` / 信号 kill |
| `check_unavailable` | 4 | **判据不可用，它本身不是判据**。两种来源：① 普通模式下 `check` 没跑出可解析的 `PENDING=` 行（脚本坏了/权限问题/stdout 被加料）；② **`--confirm-exited` 模式下收尾探针行缺 `MISSING`/`EXITED`/`TOTAL` 任一键，或某个键值没通过 `_is_uint`** —— `_judge` 整行不采信 → `_probe_failed`，`REASON` 就落成这一档（不是 `waiting_peers`、也不是 `all_exited`）。两者都"本轮什么都不认定"，仍是**有界**的：跳到 timeout 判定与切片睡，最多 `--timeout` 后出码 4。实测（`--confirm-exited --timeout 3`，把 `confirm_probe` 的 node 换成只打 `MISSING=0 EXITED=1` 两键的壳）→ `RELAY_EXIT=4 TOKEN=cf PLATFORM=claude REASON=check_unavailable ROUND=0/12` + 退码 **4** + **stderr 恰好 0 字节**（缺键不会漏出 `[: : integer expected` 那类裸 shell 报错）；探针一行都不打（node 直接 `exit 1`）时同形状。**所以拿到 `check_unavailable` 不是"对端已死"的证据，不得据此擦黑板**（见 §七 码 4 行与 §十二） |

**码 2 的 `REASON` 是第三套命名空间**（按出错位置点名，与上面两张表都不通用；共 **11 个**值，与 `waiter.sh --help`（usage 段里 REASON 清单那两行）的自述清单一致）：`empty_blackboard`（blackboard 传空）、`no_blackboard`（目录不存在）、`bad_name`（token/platform 为空 / 以点开头 / `__proto__` / 含路径分隔符）、`unknown_arg`（未知 flag）、`bad_interval` / `bad_timeout` / `bad_parent_pid`（不是正整数）、`missing_args`（位置参数不足 3 个）、`no_node`（PATH 里没有 node，`waiter.sh` 的 `command -v node` 那一行）、`no_relay_sh`（waiter 同目录缺 `relay.sh`）、`pid_write_failed`（`relay/{token}/.waiter-<platform>.pid` 写失败，`waiter.sh` 里 `take_pid || die2 pid_write_failed` 那一行——实测同条件下闸 6 常先给码 6 `already_running`，所以这一档很少见）。

## 七、`waiter.sh` 退出码契约（§八）

```
bash '<PLUGIN_ROOT>/scripts/waiter.sh' <blackboard> <token> <platform> \
     [--interval 5] [--timeout 540（≤21600）] [--parent-pid <宿主pid>] [--confirm-exited]
```

| 选项 | 缺省 | 说明 |
|---|---|---|
| `--interval` | 5 | `check` 判据的采样间隔（它要起 node，5s 是 §八 定的成本下限）。另有 **0.5s 一级急停探针**用 bash 内置 `test`，不起进程 |
| `--timeout` | **540**（上界 **21600** = 6h） | 本轮最长等待。刻意小于宿主对后台命令的 10 分钟强停线，让 waiter 自己先到点返回码 4（实测 `--timeout 120`、`2`、`3` 均可用）。**终审 I② 补上界**：此前只有下界，`--timeout 999999999`（31 年）会被完整接受——宿主侧的定时任务就此挂死、"这一轮是谁结束的"永远没有答案。超限按既有 `bad_timeout` 档拒绝（实测退码 2 + 一行 `ERROR: --timeout 超过上限 21600: [999999999]（上界 = 6 小时；要更长请拆成多轮等待）` + 一行 `RELAY_EXIT=2 … REASON=bad_timeout ROUND=0/0` 摘要、零副作用）。上界是**闭区间**：`--timeout 21600` 照常放行。`--interval` 不需要另立上界——主循环 0.5s 切片睡、每片回头比 `SECONDS` 与 `TIMEOUT`，实测 `--interval 999999999 --timeout 2` 仍在 2s 以码 4 出场（`REASON=no_new`、stderr 0 字节），等待上界始终由 `--timeout` 单独决定 |
| `--parent-pid` | 无 | 宿主进程号，每轮 `kill -0` 探活，宿主已退即以码 5 自杀。拿不到可靠值就省略，仍受 `--timeout` 兜底 |
| `--confirm-exited` | 关 | owner 收尾模式：判据换成"全员 `phase=exited`" |

**退出摘要（stdout 恰好一行，任何码都会打，实测包含 2 与 143）**：

```
RELAY_EXIT=<码> TOKEN=<token> PLATFORM=<p> REASON=<check 的 REASON> ROUND=<n>/<max>
```

| 码 | 含义 | AI 必须做什么 | 可否重启 waiter |
|---|---|---|---|
| **1** | 有该我看的流痕（`REASON=new_msg`） | `check` 记下 `MY_SEQ`/`MAX_SEQ` → `log` 读区间 `(MY_SEQ, MAX_SEQ]` 内给自己的痕 → `ack` → 干活 → `phase done` → `post`（或 `submit`/`approve`/`reject`）→ 重启 waiter | ✅ 必须重启 |
| **3** | 终态到达（`REASON=terminal`）；`--confirm-exited` 下 `REASON=all_exited` = 全员已退出 | `phase exited`，然后**停手**：不重启、不再写任何痕、把结论报给用户。**"停手"只豁免非 owner**：owner 的码 3 之后还要走 §十二 的 `--confirm-exited → wipe`，否则违反约束 3 | ❌ 禁止 |
| **4** | 本轮 `--timeout` 到点且无新流痕（`REASON=no_new` / `not_my_turn` / `waiting_peers` / `check_unavailable`） | 自己记 timeout 计数（**脚本不持久化**）：连续 <3 次 → 重启；**连续 3 次 → `stop`** 转 `blocked` 交人。例外：`--confirm-exited` 收尾 waiter 的码 4 里**只有 `REASON=waiting_peers` 这一档**不走本格——它是"对端已死"的证据、直接进 wipe（§十二）。同一格里出现的 **`REASON=check_unavailable` 不是证据**：收尾探针的 `MISSING`/`EXITED`/`TOTAL` 三键不齐（或没过 `_is_uint`）时落的就是它，含义是"判据跑不出来"，动作是**停下来查判据通道（node 是否可用 / relay.sh 是否完整）并报给人，绝不 wipe**——终态必擦黑板（约束 3）不构成在判据不可用时擦板的理由，wipe 错了别人的现场就没了（§六 码 2 行同口径） | ⚠️ 仅有界重启 |
| **5** | 条目/日志区消失（`missing`）、宿主已退出（`parent_gone`）、投影损坏（`projection_corrupt`） | **立刻停手**：不解释、不重启、不重建、不 `join`；`projection_corrupt` 是唯一**可能**复原的一档，但复原要人来（且整份 `relay.json` 是垃圾时 `rebuild` 会先拒，必须 `mv` 走再逐 token 复原，见 §4.4）——它不是 AI 的自动重试接口 | ❌ **绝对禁止重启** |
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

`--confirm-exited` 实测三档（同一块临时黑板、同一个 token `cf`，双引擎同果）：

```
RELAY_EXIT=3 TOKEN=cf PLATFORM=claude REASON=all_exited ROUND=1/12         # 齐人（TOTAL>=1 且 EXITED==TOTAL）
RELAY_EXIT=4 TOKEN=cf PLATFORM=claude REASON=waiting_peers ROUND=1/12      # 到点未齐 —— 这一档才是"对端已死"的证据
RELAY_EXIT=4 TOKEN=cf PLATFORM=claude REASON=check_unavailable ROUND=0/12  # 探针跑不出/三键不齐 —— 判据不可用，不是证据
```

齐人判定按 `participants` **键数**算，`TOTAL=0` 不算齐（§十）。第三档是探针形状收紧后的行为：`--confirm-exited` 下 `_judge` 要求 `confirm_probe` 那一行 **`MISSING` / `EXITED` / `TOTAL` 三键齐、且值都过 `_is_uint`**，缺任一键**整行不采信** → `_probe_failed` → 摘要行落成 `REASON=check_unavailable`、`ROUND=0/12`（轮次比保持初值，不会被脏行盖成 `ROUND=/`）、**stderr 0 字节**。实测（把 `confirm_probe` 用的 node 换成只打 `MISSING=0 EXITED=1` 的壳，`--timeout 3`）→ 退码 4 + 上面第三行那个形状，`grep -c 'integer expected'` = 0；探针一行都不打（node `exit 1`）时同形状。**别把它读成 `waiting_peers`**：它说的是"我判不了"，不是"对端死了"。

**waiter 的 stderr 通道**：除了 relay 透传的 `WARN=log_missing` / `WARN=projection_unreadable`，waiter 自己还会打一行 `WARN=check_untrusted_output 已拦下 <n> 行非判据输出、判据不可用 <m> 轮（黑板原文不转给人，判据按不可信处理）`（`waiter.sh` 的 `_withhold()`；整行原文与复现见 §6.1 WARN 表末行）。它**只是诊断**：不写 stdout、**不参与退出码**（实测那一轮退码仍是它自己的 4），一个进程内最多打一次。决策永远只读 stdout 那行 `RELAY_EXIT=`。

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
3   → relay.sh "$BB" report <p> phase exited，然后停手（不重启、不再写任何痕）；**若 <p> 就是 owner，收尾没完**：见下【owner 收尾】
4   → 我自己记 timeout 连续计数：不足 3 次重挂 waiter；满 3 次执行 stop
5/6/2/143 → 立刻停手，把现场报给用户，禁止重挂、禁止 join 重建（码 5 不要用 check 复核，见下）

【owner 收尾】（只有 PLATFORM == owner 的那一方执行；owner = 首次 join 的发起方，见 §二 `.owner`）
relay.sh "$BB" report <p> status            # 判 owner：参与方那一行 role 列写 owner 的就是它
bash '<PLUGIN_ROOT>/scripts/waiter.sh' "$BB" report <p> --confirm-exited --timeout 120
3 / REASON=all_exited    → relay.sh "$BB" report <p> wipe           # 终态已确认，擦黑板（约束 3）
4 / REASON=waiting_peers → 前后各跑一次 relay.sh "$BB" report <p> log 1，首行"共 N 条"的 N 不变
                            → 这个超时就是"对端已死"的证据，同样执行 wipe
4 / REASON=check_unavailable → **判据跑不出来（收尾探针 MISSING/EXITED/TOTAL 三键不齐、或 check 本身失败），
                            它不是"对端已死"的证据，禁止据此 wipe**：把摘要行与 stderr 原样报给用户，
                            先排查 node / relay.sh 是否完好，修好后再跑一次收尾 waiter
                         # 注意：收尾 waiter 跑在已 approved 的条目上，此处码 4 是**正常出口**，
                         # 不进上面"连续 3 次码 4 → stop"那一格——approved 上 stop 只会拿
                         # ERR=terminal（实测），拿它当出口 = 终态永远没擦黑板
非 owner 读到码 3 后 `phase exited` 即止，不起收尾 waiter、不碰 wipe。

细节看 '<PLUGIN_ROOT>/references/relay-protocol.md'（判据、错误码、wipe 语义）。
```

- 假设的能力：后台命令**退出会主动通知会话**，且通知里带得到退出码；能拿到宿主 CLI 的进程号（拿不到就省略 `--parent-pid`，waiter 仍受 `--timeout 540` 兜底自灭）。
- 取宿主 pid 的写法（实测 bash 3.2 纯内建可用）：`PARENT="$PPID"`——`$PPID` 就是当前 shell 的父进程，**必须在宿主进程自己的作用域里直接取**。别再写 `$(ps -o ppid= -p $$ | tr -d ' ')`：顶层两种取法实测等价，但 `ps` 多一次 fork 和一个 PATH 依赖，而"在 `$( … )` 里再套一层 shell"这个形状一旦被 `sh -c` / 命令替换包一层，`$$` 与 `$PPID` 取到的就是那层临时 shell（用完即弃），`--parent-pid` 于是指向一个几秒后消失的 pid，§七 的 `parent_gone`（码 5）会提前退；指向长期存在的无关 pid 时则会空转到 `--timeout` 才自灭。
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
3 → phase exited，停手，不再执行；**若 <p> 就是 owner，收尾没完**：见下【owner 收尾】
4 → 连续计数不足 3 次就再执行一次；满 3 次 stop 转 blocked 交人
5/6/2/143 → 停手报用户，禁止再执行、禁止 join 重建、禁止用 check 复核码 5

【owner 收尾】（只有 PLATFORM == owner 的一方；B 档里就是同一回合里再跑一条前台命令）
relay.sh "$BB" report <p> status        # 判 owner：参与方那一行 role 列写 owner 的就是它
bash '<PLUGIN_ROOT>/scripts/waiter.sh' "$BB" report <p> --confirm-exited --timeout 120
3 / all_exited     → relay.sh "$BB" report <p> wipe
4 / waiting_peers  → 两次 relay.sh "$BB" report <p> log 1 的首行"共 N 条"不变 ⇒ 对端已死的证据 → 同样 wipe
4 / check_unavailable → 判据跑不出来（探针三键不齐 / check 失败），**不是证据，禁止 wipe** → 报用户排查 node 与 relay.sh 后重跑
                     # 此处码 4 是正常出口，不接"3 次 → stop"那一格（approved 上 stop 拿 ERR=terminal，实测）
                     # 但只有 waiting_peers 才是"对端已死"那一档；check_unavailable 走上面那条，别混
非 owner 到码 3 即止，不起收尾 waiter、不碰 wipe。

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

1. **只认参与方**：调用方必须是 `owner` / `verifier` / 已登记参与方之一，否则 `ERR=no_such_participant:<p>` + 一行中文说明，**零写入**（实测）。这道闸排在终态校验**之前**——陌生平台在 `running` 条目上拿到的是 `no_such_participant` 而不是 `not_terminal`。`--force` 不是身份通行证，它只豁免"`blocked` 也要二次确认"。这是模板纪律之外的**脚本级**守卫，非参与方连误擦的机会都没有
2. **只允许终态**：`approved` / `blocked`。非终态 → `ERR=not_terminal`，`--force` 也越不过（实测）
3. **`blocked` 要二次确认**：不带 `--force` → `ERR=confirm_required ROUNDS=0 STATUS=blocked LAST="对端 3 次超时未响应"`，一条都不删。把轮次与最后流痕复述给人、得到确认后才是 `wipe --force`
4. 杀本 token 下**所有**在跑的 waiter（按 `relay/{token}/.waiter-*.pid` **文件名**扫，不按 participants 名单——名单会漏"起了 waiter 却没 join"的平台），所以不需要先手工 kill。杀之前先核命令行（`waiter.sh` + 黑板 + token 三要素），核不上就只清文件不动进程并打 `WARN=skip_kill`（§6.1 WARN 表）
5. 摘投影条目 + 写 tombstone → 删 `relay/{token}/` 整目录（含 `log/`、`.lock`、pid 文件）。实测回显：`WIPED=all DELETED=relay.json#relays.all relay/all/.lock relay/all/log`。删目录前还要核 `.lock/owner`：主人是活着的别人 → 停在删目录之前回 `ERR=lock_taken`（§6.1），因为 `rm -rf` 会连那位的锁一起抹掉
6. **不删 `relay.json` 本身**——tombstone 要在里面拦住迟到 join 把已擦的任务悄悄复活，所以 `relays` 被摘空之后文件照留（实测 `{"version":1,"relays":{},"tombstones":[ … ]}`）。擦完后 relay 侧只剩 `relay.json`，`relay/` 目录本身会被 `relay.sh` 顺手 `rmdir` 掉（实测 `find` 结果）。**全仓只有 `clear` 的全量模式会删 `relay.json`**（README §4.3「clear」三种模式、设计 §十 的裁定），`wipe` 无论带不带 `--all` 都不删
7. `--all` 才越界带走 relay 之外的两块，且**动手前先过三道删侧围栏**（终审 C①：token 同时是黑板根下的一条路径，光有 join 侧禁名挡不住存量/手写条目）：① 保留名判定 `relay` / `relay.json` / `index.json` / `topics` / 任意 `.json` 结尾（与 `relay.sh` 入口名单同一份）；② 摘要区必须是**目录**（`lstat`，软链与非目录一律不删——绝不 `rmSync` 一个文件，更不跟软链递归）；③ 包含性校验 `path.dirname(path.resolve(blackboard, token)) === path.resolve(blackboard)` 且解析结果恰好等于 `blackboard/<token>`。任一不过 → 排在读投影**之前**返回 `ERR=reserved_token` + 退码 1 + 一行 `ERROR: --all 拒绝删 relay/ 之外的路径…该 token 与黑板根条目冲突，未删除任何路径`，`relay.json` 与 `relay/{token}/` 都原封不动（真零写，实测）。围栏过了才谈得上下面两块：
   - `{blackboard}/{token}/` 摘要区整目录递归删（`fs.rmSync`，实测 `DELETED` 里多出 `report/claude`）
   - `topics/` 下**本 token 的每一个平台队列**——`topics/{token}`、`topics/{token}.claude`、`topics/{token}.oc` … 连同各自的 `queue/` / `done/` / `failed/` 子目录一并递归删（实测这三项都出现在 `DELETED` 里，跑完 `find` 一个不剩）。这是本 token 的投递队列，随任务一起消失是对的；**别的 token 一个不少**：同前缀的 `topics/{token}-v2.claude`（不以 `token + "."` 开头）与 `topics/{别的token}.{平台}`、以及 `{blackboard}/{别的token}/` 摘要区实测全部原样保留
   - 默认不越界，因为同一 token 可能还在跑普通 push/pull；`--all` 的语义就是"这个任务整体不要了"
   - 这两块删除**失败只吵不阻断**（权限异常时回显仍不带该项，stderr 给 `WARN=wipe_summary_dir` / `WARN=wipe_topic_queue` + `请人工清理`，wipe 整体仍是退码 0）——调用方若要求"终态必擦干净"，`--all` 之后自己 `find` 复核一次
   - 反过来也成立（`test/wipe.test.sh` 钉了一条反向不变式）：`--all` 跑完后用 `find` 做黑板目录树快照对比，**实际消失的路径集合必须被 `DELETED=` 清单覆盖**（自己就在清单里、落在某条清单项的子树里、或它是某条清单项的祖先），清单外的路径一个都不许消失；实测证人 `index.json` / `topics/other.oc/queue/msg.json` / `relay/<别的token>/log/000000001.json` 全部存活

**wiped token 不能被复活（外平台最该记住的一条）**：

```
$ relay.sh "$BB" all oc join          # 该 token 已 wipe
WARN=resurrect_denied token all 已于 2026-12-04T11:15:45+0800 被 claude wipe，请换新 token，或人工从 relay.json 的 tombstones 里删掉这条
ERR=resurrect_denied                  # 退出码 1
$ relay.sh "$BB" all oc check
PENDING=0 REASON=missing …            # 退出码 0（读侧只降级、永不重建）
```

- tombstone 只在"投影里没有本 token 条目"时才查案底（即拦住**新建条目**这条路）；已存在条目上的重复 join 走幂等分支
- 上限 20 条滚动淘汰最旧的——要的是"别悄悄复活"，不是"永久拉黑"
- 实现方**不得**用"自动 join"来恢复断链；`join` 只在人显式加入时用
- 崩溃复原：条目已摘但 `log/` 还在 → 再跑一次 wipe 会补删目录并回显 `NOTE=residue_cleaned`。条目不存在 + **没有** tombstone + `log/` 还在 ⇒ 那不是残留，是没擦过的活数据，wipe 绝不删（那种现场该跑 `rebuild`）

## 十二、终态与收尾（外平台该做的动作序列）

- `approved`（自动路径，只有 owner 动手）：各方读到码 3 → 各自 `phase exited` 后停手；**owner** 起一次 `waiter.sh … --confirm-exited --timeout 120`，然后**只按摘要行的 `REASON` 分档**：
  - 码 3 / `all_exited` → `wipe`（齐人，§十）。
  - 码 4 / **`waiting_peers`** 且前后两次 `log 1` 的首行 `共 N 条` 不变（N 就是 `MAX_SEQ`）→ 超时是"对端已死"的证据，同样 `wipe`（§十）。**"对端已死"这条推论只挂在 `waiting_peers` 上。**
  - 码 4 / **`check_unavailable`** → **判据不可用，不是证据，不许 `wipe`**：收尾探针那一行 `MISSING`/`EXITED`/`TOTAL` 三键不齐（或值没过大写无符号整数闸门）、或 `check` 本身跑不出时落这一档。实测 `RELAY_EXIT=4 … REASON=check_unavailable ROUND=0/12` + 退码 4 + **stderr 0 字节**（见 §6.2、§七）。正确动作是**停手**，把摘要行与 stderr 原样报给人，先排查 node / `relay.sh` 是否完好，修好后**重跑一次收尾 waiter**。
  约束 3（终态必擦黑板）**不构成**在判据不可用时擦板的理由——它要求的是"终态已被确认"，而 `check_unavailable` 的含义恰恰是"这一轮什么都确认不了"，此时 `--wipe` 擦掉的可能是仍在推进的活。
- `blocked`（人工路径）：连续 3 次码 4 → `stop`（实测 `STOPPED=claude STATUS=blocked`，日志落一条 `kind=timeout`）→ 走 §十一 的两步确认
- 非 owner **不做清理**：不起收尾 waiter、不碰 `--wipe`。这条从 `d805b54` 起**不再只是模板纪律**——`wipe` 自己有身份闸门（§十一 第 1 条），陌生平台跑 `wipe --force` 得 `ERR=no_such_participant:<p>` 且零写入（实测），误擦别人的收尾现场这条路在脚本层就断了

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
