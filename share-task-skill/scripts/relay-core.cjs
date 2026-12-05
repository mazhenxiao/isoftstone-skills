// relay-core.cjs — 自动接力（auto relay）状态机：relay.json 投影与 relay/{token}/log/ 流痕的唯一写者
// 由 scripts/relay.sh 以 `node "$CORE" <blackboard> <token> <platform> <subcommand> <timestamp> [args...]` 调用；
// 不单独使用：mkdir 锁、信号 trap、参数与黑板校验、拒绝后的空目录清理都在 relay.sh 外壳里（§九）。
// 说明（权威设计：docs/2026-12-03-auto-relay-design.md）：
//   - §五 事件溯源：流痕用 O_EXCL（flag wx）创建，已存在则 seq+1 重试，不存在"覆盖输家"这条路；
//     投影 relay.json 在同一次锁内读→改→tmp/mv 写回，且投影 seq 恒等于日志最大 seq
//   - §九 锁用 mkdir（POSIX 原子，macOS 无 flock）自旋重试，锁目录 mtime 超 10s 视为死锁抢占；
//     本文件 appendLog 开头断言锁目录存在，漏登记 needs_lock 的动词会响亮失败而非静默无锁写
//   - 两把锁（评审 C-1）：token 锁只管同一个 token，投影 relay.json 却是全局单文件 → 本文件在
//     readProjection 处另取全局锁 relay/.lock，保护"读→改→写回"整段，进程退出（含 SIGINT/TERM）
//     时释放。取锁顺序恒为 token → global，绝不反向（无死锁）；有界等待 15s + 死主人/10s 过期抢占
//     （无活锁）；只读动词 check/status/log 两把锁都不取，waiter 的 5s 轮询不受影响
//   - §四 隔离：只写 relay.json 与 relay/，永不碰 index.json 与 topics/
//   - 输出单行 KEY=VALUE 供 AI / waiter.sh 解析；参数错误不产生流痕，也不改投影
//   - §九 守卫类拒绝走 stdout 首行 ERR=<code> + 退出码 1，且日志与投影零新增（唯一例外：闸 3/4 命中
//     时按设计补写一条 kind=blocked 痕转终态，这是"异常必须留痕给人看"的一部分）；参数错误才是 stderr + 2
//   - 退出码：0 成功 / 1 运行期错误（守卫拒绝、投影损坏、写盘失败）/ 2 参数或黑板未配置
//   - 必须叫 .cjs：package.json 有 "type": "module"，命名 .js 会被 node 当 ESM 而 require 直接失效
//   - 本文件从 relay.sh 的 `node -e '…'` 原样抽出（Task 2 复审裁定），为的是能被 `node --check`
//     检查语法、并在被信号中止时只让 ps 回显一行短命令行，而不是整段源码
const fs = require("fs");
const P = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

// slice(2) 而非 slice(1)：node 以脚本文件方式运行时 process.argv = [node, 脚本路径, 参数…]，
// 与 `node -e '…' 参数…`（argv = [node, 参数…]）差一位，这里对齐回外壳当初的位置约定，
// 使 argv[0]=blackboard … argv[4]=timestamp、rest = 子命令自己的参数。
const argv = process.argv.slice(2);
const blackboard = argv[0];
const token = argv[1];
const platform = argv[2];
const sub = argv[3];
const at = argv[4];
const rest = argv.slice(5);

// 终审 I④：platform 是投影里 participants 的键位，保留名一律在入口拒掉（写侧与重放侧同口径）。
requireMemberName(platform, "platform");

function die(msg, code) {
  werr("ERROR: " + msg + "\n");
  process.exit(code);
}

// ---- 注入加固波 2 · P1-2：单行 KEY=VALUE 契约的两道写侧收口 ----
// 背景（injection-audit A 节 P1-1/P1-2、P0-1）：这份契约的消费者是"逐词/逐行切分"的一方 ——
// 照抄接入文档模板的第三方脚本、AI 的解析、waiter 的判据行。值里出现空白会让键位右移，出现
// 换行会凭空多出一行判据（`PENDING=1 REASON=new_msg` 那种伪造），出现裸双引号会提前闭合 LAST=。
// 波 3 已经在文档侧把承诺写成"任何键值内不含空白、正文一律单行化"（references/relay-protocol.md
// §二 + §4.3、skills/auto/SKILL.md），本段就是那条承诺在**写侧**的兑现处。
//
// oneLine(<正文>)：把黑板里取出的正文（rec.text 等不可信数据）单行化后再进 KEY=VALUE 行 ——
// 反斜杠先转义（否则 "真反斜杠 + n" 与 "\n" 两种输入会撞成同一个字面量、且无法还原），再把
// \n / \r / \t 落成两字符字面量，其余 C0 控制字符（ESC 之类会被终端解释成转义序列）按 \u00XX
// 兜住，最后转义包裹用的双引号。判据：修复后**任何**黑板正文都无法在 stdout 上造出第二个以
// PENDING= 开头的行（relay.test.sh / wipe.test.sh 各钉了一条）。
// 注意它只用于 KEY=VALUE 行；doStatus/doLog 的多行自由文本区不走这里（形状保持不变，见那两个函数的注释）。
function oneLine(value) {
  return String(value == null ? "" : value)
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t")
    .replace(/[\u0000-\u001f]/g, function (c) {
      return "\\u00" + ("0" + c.charCodeAt(0).toString(16)).slice(-2);
    })
    .replace(/"/g, '\\"');
}

// safe(<外部值>)：终审 C② 的写侧收口。oneLine() 已经把 \n / \r / \t 落成字面量、把 C0 兜成
// \u00XX，但它按 §二:97 的既定契约**故意保留空格与 0x7F（DEL）**——对 LAST= 这种"给人读的引文
// 窗口"这是对的，对 stderr 诊断行不够：DEL 会让某些终端吃掉后续字符。safe() = oneLine() 之后再
// 逃 [\u0000-\u001f\u007f]，用于"黑板里取出来的任何原文"（投影字段、tombstone 字段、日志里的名字、
// 底层错误消息里的路径）。判据见 guard.test.sh 的 C② 块：带 ESC + 真换行的 wipedBy 改前能把
// stderr 撑成 2 行并伪造出一条 `WARN=fake_peer ERROR=…`，改后 stderr 恰 1 行且以 WARN=/ERROR: 开头。
function safe(value) {
  return oneLine(value).replace(/[\u0000-\u001f\u007f]/g, function (c) {
    return "\\u00" + ("0" + c.charCodeAt(0).toString(16)).slice(-2);
  });
}

// werr(<整行>)：**本文件唯一的 stderr 出口**。终审 C② 的另一半——"照 WARN=/ERROR: 前缀解析
// stderr"的接入方（宿主 AI / 第三方脚本）必须能信任这个通道只承载自家诊断。它不新增折行规则
// （外部值已在各处过 safe()），只做**漏网兜底**：任何残留的 C0/DEL 都转成 \u00XX，因此黑板原文
// 无论来自哪个没被点名的插值（e.message、ps 输出、日志里的名字）都无法在 stderr 上凭空多出一行。
// 只兜控制字符、不动引号与反斜杠：stderr 不是 KEY=VALUE 通道，转义 " 只会让人读不懂。
// 行尾那个真换行是**调用方给的结束符**，不属于"外部原文"：先摘掉再折叠、写完再补回去。
// 否则整条诊断只剩一个字面量 \n、stderr 上永远没有真换行（`wc -l` 恒为 0、`grep -c ''` 恒为 1，
// "恰 N 行"的钉子会全部假绿），而且多条诊断会黏在同一行上被前缀解析器吃掉后面那条。
function oneErr(value) {
  return String(value == null ? "" : value)
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/[\u0000-\u001f\u007f]/g, function (c) {
      return "\\u00" + ("0" + c.charCodeAt(0).toString(16)).slice(-2);
    });
}
function werr(line) {
  var s = line == null ? "" : String(line);
  var tail = "";
  while (/[\r\n]+$/.test(s)) { tail = "\n"; s = s.replace(/[\r\n]+$/, ""); }
  process.stderr.write(oneErr(s) + tail);
}

// nm(<键名>, <名字位>)：纵深断言。relay.sh 的 token/platform 白名单（P1-1）只管**入口**，
// 黑板里还躺着白名单落地之前写下的老数据、以及手工损坏/越权改写的投影与流痕。所以拼行前对
// turn / owner / verifier / to / status / kind 这些名字位再判一次：一旦含空白或 =，走既有 die
// 响亮报错（码 1、stdout 一个键都不出），绝不静默把会被下游切错的那行打出去。
// 终审 I①（对既有裁决 C-3 的边界修正）：拒绝条件再加 C0 与 DEL（[\u0000-\u001f\u007f]）。
// 根因是这条通道**只过 nm、不过 oneLine**：`check` 的 10 键判据行与 `rejectWith` 的 ERR= 行都
// 直接拼 nm() 的返回值，于是投影 `turn="a\u001b]0;pwn\u0007b"` 能把裸 ESC/BEL 原样带上 stdout
// （实测改前：`TURN=a^[]0;pwn^Gb`，判据行是"宿主 AI 唯一被要求逐字信任"的机器通道）。
// 仍然**不给** `[` / `$(` / 反引号 / `;` / `|` / `&` 加黑名单（维持 C-3 原裁决）：它们作为被引号
// 包裹的数据惰性无害，加了会误杀真实任务名；而 C0/DEL 的消费者是**终端**，终端不做引号语义。
// 消息里的脏值仍走 safe() 折叠（终审 C②：拒绝消息本身也不许把控制字符送上终端）。
// 返回原值（可为空串）：TAIL_* 的空串与 "-"（无持柄方）都是既有契约取值，nm 不做兜底替换。
function nm(slot, value) {
  const v = value == null ? "" : String(value);
  if (/[ \t\r\n\f\v=]/.test(v) || /[\u0000-\u001f\u007f]/.test(v)) {
    die(slot + " 含空白或 =（含 C0/DEL 控制字符同样拒绝），拒绝拼进单行 KEY=VALUE 契约（名字位请只用字母数字 . _ -；" +
      "黑板里出现这种值说明是老数据或被改写的投影/流痕，请核对 relay/ 后跑 rebuild）: [" +
      safe(v).slice(0, 40) + "]", 1);
  }
  return v;
}

// ---- 注入加固波 2 · P2-5：调用方提前关管道时的统一兜底 ----
// 审计实测 `relay … check | head -1` 会把一整段 V8 栈打到 stderr、退出码也不是约定枚举：
// 那些非判据文本混进了调用方（AI / 第三方脚本）读的现场，形状比"少一行输出"糟得多。
// node 默认不接 SIGPIPE，管道被关掉时 write 变成流上的 'error' 事件，无人监听就成了未捕获异常。
// 这里统一兜住：任何写不出去的错误（EPIPE / ERR_STREAM_DESTROYED / 写入后流已 end，
// 也包括磁盘满之类）一律**安静退出**，退出码沿用本次调用本应给出的约定值（rejectWith / die
// 已经把它写进 process.exitCode），不新造码、不把成功变成失败。
function quietPipeExit() {
  const code = typeof process.exitCode === "number" ? process.exitCode : 0;
  process.exit(code);
}
["stdout", "stderr"].forEach(function (name) {
  process[name].on("error", quietPipeExit);
});

const projectionFile = P.join(blackboard, "relay.json");
const tokenDir = P.join(blackboard, "relay", token);
const logDir = P.join(tokenDir, "log");
const lockDir = P.join(tokenDir, ".lock"); // bash 侧 acquire_lock 的同一路径
// C-1：relay.json 是一份**全局**文件，而 .lock 是按 token 的 → 两个 token 的读-改-写会互相覆盖。
// 第二把锁 relay/.lock 保护"投影读→改→写回"整段，由本文件在 readProjection 处取、进程退出时放。
const projLockDir = P.join(blackboard, "relay", ".lock");
const PROJ_LOCK_WAIT_MS = 15000;  // 等全局锁的上限：正常持锁只有几十毫秒（node 启动到写盘）
const PROJ_LOCK_STALE_MS = 10000; // 与 bash 侧 token 锁同口径：超 10s 未更新视为持锁者已崩
const DEFAULT_MAX_ROUNDS = 12;
const TOMBSTONE_KEEP = 20; // §十 tombstone 滚动上限：只留最近 20 次擦除，够追凶又不让 relay.json 长胖
// §六 status 枚举里的终态集合：进入后拒绝一切写日志请求（闸 5"终态不可回退"）
const TERMINAL_STATUS = { approved: 1, blocked: 1 };
// §六 介入判据的第一条：只有这两种 status 才可能"该我动手"。running（我正在干活）与 idle
// 都不在其中——判据是合取式，status 不满足就是不动手，契约不给它单独的 REASON，回 no_new。
const ACTIONABLE_STATUS = { handoff: 1, verifying: 1 };
const pad9 = (n) => String(n).padStart(9, "0");
// 平台名可能撞上 Object.prototype 键（__proto__/constructor），只用自有属性判定参与方
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
// ---- 终审 C①：黑板根保留名（与 relay.sh 的 case 名单同一份）----
// 为什么需要它：token 会被拼成 blackboard/<token> 这条**路径**并在 `wipe --all` 里递归删除
// （removeTaskPeriphery）。字符集白名单 [A-Za-z0-9._-] 放行 index.json / relay.json / topics /
// relay，于是"擦自己的板"变成"删掉黑板主索引 / 投影 / 全体投递队列 / 别人 token 的日志区"。
// 写侧（relay.sh join）与删侧（本文件的围栏）都要拦：node 可被直接调用，只堵 bash 侧等于没堵。
// 名单刻意保持最小——只有"实测会造成黑板根销毁"的名字，别的前缀/子串一律放行，
// 否则 topics-x、index-json、report.json.bak 这类真实任务名会被误杀（guard.test.sh 钉了反向）。
const BLACKBOARD_RESERVED = ["relay", "relay.json", "index.json", "topics"];
function reservedTokenReason(tk) {
  if (BLACKBOARD_RESERVED.indexOf(tk) >= 0) return "黑板根保留名";
  if (typeof tk === "string" && tk.length > 5 && tk.slice(-5) === ".json") return ".json 结尾（与 relay.json/index.json 同族）";
  return "";
}
const emptyProjection = () => ({ version: 1, relays: newKeyedMap(), tombstones: [] });

