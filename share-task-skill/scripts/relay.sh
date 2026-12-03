#!/usr/bin/env bash
# relay.sh — 自动接力（auto relay）状态机原语：relay.json 投影与 relay/{token}/log/ 流痕的唯一写者
# 用法：relay.sh <blackboard> <token> <platform> <subcommand> [args...]
# 示例：relay.sh /path/to/blackboard report claude join --verifier claude --max-rounds 12
# 说明（权威设计：docs/2026-12-03-auto-relay-design.md）：
#   - §五 事件溯源：流痕用 O_EXCL（flag wx）创建，已存在则 seq+1 重试，不存在"覆盖输家"这条路；
#     投影 relay.json 在同一次锁内读→改→tmp/mv 写回，且投影 seq 恒等于日志最大 seq
#   - §九 锁用 mkdir（POSIX 原子，macOS 无 flock）自旋重试，锁目录 mtime 超 10s 视为死锁抢占
#   - §四 隔离：只写 relay.json 与 relay/，永不碰 index.json 与 topics/
#   - 输出单行 KEY=VALUE 供 AI / waiter.sh 解析；参数错误不产生流痕，也不改投影
#   - 退出码：0 成功 / 1 运行期错误（锁超时、投影损坏、写盘失败）/ 2 参数或黑板未配置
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
  subcommand  动作；当前支持 join，args: [--verifier <platform>] [--max-rounds <n>]

示例:
  relay.sh /path/to/blackboard report claude join
  relay.sh /path/to/blackboard report oc join --max-rounds 4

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
# 注意：bash 执行完 INT/TERM handler 会**返回脚本继续跑**，不会终止进程。若只写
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
    join) return 0 ;;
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

# node 的退出码经 set -e 直接透传；EXIT 陷阱负责放锁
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
const DEFAULT_MAX_ROUNDS = 12;
const pad9 = (n) => String(n).padStart(9, "0");
const emptyProjection = () => ({ version: 1, relays: {}, tombstones: [] });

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
  if (!entry.owner) entry.owner = platform;
  if (!entry.turn) entry.turn = platform;
  if (!entry.verifier) entry.verifier = entry.owner; // 残缺投影兜底，避免写出 turn=undefined 之类的流痕
  if (typeof entry.maxRounds !== "number") entry.maxRounds = DEFAULT_MAX_ROUNDS;
  if (!entry.status) entry.status = "running";
  if (typeof entry.round !== "number") entry.round = 0;
  if (!entry.participants || typeof entry.participants !== "object") entry.participants = {};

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

const handlers = { join: doJoin };
if (!Object.prototype.hasOwnProperty.call(handlers, sub)) {
  die("未知子命令: [" + sub + "]（当前支持: " + Object.keys(handlers).join(", ") + "）", 2);
}
handlers[sub]();
' "$BLACKBOARD" "$TOKEN" "$PLATFORM" "$SUBCOMMAND" "$TIMESTAMP" "$@"
