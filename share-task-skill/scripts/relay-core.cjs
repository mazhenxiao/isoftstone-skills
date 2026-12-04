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
//   - §九 守卫类拒绝走 stdout 首行 ERR=<code> + 退出码 1，且日志与投影零新增；参数错误才是 stderr + 2
//   - 退出码：0 成功 / 1 运行期错误（守卫拒绝、投影损坏、写盘失败）/ 2 参数或黑板未配置
//   - 必须叫 .cjs：package.json 有 "type": "module"，命名 .js 会被 node 当 ESM 而 require 直接失效
//   - 本文件从 relay.sh 的 `node -e '…'` 原样抽出（Task 2 复审裁定），为的是能被 `node --check`
//     检查语法、并在被信号中止时只让 ps 回显一行短命令行，而不是整段源码
const fs = require("fs");
const P = require("path");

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
const logDir = P.join(blackboard, "relay", token, "log");
const lockDir = P.join(blackboard, "relay", token, ".lock"); // bash 侧 acquire_lock 的同一路径
const DEFAULT_MAX_ROUNDS = 12;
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
  let rec;
  try {
    rec = JSON.parse(fs.readFileSync(P.join(logDir, pad9(probe) + ".json"), "utf8"));
  } catch (e) {
    return tail;
  }
  if (rec && typeof rec === "object" && !Array.isArray(rec)) {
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
    let rec;
    try {
      rec = JSON.parse(fs.readFileSync(P.join(logDir, pad9(seq) + ".json"), "utf8"));
    } catch (e) {
      continue;
    }
    if (!rec || typeof rec !== "object" || Array.isArray(rec)) continue;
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
    const record = {
      seq: 0,
      at: at,
      actor: platform,
      kind: "join",
      to: platform,
      round: entry.round,
      from: entry.status, // join 不改状态，故 from == to_status
      to_status: entry.status,
      text: ""
    };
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
      updatedAt: at,
      waiterPid: null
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

  // 守卫顺序（§九，Task 4 沿用，不得调换）：条目存在 → status 非终态 → platform == turn → 动词专属
  // 任一不过都在写日志与写投影之前 return，因此拒绝路径必然零新增
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    rejectWith("no_entry"); // 连 TURN/STATUS 都无从回显
    return;
  }
  if (own(TERMINAL_STATUS, entry.status)) {
    rejectWith("terminal", entry); // 闸 5：擦完又被写回来 = 约束 3 被反向击穿
    return;
  }
  // 第三道闸必须用原始 turn 判定，且排在 normalizeEntry 之前（§十三 item 6 的手工损坏投影正是
  // "丢了 turn 的条目"这种输入）。缺 turn 一律 fail-closed：没人持柄 = 谁都不能写。
  // normalizeEntry 现已不给 turn 兜底（join 侧同样关掉了这个重铸口），但这条校验的位置不能动：
  // 一旦挪到兜底之后，将来任何人再往兜底里加回 turn 默认值，这道闸就会对所有平台失效。
  if (entry.turn !== platform) {
    rejectWith("not_your_turn", entry); // 闸 1 写侧：非持柄方留言会把 turn 覆盖掉，正在干活那位的留言就丢了
    return;
  }
  normalizeEntry(entry); // 守卫都过了，其余残缺字段才按 join 同款兜底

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
  if (to === platform) {
    rejectWith("self_delivery", entry);
    return;
  }
  if (!own(entry.participants, to)) {
    rejectWith("no_such_participant:" + to, entry); // 柄交给没加入的一方 = 接力静默断掉
    return;
  }

  const from = entry.status; // §五 from = 变更前的 status（running → handoff / handoff → verifying）
  const toStatus = submit ? "verifying" : "handoff";
  entry.round += 1; // §十一：round 按一次交柄计 1，不按完整循环
  // §五 统一 9 键，且 msg 记录不带 turn/verifier/maxRounds（那 3 键只属于首建条目的 join）
  const seq = appendLog({
    seq: 0,
    at: at,
    actor: platform,
    kind: "msg",
    to: to,
    round: entry.round,
    from: from,
    to_status: toStatus,
    text: text
  });

  entry.status = toStatus;
  entry.turn = to;
  let me = entry.participants[platform];
  if (!me || typeof me !== "object") {
    me = { role: entry.owner === platform ? "owner" : "peer", joinedAt: at, waiterPid: null };
    entry.participants[platform] = me; // 残缺投影兜底：turn 指着我却没登记，也不能因此崩在半路
  }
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

const handlers = {
  join: doJoin,
  post: doPost,
  submit: function () {
    doPost(true);
  },
  check: doCheck,
  ack: doAck
};
if (!own(handlers, sub)) {
  die("未知子命令: [" + sub + "]（当前支持: " + Object.keys(handlers).join(", ") + "）", 2);
}
handlers[sub]();