// 残缺投影兜底：join / post 共用同一套默认值（owner/verifier/maxRounds/status/round/participants）
// **不给 turn 兜底**（Task 2 复审硬化）：兜底成调用方等于给任何平台开一个"join 一次就夺柄"
// 的口子——手工损坏（丢了 turn）的投影上，`oc post` 被拒 → `oc join` 得 TURN=oc 且零新增流痕
// （已加入方的重复 join 幂等）→ `oc post` 成功，而这次夺取不被 rebuild 重放。
// 与 doPost 里"缺 turn 一律 fail-closed"同口径：没人持柄 = 谁都不能写，join 只做登记。
// 新建条目路径不受影响：doJoin 在建条目时已显式写入 turn。
function normalizeEntry(entry) {
  if (!entry.owner) entry.owner = platform;
  if (!entry.verifier) entry.verifier = entry.owner; // §十五 发起方默认兼任 owner 与终验方
  if (typeof entry.maxRounds !== "number") entry.maxRounds = DEFAULT_MAX_ROUNDS;
  if (!entry.status) entry.status = "running";
  if (typeof entry.round !== "number") entry.round = 0;
  if (!entry.participants || typeof entry.participants !== "object") entry.participants = newKeyedMap();
  else if (Object.getPrototypeOf(entry.participants) !== null) entry.participants = asKeyedMap(entry.participants);
  return entry;
}

// §九 拒绝出口：首行 ERR=<code>，走 stdout（与成功输出同一解析面），退出码 1，且不写任何文件。
// 用 process.exitCode 而非 process.exit：stdout 接到管道时 write 是异步的，exit 会截掉这一行。
// count 只给"收件人解析不出来"的两个码带上参与方数，让 AI 分清"该叫人来 join"还是"该补 --to"。
function rejectWith(code, entry, count) {
  // 拒绝出口也是契约面（P1-2）：ERR=<code> 的码位可能带名字（no_such_participant:<p>），
  // TURN/STATUS 直接取自投影，而投影可能是白名单落地前的老数据或手工改写的现场。
  let line = "ERR=" + nm("ERR", code);
  if (entry) {
    line += " TURN=" + (nm("TURN", entry.turn) || "-") +
      " STATUS=" + (nm("STATUS", entry.status) || "-") +
      " ROUND=" + (typeof entry.round === "number" ? entry.round : 0);
    if (typeof count === "number") line += " PARTICIPANTS=" + count;
  }
  process.stdout.write(line + "\n");
  process.exitCode = 1;
}

// ---- C-1：全局投影锁 relay/.lock ----
// 为什么要有它：锁按 token 建（relay/{token}/.lock），投影却是整份 relay.json 的读-改-写。
// 评审实测 15/40 轮出现"WIPED= 报了、条目连同 tombstones 一起被别的 token 的陈旧快照盖回来"
// ——约束 3 与防复活同时被击穿。token 锁只管"同一个 token 的写者排队"，管不到跨 token 的丢更新。
//
// 取锁顺序固定为 token（bash 侧 acquire_lock）→ global（本函数），**绝不反向**：
//   - node 只在已经持有 token 锁之后才申请全局锁（relay.sh 先拿 token 锁再起 node）；
//   - 全局锁持有期间，本进程永不再申请任何 token 锁（node 侧根本没有建 token 锁的代码）；
//   - 于是等待图只有一条边 token→global，不存在环 → 不会死锁。
// 也不会 livelock / 无限等：每一轮（含接管失败的分支）都要过同一个 deadline（复审 §4-1 修的就是这条），
// 超时走 die 响亮报错；pid 判活这个**取向**与 bash 侧 token 锁一致（主人活着绝不抢，终审 I③），
// 阈值并不相同（复审 §3-3）：token 锁要"mtime ≥10s 且 owner 已死"才抢，本锁只看 pid 已死，
// pid 读不出来时才退到"锁超过 10s 未更新"这一兜底档，所以 node 侧抢得更快也更保守。
// 活着但慢的持有者**不再被偷** —— 宁可等满 15s 后退码 1 大声失败，
// 也不让两个写者各做一次 read-modify-write 静默丢痕（本支取向：宁可失败也不丢痕）。
// 已知运维出口：崩溃持有者的 pid 若被系统复用，本锁永不可抢，每次写白等 15s 再退码 1；
// 超时文案会点名该 pid 并要求人工核对后删锁（复审 §3-2 的裁定：保自愈靠文案，不靠偷活人的锁）。
// 会不会拖慢 waiter 的 5s 轮询：不会。waiter 走的是 check，check 用 readProjectionForRead，
// **不取任何锁**（guard.test.sh 有"别人持锁时 check 照样出判据"的钉子）；只有写类动词才排队，
// 而一次写就是"读一份小 JSON + 写一份小 JSON"的量级。
let projLockHeld = false;

function projLockPid() {
  try {
    return parseInt(String(fs.readFileSync(P.join(projLockDir, "pid"), "utf8")).replace(/[^0-9]/g, ""), 10) || 0;
  } catch (e) {
    return 0; // 刚 mkdir 完还没写 pid，或锁被手工损坏：判不了主人，只能等它过期
  }
}

function projLockAgeMs() {
  try {
    return Date.now() - fs.statSync(projLockDir).mtimeMs;
  } catch (e) {
    return PROJ_LOCK_STALE_MS; // 目录在两次读取之间消失：按过期处理，下一轮 mkdir 自然重试
  }
}

// I③ 心跳：持锁期间每完成一次实质进展就把锁目录 mtime 拨到当下。它只在"pid 读不出来"的兜底档
// 里起作用（pid 文件被删/损坏时，过期判定才会看 mtime），但少了它，一个动作慢 nevertheless 在
// 往前走的持有者会被误判成死锁 —— 那正是本 commit 要消除的静默丢痕。
function touchProjLock() {
  if (!projLockHeld) return;
  try {
    const now = new Date();
    fs.utimesSync(projLockDir, now, now);
  } catch (e) { /* 心跳丢了不影响互斥本体（锁是目录本身），只是兜底档会提前命中 */ }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM"; // EPERM = 进程在（只是不属于本用户）；ESRCH = 不在
  }
}

function releaseProjLock() {
  if (!projLockHeld) return;
  projLockHeld = false;
  // 只删自己那一把：明确被别人抢占过（pid 不是我们）就不碰；pid 读不出来时按" ours "处理，
  // 否则一次 pid 文件写失败就会让这把锁挂满 10s，把后续所有写者都拖进超时。
  const owner = projLockPid();
  if (owner && owner !== process.pid) return;
  try {
    fs.rmSync(projLockDir, { recursive: true, force: true });
  } catch (e) { /* 删不掉也只影响下一次调用的等待时间：后来者见 pid 已死即接管，pid 读不出才等 10s 兜底档 */ }
}

function acquireProjLock() {
  if (projLockHeld) return;
  const deadline = Date.now() + PROJ_LOCK_WAIT_MS;
  let stealErr = ""; // 最近一次接管失败的原因（EPERM/EACCES/ENOTEMPTY…），只用于超时文案
  let seenOwner = 0;  // 见过的第一个主人 pid：递归删失败会把 pid 文件一起带走，报"当初是谁"才有用
  for (let spins = 0; ; spins += 1) {
    try {
      fs.mkdirSync(P.join(blackboard, "relay"), { recursive: true });
      fs.mkdirSync(projLockDir); // POSIX 原子；已存在 → EEXIST，绝不覆盖
      try {
        fs.writeFileSync(P.join(projLockDir, "pid"), String(process.pid) + "\n");
      } catch (e) { /* pid 写不进去也不影响互斥本体：目录本身就是锁 */ }
      projLockHeld = true;
      return;
    } catch (e) {
      if (e.code !== "EEXIST") die("创建全局投影锁失败: " + e.message, 1);
    }
    const owner = projLockPid();
    if (owner) seenOwner = owner;
    // 复审 §4-1：接管分支原先排在超时判据**之前**并以 `continue` 收尾，于是同时绕过 deadline 和 sleep。
    // 共享黑板上 relay/.lock 属于别的用户时 fs.rmSync 恒抛 EPERM → 无界忙等，正是"一定要避免死循环"
    // 这条硬约束的违例形状。现在整轮只有一个判定点：能接管就接管（下一轮 mkdir 自然拿到锁），
    // 接管失败或不适用都回到同一个 deadline，且没取得进展就必须睡。
    let stole = false;
    if ((owner && !pidAlive(owner)) || (!owner && projLockAgeMs() >= PROJ_LOCK_STALE_MS)) {
      // I③：mtime 只在"pid 读不出来"时当兜底（刚 mkdir 还没写 pid、或锁被手工损坏）。
      // 主人活着就不再比 mtime —— 否则一个慢持有者的锁会在 10s 被偷，双方各做一次
      // read-modify-write，后写的那份把前一份的条目静默盖掉（终审 I③ 的原始后果）。
      try {
        fs.rmSync(projLockDir, { recursive: true, force: true });
        stole = true; // 持锁进程已崩：抢占，不留孤儿锁（约束 2）
      } catch (e) {
        stealErr = e.code || String(e.message).slice(0, 24); // 抢不动（常见 EPERM：锁是别人的 UID）
      }
    }
    if (Date.now() >= deadline) {
      die("等待全局投影锁超时（" + Math.round(PROJ_LOCK_WAIT_MS / 1000) + "s，持锁进程可能卡死）: " +
        projLockDir +
        (seenOwner ? "（主人 pid=" + seenOwner + "，判活结果=" + (pidAlive(seenOwner) ? "活" : "死") + "）" : "（pid 全程读不出）") +
        (stole ? "（接管成功，等下一轮 mkdir）" : (stealErr ? "（接管失败: " + stealErr + "）" : "")) +
        "。人工处置：确认该 pid 是不是本机 relay 写者——" +
        "pid 会被系统复用，若它与本黑板无关，直接 rm -rf " + projLockDir + " 再重试", 1);
    }
    if (!stole) sleepMs(spins < 50 ? 20 : 100); // 前 1s 细等（正常排队只有几十毫秒），之后退避，避免刷屏式 readdir
  }
}

// 信号路径必须自己放锁：node 对 SIGTERM/SIGINT 的默认处置是"直接终止"，不会跑 exit 钩子，
// 那样会在黑板上留一把孤儿全局锁：后来者要等它的 pid 判死才敢接管（pid 读不出才走 10s 兜底档），
// 主人若已被复用成别的活进程就只能人工删锁（约束 2 的残留形状 + 复审 §3-2 的运维出口）。
process.on("exit", releaseProjLock);
process.on("SIGINT", function () {
  releaseProjLock();
  process.exit(130);
});
process.on("SIGTERM", function () {
  releaseProjLock();
  process.exit(143);
});

// ---- 投影 relay.json：读→改→tmp/mv（§五 日志为准，投影坏了可 rebuild 复原）----
function readProjection() {
  acquireProjLock(); // C1-SEAM：全局投影锁的唯一取锁点（token 锁已由 relay.sh 拿到）
  let raw;
  try {
    raw = fs.readFileSync(projectionFile, "utf8");
  } catch (e) {
    if (e.code !== "ENOENT") die("读取 relay.json 失败: " + e.message, 1);
    return emptyProjection();
  }
  let proj;
  try {
    proj = JSON.parse(raw);
  } catch (e) {
    // 不能"按空投影继续"：relay.json 是全局单文件，用空投影覆盖会静默丢掉其他 token 的条目。
    // 文案必须给出此刻做得到的动作（评审 I-5）：rebuild 本身也要读这份文件，
    // 只说"先跑 rebuild"是唯一做不到的那一步，人照着做只会一直撞墙。
    die("relay.json 已损坏，拒绝按空投影覆盖（其他 token 的条目会静默丢失）。恢复三步：" +
      "① mv relay.json relay.json.broken 留住证据 ② 对每个还在跑的 token 跑 <platform> rebuild" +
      "（从 relay/<token>/log 复原该 token 的条目）③ 与 relay.json.broken 逐条核对后再删。原始错误: " + e.message, 1);
  }
  if (!proj || typeof proj !== "object" || Array.isArray(proj)) {
    die("relay.json 形状不对（不是对象），拒绝按空投影覆盖（恢复三步同上：先 mv relay.json relay.json.broken，" +
      "再逐 token 跑 rebuild，最后与原文件核对）: " + raw.replace(/\s+/g, " ").slice(0, 60), 1);
  }
  // 复审 §3-2：容器写成数组（`relays: []` / `relays.<token>.participants: []`）属于"形状不对"，
  // 不是"空表"。当作空表读会静默造出假事实——写侧下一步就把整份投影按空投影盖回去（实测 `join t3`
  // 回 rc 0 + `JOINED=`，落盘的 `relays` 仍是只有 `[{t1}]` 的数组：t3 条目从没存在过，因为
  // JSON.stringify 会丢掉数组上的非下标键），读侧打印"参与 0 方"这种自洽的假数字。
  // 判定必须排在下面的 asKeyedMap 收敛**之前**：数组一旦被 Object.keys 抄成 map，键就变成 "0"，
  // 这一档再也查不出来。
  const badShape = findArrayContainer(proj);
  if (!proj.relays || typeof proj.relays !== "object") proj.relays = newKeyedMap();
  // 复审 §3-1：JSON.parse 出来的 relays 是带原型的普通对象。手工/旧版黑板里 `relays.__proto__`
  // 这一条目（或任何同名键）必须还原成**普通键**，否则 `proj.relays["__proto__"]` 读出的是
  // Object.prototype —— join 会把它当已存在条目走幂等分支，条目事实就此永不落盘。
  else if (Object.getPrototypeOf(proj.relays) !== null) proj.relays = asKeyedMap(proj.relays);
  if (!Array.isArray(proj.tombstones)) proj.tombstones = [];
  if (!proj.version) proj.version = 1;
  if (badShape) {
    die("relay.json 容器形状不对（" + safe(badShape).slice(0, 60) + " 是数组），拒绝按空投影覆盖" +
      "（其他 token 的条目会静默丢失）。恢复三步：① mv relay.json relay.json.broken 留住证据 " +
      "② 对每个还在跑的 token 跑 <platform> rebuild（从 relay/<token>/log 复原该 token 的条目）" +
      "③ 与 relay.json.broken 逐条核对后再删", 1);
  }
  return proj;
}

