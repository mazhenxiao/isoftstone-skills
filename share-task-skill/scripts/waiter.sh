#!/usr/bin/env bash
# waiter.sh — 带退出条件的后台轮询器（设计 §八）。除自己的单实例 pid 文件外不写黑板、不改投影。
# 用法：waiter.sh <blackboard> <token> <platform> [--interval 5] [--timeout 540]
#                   [--parent-pid <pid>] [--confirm-exited]
# 退出码（§八表，AI 决策只认这个，不认 stdout）：
#   1 有该我看的流痕（判据成立）→ AI ack→读痕→干活→post→重启 waiter
#   2 参数或黑板未配置错误      → 报错给人，不自动恢复
#   3 终态到达（approved/blocked）；--confirm-exited 下含义换成"全员 phase=exited"
#   4 本轮超时、无新流痕        → 连续 <3 次可重启，≥3 次应 --stop
#   5 条目/日志区消失，或宿主（--parent-pid）已退出 → 绝对禁止重启（最强急停）
#   6 同平台已有 waiter 在跑（闸 6 单实例）→ 禁止再起
# 每轮检查顺序 = §八 的优先级：条目是否存在 → status 是否终态 → check 判据。
# 两级采样（这是"擦黑板能立刻急停"与"不烧 CPU"的交点）：
#   急停探针用 bash 内置 test，0.5s 一次，不起任何进程；
#   check 判据每 --interval 才跑一次（它要起 node，5s 是 §八 定的成本下限）。
# 退出前必须往 stdout 打一行退出摘要（§二 实测：宿主通知只带退出码、不带 stdout，也分不清 token）：
#   RELAY_EXIT=<码> TOKEN=<t> PLATFORM=<p> REASON=<check 的 REASON> ROUND=<n>/<max>
# bash 3.2 兼容，零第三方依赖。

set -uo pipefail

usage() {
  cat <<'EOF'
用法: waiter.sh <blackboard> <token> <platform> [选项]

选项:
  --interval <秒>     check 判据的采样间隔，默认 5
  --timeout <秒>      本轮最长等待，默认 540（刻意小于宿主对后台命令的 10 分钟强停线，
                      让 waiter 自己先到点返回码 4，否则"这一轮是谁结束的"无法区分）
  --parent-pid <pid>  宿主进程号；每轮 kill -0 探活，宿主已退出即以码 5 自杀（防孤儿 waiter）
  --confirm-exited    owner 收尾模式（§十 自动擦除的前置）：全员 phase=exited → 码 3，
                      超时未齐 → 码 4；判据不再是"有该我看的流痕"
  -h, --help          看这个说明

退出码: 1 有该我看的流痕 / 2 参数错误 / 3 终态或齐人 / 4 超时 / 5 条目消失或宿主已死 / 6 已有实例
EOF
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

# ---- 位置参数与全局量：先接单，再装出口 ----
BLACKBOARD="${1:-}"
TOKEN="${2:-}"
PLATFORM="${3:-}"
INTERVAL=5
TIMEOUT=540
PARENT_PID=""
CONFIRM_EXITED=0

LOG_DIR="$BLACKBOARD/relay/$TOKEN/log"
PID_FILE="$BLACKBOARD/relay/$TOKEN/.waiter-$PLATFORM.pid"

# ---- 唯一一处出口，任何码（含 2 与 143）都走它 ----
# 必须排在所有校验之前（评审规格 ❌）：die2 过去直接 exit 2 绕开 finish，于是每一条参数错误
# 路径的 stdout 都是 0 字节 —— §八"退出前必须打一行摘要"当场失效，人/AI 拿不到"哪个 token 配错了"。
PID_OWNED=0
LAST_REASON="no_new"
LAST_ROUND=0
LAST_MAX=12
release_pid() {
  if [ "$PID_OWNED" = "1" ]; then
    PID_OWNED=0
    # 只删自己那一份：接管过陈旧 pid 的情况下文件里可能已是别人的号（另一实例刚起来）
    if [ -f "$PID_FILE" ] && [ "$(tr -d '[:space:]' 2>/dev/null <"$PID_FILE")" = "$$" ]; then
      rm -f "$PID_FILE"
    fi
    rmdir "$BLACKBOARD/relay/$TOKEN" 2>/dev/null
    rmdir "$BLACKBOARD/relay" 2>/dev/null
  fi
}
finish() { # <码> <REASON> <round> <max>
  trap - INT TERM # 信号若落在打摘要这几行里，不允许再打第二行（stdout 契约 = 恰好一行）
  release_pid
  printf 'RELAY_EXIT=%s TOKEN=%s PLATFORM=%s REASON=%s ROUND=%s/%s\n' \
    "$1" "$TOKEN" "$PLATFORM" "$2" "$3" "$4"
  exit "$1"
}
# 参数错误：给人一行 stderr，然后仍然走 finish（退码 2 也要有摘要行才能定位现场）
die2() { # <REASON> <给人看的说明>
  printf 'ERROR: %s\n' "$2" >&2
  finish 2 "$1" 0 0
}
trap 'release_pid' EXIT
trap 'finish 143 killed "$LAST_ROUND" "$LAST_MAX"' INT TERM

if [[ $# -lt 3 ]]; then
  usage >&2
  die2 missing_args "需要 blackboard / token / platform 三个位置参数"
fi
shift 3

# 一律要求正整数：SECONDS 本来就是整数刻度，收小数只会让"到点判定"多一层取整歧义
_is_pos_int() {
  case "$1" in
    "" | *[!0-9]*) return 1 ;;
  esac
  [ "$1" -gt 0 ]
}

while [ $# -gt 0 ]; do
  case "$1" in
    --interval)
      [ $# -ge 2 ] || die2 bad_interval "--interval 需要秒数"
      _is_pos_int "$2" || die2 bad_interval "--interval 需要正整数，收到: [$2]"
      INTERVAL="$2"; shift 2 ;;
    --timeout)
      [ $# -ge 2 ] || die2 bad_timeout "--timeout 需要秒数"
      _is_pos_int "$2" || die2 bad_timeout "--timeout 需要正整数，收到: [$2]"
      TIMEOUT="$2"; shift 2 ;;
    --parent-pid)
      [ $# -ge 2 ] || die2 bad_parent_pid "--parent-pid 需要进程号"
      case "$2" in
        "" | *[!0-9]*) die2 bad_parent_pid "--parent-pid 需要正整数，收到: [$2]" ;;
      esac
      [ "$2" -gt 0 ] || die2 bad_parent_pid "--parent-pid 需要正整数，收到: [$2]"
      PARENT_PID="$2"; shift 2 ;;
    --confirm-exited)
      CONFIRM_EXITED=1; shift ;;
    -h | --help)
      usage
      exit 0 ;;
    *)
      die2 unknown_arg "未知参数: $1（--help 看用法）" ;;
  esac
