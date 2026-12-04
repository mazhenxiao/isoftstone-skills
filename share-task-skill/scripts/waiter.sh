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
#   RELAY_EXIT=<码> TOKEN=<t> PLATFORM=<p> REASON=<现场原因> ROUND=<n>/<max>
#   —— 唯一一处出口 finish()，**含码 2 与 143**：每条出口都要能定位是哪个 token/platform。
# REASON 取值（决策只看码，REASON 是给人/AI 的细节）：
#   new_msg / no_new / not_my_turn = check 原判据词；terminal / all_exited / waiting_peers = 终态与收尾；
#   missing = 条目或日志区已消失（永不重启）；projection_corrupt = 投影读不出（跑 rebuild 能救）；
#   parent_gone = 宿主已退出（孤儿防线）；check_unavailable = 判据本身跑不出；
#   already_running = 闸 6 拒起；killed = 收到 INT/TERM；参数错误按开关名点名（bad_interval 等）。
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
        143 收到 INT/TERM（信号出口，同样只打一行摘要后消失）

退出摘要（每条出口都往 stdout 打这一行，含码 2）:
  RELAY_EXIT=<码> TOKEN=<t> PLATFORM=<p> REASON=<原因> ROUND=<n>/<max>
  REASON: new_msg | no_new | not_my_turn | terminal | all_exited | waiting_peers |
          missing（条目被擦，永不重启）| projection_corrupt（投影损坏，rebuild 可救）|
          parent_gone（宿主已死）| check_unavailable | already_running（闸 6）| killed |
          bad_interval / bad_timeout / bad_parent_pid / bad_name / unknown_arg / missing_args /
          empty_blackboard / no_blackboard / no_node / no_relay_sh / pid_write_failed（均为码 2）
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
OLD_PID=""
# 读 pid 文件里的进程号，只有"文件在 + 内容能解析成正整数"才算拿到了主人。
# 返回 1 = 判不了（不在 / 读不出 / 空 / 非纯数字）；调用方对"判不了"必须 fail-closed，
# 绝不能静默接管（闸 6 的意义就是同平台只有一个 waiter）。
# 2>/dev/null 排在前头：bash 的重定向按左到右生效，写在 < 之后时"文件没了"的
# 报错会裸漏到 stderr（黑板被 wipe 后的噪声），写在前头才盖得住。
_read_pid_file() {
  OLD_PID=""
  [ -f "$PID_FILE" ] || return 1
  OLD_PID="$(tr -d '[:space:]' 2>/dev/null <"$PID_FILE")"
  case "$OLD_PID" in
    "" | *[!0-9]*) return 1 ;;
  esac
  [ "$OLD_PID" -gt 0 ] || return 1
  return 0
}
release_pid() {
  if [ "$PID_OWNED" = "1" ]; then
    PID_OWNED=0
    # 只删自己那一份：接管过陈旧 pid 的情况下文件里可能已是别人的号（另一实例刚起来）
    if _read_pid_file && [ "$OLD_PID" = "$$" ]; then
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
  # 抢不到 = 文件已存在。判不出主人就当作有人在跑（闸 6 一律 fail-closed，评审 Important-4）：
  # 空文件 / 垃圾内容与"陈旧"长得一模一样，原实现只有 `[ -n "$old" ]` 一道守卫，
  # 于是"文件被截空 + A 还活着"会让第二个 waiter 静默接管并与 A 并发跑完 —— 约束 2 禁止的形状，
  # 而 Task 7 的 wipe 又把这份 pid 文件当成杀 waiter 的唯一依据（截空的文件它同样杀不掉）。
  if ! _read_pid_file; then finish 6 already_running 0 0; fi
  if [ "$OLD_PID" != "$$" ] && kill -0 "$OLD_PID" 2>/dev/null; then
    finish 6 already_running 0 0
  fi
  # 陈旧（上一个 waiter 被 SIGKILL / 崩溃没清干净）→ 接管。删掉之后**重试 noclobber 创建**，
  # 而不是裸 truncate：裸 truncate 时两个同时接管的 waiter 都"赢"，noclobber 只容一个成功，
  # 失败方回读新主人并按活人处理（残余的"两边都在 rm 之前读完陈旧值"窗口由 --timeout 封顶，
  # §九 本来就承诺孤儿窗口 ≤ --timeout）。
  rm -f "$PID_FILE" 2>/dev/null
  if ( set -o noclobber; printf '%s\n' "$$" >"$PID_FILE" ) 2>/dev/null; then
    PID_OWNED=1
    return 0
  fi
  if ! _read_pid_file; then finish 6 already_running 0 0; fi
  if kill -0 "$OLD_PID" 2>/dev/null; then finish 6 already_running 0 0; fi
  # 抢锁期间条目被 wipe：落到正确的急停码，而不是"参数/环境错"的 2
  if entry_gone; then finish 5 missing 0 0; fi
  return 1
}
take_pid || die2 pid_write_failed "写 waiter pid 文件失败: $PID_FILE"