// 读侧专用投影读取（check 用）：与 readProjection 的区别是 **既不 die 也绝不重建**。
// §五 的"日志为准 + rebuild 复原"是写侧与人工恢复的职责；check 每 5s 被 waiter 调一次，
// 若它顺手重建投影，就等于把唯一写者的位置让给了读侧（并发写事故）。所以：
// 文件不存在 → 空投影且**不打 WARN**（未配置/已 wipe 是常态，吵起来会淹掉 waiter 的日志）；
// 存在但读不出/解析失败/形状不对 → 返回 proj:null + 一行 WARN=projection_unreadable（rc 仍 0），
// 由调用方降级为 REASON=missing。不新增 ERR 码：这不是拒绝，是降级。
function readProjectionForRead() {
  let raw;
  try {
    raw = fs.readFileSync(projectionFile, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return { proj: emptyProjection(), degraded: false };
    werr("WARN=projection_unreadable 读取 relay.json 失败，check 按缺失降级（不重建投影）: " + safe(e.message) + "\n");
    return { proj: null, degraded: true };
  }
  let proj;
  try {
    proj = JSON.parse(raw);
  } catch (e) {
    werr("WARN=projection_unreadable relay.json 已损坏，check 按缺失降级（复原请跑 rebuild）: " + safe(e.message) + "\n");
    return { proj: null, degraded: true };
  }
  if (!proj || typeof proj !== "object" || Array.isArray(proj) ||
      !proj.relays || typeof proj.relays !== "object" || Array.isArray(proj.relays)) {
    werr("WARN=projection_unreadable relay.json 形状不对，check 按缺失降级（复原请跑 rebuild）\n");
    return { proj: null, degraded: true };
  }
  // 复审 §3-2：某一格的参与方表被写成数组 → 同一档降级（读侧绝不端出"参与 0 方"这种假事实）
  if (findArrayContainer(proj)) {
    werr("WARN=projection_unreadable relay.json 容器形状不对（" + safe(findArrayContainer(proj)).slice(0, 60) +
      " 是数组），check 按缺失降级（复原请跑 rebuild）\n");
    return { proj: null, degraded: true };
  }
  return { proj: normalizeProjectionForRead(proj), degraded: false };
}

// 复审 §3-1：读侧（check / status）也要 null 容器，否则 `relays["__proto__"]` 会读出 Object.prototype
// 当伪条目 —— check 打出 rc 0 的"看起来健康"判据行，而 status/list 里根本没这个 token，两侧自相矛盾。
function normalizeProjectionForRead(proj) {
  if (Object.getPrototypeOf(proj.relays) !== null) proj.relays = asKeyedMap(proj.relays);
  // 复审 §3-1 的另一半：`participants` 这一层也要无原型。只换 relays 会漏掉 `entry.participants
  // .__proto__` 这类读取（读出 Object.prototype 当"已加入的成员"），check/status 与投影自相矛盾。
  const keys = Object.keys(proj.relays);
  for (let i = 0; i < keys.length; i++) {
    const entry = proj.relays[keys[i]];
    if (!entry || typeof entry !== "object") continue;
    if (entry.participants && typeof entry.participants === "object" &&
        !Array.isArray(entry.participants) && Object.getPrototypeOf(entry.participants) !== null) {
      entry.participants = asKeyedMap(entry.participants);
    }
  }
  return proj;
}

// 复审 §3-2：找出投影里第一个"容器写成数组"的位置（`relays` / `relays.<token>.participants`）。
// 返回可直接拼进诊断的路径串，干净时返回空串。调用方一侧 die、一侧降级，措辞各自写。
function findArrayContainer(proj) {
  if (Array.isArray(proj.relays)) return "relays";
  const relays = proj.relays;
  if (!relays || typeof relays !== "object") return "";
  const keys = Object.keys(relays);
  for (let i = 0; i < keys.length; i++) {
    const entry = relays[keys[i]];
    if (!entry || typeof entry !== "object") continue;
    if (Array.isArray(entry.participants)) return "relays." + keys[i] + ".participants";
  }
  return "";
}

// §九 守卫顺序的公共入口（Task 4 定型：后续 task 只往里加闸，不得调换顺序）：
//   条目存在 → 非终态（allowTerminal 豁免）→ 持柄（requireTurn）→ 动词专属校验（verifier/round/指纹）
// 任一不过时已经写好 ERR= 行，调用方直接 return，所以拒绝路径必然零流痕、零投影改动。
function guardWrite(entry, requireTurn, allowTerminal) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    rejectWith("no_entry"); // 连 TURN/STATUS 都无从回显
    return false;
  }
  if (!allowTerminal && own(TERMINAL_STATUS, entry.status)) {
    rejectWith("terminal", entry); // 闸 5：擦完又被写回来 = 约束 3 被反向击穿
    return false;
  }
  // 第三道闸必须用原始 turn 判定，且排在 normalizeEntry 之前（§十三 item 6 的手工损坏投影正是
  // "丢了 turn 的条目"这种输入）。缺 turn 一律 fail-closed：没人持柄 = 谁都不能写。
  // normalizeEntry 现已不给 turn 兜底（join 侧同样关掉了这个重铸口），但这条校验的位置不能动：
  // 一旦挪到兜底之后，将来任何人再往兜底里加回 turn 默认值，这道闸就会对所有平台失效。
  if (requireTurn && entry.turn !== platform) {
    rejectWith("not_your_turn", entry); // 闸 1 写侧：非持柄方留言会把 turn 覆盖掉，正在干活那位的留言就丢了
    return false;
  }
  return true;
}

// 同步短睡（零依赖）：Atomics.wait 在 node 主线程可用，比 busy loop 省 CPU，比起 sleep 子进程省进程。
// 不可用时退回有界忙等——这个函数只在"等锁/等哨兵"两处出现，绝不影响正确性。
function sleepMs(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    return;
  } catch (e) {
    const until = Date.now() + ms;
    while (Date.now() < until) { /* 兜底：极老 node */ }
  }
}

// —— 仅测试可用的交错注入点（Task 7 评审 C-1 / 控制器裁定 2）——
// 设 `RELAY_TEST_PAUSE_BEFORE_WRITE=<哨兵文件>` 时，动词会停在"投影已读完、尚未写回"的位置：
// 先落一个 `<哨兵>.started`（告诉测试我已停在临界区里），再等 `<哨兵>` 出现才写回（有界 20s，
// 绝不因为测试忘了放行而永远挂住黑板）。
// 为什么需要它：C-1 的丢更新只在两个 token 的读-改-写**交叠**时发生，真实窗口是毫秒级，
// 靠 40 轮 race 只能得到"大概绿"。有了这个注入点，测试能把交错钉成 100% 复现的红与 100% 确定的绿。
// 它只"停住"、不"跳过"任何锁或任何校验：生产路径上这个环境变量永远不存在，函数第一次 existsSync 就返回。
function pauseBeforeProjectionWrite() {
  const sentinel = process.env.RELAY_TEST_PAUSE_BEFORE_WRITE;
  if (!sentinel) return;
  try {
    let spins = 0;
    fs.writeFileSync(sentinel + ".started", String(process.pid) + "\n");
    while (!fs.existsSync(sentinel) && spins < 400) {
      sleepMs(50);
      spins += 1;
    }
  } catch (e) { /* 注入点自身出错不得影响生产写路径 */ }
}

// 投影里"我自己"那条参与记录：缺失时按 join 同款形状兜底（写侧守卫已确认调用方是参与方或持柄方）
function ensureSelf(entry) {
  if (!entry.participants || typeof entry.participants !== "object") entry.participants = newKeyedMap();
  else if (Object.getPrototypeOf(entry.participants) !== null) entry.participants = asKeyedMap(entry.participants);
  let me = entry.participants[platform];
  if (!me || typeof me !== "object") {
    me = { role: entry.owner === platform ? "owner" : "peer", joinedAt: at };
    entry.participants[platform] = me;
  }
  return me;
}

// ---- waiter 进程：只认 relay/{token}/.waiter-<platform>.pid，不认投影字段 ----
// 为什么不用 participants.*.waiterPid（Task 6 裁定，本 task 落地）：waiter 被 kill / 崩溃退出时
// 来不及清投影字段，于是"投影里有个 pid"既可能是假的（pid 已回收给别人的进程），也可能藏着一个
// 真活着的孤儿 waiter —— 后者直接违反约束 2（无残留 job）。pid 文件由 waiter.sh 自己用 trap EXIT
// 维护，写它的只有 waiter 本人，wipe 删整目录时连带清掉，不需要投影再存一份会过期的真相。
function waiterPidFile(platformName) {
  return P.join(tokenDir, ".waiter-" + platformName + ".pid");
}

// 探 pid 的真实身份：waiter（该杀）/ stranger（pid 已回收给别人的进程，不能杀）/ dead（进程不在）
// / null（连 ps 都没有，判不了）。判不了就不动手：误杀别人的代价（丢工作）远大于多起一次 ps 子进程。
function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// 黑板的两种拼法都要认：macOS 上 /var/… 是 /private/var/… 的软链，调用方传哪一种都可能（realpath 兜底）
let bbSpellings = null;
function blackboardSpellings() {
  if (bbSpellings) return bbSpellings;
  bbSpellings = [blackboard];
  try {
    const real = fs.realpathSync(blackboard);
    if (real && real !== blackboard) bbSpellings.push(real);
  } catch (e) { /* 黑板被删过：只剩原始拼法，判不出就不杀 */ }
  return bbSpellings;
}

// 评审 I-1：只匹配 /\bwaiter\.sh\b/ 会把"长得像"我们 waiter 的进程一起杀掉 ——
// `vim scripts/waiter.sh`、`tail -f …/waiter.sh` 中招，把 T1 的 pid 文件指向 T2 的活 waiter 时
// wipe T1 会顺手杀了 T2 的 waiter。pid 文件的唯一写者是 waiter 本人，而 waiter 的启动契约是
// `…/waiter.sh <blackboard> <token> <platform> …`（两个相邻的独立实参），三要素齐了才算我们的人。
function looksLikeOurWaiter(cmd) {
  const line = String(cmd).replace(/\s+$/, "");
  if (!/(^|\s)\S*waiter\.sh(\s|$)/.test(line)) return false; // 脚本名（可带路径，不接受 .../waiter.sh.bak）
  const alt = blackboardSpellings().map(escapeRe).join("|");
  // 黑板与 token 必须**相邻**出现（末尾多一个 / 也算），这样路径里带空格的黑板同样能匹配：
  // FT3 那种"bb 出现在别的路径中段"（<bb>/died-editor）在这里就过不了
  return new RegExp("(^|\\s)(" + alt + ")/?\\s+" + escapeRe(token) + "(\\s|$)").test(line);
}

function classifyProc(pid) {
  let out;
  try {
    out = execFileSync("ps", ["-ww", "-p", String(pid), "-o", "command="], { encoding: "utf8" });
  } catch (e) {
    if (e.code === "ENOENT") return null; // 系统里找不到 ps 命令
    // ps 对不存在的 pid 退出码非 0 且不打印命令行；有输出却没匹配上，才是别人的进程
    return String(e.stdout || "").trim() ? "stranger" : "dead";
  }
  const cmd = String(out || "");
  if (!cmd.trim()) return "dead";
  return looksLikeOurWaiter(cmd) ? "waiter" : "stranger";
}

// 返回 "" 没有 pid 文件 / "gone" 无需杀（顺手清掉陈旧文件）/ "killed" 已发 SIGTERM / "skip" 不敢杀 / "denied" 杀不动
function killWaiter(pidFile, via) {
  let raw;
  try {
    raw = fs.readFileSync(pidFile, "utf8");
  } catch (e) {
    return ""; // 没建过 pid 文件 = 这个平台没在跑 waiter（或 waiter 已自己清掉）
  }
  const pid = parseInt(String(raw).replace(/[^0-9]/g, ""), 10) || 0;
  const unlink = function () {
    try { fs.unlinkSync(pidFile); } catch (e) {}
  };
  if (pid <= 0 || pid === process.pid) { unlink(); return "gone"; } // 脏文件/自指：不是要杀的进程
  const kind = classifyProc(pid);
  if (kind === null) {
    werr("WARN=" + via + "_no_ps 找不到 ps，无法核对 waiter pid=" + pid + " 命令行，放弃杀进程（请人工核对该进程）\n");
    return "skip";
  }
  if (kind === "dead") { unlink(); return "gone"; }
  if (kind === "stranger") {
    // 文件里的 pid 不属于"本黑板 + 本 token"的 waiter：要么我们的 waiter 早死了（pid 被回收给
    // 别人的进程），要么这文件是手工/串号写歪的。两种都不能杀，但一定要吵出来。
    werr("WARN=skip_kill pid=" + pid + " 不是本 token 的 waiter（命令行里找不到 waiter.sh + 黑板 + token=" +
      token + " 三要素，可能已 pid 回收），未杀进程、已清 pid 文件\n");
    unlink();
    return "skip";
  }
  try {
    process.kill(pid, "SIGTERM");
    return "killed";
  } catch (e) {
    if (e.code === "ESRCH") { unlink(); return "gone"; } // 探活与 kill 之间它自己退了
    // EPERM：pid 属于别的用户（多机共用账号才会遇到）。它没有证明我们的 waiter 已停，所以既不删
    // 文件也不装作没事——留下证据让人核对（约束 2 的兜底面）。
    werr("WARN=" + via + "_kill_" + (e.code || "UNKNOWN") + " waiterPid=" + pid + " 未确认停止（请人工核对该进程）\n");
    return "denied";
  }
}

// wipe 前停掉这个 token 下**所有**在跑的 waiter：按 pid 文件名扫，不按 participants 名单扫——
// 后者漏掉"起了 waiter 却没 join"的平台，而那恰恰是约束 2 最怕的残留形状。
function killAllWaiters(via) {
  let names = [];
  try {
    names = fs.readdirSync(tokenDir);
  } catch (e) {
    return; // 目录都没有：没有 waiter
  }
  for (const name of names) {
    if (/^\.waiter-.+\.pid$/.test(name)) killWaiter(P.join(tokenDir, name), via);
  }
}

