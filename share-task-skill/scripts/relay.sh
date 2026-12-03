#!/usr/bin/env bash
# relay.sh — 自动接力（auto relay）状态机原语：relay.json 投影与 relay/{token}/log/ 流痕的唯一写者
# 用法：relay.sh <blackboard> <token> <platform> <subcommand> [args...]
# 示例：relay.sh /path/to/blackboard report claude join --verifier claude --max-rounds 12
#       relay.sh /path/to/blackboard report claude post "需 GET /api/list?kw="
# 说明（权威设计：docs/2026-12-03-auto-relay-design.md）：
#   - §五 事件溯源：流痕用 O_EXCL（flag wx）创建，已存在则 seq+1 重试，不存在"覆盖输家"这条路；
#     投影 relay.json 在同一次锁内读→改→tmp/mv 写回，且投影 seq 恒等于日志最大 seq
#   - §九 锁用 mkdir（POSIX 原子，macOS 无 flock）自旋重试，锁目录 mtime 超 10s 视为死锁抢占；
#     node 侧 appendLog 开头断言锁目录存在，漏登记 needs_lock 的动词会响亮失败而非静默无锁写
#   - §四 隔离：只写 relay.json 与 relay/，永不碰 index.json 与 topics/
#   - 输出单行 KEY=VALUE 供 AI / waiter.sh 解析；参数错误不产生流痕，也不改投影
#   - §九 守卫类拒绝走 stdout 首行 ERR=<code>（no_entry / terminal / not_your_turn / self_delivery /
#     no_peer / to_required / no_such_participant:<p>）+ 退出码 1，且日志与投影零新增；参数错误才是 stderr + 2
#   - 退出码：0 成功 / 1 运行期错误（守卫拒绝、锁超时、投影损坏、写盘失败）/ 2 参数或黑板未配置
#     被信号中止时 130（INT）/ 143（TERM），且中止前必已释放锁
#   - bash 3.2 兼容，零第三方依赖（JSON 走 node -e，不用 jq）
#   - 中文提示里引用变量必须写成 ${VAR}：bash 会把紧随其后的多字节字符并进变量名（set -u 下直接 unbound）

set -euo pipefail

