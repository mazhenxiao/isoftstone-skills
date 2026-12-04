// relay-core.cjs — 自动接力（auto relay）状态机：relay.json 投影与 relay/{token}/log/ 流痕的唯一写者
// 由 scripts/relay.sh 以 `node "$CORE" <blackboard> <token> <platform> <subcommand> <timestamp> [args...]` 调用；
// 不单独使用：mkdir 锁、信号 trap、参数与黑板校验、拒绝后的空目录清理都在 relay.sh 外壳里（§九）。
// 说明（权威设计：docs/2026-12-03-auto-relay-design.md）：
//   - §五 事件溯源：流痕用 O_EXCL（flag wx）创建，已存在则 seq+1 重试，不存在"覆盖输家"这条路；
//     投影 relay.json 在同一次锁内读→改→tmp/mv 写回，且投影 seq 恒等于日志最大 seq
//   - §九 锁用 mkdir（POSIX 原子，macOS 无 flock）自旋重试，锁目录 mtime 超 10s 视为死锁抢占；
//     本文件 appendLog 开头断言锁目录存在，漏登记 needs_lock 的动词会响亮失败而非静默无锁写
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

function die(msg, code) {
  process.stderr.write("ERROR: " + msg + "\n");
  process.exit(code);
}

const projectionFile = P.join(blackboard, "relay.json");
const tokenDir = P.join(blackboard, "relay", token);
const logDir = P.join(tokenDir, "log");
const lockDir = P.join(tokenDir, ".lock"); // bash 侧 acquire_lock 的同一路径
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
const emptyProjection = () => ({ version: 1, relays: {}, tombstones: [] });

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
  if (!entry.participants || typeof entry.participants !== "object") entry.participants = {};
  return entry;
}

// §九 拒绝出口：首行 ERR=<code>，走 stdout（与成功输出同一解析面），退出码 1，且不写任何文件。
// 用 process.exitCode 而非 process.exit：stdout 接到管道时 write 是异步的，exit 会截掉这一行。
// count 只给"收件人解析不出来"的两个码带上参与方数，让 AI 分清"该叫人来 join"还是"该补 --to"。
function rejectWith(code, entry, count) {
  let line = "ERR=" + code;
  if (entry) {
    line += " TURN=" + (entry.turn || "-") +
      " STATUS=" + (entry.status || "-") +
      " ROUND=" + (typeof entry.round === "number" ? entry.round : 0);
    if (typeof count === "number") line += " PARTICIPANTS=" + count;
  }
  process.stdout.write(line + "\n");
  process.exitCode = 1;
}

// ---- 投影 relay.json：读→改→tmp/mv（§五 日志为准，投影坏了可 rebuild 复原）----
function readProjection() {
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
    die("relay.json 已损坏，拒绝按空投影覆盖（先跑 rebuild 子命令从日志复原投影）: " + e.message, 1);
  }
  if (!proj || typeof proj !== "object" || Array.isArray(proj)) {
    die("relay.json 形状不对（不是对象），拒绝按空投影覆盖（先跑 rebuild 子命令复原）: " + raw.replace(/\s+/g, " ").slice(0, 60), 1);
  }
  if (!proj.relays || typeof proj.relays !== "object") proj.relays = {};
  if (!Array.isArray(proj.tombstones)) proj.tombstones = [];
  if (!proj.version) proj.version = 1;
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
    process.stderr.write("WARN=projection_unreadable 读取 relay.json 失败，check 按缺失降级（不重建投影）: " + e.message + "\n");
    return { proj: null, degraded: true };
  }
  let proj;
  try {
    proj = JSON.parse(raw);
  } catch (e) {
    process.stderr.write("WARN=projection_unreadable relay.json 已损坏，check 按缺失降级（复原请跑 rebuild）: " + e.message + "\n");
    return { proj: null, degraded: true };
  }
  if (!proj || typeof proj !== "object" || Array.isArray(proj) ||
      !proj.relays || typeof proj.relays !== "object" || Array.isArray(proj.relays)) {
    process.stderr.write("WARN=projection_unreadable relay.json 形状不对，check 按缺失降级（复原请跑 rebuild）\n");
    return { proj: null, degraded: true };
  }
  return { proj: proj, degraded: false };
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