// ---- §九 闸 3（轮次上限）与闸 4（ping-pong 指纹）：交柄前检查，命中即转 blocked ----
// 指纹用 node 内置 crypto 的 md5 前 8 位（§十二 允许 cksum/md5 首段）：比 cksum 好在
// 不额外起子进程、且跨平台同一结果。这里的稳定性要求只是"同一平台内可比"，取前 8 位足够。
function fingerprint(text) {
  return crypto.createHash("md5").update(String(text), "utf8").digest("hex").slice(0, 8);
}

function maxRoundsOf(entry) {
  return typeof entry.maxRounds === "number" ? entry.maxRounds : DEFAULT_MAX_ROUNDS;
}

// round 语义（§十一）：一次交柄计 1，只有 post/submit 真的写 msg 痕时才会涨。
// 为什么 reject 不判上限：进 verifying 只有一条路（post --submit），而它必然计一轮，
// 所以 submit↔reject 来回每圈都在涨 round，闸 3 绕不开。给 reject 再加一道判定反而有害——
// 它判的是"round+1"却不涨 round，到上限那一刻把终验方的打回理由整条吞掉，人来看只知超限不知为何没过。
// post 路径判定用"这次交柄之后"的值（round + 1），因为超限的那一次恰恰是不该发生的一次。
function overRound(entry) {
  return (typeof entry.round === "number" ? entry.round : 0) + 1 > maxRoundsOf(entry);
}

// 只看同方向（actor→to）的 kind=msg 子序列：倒扫到第一条同方向 msg 就定论，它就是"连续"的上一条。
// reject 不入序列：终验方用同一句理由打回两次是常态（对方没改到位），拦它会把合法打回误杀成空转。
// 读不出的记录一律返回 false（判不了就不拦）：这里误判的代价是终态 blocked、只能人工 wipe，
// 漏判的代价只是多走一跳——由闸 3 兜住总量。与 pendingInWindow 的"跳过脏记录"方向相反是故意的：
// 读侧跳过是为了不丢活（代价白等一次采样），写侧跳过却是为了多拦一刀。
function repeatedFingerprint(from, to, fp) {
  const probe = maxLogSeq(true);
  for (let seq = probe > 0 ? probe : 0; seq >= 1; seq--) {
    const rec = readRecord(seq);
    if (!rec) return false;
    if (rec.kind !== "msg") continue;
    if (rec.actor !== from || rec.to !== to) continue;
    return fingerprint(rec.text || "") === fp;
  }
  return false;
}

// 命中闸 3/4 的收敛动作：一条 kind=blocked 痕把条目推成终态，然后以 ERR=<闸名> 回报。
// 这是唯一"绕开终态守卫"的写路径，但它不需要豁免口子——调用点在 guardWrite 之后，
// 此刻条目还是非终态；blocked 的写不经过 guardWrite，外部动词也调不到它（模块内私有）。
// round 不涨、turn 不挪：这次交柄压根没发生，把"第几次"写进 text 供人排查即可。
function blockAndReject(proj, entry, code, reason) {
  const seq = appendLog(makeRecord(entry, "blocked", "", "blocked", reason));
  entry.status = "blocked";
  entry.seq = maxLogSeq();
  entry.updatedAt = at;
  const me = ensureSelf(entry);
  me.lastSeenSeq = seq; // 自己刚写的痕算已读（与 post/approve/reject 同口径）
  me.updatedAt = at;
  writeProjection(proj);
  rejectWith(code, entry);
}

// §五"恒 9 键"的唯一出入口。为什么必须有：JSON.stringify 会静默丢掉值为 undefined 的键，
// 于是损坏投影（§十三 item 6 认可的测试现场）上写出的痕只剩 8 键，rebuild 重放时 round
// 被悄悄当成 0 —— 闸 3 的上限就此被抬高，硬约束"不能死循环"是从这一行开始漏的。
function makeRecord(entry, kind, to, toStatus, text) {
  return {
    seq: 0,
    at: at,
    actor: platform,
    kind: kind,
    to: to || "",
    round: typeof entry.round === "number" ? entry.round : 0,
    from: entry.status || "",
    to_status: toStatus,
    text: text == null ? "" : String(text)
  };
}

// 单条流痕的软读（status/log/区间扫描共用）：读不出或形状不对一律返回 null，不抛。
function readRecord(seq) {
  let rec;
  try {
    rec = JSON.parse(fs.readFileSync(P.join(logDir, pad9(seq) + ".json"), "utf8"));
  } catch (e) {
    return null;
  }
  return rec && typeof rec === "object" && !Array.isArray(rec) ? rec : null;
}

function writeProjection(proj) {
  // 写投影同样必须持锁（§九）。ack 是"只写投影、不写流痕"的动词，appendLog 的断言拦不到它，
  // needs_lock 一旦漏登记，这里响亮失败而不是静默撕掉持锁者刚写进去的参与者。
  if (!fs.existsSync(lockDir)) die("内部错误：未持锁即写投影（该动词未登记进 needs_lock？）", 1);
  if (!projLockHeld) die("内部错误：未持全局投影锁即写投影（绕过了 readProjection 的取锁点？）", 1); // C1-SEAM
  pauseBeforeProjectionWrite(); // 仅测试注入点（C-1 交错），未设环境变量时第一次 existsSync 即返回
  touchProjLock(); // I③ 心跳：走到这里说明本进程确实在往前推（见 touchProjLock 上方注释）
  // P2-4：临时名要"不可预测 + 独占创建"。旧拼法只有 pid + 毫秒（pid 空间很小、毫秒可猜），
  // 而"投影原子写"的前提是那个 tmp 归我：黑板共享写权限的一方（injection-audit C.2 的成立前提）
  // 抢先把同名文件建成普通文件或指向受害者文件的软链，writeFileSync 就会顺着它写下去 ——
  // 原子替换变成"把整份投影写进别人指定的 inode"。现在名字里加随机段，并用 wx（O_CREAT|O_EXCL：
  // 已存在即失败，绝不跟随别人预占的 inode）；撞上就换一个名字重试，rename 的覆盖语义保持不变
  // （这里是"整份投影原子替换"，不是流痕取号，覆盖旧 relay.json 本来就是正确用法）。
  const body = JSON.stringify(proj, null, 2) + "\n";
  let tmp = "";
  for (let tries = 0; tries < 8 && !tmp; tries++) {
    const cand = P.join(blackboard, ".relay.json." + process.pid + "." + Date.now() + "." +
      crypto.randomBytes(6).toString("hex") + ".tmp");
    try {
      fs.writeFileSync(cand, body, { flag: "wx" });
      tmp = cand;
    } catch (e) {
      if (e.code === "EEXIST") continue; // 名字被预占：换随机段重来，绝不写进那个 inode
      try { fs.unlinkSync(cand); } catch (ignored) {}
      die("写 relay.json 失败: " + e.message, 1);
    }
  }
  if (!tmp) {
    die("写 relay.json 失败: 临时文件名连续 8 次被占用（黑板根有人预占 .relay.json.*.tmp？）", 1);
  }
  try {
    fs.renameSync(tmp, projectionFile);
  } catch (e) {
    // 路径不可写/不可读等：裸抛会打印 V8 堆栈，与其他错误走 die 中文一行的行为不一致
    try { fs.unlinkSync(tmp); } catch (ignored) {} // 清掉半成品临时文件，别在黑板根目录留垃圾
    die("写 relay.json 失败: " + e.message, 1);
  }
}

// ---- 流痕 append-only：先按日志实际最大 seq 探号，再用 wx 独占创建（§五 并发写必须解决）----
// 日志区探测的底层口径（I-7 要求把"不存在"和"读不出"分开）：
//   state=ok        目录读得出，max = 现有痕号最大值（空目录也是 0）
//   state=missing   ENOENT：目录还没建（未发起/已 wipe 是常态）或被人整体删掉（现场不可信）
//   state=unreadable 其它错误（被改成普通文件 → ENOTDIR、权限异常）：里面有东西，只是读不出
// soft 为真时是读侧口径：unreadable 返回 -1 而不是 die，由 check 折成 REASON=missing + WARN；
// 写侧永远走 die——无声降级会把流痕丢在空气里。missing 对两侧都是 0（写侧随后会 mkdir）。
function scanLogDir() {
  let names;
  try {
    names = fs.readdirSync(logDir);
  } catch (e) {
    if (e.code === "ENOENT") return { max: 0, state: "missing" };
    return { max: 0, state: "unreadable", err: e };
  }
  let max = 0;
  for (const name of names) {
    const m = /^(\d{9})\.json$/.exec(name);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > max) max = n;
    }
  }
  return { max: max, state: "ok" };
}

function maxLogSeq(soft) {
  const probe = scanLogDir();
  if (probe.state === "unreadable") {
    if (soft) return -1;
    die("读取日志区失败: " + probe.err.message, 1);
  }
  return probe.max;
}

// 尾部流痕扫描（check 用）：MAX_SEQ 与尾记录只能来自日志（§五 日志为准），投影坏了也照得见。
// 日志区不存在 → missing；日志区读不出 → unreadable；尾文件读不出或 JSON 坏了 → kind/to 留空
// （区间扫描会跳过它，不遮蔽更早的留言），绝不因为现场脏就抛栈——check 是 waiter 的输入，
// 必须永远给得出一个形状。
function tailFromLog() {
  const probe = scanLogDir();
  const tail = {
    max: probe.state === "ok" ? probe.max : 0,
    kind: "",
    to: "",
    unreadable: probe.state === "unreadable",
    missing: probe.state === "missing"
  };
  if (probe.state !== "ok" || probe.max <= 0) return tail;
  const rec = readRecord(probe.max);
  if (rec) {
    if (typeof rec.kind === "string") tail.kind = rec.kind;
    if (typeof rec.to === "string") tail.to = rec.to;
  }
  return tail;
}

// 区间介入扫描（§六 判据的最后一环）：只看尾记录会造出"无人继续的死链"——claude post 给 oc
// 之后任何第三方 join（或任何不构成介入的 kind）落在尾部，oc 的判据就永久不成立，而其余各方
// 全是 not_my_turn、只会 ack 把水位推过去，那条留言就此被遮蔽。所以从 maxSeq 往回扫到水位+1，
// 命中即停（留言通常比旧记录更靠近尾部，且多数现场区间只有几条）。
// 单条记录读不出/JSON 坏了 → 跳过而不是崩：脏尾文件不得吞掉区间里未读的留言。
function pendingInWindow(mySeq, max, who) {
  for (let seq = max; seq > mySeq; seq--) {
    const rec = readRecord(seq);
    if (!rec) continue;
    if (rec.kind === "reject") return true; // reject 不要求 to==我：被打回的就是持柄方
    if (rec.kind === "msg" && rec.to === who) return true;
  }
  return false;
}

function appendLog(record) {
  // 写流痕必须持锁（§九）。needs_lock 漏登记某个动词时，这里响亮失败而不是静默留下无锁写入
  if (!fs.existsSync(lockDir)) die("内部错误：未持锁即写流痕（该动词未登记进 needs_lock？）", 1);
  fs.mkdirSync(logDir, { recursive: true });
  let seq = maxLogSeq() + 1;
  for (let tries = 0; tries < 1000; tries++, seq++) {
    record.seq = seq;
    const file = P.join(logDir, pad9(seq) + ".json");
    try {
      fs.writeFileSync(file, JSON.stringify(record, null, 2) + "\n", { flag: "wx" });
      return seq;
    } catch (e) {
      if (e.code === "EEXIST") continue; // 号被占：seq+1 重试，绝不覆盖
      die("写入流痕失败: " + e.message, 1);
    }
  }
  die("流痕取号连续冲突超过 1000 次，日志区状态异常", 1);
}

// ---- join：登记参与方（幂等）。只有首个 join 方拿到 turn，后续 join 不夺柄，
//      也不给丢了 turn 的条目补 turn（§九 闸 1：夺柄只能发生在 msg/reject 的 to 上）----
function doJoin() {
  let verifier = "";
  let maxRounds = 0;
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === "--verifier") {
      i += 1;
      verifier = rest[i] || "";
      if (!verifier) die("--verifier 需要平台标识", 2);
      nm("--verifier", verifier); // P1-2：终验方名要进 VERIFIER=/WARN= 等契约位，脏名字在解析处就拒
    } else if (flag === "--max-rounds") {
      i += 1;
      const v = rest[i] || "";
      if (!/^[1-9][0-9]{0,8}$/.test(v)) die("--max-rounds 需要正整数，收到: [" + v + "]", 2);
      maxRounds = parseInt(v, 10);
    } else {
      die("join 不接受参数: " + flag, 2);
    }
  }

  const proj = readProjection();
  let entry = proj.relays[token];
  const isNew = !entry || typeof entry !== "object" || Array.isArray(entry);
  if (isNew) {
    // §十 tombstone 的作用面：已擦掉的任务不能靠一次 join 悄悄复活。wipe 之后 relay/{token}/ 整个
    // 没了，若放行 join 就凭空建出一个"日志只有这一条"的新条目，把已经结束的活变成看起来还在跑。
    // 只在新建条目这一条路上拦（已存在的条目说明没被擦过，重复 join 本来就走幂等分支）。
    const grave = tombstoneOf(proj, token);
    if (grave) {
      werr("WARN=resurrect_denied token " + safe(token) + " 已于 " + safe(grave.wipedAt || "-") + " 被 " +
        safe(grave.wipedBy || "-") + " wipe，请换新 token，或人工从 relay.json 的 tombstones 里删掉这条\n");
      rejectWith("resurrect_denied");
      return;
    }
    entry = {
      status: "running",
      owner: platform,
      verifier: verifier || platform, // §十五 发起方默认兼任 owner 与终验方
      turn: platform,
      seq: 0,
      round: 0,
      maxRounds: maxRounds || DEFAULT_MAX_ROUNDS,
      createdAt: at,
      updatedAt: at,
      participants: newKeyedMap()
    };
    proj.relays[token] = entry;
  } else if (verifier || maxRounds) {
    werr("WARN=join_flags_ignored 条目已存在，--verifier / --max-rounds 只在发起时生效，本次忽略\n");
  }
  normalizeEntry(entry); // 残缺投影兜底，避免写出 turn=undefined 之类的流痕

  const me = entry.participants[platform];
  if (me && typeof me === "object") {
    // 重复 join：只 bump updatedAt，不重置 phase、不推进水位、不再写 join 流痕
    me.updatedAt = at;
  } else {
    // §五 统一 9 键：不适用的也要填值（join 的 to = 自己、text = ""），
    // 让 check/status/rebuild 共用一套重放器；seq 由 appendLog 用 O_EXCL 取号后回填。
    // join 不改状态，故 from == to_status
    const record = makeRecord(entry, "join", platform, entry.status, "");
    if (isNew) {
      // 只有首次建条目的 join 记录额外带这 3 个键，否则 rebuild 重放会丢终验方与轮次上限
      record.turn = entry.turn;
      record.verifier = entry.verifier;
      record.maxRounds = entry.maxRounds;
    }
    const seq = appendLog(record);
    entry.participants[platform] = {
      role: entry.owner === platform ? "owner" : "peer",
      phase: "waiting",
      lastSeenSeq: seq, // 自己刚写的流痕视为已读；后续水位只由 ack/post 推进（§六）
      joinedAt: at,
      updatedAt: at
    };
  }
  entry.seq = maxLogSeq(); // 不变式：投影 seq 恒等于日志最大 seq
  entry.updatedAt = at;

  writeProjection(proj);

  process.stdout.write(
    "JOINED=" + nm("JOINED", platform) +
    " SEQ=" + entry.seq +
    " PARTICIPANTS=" + Object.keys(entry.participants).length +
    " TURN=" + (nm("TURN", entry.turn) || "-") + // "-" = 条目没有持柄方（手工损坏的投影），与拒绝出口同口径
    " STATUS=" + (nm("STATUS", entry.status) || "-") + "\n"
  );
}