usage() {
  cat <<'EOF'
用法: relay.sh <blackboard> <token> <platform> <subcommand> [args...]

参数:
  blackboard  黑板根目录（绝对路径，需已存在）
  token       任务口令（如 report）
  platform    本平台标识（claude / oc / qodercli …），即调用方自己
  subcommand  动作；当前支持 join / post / submit
  args        join: [--verifier <platform>] [--max-rounds <n>]
              post:  <正文> [--to <platform>] [--submit]；正文以 -- 开头时写成 post -- "<正文>"
              submit: <正文>（= post --submit 的别名；收件人恒为 verifier，给 --to 只会 WARN 后忽略，
                      verifier 已持柄时会被拒——该 approve/reject，不该再交一次柄）

成功输出（单行 KEY=VALUE）:
  join   JOINED=<platform> SEQ=<n> PARTICIPANTS=<count> TURN=<持柄方> STATUS=<status>
  post   POSTED=<seq> TURN=<新持柄方> ROUND=<n> STATUS=handoff|verifying
被拒时首行 ERR=<code>（退出码 1，日志与投影零新增；按守卫顺序排列）:
  no_entry 条目不存在            terminal 已 approved/blocked（闸 5）
  not_your_turn 调用方不持柄（闸 1 写侧，含投影缺 turn 的 fail-closed）
  self_delivery 收件人 = 自己（含 --submit 且 verifier 就是自己；永不交柄给自己）
  no_peer  除自己外没有参与方（叫对方先 join）    to_required 参与方 ≥3 必须显式 --to
  no_such_participant:<p> 收件人不是参与方

示例:
  relay.sh /path/to/blackboard report claude join
  relay.sh /path/to/blackboard report oc join --max-rounds 4
  relay.sh /path/to/blackboard report claude post "需 GET /api/list?kw="
  relay.sh /path/to/blackboard report oc post "接口就绪" --submit

退出码: 0 成功 / 1 运行期错误 / 2 参数或黑板未配置
EOF
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

if [[ $# -lt 4 ]]; then
  usage >&2
  exit 2
fi

BLACKBOARD="$1"
TOKEN="$2"
PLATFORM="$3"
SUBCOMMAND="$4"
shift 4

# ---- 入参校验：一律 exit 2，不写文件 ----
if [[ -z "$BLACKBOARD" ]]; then
  echo "ERROR: blackboard 为空（黑板未配置，先执行 /share-task:start）" >&2
  exit 2
fi
if [[ ! -d "$BLACKBOARD" ]]; then
  echo "ERROR: 黑板目录不存在: ${BLACKBOARD} （先执行 /share-task:start）" >&2
  exit 2
fi
for seg in "$TOKEN" "$PLATFORM"; do
  case "$seg" in
    "" | "."* | "__proto__")
      # 以点开头会与 .lock / .waiter-*.pid 撞名；__proto__ 会破坏投影里的对象键
      echo "ERROR: token/platform 非法（空 / 以点开头 / __proto__）: [${seg}]" >&2
      exit 2
      ;;
    */*)
      echo "ERROR: token/platform 不能含路径分隔符: [$seg]" >&2
      exit 2
      ;;
  esac
done

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: 未找到 node，relay 依赖 node 处理 JSON" >&2
  exit 1
fi

TIMESTAMP="$(date +%Y-%m-%dT%H:%M:%S%z)"

# ---- mkdir 锁（§九：macOS 无 flock，mkdir 是 POSIX 原子操作）----
# 计划里的 seams 对应关系：with_lock = 本段 needs_lock + acquire_lock + 下方 trap release_lock（一次调用一把锁），append_log = node 侧 appendLog()；不要另造一把锁。
LOCK_DIR="$BLACKBOARD/relay/$TOKEN/.lock"
LOCK_STALE_SEC=10    # 锁目录超过 10s 未更新 → 认定持锁进程已崩，抢占
LOCK_RETRIES=200     # 自旋上限（约 20s），超时不硬等，交人工排查
LOCK_RETRY_SEC=0.1
LOCK_HELD=0

_dir_mtime() {
  # BSD stat 优先（macOS），GNU stat 兜底；都拿不到则视为 0（不抢占）
  stat -f %m "$1" 2>/dev/null || stat -c %Y "$1" 2>/dev/null || echo 0
}

release_lock() {
  if [ "$LOCK_HELD" = "1" ]; then
    LOCK_HELD=0
    rmdir "$LOCK_DIR" 2>/dev/null || true
  fi
}

acquire_lock() {
  local i now mtime
  i=0
  while true; do
    if mkdir "$LOCK_DIR" 2>/dev/null; then
      LOCK_HELD=1
      return 0
    fi
    now="$(date +%s)"
    mtime="$(_dir_mtime "$LOCK_DIR")"
    if [ "$mtime" -gt 0 ] && [ $((now - mtime)) -ge "$LOCK_STALE_SEC" ]; then
      rm -rf "$LOCK_DIR"
      continue
    fi
    if [ "$i" -ge "$LOCK_RETRIES" ]; then
      return 1
    fi
    i=$((i + 1))
    sleep "$LOCK_RETRY_SEC"
  done
}

# 崩溃/被杀时不留孤儿锁（约束 2）。
# 注意：bash 执行完 INT/TERM handler 会「返回脚本继续跑」，不会终止进程。若只写
# trap 'release_lock' INT TERM，被杀方会在放锁之后继续写投影 = 双写（投影是读-改-写，
# O_EXCL 救不了），且调用方对一次被杀的操作看到 rc=0。信号路径必须自己 exit（130/143）。
# 已知残余：信号若落在 node 前台执行期间，bash 会等该子进程跑完才执行 handler（POSIX 语义），
# 此时最后一次写入仍会落盘；只有整组投递（Ctrl-C / kill -- -pid）才会中断 node。
trap 'release_lock' EXIT
trap 'release_lock; exit 130' INT
trap 'release_lock; exit 143' TERM

# 写类子命令才需要加锁；读类子命令（后续的 check/status/log）落到默认分支，不加锁不写盘。
# 新增写入动词时务必在此登记。
needs_lock() {
  case "$1" in
    join | post | submit) return 0 ;;
    *) return 1 ;;
  esac
}

if needs_lock "$SUBCOMMAND"; then
  mkdir -p "$BLACKBOARD/relay/$TOKEN"
  if ! acquire_lock; then
    echo "ERROR: 获取 relay 锁超时（对端进程可能卡死）: $LOCK_DIR" >&2
    exit 1
  fi
fi

# node 的退出码先接住而不是让 set -e 直接终止：拒绝路径还要在放锁之后做一次空目录清理。
# §十 要求终态擦完不留残渣，而上面的 mkdir -p 在建锁目录时就顺手建了 relay/{token}/，
# 于是"条目不存在/参数错"这类零写入的调用会在黑板上留一个空壳。清理必须在 release_lock
# 之后由 bash 做（.lock 就在该目录里，node 侧 rmdirSync 只会拿到 ENOTEMPTY），且用 rmdir
# 而非 rm -rf：非空即失败，绝不碰已经落盘的流痕。
rc=0
node -e '
const fs = require("fs");
const P = require("path");

const argv = process.argv.slice(1);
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
const pad9 = (n) => String(n).padStart(9, "0");
// 平台名可能撞上 Object.prototype 键（__proto__/constructor），只用自有属性判定参与方
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const emptyProjection = () => ({ version: 1, relays: {}, tombstones: [] });

// 残缺投影兜底：join / post 共用同一套默认值，避免"join 补齐了、post 写出 turn=undefined"
// 注意 post 的持柄校验跑在本函数之前：turn 一旦兜底成调用方，第三道闸就对所有平台失效
function normalizeEntry(entry) {
  if (!entry.turn) entry.turn = platform;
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

function writeProjection(proj) {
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
function maxLogSeq() {
  let names;
  try {
    names = fs.readdirSync(logDir);
  } catch (e) {
    if (e.code !== "ENOENT") die("读取日志区失败: " + e.message, 1);
    return 0;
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

// ---- join：登记参与方（幂等）。只有首个 join 方拿到 turn，后续 join 不夺柄 ----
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
    " TURN=" + entry.turn +
    " STATUS=" + entry.status + "\n"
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
  // 第三道闸必须用原始 turn 判定，且排在 normalizeEntry 之前：normalizeEntry 会把缺失的
  // turn 兜底成调用方，那样"丢了 turn 的条目"会让所有平台都通过持柄校验（§十三 item 6 的手工
  // 损坏投影正是这种输入）。缺 turn 一律 fail-closed：没人持柄 = 谁都不能写。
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

const handlers = {
  join: doJoin,
  post: doPost,
  submit: function () {
    doPost(true);
  }
};
if (!own(handlers, sub)) {
  die("未知子命令: [" + sub + "]（当前支持: " + Object.keys(handlers).join(", ") + "）", 2);
}
handlers[sub]();
' "$BLACKBOARD" "$TOKEN" "$PLATFORM" "$SUBCOMMAND" "$TIMESTAMP" "$@" || rc=$?

if needs_lock "$SUBCOMMAND"; then
  release_lock
  rmdir "$BLACKBOARD/relay/$TOKEN" 2>/dev/null || true
  rmdir "$BLACKBOARD/relay" 2>/dev/null || true
fi

exit "$rc"