// 投影里"我自己"那条参与记录：缺失时按 join 同款形状兜底（写侧守卫已确认调用方是参与方或持柄方）
function ensureSelf(entry) {
  if (!entry.participants || typeof entry.participants !== "object") entry.participants = {};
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
  return /\bwaiter\.sh\b/.test(cmd) ? "waiter" : "stranger";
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
    process.stderr.write("WARN=" + via + "_no_ps 找不到 ps，无法核对 waiter pid=" + pid + " 命令行，放弃杀进程（请人工核对该进程）\n");
    return "skip";
  }
  if (kind === "dead") { unlink(); return "gone"; }
  if (kind === "stranger") {
    // 文件里的 pid 已属于无关进程 → 我们那个 waiter 早死了，文件是陈旧的：清掉它（留着会让
    // waiter.sh 的闸 6 误判"同平台已有实例"而拒起新 waiter），但一定要吵出来。
    process.stderr.write("WARN=skip_kill pid=" + pid + " 不是 waiter.sh（pid 已回收），未杀进程、已清 pid 文件\n");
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
    process.stderr.write("WARN=" + via + "_kill_" + (e.code || "UNKNOWN") + " waiterPid=" + pid + " 未确认停止（请人工核对该进程）\n");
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
  const tmp = P.join(blackboard, ".relay.json." + process.pid + "." + Date.now() + ".tmp");
  try {
    fs.writeFileSync(tmp, JSON.stringify(proj, null, 2) + "\n");
    // 这里是"整份投影原子替换"，不是流痕取号，因此 rename 覆盖是正确用法
    fs.renameSync(tmp, projectionFile);
  } catch (e) {
    // 路径不可写/不可读等：裸抛会打印 V8 堆栈，与其他错误走 die 中文一行的行为不一致
    try { fs.unlinkSync(tmp); } catch (ignored) {} // 清掉半成品临时文件，别在黑板根目录留垃圾
    die("写 relay.json 失败: " + e.message, 1);
  }
}

// ---- 流痕 append-only：先按日志实际最大 seq 探号，再用 wx 独占创建（§五 并发写必须解决）----
// soft 为真时是读侧口径：日志区存在但读不出（被改成文件、权限异常）返回 -1 而不是 die，
// 由 check 折成 REASON=missing + WARN。写侧永远走 die——无声降级会把流痕丢在空气里。
function maxLogSeq(soft) {
  let names;
  try {
    names = fs.readdirSync(logDir);
  } catch (e) {
    if (e.code === "ENOENT") return 0; // 还没有日志区：正常的空现场
    if (soft) return -1;
    die("读取日志区失败: " + e.message, 1);
  }
  let max = 0;
  for (const name of names) {
    const m = /^(\d{9})\.json$/.exec(name);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > max) max = n;
    }
  }
  return max;
}