// ---- post / submit：留言 + 交柄（§六 状态机主循环，§九 闸 1 写侧持柄校验）----
function doPost(forceSubmit) {
  let toArg = "";
  let submit = forceSubmit === true;
  let text = null;
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === "--to") {
      i += 1;
      toArg = rest[i] || "";
      if (!toArg) die("--to 需要平台标识", 2);
      nm("--to", toArg); // P1-2：收件人名要进 TURN=/ERR=<code>:<p> 的码位，脏名字在解析处就拒（不静默打出一行会被下游切错的 ERR）
      requireMemberName(toArg, "--to"); // 终审 I④：--to 会进 participants 键位（replay 侧同判）
    } else if (flag === "--submit") {
      submit = true;
    } else if (flag === "--") {
      // 正文以 -- 开头时（如 "--max-rounds 没透传"）用 -- 结束选项解析，否则这类留言会被当未知参数拒掉
      if (text !== null) die("post 只接受一条留言正文，重复指定了 --", 2);
      i += 1;
      if (i >= rest.length || !rest[i]) die("-- 之后需要非空留言正文", 2);
      text = rest[i];
      if (i + 1 < rest.length) die("post 只接受一条留言正文，多余参数: " + rest[i + 1], 2);
      i = rest.length; // 正文已取到，结束循环
    } else if (text === null && flag.indexOf("--") !== 0) {
      text = flag; // 第一个位置参数就是留言正文
    } else {
      die("post 不接受参数: " + flag + "（正文请作为第一个位置参数）", 2);
    }
  }
  if (text === null) die("post 需要留言正文：post \"…\" [--to <platform>] [--submit]", 2);
  if (!text) die("post 留言正文不能为空", 2);

  const proj = readProjection();
  let entry = proj.relays[token];

  // 守卫顺序见 guardWrite（§九 公共入口）：条目存在 → 非终态 → 持柄 → 动词专属
  if (!guardWrite(entry, true)) return;
  normalizeEntry(entry); // 守卫都过了，其余残缺字段才按 join 同款兜底
  // verifying 态没有 post 这条路（§六 只给 approve/reject 两个出口）。不做"隐式把 msg 记成
  // reject"的转写：一个动词两种语义会同时分裂 §五 的 kind 表和 Task 5 的 ping-pong 指纹输入。
  if (entry.status === "verifying") {
    rejectWith("verifying_use_reject", entry);
    return;
  }

  let to;
  if (submit) {
    to = entry.verifier; // §六：--submit = "我这侧做完了，交终验方"，收件人不由 --to 决定
    if (toArg && toArg !== entry.verifier) {
      werr("WARN=submit_verifier_only --submit 的收件人恒为 verifier(" + safe(entry.verifier) +
        ")，本次忽略 --to=" + safe(toArg) + "\n");
    }
  } else if (toArg) {
    to = toArg;
  } else {
    const peers = Object.keys(entry.participants).filter(function (p) {
      return p !== platform;
    });
    // §十一：只有两方才能自动给对方。"没人可发"（1 方）与"没有正确答案"（≥3 方）分开报，
    // 前者最常见的成因是对方还没 join，处置动作是叫人来，而不是补 --to
    if (peers.length === 0) {
      rejectWith("no_peer", entry, Object.keys(entry.participants).length);
      return;
    }
    if (peers.length > 1) {
      rejectWith("to_required", entry, Object.keys(entry.participants).length);
      return;
    }
    to = peers[0];
  }
  // 闸 1 在本文件里是无例外不变式：任何路径都不把柄交给自己，含 --submit 落到 verifier==自己。
  // §十五 发起方默认兼任终验方，放行它等于允许"自问自答 + 隐含 ack"：turn 仍是自己、水位又追平
  // maxSeq，§六 判据永不命中，只能等超时计数攒满才收敛。终验方已持柄时该 approve/reject，不该 submit。
  if (submit && Object.keys(entry.participants).length < 2) {
    rejectWith("solo_relay", entry, Object.keys(entry.participants).length); // 单人接力是 v1 非目标
    return;
  }
  if (to === platform) {
    rejectWith("self_delivery", entry);
    return;
  }
  if (!own(entry.participants, to)) {
    rejectWith("no_such_participant:" + to, entry); // 柄交给没加入的一方 = 接力静默断掉
    return;
  }

  // 闸 3 → 闸 4（§九 顺序：先问还该不该继续转，再问转下去有没有新内容），都在写日志之前
  if (overRound(entry)) {
    blockAndReject(proj, entry, "max_rounds",
      "max_rounds: " + (entry.round + 1) + ">" + maxRoundsOf(entry));
    return;
  }
  if (repeatedFingerprint(platform, to, fingerprint(text))) {
    blockAndReject(proj, entry, "ping_pong", "ping_pong: " + platform + "->" + to);
    return;
  }

  const toStatus = submit ? "verifying" : "handoff";
  entry.round += 1; // §十一：round 按一次交柄计 1，不按完整循环
  // §五 统一 9 键，且 msg 记录不带 turn/verifier/maxRounds（那 3 键只属于首建条目的 join）
  const seq = appendLog(makeRecord(entry, "msg", to, toStatus, text));

  entry.status = toStatus;
  entry.turn = to;
  const me = ensureSelf(entry); // 残缺投影兜底：turn 指着我却没登记，也不能因此崩在半路
  me.phase = "waiting"; // 交了柄就是等对方，不再是我在干活
  me.lastSeenSeq = seq; // §六：--post 隐含一次 ack，否则同一留言被反复开工（接力版死循环最常见形态）
  me.updatedAt = at;
  entry.seq = maxLogSeq(); // 不变式：投影 seq 恒等于日志最大 seq
  entry.updatedAt = at;

  writeProjection(proj);

  process.stdout.write(
    "POSTED=" + seq +
    " TURN=" + nm("TURN", to) +
    " ROUND=" + entry.round +
    " STATUS=" + nm("STATUS", toStatus) + "\n"
  );
}

// ---- check：§六 介入判据的唯一实现处（Task 5 的 waiter 复用本输出，不得另写一份判据）----
// 纯只读：不加锁（relay.sh 的 needs_lock 里没有它）、不写任何文件、永不重建投影。
// 输出契约是一行 10 键，Task 5/9 的解析靠"键永远都在"这个假设，所以任何分支都不许省键：
//   PENDING=1|0 REASON=<new_msg|not_my_turn|no_new|terminal|missing> MAX_SEQ=<n> MY_SEQ=<n>
//   TURN=<p> STATUS=<s> TAIL_KIND=<k> TAIL_TO=<p> ROUND=<n> MAX_ROUNDS=<n>
// 取值来源分工（§五 日志为准）：MAX_SEQ / TAIL_* 扫日志目录得出，STATUS / TURN / MY_SEQ 读投影；
// 投影读不出或损坏 → REASON=missing + 一行 WARN=projection_unreadable + rc 仍 0（降级不是拒绝）；
// 日志区整体读不出 → 同样 missing + WARN=log_unreadable（终态仍优先于它，waiter 要靠 terminal 退出）。
// TURN/STATUS 缺失用 "-"（沿用 rejectWith 的既有口径），TAIL_* 用空串（§五 统一 9 键里 to 的
// 填充值本来就是空串），数值缺失用 0。
function doCheck() {
  if (rest.length) die("check 不接受参数：check（只读介入判据）: " + rest.join(" "), 2);
  const tail = tailFromLog();
  const read = readProjectionForRead();
  const entry = read.proj ? read.proj.relays[token] : null;
  const has = !!entry && typeof entry === "object" && !Array.isArray(entry);
  const view = {
    PENDING: 0,
    REASON: "missing", // 条目不存在 / 投影损坏都落到这里（读侧唯一的"没法判"出口）
    MAX_SEQ: tail.max,
    MY_SEQ: 0,
    TURN: "-",
    STATUS: "-",
    TAIL_KIND: tail.kind,
    TAIL_TO: tail.to,
    ROUND: 0,
    MAX_ROUNDS: 0
  };
  if (has) {
    const ps = entry.participants && typeof entry.participants === "object" ? entry.participants : {};
    const mine = own(ps, platform) && ps[platform] && typeof ps[platform] === "object" ? ps[platform] : null;
    if (mine && typeof mine.lastSeenSeq === "number") view.MY_SEQ = mine.lastSeenSeq;
    view.TURN = entry.turn || "-";
    view.STATUS = entry.status || "-";
    if (typeof entry.round === "number") view.ROUND = entry.round;
    if (typeof entry.maxRounds === "number") view.MAX_ROUNDS = entry.maxRounds;
    // 短路顺序即"先报哪条不满足"（§六 本体是合取式，顺序只影响 REASON 的可读性）：
    // 终态 → status 不在 {handoff,verifying} → 非持柄 → 无新流痕 → 区间内没有指名我的记录。
    // 非持柄排在水位之前：对 AI 来说"柄不在你手上"比"你没有新东西可读"更有指导性，
    // 且 brief 的 Step 1 测试正是按这个顺序钉的（发起方 post 后自查 → not_my_turn）。
    if (own(TERMINAL_STATUS, entry.status)) {
      view.REASON = "terminal"; // Task 5 靠它出码 3
    } else if (tail.unreadable) {
      // 日志区读不出 → 水位无从判定，宁可回答"判不了"，也不让 waiter 误以为该动手或白等超时。
      // 终态仍优先：投影说得出"已经结束了"，比日志读不出更能让 waiter 干净退出。
      view.REASON = "missing";
      werr("WARN=log_unreadable 日志区读不出，check 按缺失降级（复原请跑 rebuild）\n");
    } else if (tail.missing) {
      // 评审 I-7：日志区整体消失（rm -rf relay/{token}/log）而投影条目还活着 —— 这是"现场不可信"，
      // 不是"无事可做"。原先这里回 no_new（rc 0、看着完全健康），waiter 却对同一现场给码 5：
      // 两套判据在同一现场吵架，约束 2 要的"无任务时自删定时任务"就永远不发生。
      // 只在条目存在时吵：未发起 / 已 wipe 的现场 has=false，走不到这条（常态必须安静）。
      view.REASON = "missing";
      werr("WARN=log_missing 投影里有 " + safe(token) + " 的条目但日志区读不到（relay/" + safe(token) +
        "/log 不存在？），check 按缺失降级（waiter 据此退出并自删 job；复原请跑 rebuild）\n");
    } else if (!own(ACTIONABLE_STATUS, entry.status)) {
      view.REASON = "no_new"; // running / idle / 脏 status：不是终态，但也不该动手
    } else if (entry.turn !== platform) {
      view.REASON = "not_my_turn"; // 闸 1 读侧：只推水位不动手（水位由 ack 推进）
    } else if (tail.max <= view.MY_SEQ) {
      view.REASON = "no_new"; // 水位已追平（post 隐含 ack，或刚 ack 过）
    } else if (pendingInWindow(view.MY_SEQ, tail.max, platform)) {
      view.PENDING = 1; // §六：区间内存在 msg(→我) 或 reject，与它是第几条无关
      view.REASON = "new_msg";
    } else {
      view.REASON = "no_new"; // 区间里只有 join/phase/timeout 这类不构成介入的 kind
    }
  }
  // 十个键全部走 nm（P1-2）：TURN/STATUS 取自投影，TAIL_KIND/TAIL_TO 取自日志尾记录 —— 这四处
  // 都是"名字位"，而 P1-1 的白名单只管入口，老数据与手工写坏的 relay.json/00000000N.json 里
  // 可能出现含空白或 = 的值。判出脏值时 die（码 1、stdout 一行都不出）先于这次 write 发生，
  // 所以宁可没有判据，也不发出一行会被下游切错、甚至凭空多出第二条 PENDING= 的假判据。
  process.stdout.write(
    "PENDING=" + view.PENDING +
    " REASON=" + nm("REASON", view.REASON) +
    " MAX_SEQ=" + view.MAX_SEQ +
    " MY_SEQ=" + view.MY_SEQ +
    " TURN=" + nm("TURN", view.TURN) +
    " STATUS=" + nm("STATUS", view.STATUS) +
    " TAIL_KIND=" + nm("TAIL_KIND", view.TAIL_KIND) +
    " TAIL_TO=" + nm("TAIL_TO", view.TAIL_TO) +
    " ROUND=" + view.ROUND +
    " MAX_ROUNDS=" + view.MAX_ROUNDS + "\n"
  );
}