# ---- confirm-exited 探针（只读 relay.json）----
# 为什么不用 relay.sh 的动词：§六 的介入判据必须只有 check 一处实现，不能出现第二份；
# 而"全员退出"不是 §六 的判据，是 §十 收尾的前置，读投影即可。投影是 tmp+rename 原子替换，
# 无锁读要么拿到旧版本要么拿到新版本，不会读到半份。
confirm_probe() {
  node -e '
    const fs = require("fs"), P = require("path");
    let j = null, broken = 0;
    try { j = JSON.parse(fs.readFileSync(P.join(process.argv[1], "relay.json"), "utf8")); }
    catch (e) { broken = (e && e.code === "ENOENT") ? 0 : 1; } // 文件不在=被擦，不是损坏
    // 读不出/解析失败/形状不对都算"损坏"（rebuild 救得回），与"条目被擦"（永不重启）必须分开
    if (!broken && (j === null || typeof j !== "object" || Array.isArray(j) ||
        typeof j.relays !== "object" || j.relays === null)) broken = 1;
    const en = j && j.relays ? j.relays[process.argv[2]] : null;
    if (!en || typeof en !== "object" || Array.isArray(en)) { console.log("MISSING=1 CORRUPT=" + broken + " EXITED=0 TOTAL=0 ROUND=0 MAX_ROUNDS=0"); process.exit(0); }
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
      "MISSING=1"*)
        # 同一个码 5，两种现场：投影读不出（rebuild 救得回）vs 条目真被擦（永不重启）
        case "$probe" in *CORRUPT=1*) finish 5 projection_corrupt "$LAST_ROUND" "$LAST_MAX" ;; esac
        finish 5 missing "$LAST_ROUND" "$LAST_MAX" ;;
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
    # （空输出时不打：否则 grep -v 会往 stderr 塞一行裸空行，把"零噪声"契约磨平）
    if [ -n "$chk" ]; then printf '%s\n' "$chk" | grep -v '^PENDING=' >&2; fi
    if [ -z "$line" ]; then
      LAST_REASON="check_unavailable" # 判据跑不出来：不动手、继续等到超时（超时是有界的）
    else
      LAST_ROUND="$(_kv ROUND "$line")"
      LAST_MAX="$(_kv MAX_ROUNDS "$line")"
      LAST_REASON="$(_kv REASON "$line")"
      case "$LAST_REASON" in
        terminal) finish 3 terminal "$LAST_ROUND" "$LAST_MAX" ;;
        missing)
          # check 把"条目不存在"和"投影读不出/损坏"折成同一个 missing（读侧只降级不重建），
          # 但它会在 stderr 上留 WARN=projection_unreadable + "复原请跑 rebuild"。
          # 码仍是 5（有界、绝不自动重启），REASON 必须分档：前者是被人擦了（永不重启），
          # 后者跑一次 rebuild 就能救回来（评审 Important-3）。
          case "$chk" in *projection_unreadable*) finish 5 projection_corrupt "$LAST_ROUND" "$LAST_MAX" ;; esac
          finish 5 missing "$LAST_ROUND" "$LAST_MAX" ;;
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