// 尾部流痕扫描（check 用）：MAX_SEQ 与尾记录只能来自日志（§五 日志为准），投影坏了也照得见。
// 日志区不存在 → 全 0/空；日志区读不出 → unreadable（check 据此折成 missing）；尾文件读不出或
// JSON 坏了 → kind/to 留空（区间扫描会跳过它，不遮蔽更早的留言），绝不因为现场脏就抛栈——
// check 是 waiter 的输入，必须永远给得出一个形状。
function tailFromLog() {
  const probe = maxLogSeq(true);
  const tail = { max: probe > 0 ? probe : 0, kind: "", to: "", unreadable: probe < 0 };
  if (probe <= 0) return tail;
  const rec = readRecord(probe);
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
      process.stderr.write("WARN: token " + token + " 已于 " + (grave.wipedAt || "-") + " 被 " +
        (grave.wipedBy || "-") + " wipe，请换新 token，或人工从 relay.json 的 tombstones 里删掉这条\n");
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
      participants: {}
    };
    proj.relays[token] = entry;
  } else if (verifier || maxRounds) {
    process.stderr.write("WARN: 条目已存在，--verifier / --max-rounds 只在发起时生效，本次忽略\n");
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
    "JOINED=" + platform +
    " SEQ=" + entry.seq +
    " PARTICIPANTS=" + Object.keys(entry.participants).length +
    " TURN=" + (entry.turn || "-") + // "-" = 条目没有持柄方（手工损坏的投影），与拒绝出口同口径
    " STATUS=" + (entry.status || "-") + "\n"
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
      process.stderr.write("WARN: --submit 的收件人恒为 verifier(" + entry.verifier + ")，本次忽略 --to=" + toArg + "\n");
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
    " TURN=" + to +
    " ROUND=" + entry.round +
    " STATUS=" + toStatus + "\n"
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
      process.stderr.write("WARN=log_unreadable 日志区读不出，check 按缺失降级（复原请跑 rebuild）\n");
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
  process.stdout.write(
    "PENDING=" + view.PENDING +
    " REASON=" + view.REASON +
    " MAX_SEQ=" + view.MAX_SEQ +
    " MY_SEQ=" + view.MY_SEQ +
    " TURN=" + view.TURN +
    " STATUS=" + view.STATUS +
    " TAIL_KIND=" + view.TAIL_KIND +
    " TAIL_TO=" + view.TAIL_TO +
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
  process.stdout.write("REJECTED=" + seq + " TURN=" + to + " STATUS=handoff\n");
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
  process.stdout.write("PHASE=" + want + " SEQ=" + seq + "\n");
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
  process.stdout.write("STOPPED=" + platform + " STATUS=blocked\n");
}

// ---- status / log：§七 的只读视图（不加锁、不建目录、不写盘，与 check 同侧）----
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
    } else if (/^[1-9][0-9]{0,6}$/.test(arg)) {
      limit = parseInt(arg, 10);
    } else {
      die("log 条数需正整数（或 --all）: [" + arg + "]", 2);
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
function removeTaskPeriphery(deleted) {
  if (!token || token.charAt(0) === "." || token === "__proto__" ||
      token.indexOf("/") >= 0 || token.indexOf("\\") >= 0) {
    // relay.sh 已经拦过一轮；这里再兜一道，因为本函数要删的是 relay/ 之外的东西
    die("--all 拒绝用这个 token 删 relay/ 之外的路径: [" + token + "]", 2);
  }
  const sumDir = P.join(blackboard, token); // {token}/*/ 摘要区（/share-task:set 的产物）
  if (fs.existsSync(sumDir)) {
    let names = [];
    try {
      names = fs.readdirSync(sumDir);
    } catch (e) {
      names = []; // 是个文件不是目录：清单里就只记目录本身
    }
    try {
      fs.rmSync(sumDir, { recursive: true, force: true });
    } catch (e) {
      process.stderr.write("WARN=wipe_summary_dir 删除 " + token + "/ 失败: " + e.message + "（请人工清理）\n");
    }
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
      try {
        fs.unlinkSync(P.join(topicsDir, name));
        deleted.push("topics/" + name);
      } catch (e) {
        process.stderr.write("WARN=wipe_topic_queue 删除 topics/" + name + " 失败: " + e.message + "（请人工清理）\n");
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
      removeTokenDir(deleted);
      if (all) removeTaskPeriphery(deleted);
      process.stdout.write("WIPED=" + token + " DELETED=" + deleted.join(" ") + " NOTE=residue_cleaned\n");
      return;
    }
    rejectWith("no_entry");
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
    const probe = maxLogSeq(true);
    const tail = probe > 0 ? readRecord(probe) : null;
    process.stdout.write("ERR=confirm_required" +
      " ROUNDS=" + (typeof entry.round === "number" ? entry.round : 0) +
      " STATUS=blocked" +
      " LAST=" + JSON.stringify((tail && tail.text) || "") + "\n");
    process.stderr.write("blocked 需二次确认：核对上面现场后用 `wipe --force` 确认擦除\n");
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
  removeTokenDir(deleted);
  if (all) removeTaskPeriphery(deleted);
  process.stdout.write("WIPED=" + token + " DELETED=" + deleted.join(" ") + "\n");
}

// ---- rebuild：日志是唯一真相，投影可以从零复原（§五）----
// 只重放自己 token 的日志，其余 token 的条目原样保留：relay.json 是全局单文件，整份覆盖等于删别人的活。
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
  const me = actor ? registerParticipant(entry, actor, stamp) || entry.participants[actor] : null;
  const read = function () {
    if (!me) return;
    me.lastSeenSeq = Math.max(typeof me.lastSeenSeq === "number" ? me.lastSeenSeq : 0, seq); // 只前进
    if (stamp) me.updatedAt = stamp;
  };
  if (rec.kind === "join") { read(); return; } // join 不改状态（在线口径：from == to_status）
  if (rec.kind === "msg" || rec.kind === "reject") {
    if (typeof rec.to === "string" && rec.to) {
      entry.turn = rec.to;
      registerParticipant(entry, rec.to, stamp); // 脏日志里出现过、却没 join 过的平台也要在视图里看得见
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
  process.stderr.write("WARN=rebuild_skip_record #" + seq + " kind=" + JSON.stringify(rec.kind) + " 不在 §五 的 8 种之内，已跳过\n");
}

function doRebuild() {
  if (rest.length) die("rebuild 不接受参数：rebuild（从 relay/" + token + "/log 重放复原本 token 的投影）: " + rest.join(" "), 2);
  const probe = maxLogSeq(true);
  if (probe <= 0) {
    // 没有日志就没有真相可复原。绝不"顺手建个空条目"：那会让 status/check 看到一个不存在的任务。
    rejectWith("no_log");
    return;
  }
  const proj = readProjection();
  const first = readRecord(1);
  const entry = {
    status: "running",
    owner: (first && typeof first.actor === "string" && first.actor) || platform,
    verifier: "",
    turn: "",
    seq: 0,
    round: 0,
    maxRounds: DEFAULT_MAX_ROUNDS,
    createdAt: (first && first.at) || at,
    updatedAt: at,
    participants: {}
  };
  // 只有首建条目的那条 join 带这 3 个额外键（§五），不带就退回默认值：verifier = owner（§十五）
  if (first) {
    if (typeof first.verifier === "string" && first.verifier) entry.verifier = first.verifier;
    if (typeof first.turn === "string" && first.turn) entry.turn = first.turn;
    if (typeof first.maxRounds === "number") entry.maxRounds = first.maxRounds;
  }
  if (!entry.verifier) entry.verifier = entry.owner;
  let last = first;
  for (let seq = 1; seq <= probe; seq++) {
    const rec = readRecord(seq);
    if (!rec) {
      process.stderr.write("WARN=rebuild_dirty_record #" + seq + " 读不出（JSON 坏了/文件被删），已跳过，其余照常复原\n");
      continue;
    }
    last = rec;
    replayInto(entry, rec);
  }
  entry.seq = probe; // 不变式：投影 seq 恒等于日志最大 seq
  if (typeof last === "object" && last && typeof last.at === "string") entry.updatedAt = last.at;
  proj.relays[token] = entry;
  writeProjection(proj);
  process.stdout.write(
    "REBUILT=" + probe +
    " PARTICIPANTS=" + Object.keys(entry.participants).length +
    " TURN=" + (entry.turn || "-") +
    " STATUS=" + entry.status +
    " ROUND=" + entry.round +
    " OWNER=" + entry.owner +
    " VERIFIER=" + entry.verifier +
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