// ---- ack：把"我读到哪了"的水位推到当前 maxSeq（§六：不 ack 则判据永远重新满足）----
// 不写任何流痕（§五 的 8 种 kind 里没有 ack），只改 participants.<me>.lastSeenSeq，
// 因此它是**投影写者**：relay.sh 的 needs_lock 必须登记 ack（漏了就会被 appendLog 之外的
// 无锁读-改-写撕掉别人的更新）。它豁免 §九 终态守卫是计划明文裁定的（Task 4）：
// waiter 出码 3 后各方要推水位再标 exited，否则 owner 的 --confirm-exited 永远等不齐。
function doAck() {
  if (rest.length) die("ack 不接受参数：ack（把水位推到当前 maxSeq）: " + rest.join(" "), 2);
  const proj = readProjection(); // 严格读：损坏/形状不对一律 die，绝不按空投影覆盖
  const entry = proj.relays[token];
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    rejectWith("no_entry"); // 写侧拒绝口径与 post 一致：stdout 首行 ERR= + rc 1 + 零写入
    return;
  }
  const ps = entry.participants && typeof entry.participants === "object" ? entry.participants : {};
  const me = own(ps, platform) && ps[platform] && typeof ps[platform] === "object" ? ps[platform] : null;
  if (!me) {
    // 不静默新建参与者：登记参与者是 join 的专属职责，让 ack 顺手建人等于开一条绕过 join 的后门
    rejectWith("no_such_participant:" + platform, entry);
    return;
  }
  const max = maxLogSeq(); // 水位目标是日志真相，不是可能说谎的 entry.seq
  const cur = typeof me.lastSeenSeq === "number" ? me.lastSeenSeq : 0;
  me.lastSeenSeq = max > cur ? max : cur; // 只前进不回退（手工删日志/未 rebuild 时 cur 可能更大）
  me.updatedAt = at;
  entry.updatedAt = at;
  writeProjection(proj);
  process.stdout.write("ACKED=" + me.lastSeenSeq + "\n");
}

// ---- approve / reject：§六 verifying 的两个出口（只允许终验方在持柄时使用）----
// 两条都不涨 round：§六 时序图里轮次按"一次交柄"计，approve 是收尾、reject 只是把柄还给
// 上一次 submit 的一方，都不算新的一轮（reject 后对方再 submit 才 +1）。
function doApprove() {
  if (rest.length) die("approve 不接受参数：approve（终验通过）: " + rest.join(" "), 2);
  const proj = readProjection();
  const entry = proj.relays[token];
  if (!guardWrite(entry, true)) return;
  if (entry.verifier !== platform) {
    rejectWith("not_verifier", entry);
    return;
  }
  if (entry.status !== "verifying") {
    rejectWith("not_verifying", entry); // 还没人 submit，验什么
    return;
  }
  // §五：approve 的 to 是空串（没有收件人，交柄已经结束）
  const seq = appendLog(makeRecord(entry, "approve", "", "approved", ""));
  entry.status = "approved";
  entry.seq = maxLogSeq();
  entry.updatedAt = at;
  const me = ensureSelf(entry);
  me.lastSeenSeq = seq; // 与 post 同口径：自己刚写的痕算已读，不遮蔽别人更早的留言
  me.updatedAt = at;
  writeProjection(proj);
  process.stdout.write("APPROVED=" + seq + " STATUS=approved\n");
}

// 打回对象缺省 = 最近一次把柄交给我的人（倒扫日志，日志才是真相，投影里没有这个字段）
// 为什么加 to_status === "verifying"：不变式"最新一条 to==我 的 msg 就是那次 submit"依赖两条
// 性质（submit 收件人恒为 verifier、verifying 下 post 一律被拒），两条都被本文件守着，但都不是
// 结构必然。多一个条件就把这层耦合摘掉，成本一行。空 actor 的坏记录跳过而不是截断扫描
// （与 readRecord 返回 null、pendingInWindow 跳过脏记录同一口径）。
function lastSubmitter(max) {
  for (let seq = max; seq >= 1; seq--) {
    const rec = readRecord(seq);
    if (!rec) continue;
    if (rec.kind === "msg" && rec.to === platform && rec.to_status === "verifying" && rec.actor) {
      return rec.actor;
    }
  }
  return "";
}

function doReject() {
  let toArg = "";
  let text = null;
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === "--to") {
      i += 1;
      toArg = rest[i] || "";
      if (!toArg) die("--to 需要平台标识", 2);
      nm("--to", toArg); // P1-2：与 post 同口径，打回对象也要进 TURN= 契约位
      requireMemberName(toArg, "--to"); // 终审 I④：与 post 同口径
    } else if (flag === "--") {
      if (text !== null) die("reject 只接受一条理由，重复指定了 --", 2);
      i += 1;
      if (i >= rest.length || !rest[i]) die("-- 之后需要非空理由正文", 2);
      text = rest[i];
      i = rest.length;
    } else if (text === null && flag.indexOf("--") !== 0) {
      text = flag;
    } else {
      die("reject 不接受参数: " + flag + "（理由请作为第一个位置参数）", 2);
    }
  }
  if (text === null) die("reject 需要打回理由：reject \"…\" [--to <platform>]", 2);
  const proj = readProjection();
  const entry = proj.relays[token];
  if (!guardWrite(entry, true)) return;
  if (entry.verifier !== platform) {
    rejectWith("not_verifier", entry);
    return;
  }
  if (entry.status !== "verifying") {
    rejectWith("not_verifying", entry);
    return;
  }
  const to = toArg || lastSubmitter(maxLogSeq());
  if (!to) {
    rejectWith("no_recipient", entry); // 只有手工损坏/从未 submit 的投影能到这里：宁可拒，不猜收件人
    return;
  }
  if (to === platform) {
    rejectWith("self_delivery", entry); // 打给自己 = 终验方原地踏步，§六 没有这条边
    return;
  }
  if (!own(entry.participants || {}, to)) {
    rejectWith("no_such_participant:" + to, entry);
    return;
  }
  const seq = appendLog(makeRecord(entry, "reject", to, "handoff", text));
  entry.status = "handoff";
  entry.turn = to;
  entry.seq = maxLogSeq();
  entry.updatedAt = at;
  const me = ensureSelf(entry);
  me.phase = "waiting";
  me.lastSeenSeq = seq;
  me.updatedAt = at;
  writeProjection(proj);
  // TURN 的缺省对象来自 lastSubmitter()（倒扫日志得出），是日志里的 actor —— 同样是不可信名字位
  process.stdout.write("REJECTED=" + seq + " TURN=" + nm("TURN", to) + " STATUS=handoff\n");
}

// ---- phase：自己的阶段快照（§八 码 3 之后各方靠它标 exited，owner 据此 --confirm-exited）----
// 关键：phase 写了痕但**绝不推进水位**。自己的痕若算"已读"，水位就被自己顶过去，
// 别人更早发给我的留言就此被遮蔽 —— 与 Task 3 修掉的死链同型，只是触发者换成自己。
const SELF_PHASES = { idle: 1, working: 1, waiting: 1, done: 1, exited: 1 };
function doPhase() {
  if (rest.length !== 1 || !own(SELF_PHASES, rest[0] || "")) {
    die("phase 需要一个阶段值（idle|working|waiting|done|exited）: " + rest.join(" "), 2);
  }
  const want = rest[0];
  const proj = readProjection();
  const entry = proj.relays[token];
  if (!guardWrite(entry, false, want === "exited")) return; // 终态豁免只给 exited
  const ps = entry.participants && typeof entry.participants === "object" ? entry.participants : {};
  if (!own(ps, platform) || !ps[platform] || typeof ps[platform] !== "object") {
    rejectWith("no_such_participant:" + platform, entry); // 参与者只能由 join 登记，phase 不建人
    return;
  }
  const seq = appendLog(makeRecord(entry, want === "exited" ? "exit" : "phase", platform, entry.status, want));
  ps[platform].phase = want;
  ps[platform].updatedAt = at;
  entry.seq = maxLogSeq();
  entry.updatedAt = at;
  writeProjection(proj);
  process.stdout.write("PHASE=" + nm("PHASE", want) + " SEQ=" + seq + "\n");
}

// ---- stop：§九 的超时出口。杀自己的 waiter + 一条 timeout 痕把任务转 blocked ----
// 不要求持柄：攒满超时、需要急停的那一方恰恰是等不到对端的非持柄方。
// 痕形裁定（台账）：单条 kind=timeout + to_status=blocked，不再补写 kind=blocked ——
// kind=blocked 留给 §九 的闸触发（max_rounds / ping_pong），两条路径的痕不同，rebuild 靠 to_status 复原。
function doStop() {
  const reason = rest.join(" ");
  const proj = readProjection();
  const entry = proj.relays[token];
  if (!guardWrite(entry, false)) return;
  const ps = entry.participants && typeof entry.participants === "object" ? entry.participants : {};
  if (!own(ps, platform) || !ps[platform] || typeof ps[platform] !== "object") {
    rejectWith("no_such_participant:" + platform, entry);
    return;
  }
  // 先杀 waiter 再落痕：反过来的话被杀方可能在这条痕落盘前又跑完一轮、把痕序搅乱
  killWaiter(waiterPidFile(platform), "stop");
  const seq = appendLog(makeRecord(entry, "timeout", platform, "blocked", reason));
  entry.status = "blocked";
  entry.seq = maxLogSeq();
  entry.updatedAt = at;
  ps[platform].updatedAt = at;
  writeProjection(proj);
  process.stdout.write("STOPPED=" + nm("STOPPED", platform) + " STATUS=blocked\n");
}

// ---- status / log：§七 的只读视图（不加锁、不建目录、不写盘，与 check 同侧）----
// P1-2 的边界说明（有意**不改形状**，与 skills/auto/SKILL.md §1.4"两个前提"、relay-protocol.md
// §4.3 的口径配套）：下面两个函数打的是**给人和 AI 看的多行自由文本区**，不是 KEY=VALUE 判据行。
// 其中"最后流痕 …| <正文>"与 log 每行末尾的 <正文> 直接取自 relay/{token}/log/*.json 的 text，
// 而 text 是**任何参与方都能写**的不可信正文（含 \n 就会在这里多出一行）。因此：
//   ① 这一段调用方**不得按行 / 按词解析**，只能整段当字符串取用（要 grep 也只 grep 自己那一行判据）；
//   ② 真正的判据面（check 的 10 键、confirm_required 的 LAST=、waiter 的 RELAY_EXIT= 摘要行）里
//      绝不含未转义正文 —— 那才是写侧用 nm()/oneLine 守住的契约，两个视图的形状不许向它看齐。
// 单行化（oneLine）在这里反而是错的：人需要看见原始多行留言才知道卡在哪一步。
const padEnd = (v, n) => {
  const str = String(v);
  return str.length >= n ? str : str + " ".repeat(n - str.length);
};
const trimEnd = (v) => String(v).replace(/[ \t]+$/, ""); // 正文为空的痕（join）不留行尾空格
function doStatus() {
  if (rest.length) die("status 不接受参数：status（只读状态视图）: " + rest.join(" "), 2);
  const read = readProjectionForRead();
  const entry = read.proj ? read.proj.relays[token] : null;
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    process.stdout.write("自动任务 " + token + "  |  无条目（未发起或已 wipe）\n");
    return;
  }
  const ps = entry.participants && typeof entry.participants === "object" ? entry.participants : {};
  const names = Object.keys(ps);
  const lines = ["自动任务 " + token + "  |  参与 " + names.length + " 方  |  状态 " + (entry.status || "-") +
    "  |  轮次 " + (typeof entry.round === "number" ? entry.round : 0) +
    "/" + (typeof entry.maxRounds === "number" ? entry.maxRounds : DEFAULT_MAX_ROUNDS)];
  for (const name of names) {
    const rec = ps[name] && typeof ps[name] === "object" ? ps[name] : {};
    const label = (rec.phase || "-") + (entry.turn === name ? " ★" : ""); // ★ = 当前持柄方
    lines.push("  " + padEnd(name, 7) + " " + padEnd(rec.role || "-", 6) + " " + padEnd(label, 8) +
      " 已读到 #" + (typeof rec.lastSeenSeq === "number" ? rec.lastSeenSeq : 0));
  }
  const probe = maxLogSeq(true);
  const tail = probe > 0 ? readRecord(probe) : null;
  lines.push("最后流痕  " + (tail
    ? trimEnd("#" + probe + " " + (tail.actor || "?") + " → " + (tail.to || "") + " | " + (tail.kind || "?") + " | " + (tail.text || ""))
    : "（无）"));
  process.stdout.write(lines.join("\n") + "\n");
}

function doLog() {
  let limit = 20;
  let all = false;
  for (const arg of rest) {
    if (arg === "--all") {
      all = true;
    } else if (/^(0|[1-9][0-9]{0,6})$/.test(arg)) { // 终审 M①：0 也是合法条数（空窗口照抄命令的人不该吃 ERROR）
      limit = parseInt(arg, 10);
    } else {
      die("log 条数需非负整数（或 --all）: [" + arg + "]", 2);
    }
  }
  const probe = maxLogSeq(true);
  const total = probe > 0 ? probe : 0;
  const shown = all || total < limit ? total : limit;
  const lines = ["流痕 " + token + "  共 " + total + " 条  显示 " + shown + " 条"];
  for (let seq = total; seq > total - shown; seq--) { // 倒序：最新在前（人关心的是"现在到哪了"）
    const rec = readRecord(seq);
    lines.push(rec
      ? trimEnd(seq + " " + (rec.actor || "?") + " → " + (rec.to || "") + " | " + (rec.kind || "?") + " | " + (rec.text || ""))
      : seq + " ? → ? | 损坏 |");
  }
  process.stdout.write(lines.join("\n") + "\n");
}

// ---- tombstone：擦过的 token 留一条案底（§十）----
function tombstoneOf(proj, tk) {
  const list = Array.isArray(proj.tombstones) ? proj.tombstones : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const t = list[i];
    if (t && typeof t === "object" && t.token === tk) return t;
  }
  return null;
}