done

# ---- 入参校验：一律码 2，且此刻一个文件都不碰 ----
[ -n "$BLACKBOARD" ] || die2 empty_blackboard "blackboard 为空（黑板未配置，先执行 /share-task:start）"
[ -d "$BLACKBOARD" ] || die2 no_blackboard "黑板目录不存在: $BLACKBOARD （先执行 /share-task:start）"
for seg in "$TOKEN" "$PLATFORM"; do
  case "$seg" in
    "" | "."* | "__proto__" | */*)
      # platform 会进 pid 文件名，含 "/" 或以点开头就会撞 .lock/.waiter-* 这些系统名
      die2 bad_name "token/platform 非法（空 / 以点开头 / __proto__ / 含路径分隔符）: [$seg]" ;;
  esac
done
command -v node >/dev/null 2>&1 || die2 no_node "未找到 node，relay 依赖 node 处理 JSON"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE:-$0}")" && pwd)"
RELAY="$SCRIPT_DIR/relay.sh"
[ -f "$RELAY" ] || die2 no_relay_sh "未找到 relay.sh（应与 waiter.sh 同目录，安装不完整？）: $RELAY"

_kv() { printf '%s\n' "$2" | tr ' ' '\n' | grep "^$1=" | head -1 | cut -d= -f2-; }

# 急停探针：纯 bash 内置，不起进程。条目或日志区消失 = §九 闸 2（最硬的一道，删条目即全局急停）。
entry_gone() { [ ! -f "$BLACKBOARD/relay.json" ] || [ ! -d "$LOG_DIR" ]; }
parent_gone() { [ -n "$PARENT_PID" ] && ! kill -0 "$PARENT_PID" 2>/dev/null; }

# ---- 起手式：先判条目存在，再抢单实例锁 ----
# 顺序不能倒：条目已被 wipe 时若还去建 relay/{token}/ 写 pid，就违反"码 5 是终局、无人再写黑板"，
# 也会让 wipe 的"空目录零残留"断言永远不成立。
if entry_gone; then
  finish 5 missing 0 0
fi
if parent_gone; then
  finish 5 parent_gone 0 0
fi

take_pid() {
  if ( set -o noclobber; printf '%s\n' "$$" >"$PID_FILE" ) 2>/dev/null; then
    PID_OWNED=1
    return 0
  fi
  # 文件已存在：先探活再决定。陈旧（进程已崩/被 SIGKILL 没清干净）就接管，否则码 6。
  local old
  old="$(tr -d '[:space:]' <"$PID_FILE" 2>/dev/null)"
  if [ -n "$old" ] && [ "$old" != "$$" ] && kill -0 "$old" 2>/dev/null; then
    finish 6 already_running 0 0
  fi
  printf '%s\n' "$$" >"$PID_FILE" 2>/dev/null || return 1
  PID_OWNED=1
  return 0
}
take_pid || die2 pid_write_failed "写 waiter pid 文件失败: $PID_FILE"

# ---- confirm-exited 探针（只读 relay.json）----
# 为什么不用 relay.sh 的动词：§六 的介入判据必须只有 check 一处实现，不能出现第二份；
# 而"全员退出"不是 §六 的判据，是 §十 收尾的前置，读投影即可。投影是 tmp+rename 原子替换，
# 无锁读要么拿到旧版本要么拿到新版本，不会读到半份。
confirm_probe() {
  node -e '
    const fs = require("fs"), P = require("path");
    let j = null;
    try { j = JSON.parse(fs.readFileSync(P.join(process.argv[1], "relay.json"), "utf8")); } catch (e) {}
    const en = j && j.relays ? j.relays[process.argv[2]] : null;
    if (!en || typeof en !== "object" || Array.isArray(en)) { console.log("MISSING=1 EXITED=0 TOTAL=0 ROUND=0 MAX_ROUNDS=0"); process.exit(0); }
    const ps = en.participants && typeof en.participants === "object" ? en.participants : {};
    const names = Object.keys(ps);
    let exited = 0;
    for (const n of names) { if (ps[n] && ps[n].phase === "exited") exited++; }
    console.log("MISSING=0 EXITED=" + exited + " TOTAL=" + names.length +
      " ROUND=" + (typeof en.round === "number" ? en.round : 0) +
      " MAX_ROUNDS=" + (typeof en.maxRounds === "number" ? en.maxRounds : 12));
  ' "$BLACKBOARD" "$TOKEN" 2>/dev/null
}

# 计时起点排在循环之前、LAST_* 的初值在文件头部（trap 装好之前就要有值，见 die2/finish 注释）
START=$SECONDS

while :; do
  # 每轮第一件事仍然是急停（上一轮 sleep 期间现场可能已经没了）
  if entry_gone; then finish 5 missing "$LAST_ROUND" "$LAST_MAX"; fi
  if parent_gone; then finish 5 parent_gone "$LAST_ROUND" "$LAST_MAX"; fi

  if [ "$CONFIRM_EXITED" = "1" ]; then
    probe="$(confirm_probe)"
    case "$probe" in
      "MISSING=1"*) finish 5 missing "$LAST_ROUND" "$LAST_MAX" ;;
    esac
    LAST_ROUND="$(_kv ROUND "$probe")"
    LAST_MAX="$(_kv MAX_ROUNDS "$probe")"
    exited="$(_kv EXITED "$probe")"
    total="$(_kv TOTAL "$probe")"
    # TOTAL=0 不算齐：一个参与方都没登记就放行 wipe，等于把"没人确认"当成"所有人都确认了"
    if [ "$total" -ge 1 ] && [ "$exited" = "$total" ]; then
      finish 3 all_exited "$LAST_ROUND" "$LAST_MAX"
    fi
    LAST_REASON="waiting_peers"
  else
    chk="$(bash "$RELAY" "$BLACKBOARD" "$TOKEN" "$PLATFORM" check 2>&1)"
    line="$(printf '%s\n' "$chk" | grep '^PENDING=' | tail -1)"
    # 非判据行（WARN=…）原样转给人：正常路径上一行都没有，所以不会污染 stderr
    printf '%s\n' "$chk" | grep -v '^PENDING=' >&2
    if [ -z "$line" ]; then
      LAST_REASON="check_unavailable" # 判据跑不出来：不动手、继续等到超时（超时是有界的）
    else
      LAST_ROUND="$(_kv ROUND "$line")"
      LAST_MAX="$(_kv MAX_ROUNDS "$line")"
      LAST_REASON="$(_kv REASON "$line")"
      case "$LAST_REASON" in
        terminal) finish 3 terminal "$LAST_ROUND" "$LAST_MAX" ;;
        missing)  finish 5 missing "$LAST_ROUND" "$LAST_MAX" ;;
        new_msg)
          if [ "$(_kv PENDING "$line")" = "1" ]; then
            finish 1 new_msg "$LAST_ROUND" "$LAST_MAX"
          fi ;;
      esac
    fi
  fi

  # 超时判定排在睡之前：先跑完这一轮的判定，再决定还要不要等
  if [ $((SECONDS - START)) -ge "$TIMEOUT" ]; then
    finish 4 "$LAST_REASON" "$LAST_ROUND" "$LAST_MAX"
  fi

  # 切片睡（0.5s 一片）：整段 --interval 睡死的话，擦黑板/宿主退出要等满一轮才被看见，
  # 码 5 的"立刻急停"就成了一句注释。判据仍然每 --interval 才跑一次（它要起 node）。
  target=$((SECONDS + INTERVAL))
  while [ "$SECONDS" -lt "$target" ]; do
    sleep 0.5
    if entry_gone; then finish 5 missing "$LAST_ROUND" "$LAST_MAX"; fi
    if parent_gone; then finish 5 parent_gone "$LAST_ROUND" "$LAST_MAX"; fi
    if [ $((SECONDS - START)) -ge "$TIMEOUT" ]; then break; fi
  done
done