// 锁身份核对（评审 I-4）：relay.sh 拿到 token 锁后会把 shell pid 写进 .lock/owner。
// wipe 的收尾是 `rm -rf relay/{token}/`，它会连**竞争者刚建立的** .lock 一起删掉（插桩实测
// 4 次 FOREIGN-LOCK-DELETE sub=wipe），那个进程还以为自己持锁 → 双写投影。owner 是活着的别人时，
// removeTokenDir 必须停手；owner 读不出来（老版本/手工建的锁没有这个文件）时按"是我们自己的"处理，
// 否则任何绕过 relay.sh 的调用都会卡在删不掉目录上。
function foreignLockHolder() {
  let raw;
  try {
    raw = String(fs.readFileSync(P.join(lockDir, "owner"), "utf8")).trim();
  } catch (e) {
    return 0;
  }
  const pid = parseInt(raw.replace(/[^0-9]/g, ""), 10) || 0;
  if (!pid) return 0;
  if (pid === process.pid || String(pid) === String(process.ppid)) return 0; // 调用方就是 relay.sh
  return pidAlive(pid) ? pid : 0; // 进程已不在：陈旧标记，不拦
}

// 删 relay/{token}/ 整目录（含 .lock 与 .waiter-*.pid），删掉的每一项记进清单供人核对。
// 为什么必须排在 writeProjection 之后：写投影要靠 .lock 存在来断言"我确实持锁"（§九 的并发守卫），
// 先删锁会让那次写响亮失败；反过来（先写后删）最坏只是留下一个没有条目的孤儿日志区，
// 而那条路径由下面 doWipe 的"崩溃复原"分支收尾，不会永久残留（约束 2）。
function removeTokenDir(deleted) {
  let names = [];
  try {
    names = fs.readdirSync(tokenDir);
  } catch (e) {
    names = [];
  }
  try {
    fs.rmSync(tokenDir, { recursive: true, force: true });
  } catch (e) {
    die("删除 relay/" + token + "/ 失败: " + e.message + "（投影条目已摘，请人工 rm -rf " + tokenDir + "）", 1);
  }
  if (fs.existsSync(tokenDir)) die("relay/" + token + "/ 删完仍在（权限异常？），请人工清理", 1);
  if (!names.length) deleted.push("relay/" + token);
  for (const name of names) deleted.push("relay/" + token + "/" + name);
}

// --all 才越界（§十 删除边界）：默认只擦 relay 命名空间，守住 §四"三套命名空间互不感知"——
// 同一 token 可能还在跑普通 push/pull，误删别人数据比留一份摘要严重得多。
// token 一律精确匹配，绝不前缀匹配：report 的 --all 不得带走 report-v2 的目录或队列。

// 删侧围栏（终审 C①，改前实测四个保留名都能把黑板根条目删掉）：三道全过才允许动手，
// 任一不过就返回一句"为什么"，由调用方走业务拒绝口径（stdout ERR= + 退码 1 + 零写）。
// ① 保留名：relay / relay.json / index.json / topics / 任意 .json 结尾；
// ② 摘要区必须是**目录**（lstat，不跟软链）——绝不 rmSync 一个文件，更绝不跟 symlink 递归；
// ③ 包含性：解析后的路径必须恰好是 blackboard/<token>（既不许跑出去，也不许是软链指向别处）。
// 注意 ②③ 只有在"这个路径存在"时才拦（不存在就没东西可删，别把正常 wipe 挡在门外）。
function peripheryRefusal() {
  const reserved = reservedTokenReason(token);
  if (reserved) return "该 token 与黑板根条目冲突（" + reserved + "）";
  const sumDir = P.join(blackboard, token);
  const absBB = P.resolve(blackboard);
  const absSum = P.resolve(sumDir);
  if (absSum !== P.join(absBB, token) || P.dirname(absSum) !== absBB) {
    return "解析后的摘要区路径不在黑板根内（包含性校验不通过）";
  }
  let st;
  try {
    st = fs.lstatSync(sumDir);
  } catch (e) {
    if (e.code === "ENOENT") return ""; // 没有摘要区 = 没有要删的东西
    return "摘要区状态读不出（" + e.code + "），判不了就不删";
  }
  if (st.isSymbolicLink()) return "摘要区是符号链接（跟删等于删链接指向的整棵树）";
  if (!st.isDirectory()) return "摘要区不是目录，绝不删除文件";
  return "";
}
function refusePeriphery(reason) {
  werr("ERROR: --all 拒绝删 relay/ 之外的路径：" + reason +
    "；该 token 与黑板根条目冲突，未删除任何路径（请人工核对 " + P.join(blackboard, token) +
    " 后改用不带 --all 的 wipe）: [" + safe(token) +"]\n");
  rejectWith("reserved_token");
  return true;
}

function removeTaskPeriphery(deleted) {
  if (!token || token.charAt(0) === "." || token === "__proto__" ||
      token.indexOf("/") >= 0 || token.indexOf("\\") >= 0) {
    // relay.sh 已经拦过一轮；这里再兜一道，因为本函数要删的是 relay/ 之外的东西
    die("--all 拒绝用这个 token 删 relay/ 之外的路径: [" + token + "]", 2);
  }
  // 兜底第二道：直接调用 node 的接入方（以及白名单落地前就存在的存量条目）也要吃到围栏
  const why = peripheryRefusal();
  if (why) return refusePeriphery(why);
  const sumDir = P.join(blackboard, token); // {token}/*/ 摘要区（/share-task:set 的产物）
  if (fs.existsSync(sumDir)) {
    let names = [];
    try {
      names = fs.readdirSync(sumDir);
    } catch (e) {
      names = []; // 读不出（权限/被抢删）：清单里就只记目录本身
    }
    try {
      fs.rmSync(sumDir, { recursive: true, force: true });
    } catch (e) {
      werr("WARN=wipe_summary_dir 删除 " + safe(token) + "/ 失败: " + safe(e.message) + "（请人工清理）\n");
    }
    // M⑤：能走到这里说明围栏②已确认 sumDir 是目录（改前这里是"readdir 抛错 → names=[] →
    // 把删掉的**文件**报成 token/\""），清单是人的审计凭据，斜杠必须与事实一致。
    if (!names.length) deleted.push(token + "/");
    for (const name of names) deleted.push(token + "/" + name);
  }
  const topicsDir = P.join(blackboard, "topics"); // topics/{token}.{platform} 投递队列
  let queue = [];
  try {
    queue = fs.readdirSync(topicsDir);
  } catch (e) {
    queue = [];
  }
  for (const name of queue) {
    if (name === token || name.indexOf(token + ".") === 0) {
      const full = P.join(topicsDir, name);
      // 评审 I-8：普通链路的投递队列是**目录**（topics/{token}.{platform}/{queue,done,failed}），
      // 原来的 fs.unlinkSync 对目录必 EPERM —— "--all 擦干净"（约束 3）在这条路上是假的。
      // rmSync(recursive) 仍是逐个名字精确删（只吃 readdirSync 里匹配 token/token. 的那几项），
      // 不放开成通配：report 的 --all 碰不到 report-v2.claude，同前缀不误伤。
      let isDir = false;
      let kids = [];
      try {
        isDir = fs.lstatSync(full).isDirectory();
        if (isDir) kids = fs.readdirSync(full);
      } catch (e) {
        isDir = false; // 读不出（已被别人删掉？）交给下面的删除去报真实错误
      }
      try {
        fs.rmSync(full, { recursive: true, force: true });
        deleted.push("topics/" + name + (isDir ? "/" : ""));
        for (const k of kids) deleted.push("topics/" + name + "/" + k);
      } catch (e) {
        werr("WARN=wipe_topic_queue 删除 topics/" + safe(name) + " 失败: " + safe(e.message) + "（请人工清理）\n");
      }
    }
  }
}

// ---- wipe：§十 终态擦黑板。终态校验 → 杀 waiter → 摘条目写 tombstone → 删整目录 → 输出清单 ----
function doWipe() {
  let all = false;
  let force = false;
  for (const arg of rest) {
    if (arg === "--all") all = true;
    else if (arg === "--force") force = true;
    else die("wipe 不接受参数: " + arg + "（可选 --force 跳过 blocked 二次确认 / --all 连带删摘要区与队列）", 2);
  }
  // 终审 C①：越界删除不可逆，所以删侧围栏排在**读投影之前**（真·零写）——保留名 / 非目录 /
  // 路径越界都在此刻拒绝，relay.json 与 relay/{token}/ 一律不动，而不是留下"条目已摘、
  // 摘要区删不掉"的半截现场。removeTaskPeriphery 内还有同一份判定当第二道兜底。
  if (all) {
    const why = peripheryRefusal();
    if (why) return refusePeriphery(why);
  }
  const proj = readProjection();
  const entry = proj.relays[token];
  const deleted = [];

  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    // 崩溃复原：条目已摘、目录却没删掉（写在 rename 之后、删目录之前被杀）。只认"有 tombstone
    // 且目录还在"这一种形状——单凭目录存在就动手，等于擦掉一个还没建条目的在跑任务。
    // 判据用日志区而不是 tokenDir：relay.sh 每次调用都会 mkdir -p relay/{token}/ 再放 .lock，
    // 所以 wipe 期间 tokenDir 必然存在，拿它判"残留"会永远为真（把 no_entry 变成擦一个空壳）。
    if (tombstoneOf(proj, token) && fs.existsSync(logDir)) {
      killAllWaiters("wipe");
      if (foreignLockHolder()) return refuseForeignLock();
      removeTokenDir(deleted);
      if (all) removeTaskPeriphery(deleted);
      process.stdout.write("WIPED=" + nm("WIPED", token) + " DELETED=" + deleted.map(oneLine).join(" ") + " NOTE=residue_cleaned\n");
      return;
    }
    rejectWith("no_entry");
    return;
  }
  // 身份闸门（评审 I-6）：擦黑板是破坏性动作，没参与过的一方不能抹掉别人的接力现场。
  // 资格 = owner ∪ verifier ∪ 已登记参与方。前两者单列是因为手工损坏的投影可能把 participants
  // 弄空——那时只认参与表就等于让约束 3（终态必擦黑板）再也走不通。--force 不是身份通行证，
  // 它只豁免"blocked 也要二次确认"。残骸分支（上面）不设身份闸门：那已经没有条目可判身份，
  // 拦住了反而没人能收尾（约束 2）。
  const ps = entry.participants && typeof entry.participants === "object" ? entry.participants : {};
  if (entry.owner !== platform && entry.verifier !== platform && !own(ps, platform)) {
    werr("ERROR: wipe 拒绝：平台 " + safe(platform) + " 既不是 token " + safe(token) + " 的 owner/verifier，" +
      "也不在参与表里（owner=" + safe(entry.owner || "-") + " verifier=" + safe(entry.verifier || "-") +
      " 参与方=" + safe(Object.keys(ps).join(",") || "（空表）") + "）。擦黑板请由参与方动手\n");
    rejectWith("no_such_participant:" + platform, entry, Object.keys(ps).length);
    return;
  }
  // 终态守卫排在 --force 之前：能强制的只是"blocked 也要擦"，不是"running 也能擦"。
  // 否则误擦进行中的任务这条路又开回来了（约束 3 的反面）。
  if (!own(TERMINAL_STATUS, entry.status)) {
    rejectWith("not_terminal", entry);
    return;
  }
  if (entry.status === "blocked" && !force) {
    // §十：blocked 不自动擦，要人二次确认。确认行必须把现场摊开——轮次、状态、最后一条流痕正文
    // （多半就是卡住的原因），否则人只能看到"有个任务卡住了"，判断不了该不该删。
    // P1-2：LAST= 是整份契约里**唯一承载黑板正文**的键（tail.text 来自 relay/{token}/log/ 里
    // 任何人写下的留言）。以前这里借 JSON.stringify 顺带兜住了换行与引号——那是 JSON 语法的巧合，
    // 不是契约，也没人钉着它。现在显式走 oneLine（\n / \r / \t 落成两字符字面量、控制字符按
    // \u00XX、双引号转义），行尾不再有真换行：人照样读得懂卡住的原因，下游却再也切不出第二行。
    const probe = maxLogSeq(true);
    const tail = probe > 0 ? readRecord(probe) : null;
    process.stdout.write("ERR=confirm_required" +
      " ROUNDS=" + (typeof entry.round === "number" ? entry.round : 0) +
      " STATUS=" + nm("STATUS", entry.status) +
      " LAST=\"" + oneLine((tail && tail.text) || "") + "\"\n");
    werr("WARN=wipe_confirm_required blocked 需二次确认：核对上面现场后用 wipe --force 确认擦除\n");
    process.exitCode = 1;
    return;
  }
  // 先停自己人：擦完还有 waiter 在轮询一个已消失的条目，就是约束 2 说的残留 job
  killAllWaiters("wipe");
  const grave = {
    token: token,
    wipedAt: at,
    wipedBy: platform,
    rounds: typeof entry.round === "number" ? entry.round : 0,
    finalStatus: entry.status
  };
  delete proj.relays[token];
  proj.tombstones.push(grave);
  if (proj.tombstones.length > TOMBSTONE_KEEP) {
    proj.tombstones = proj.tombstones.slice(proj.tombstones.length - TOMBSTONE_KEEP); // 滚动淘汰最旧的
  }
  deleted.push("relay.json#relays." + token);
  writeProjection(proj);
  if (foreignLockHolder()) return refuseForeignLock(); // I-4：不删别人正持有的锁
  removeTokenDir(deleted);
  if (all) removeTaskPeriphery(deleted);
  // DELETED= 的每一项都可能来自 readdirSync（黑板里别人建的文件名）——真换行会把单行契约劈成两行，
  // 所以和 LAST= 同样过 oneLine（空格是清单本身的分隔符，保持不变）。
  process.stdout.write("WIPED=" + nm("WIPED", token) + " DELETED=" + deleted.map(oneLine).join(" ") + "\n");
}

// 锁身份核对失败时的统一出口（I-4）。为什么不是"整次 wipe 事前拒绝"：写投影靠全局锁（C-1 修复）
// 已经安全，先摘条目能把"别人还以为这个任务活着"这一步做掉；只有**删目录**这件会连带删掉别人锁
// 的事必须停手。此刻现场正好是"条目已摘 + 日志区还在"的崩溃残骸形状，主人散场后重跑 wipe 会走
// residue_cleaned 分支收尾（wipe.test.sh 钉的就是这条链）。
function refuseForeignLock() {
  werr("ERROR: wipe 停在删目录之前：relay/" + safe(token) + "/.lock 的主人还活着且不是本次调用，" +
    "rm -rf 会连它的锁一起抹掉（那位的写入就此失去保护）。条目已摘、tombstone 已落，" +
    "请等那一位收尾后重跑 wipe（会走残留清理），或人工核对 .lock/owner 后 rm -rf " + safe(tokenDir) + "\n");
  rejectWith("lock_taken");
}

// ---- rebuild：日志是唯一真相，投影可以从零复原（§五）----
// 只重放自己 token 的日志，其余 token 的条目原样保留：relay.json 是全局单文件，整份覆盖等于删别人的活。
// 终审 I④ + 复审 §3-1：投影里所有"外部名字当键"的容器必须是**无原型**对象。
// 带原型的 {} 上 `c["__proto__"] = x` 走的是 Object.prototype 的 setter —— 既不报错也不进
// Object.keys()，成员无声蒸发。两处键位都一样坏：
//   - participants（键 = 平台名）：实测三条日志（claude / __proto__ / prototype）重放出来
//     `REBUILT=3 PARTICIPANTS=2`、hasOwnProperty("__proto__")=false，rebuild 交回的还是个看着正常的数字；
//   - relays（键 = token）：实测直调 `node relay-core.cjs <bb> __proto__ claude join` → **rc 0** +
//     `JOINED=` + 日志真落盘，但 `Object.keys(relays)` 为空、`TURN=-`（isNew 被 Object.prototype 骗过，
//     条目事实没写进首条痕），此后 rebuild 恒 `rebuild_damaged`、wipe 恒 `no_such_participant` → 现场不可自愈。
// 收口三道：① 容器一律 Object.create(null)（读写两侧共用 newKeyedMap/asKeyedMap）；
// ② participants 的保留名在重放侧响亮失败（日志不可信，带病条目不能上线）；
// ③ 写侧对平台名拒收这三个保留名（bash 白名单原本只拦 __proto__，node 这层把 constructor/prototype
// 一起拦掉），否则活路径写进日志的名字会在重放时被自己的闸门拒死——两侧口径必须一致。
// 注：token 轴刻意**不**走 ③ —— `__proto__` 当 token 在 relay.sh 已被路径规则挡下，node 侧再禁会让
// 存量黑板里已有的 `relay/__proto__/` 连看都看不到（取证面变窄，复审 §3-5 同因）。null 容器一旦到位，
// 它在 node 侧就是个普通键，join/rebuild/wipe 全程可用。
function isReservedMember(name) {
  return name === "__proto__" || name === "constructor" || name === "prototype";
}
function newKeyedMap() {
  return Object.create(null);
}
function asKeyedMap(src) {
  const out = newKeyedMap();
  if (src && typeof src === "object") {
    const keys = Object.keys(src);
    for (let i = 0; i < keys.length; i++) out[keys[i]] = src[keys[i]];
  }
  return out;
}
// 写侧闸门：名字要进 participants 键位，保留名在参数解析处就响亮拒掉（与 relay.sh 的
// token/platform 白名单同口径，走"参数错误 = 单行 ERROR + 退码 2"，不留到重放阶段才发现）。
function requireMemberName(name, slot) {
  if (isReservedMember(name)) {
    die(slot + " 用了 JS 对象保留名 [" + name + "]：它会和 Object.prototype 撞名，" +
      "投影里静默丢成员或改写原型（平台名请只用字母数字 . _ -）", 2);
  }
}
// 重放侧闸门：日志里出现保留名说明流痕被人改写过（写侧已经拦死，正常日志不可能带），
// 那就不能复原成"看着正常但少一个成员"的条目。
function requireReplayableMember(name, seq) {
  if (isReservedMember(name)) {
    die("日志含非法参与方名 " + safe(name) + "（#" + seq + "）：它是 JS 对象保留名，" +
      "重放会静默丢成员或改写原型，拒绝复原该条目（请核对 relay/" + token + "/log 后重试）", 1);
  }
}

function registerParticipant(entry, name, stamp) {
  if (!name || own(entry.participants, name)) return null;
  entry.participants[name] = {
    role: entry.owner === name ? "owner" : "peer",
    phase: "waiting",
    lastSeenSeq: 0,
    joinedAt: stamp || at,
    updatedAt: stamp || at
  };
  return entry.participants[name];
}

// 单条流痕如何改投影——每条都对着在线写者（doJoin/doPost/…）的赋值抄，保证 rebuild 之后的现场
// 与"没崩过的现场"逐字段一致，否则复原出来的条目会让闸 3 的上限判错。
function replayInto(entry, rec) {
  const actor = typeof rec.actor === "string" ? rec.actor : "";
  const seq = typeof rec.seq === "number" ? rec.seq : 0;
  const stamp = typeof rec.at === "string" ? rec.at : "";
  if (actor) requireReplayableMember(actor, seq); // I④：保留名先拒，别等它静默消失
  const me = actor ? registerParticipant(entry, actor, stamp) || entry.participants[actor] : null;
  const read = function () {
    if (!me) return;
    me.lastSeenSeq = Math.max(typeof me.lastSeenSeq === "number" ? me.lastSeenSeq : 0, seq); // 只前进
    if (stamp) me.updatedAt = stamp;
  };
  if (rec.kind === "join") { read(); return; } // join 不改状态（在线口径：from == to_status）
  if (rec.kind === "msg" || rec.kind === "reject") {
    if (typeof rec.to === "string" && rec.to) {
      requireReplayableMember(rec.to, seq); // I④：交柄目标同样先拒（否则 turn 指向一个登记不进去的幽灵）
      entry.turn = rec.to;
      if (!own(entry.participants, rec.to)) {
        // 评审 T-4：脏日志里出现过、却从没 join 过的平台。登记它是取证（turn 指着它时 status/check
        // 才看得见"该谁动"），但参与方数会因此虚高 —— 必须吵，否则 rebuild 的 PARTICIPANTS 没法信。
        registerParticipant(entry, rec.to, stamp);
        werr("WARN=rebuild_ghost_participant " + safe(rec.to) + " 在 #" + seq + " 里被交柄却没有 join 痕，" +
          "已按 peer 登记（水位 0，不算已读）\n");
      }
    }
    if (typeof rec.round === "number") entry.round = rec.round; // msg 的 round 是交柄之后的值（doPost 先涨再落痕）
    if (rec.to_status) entry.status = rec.to_status;
    read();
    if (me) me.phase = "waiting"; // 交了柄/打回完就是等对方（doPost/doReject 同口径）
    return;
  }
  if (rec.kind === "approve" || rec.kind === "blocked" || rec.kind === "timeout") {
    if (rec.to_status) entry.status = rec.to_status;
    read();
    return; // 这三个在线都不改 phase，rebuild 也不改
  }
  if (rec.kind === "phase" || rec.kind === "exit") {
    if (me && rec.text) me.phase = rec.text;
    return; // 关键：不推水位（Task 4 裁定）——自己的痕算"已读"会遮蔽别人更早发给我的留言
  }
  werr("WARN=rebuild_skip_record #" + seq + " kind=" + JSON.stringify(rec.kind) + " 不在 §五 的 8 种之内，已跳过\n");
}

function doRebuild() {
  // 条目事实（owner/verifier/maxRounds/turn）只由首建条目的那条 join 携带（§五）。读不出它时
  // 必须由人工显式补齐（评审 I-2）：凭空兜默认 = 把 --max-rounds 2 抬回 12（闸 3 失效 = 允许
  // 死循环），并把 owner/verifier 发给此刻跑 rebuild 的这个平台。
  const opt = { owner: "", verifier: "", maxRounds: 0 };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === "--owner" || flag === "--verifier") {
      i += 1;
      const v = rest[i] || "";
      if (!v) die(flag + " 需要平台标识", 2);
      opt[flag === "--owner" ? "owner" : "verifier"] = v;
    } else if (flag === "--max-rounds") {
      i += 1;
      const v = rest[i] || "";
      if (!/^[1-9][0-9]{0,8}$/.test(v)) die("--max-rounds 需要正整数，收到: [" + v + "]", 2);
      opt.maxRounds = parseInt(v, 10);
    } else {
      die("rebuild 不接受参数: " + flag +
        "（可选 --owner <p> / --verifier <p> / --max-rounds <n>，仅在首条流痕读不出时用来补齐条目事实）", 2);
    }
  }
  const probe = maxLogSeq(true);
  if (probe <= 0) {
    // 没有日志就没有真相可复原。绝不"顺手建个空条目"：那会让 status/check 看到一个不存在的任务。
    rejectWith("no_log");
    return;
  }
  const proj = readProjection();
  // I-3：有案底却还能读到日志，只能是"wipe 写完投影、还没删掉目录"的崩溃残骸。这种现场的正确
  // 动作是**继续擦**（wipe 的 residue_cleaned 分支），不是把条目复原回去——复原完下一次 post
  // 就会让一个已经结束的活重新跑起来，§十 的 tombstone 白写。
  const grave = tombstoneOf(proj, token);
  if (grave) {
    werr("ERROR: rebuild 拒绝：relay.json 里已有 token " + safe(token) + " 于 " + safe(grave.wipedAt || "-") +
      " 被 " + safe(grave.wipedBy || "-") + " wipe 的案底，而 relay/" + safe(token) + "/log 还在 —— 这是 wipe 没收尾干净的残骸。" +
      "请跑 <platform> wipe 把它擦掉（要重开这个活就换新 token，或人工删掉 relay.json 里那条 tombstone）\n");
    rejectWith("resurrect_denied");
    return;
  }
  const first = readRecord(1);
  const facts = { owner: "", verifier: "", turn: "", maxRounds: 0 };
  if (first && first.kind === "join") {
    if (typeof first.actor === "string" && first.actor) facts.owner = first.actor;
    if (typeof first.verifier === "string" && first.verifier) facts.verifier = first.verifier;
    if (typeof first.turn === "string" && first.turn) facts.turn = first.turn;
    if (typeof first.maxRounds === "number" && first.maxRounds > 0) facts.maxRounds = first.maxRounds;
  }
  const invented = [];
  if (!facts.owner) invented.push("--owner");
  if (!facts.maxRounds) invented.push("--max-rounds");
  if (invented.length) {
    if (!opt.owner || !opt.maxRounds) {
      werr("ERROR: rebuild 拒绝：首条流痕 relay/" + safe(token) + "/log/000000001.json 读不出（或不含条目事实），" +
        "而条目事实只有它带。凭空兜底会把 owner/verifier 判给此刻跑 rebuild 的平台、把 maxRounds 抬回默认 " +
        DEFAULT_MAX_ROUNDS + "（闸 3 就此失效 = 允许死循环），所以不猜。" +
        "请核对日志后显式补齐：rebuild " + safe(invented.join(" ")) + "（--verifier 缺省 = owner）\n");
      rejectWith("rebuild_damaged");
      return;
    }
    if (!facts.owner) facts.owner = opt.owner;
    if (!facts.maxRounds) facts.maxRounds = opt.maxRounds;
    if (!facts.verifier && opt.verifier) facts.verifier = opt.verifier;
    if (!facts.turn) facts.turn = facts.owner; // 首条读不出时连初任持柄方都无从得知，按 §十五 发起方兜底
    werr("WARN=rebuild_facts_from_args 条目事实来自命令行人工输入（日志首条读不出）：" +
      "owner=" + safe(facts.owner) + " verifier=" + safe(facts.verifier) + " maxRounds=" + safe(facts.maxRounds) + "\n");
  } else if (opt.owner || opt.verifier || opt.maxRounds) {
    werr("WARN=rebuild_facts_from_log 首条流痕读得出条目事实，--owner/--verifier/--max-rounds 以日志为准，本次忽略\n");
  }
  const entry = {
    status: "running",
    owner: facts.owner,
    verifier: facts.verifier || facts.owner, // §十五 发起方默认兼任终验方
    turn: facts.turn,
    seq: 0,
    round: 0,
    maxRounds: facts.maxRounds,
    createdAt: (first && first.at) || at,
    updatedAt: at,
    participants: newKeyedMap()
  };
  let last = first;
  let damaged = 0;
  for (let seq = 1; seq <= probe; seq++) {
    const rec = readRecord(seq);
    if (!rec) {
      // 保守计一轮（评审 I-2 尾条 msg 损坏少算一轮）：损坏痕最可能是那条会改 round 的交柄痕，
      // 少算等于抬高闸 3；多算的代价只是提前撞上限、把现场交给人看。
      damaged += 1;
      werr("WARN=rebuild_unreadable #" + seq + " 读不出（JSON 坏了/文件被删），" +
        "按一次交柄保守计轮（round +1），其余照常复原\n");
      continue;
    }
    last = rec;
    replayInto(entry, rec);
  }
  if (damaged) entry.round += damaged;
  entry.seq = probe; // 不变式：投影 seq 恒等于日志最大 seq
  if (typeof last === "object" && last && typeof last.at === "string") entry.updatedAt = last.at;
  // P1-2 的写侧纵深断言，位置**排在写盘之前**：rebuild 的名字位（owner/verifier/turn/status）全部
  // 来自日志重放，而日志里的 actor/to 是对端自报或手工写坏的数据。脏名字一旦复原进 relay.json，
  // 之后每一次 check/post 都会被 nm 拦下（等于把一次可修的损坏变成永久不可用），所以这里就响亮失败。
  nm("OWNER", entry.owner);
  nm("VERIFIER", entry.verifier);
  nm("TURN", entry.turn);
  nm("STATUS", entry.status);
  proj.relays[token] = entry;
  writeProjection(proj);
  process.stdout.write(
    "REBUILT=" + probe +
    " PARTICIPANTS=" + Object.keys(entry.participants).length +
    " TURN=" + (nm("TURN", entry.turn) || "-") +
    " STATUS=" + nm("STATUS", entry.status) +
    " ROUND=" + entry.round +
    " OWNER=" + nm("OWNER", entry.owner) +
    " VERIFIER=" + nm("VERIFIER", entry.verifier) +
    " MAX_ROUNDS=" + entry.maxRounds + "\n"
  );
}

const handlers = {
  join: doJoin,
  post: doPost,
  submit: function () {
    doPost(true);
  },
  check: doCheck,
  ack: doAck,
  approve: doApprove,
  reject: doReject,
  phase: doPhase,
  stop: doStop,
  wipe: doWipe,
  rebuild: doRebuild,
  status: doStatus,
  log: doLog
};
if (!own(handlers, sub)) {
  die("未知子命令: [" + sub + "]（当前支持: " + Object.keys(handlers).join(", ") + "）", 2);
}
handlers[sub]();
