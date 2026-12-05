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
  --timeout <秒>      本轮最长等待，默认 540、上限 21600（6h，超限按 bad_timeout 码 2 拒绝）
                      （540 刻意小于宿主对后台命令的 10 分钟强停线，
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
# 终审 I②：--timeout 只有下界（_is_pos_int）时，`--timeout 999999999` 会被完整接受 —— 一个 31 年
# 的等待窗口意味着"这一轮是谁结束的"永远没有答案，宿主 AI 侧的定时任务就此挂死，而 §八 承诺的
# "有界等待"只剩一句注释。上界取 21600（6h）：明显大于默认 540（一轮排班）与 §八 的长等场景，
# 又远小于任何合理的孤儿寿命，超了就是参数写错。拒绝走既有 bad_timeout（码 2 + 一行摘要 + 零副作用）。
# --interval 不需要同样钳制：主循环是 0.5s 切片睡、每片都回头比 SECONDS 与 TIMEOUT（waiter.test.sh
# 已钉"interval 999999999 + timeout 3 仍在 3~5s 内以码 4 出场"），等待上界由 --timeout 单独决定。
TIMEOUT_MAX=21600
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
# ---- 共用取值工具（先定义再用：_read_pid_file 与下面的解析闸口都依赖它）----
# 0 ~ 9 位纯数字。两处用途：pid 文件的进程号、判据行里的轮次/计数。
# 长度上限 9 是必须的而不是洁癖：bash 的 `[ x -gt y ]` 用 intmax 解析，20 位纯数字会当场往
# stderr 吐一条 `[: 99999999999999999999: integer expression expected` 裸 shell 报错
#（bash 3.2/5.x 两种措辞，实测同现）—— 而 pid 文件是**黑板上的文件**，谁都能写。
_is_uint() {
  case "$1" in
    "" | *[!0-9]*) return 1 ;;
  esac
  [ "${#1}" -le 9 ]
}

# 读 pid 文件里的进程号，只有"文件在 + 内容能解析成正整数"才算拿到了主人。
# 返回 1 = 判不了（不在 / 读不出 / 空 / 非纯数字）；调用方对"判不了"必须 fail-closed，
# 绝不能静默接管（闸 6 的意义就是同平台只有一个 waiter）。
# 2>/dev/null 排在前头：bash 的重定向按左到右生效，写在 < 之后时"文件没了"的
# 报错会裸漏到 stderr（黑板被 wipe 后的噪声），写在前头才盖得住。
_read_pid_file() {
  OLD_PID=""
  [ -f "$PID_FILE" ] || return 1
  OLD_PID="$(tr -d '[:space:]' 2>/dev/null <"$PID_FILE")"
  _is_uint "$OLD_PID" || return 1 # 非纯数字 / 超长 → 判不出主人（也挡掉 intmax 溢出裸报错）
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

# 一律要求正整数：SECONDS 本来就是整数刻度，收小数只会让"到点判定"多一层取整歧义。
# 长度上限 9 位（评审 N-5）：_is_uint 已经保证了纯数字，但 bash 的 `[ -gt ]` 用 intmax 解析，
# 20 位数会当场往 stderr 吐 `[: 99999999999999999999: integer expected` —— 判定虽然是 fail-closed
# 的码 2，这一行 shell 裸报错正是本轮刚堵掉的"stderr 只许有 WARN/ERROR"形状的漏网之鱼。
# 9 位 = 31 年，间隔/超时/进程号三个用途都用不到更长的数。
_is_pos_int() {
  _is_uint "$1" || return 1 # 纯数字 + 长度上限都在 _is_uint 里（与 pid 文件同一口径）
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
      [ "$2" -le "$TIMEOUT_MAX" ] || \
        die2 bad_timeout "--timeout 超过上限 $TIMEOUT_MAX: [$2]（上界 = 6 小时；要更长请拆成多轮等待）"
      TIMEOUT="$2"; shift 2 ;;
    --parent-pid)
      [ $# -ge 2 ] || die2 bad_parent_pid "--parent-pid 需要进程号"
      # 走同一个 _is_pos_int：原先这里另写了一份 case + `[ -gt 0 ]`，于是超长数字同样漏一条
      # 裸 shell 报错（评审 N-5 的第二处），且和 interval/timeout 的判据漂移。
      _is_pos_int "$2" || die2 bad_parent_pid "--parent-pid 需要正整数，收到: [$2]"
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

# ---- 外部文本的解析闸口（评审 N-8：安全级，本轮的主修对象）----
# 数据来源只有两处，但两处都是**别的平台写进黑板的文本**：
#   1) relay.sh … check 的那一行摘要。TURN=/STATUS= 直接取自 relay.json，TAIL_KIND=/TAIL_TO=
#      取自 relay/{token}/log/*.json —— 全是黑板上的文件；relay 侧对平台名的校验只有
#      "非空 / 不以点开头 / 不含 /"三条（references/relay-protocol.md 还允许接入方自己写投影），
#      所以这些字段里可以出现 `; & | \` $( ) 空格 换行 =` 这类字符而毫无阻拦。
#   2) --confirm-exited 探针行的 ROUND/MAX_ROUNDS（取自投影数值字段，已被 node 侧 typeof 挡过一层）。
# 铁律：外部文本只能是**数据**，一个字都不许成为 shell 词法的一部分。三条禁令各对应测试里一组红：
#   a) 禁 eval / source / 命令替换 / 反引号（反引号与 $() 一旦在外部文本里被再解析一次就是本机执行）；
#   b) 禁把外部文本放进**不带引号**的展开去切分（`${line// /$'\n'}`、`for x in $line`、
#      `set -- $line` 这类写法会把载荷拆成命令名/参数，复审实测同形状的 `;touch /tmp/pwn32` 建出了文件）；
#   c) 禁让外部文本进入算术上下文、摘要行或"我们的诊断行"——值必须先过白名单形状，行必须先过"恰好一行"。
# 于是这里不用任何外命令切分（原 _kv 的 tr|grep|head|cut 那套一并下线），只用**带引号的参数切片**
# 逐 token 扫：键必须命中白名单，值必须过形状，同一个键出现两次即整行不采信。
_J_LINES=0
_J_OTHER=0
LF=$'\n'
_F_PENDING=""
_F_MISSING=""
_F_CORRUPT=""
_F_REASON=""
_F_EXITED=""
_F_TOTAL=""
_F_ROUND=""
_F_MAX=""
_judge() { # <判据行前缀> <必填键清单（空格分隔）> <外部输出> → 结果进 _F_*；返回 1 = 整体不可信
  local mark="$1" need="$2" rest="$3" head tok key val line="" keys=" "
  _J_LINES=0
  _J_OTHER=0
  _F_PENDING="" _F_MISSING="" _F_CORRUPT="" _F_REASON=""
  _F_EXITED="" _F_TOTAL="" _F_ROUND="" _F_MAX=""
  # 逐行扫（`$'\n'` 是 bash 3.2 支持的转义，不用 bash4 才有的 mapfile）
  while [ -n "$rest" ]; do
    case "$rest" in
      *"$LF"*) head="${rest%%"$LF"*}"; rest="${rest#*"$LF"}" ;;
      *)       head="$rest";          rest="" ;;
    esac
    [ -n "$head" ] || continue
    case "$head" in
      "$mark"*) _J_LINES=$((_J_LINES + 1)); line="$head" ;;
      *)        _J_OTHER=$((_J_OTHER + 1)) ;;
    esac
  done
  # "恰好一行判据，而且只有这一行"：多出来的行只可能是外部文本里的换行造出来的 ——
  # 换行 = 对端可以在同一串输出里再造一条 `PENDING=…`，`tail -1` 挑到的就是它造的，
  # 于是退码（以及 AI 接下来 ack→wipe 的动作）整体交给对端。整行按不可信处理，不做取舍。
  if [ "$_J_LINES" != "1" ] || [ "$_J_OTHER" != "0" ]; then return 1; fi
  # | 也当分隔符（§六 摘要行的下一版是 ≤7 字段的竖线形状，两种都吃得下）；
  # 载荷里的 | 因此只会变成"多一个 token"，被下面的白名单挡在判定之外。
  rest="${line//|/ }"
  while [ -n "$rest" ]; do
    case "$rest" in
      *" "*) tok="${rest%% *}"; rest="${rest#* }" ;;
      *)     tok="$rest";      rest="" ;;
    esac
    [ -n "$tok" ] || continue
    case "$tok" in
      *=*) ;;
      *) continue ;; # 裸 token（`;touch`、`N8SENT_4` 这类残片）：忽略，绝不进命令位置
    esac
    key="${tok%%=*}"
    val="${tok#*=}"
    # 同一个键出现两次 = 这行被加过料（载荷里塞 ` REASON=terminal` 就想伪造判据）
    case " $keys " in *" $key "*) return 1 ;; esac
    keys="$keys$key "
    case "$key" in
      PENDING | MISSING | CORRUPT)
        case "$val" in
          0 | 1) ;;
          *) return 1 ;;
        esac
        case "$key" in
          PENDING) _F_PENDING="$val" ;;
          MISSING) _F_MISSING="$val" ;;
          *) _F_CORRUPT="$val" ;;
        esac ;;
      REASON)
        # REASON 是唯一会被写进我们摘要行的外部字段 → 只收 §六 的判据词表，其余整行不采信
        case "$val" in
          new_msg | no_new | not_my_turn | terminal | missing) _F_REASON="$val" ;;
          *) return 1 ;;
        esac ;;
      ROUND | MAX_ROUNDS | EXITED | TOTAL)
        _is_uint "$val" || return 1
        case "$key" in
          ROUND) _F_ROUND="$val" ;;
          MAX_ROUNDS) _F_MAX="$val" ;;
          EXITED) _F_EXITED="$val" ;;
          *) _F_TOTAL="$val" ;;
        esac ;;
      *) continue ;; # TURN / STATUS / TAIL_KIND / TAIL_TO / MAX_SEQ / MY_SEQ / 未知键：
                     # 外部文本主要落在这里，不参与任何判定，也就没有一条路能把黑板里的
                     # 字符串送进命令、算术上下文或摘要行。
    esac
  done
  # 必填键**清单**（复审轮 3 的 R-1）：第三个参数是空格分隔的键名列表，不是单个键。
  # 过去 confirm 侧只强制 MISSING 一个键，于是"形状合法但缺 EXITED/TOTAL"的探针行被判成
  # 探针成功：① 空值一路进主循环那处 `[ "$_F_TOTAL" -ge 1 ]` 的算术位，每轮往 stderr 漏一条
  # `[: : integer expected` 裸 shell 报错（带源文件绝对路径 + 行号，绕过 _withhold，正是 N-5
  # 要消灭的形状）；② _probe_ok 把"这行什么都没认定"记成 waiting_peers 并把探测失败计数清零，
  # 与同一现场主循环给出的 check_unavailable 自相矛盾（N-6 口径），反死循环的计数永远攒不起来。
  # 缺任一必填键 → 整行不采信，交回 _probe_failed（与主循环同一计数、同一落盘口径）。
  local _req="$need" _rq
  while [ -n "$_req" ]; do
    case "$_req" in
      *" "*) _rq="${_req%% *}"; _req="${_req#* }" ;;
      *)     _rq="$_req";       _req="" ;;
    esac
    [ -n "$_rq" ] || continue
    case "$_rq" in
      PENDING) [ -n "$_F_PENDING" ] || return 1 ;;
      MISSING) [ -n "$_F_MISSING" ] || return 1 ;;
      EXITED)  [ -n "$_F_EXITED" ]  || return 1 ;;
      TOTAL)   [ -n "$_F_TOTAL" ]   || return 1 ;;
      *) return 1 # 调用方写错了必填键名：宁可整行不采信，不静默放行
    esac
  done
  return 0
}

# ---- 探测结果的唯一落盘处（评审 N-6：confirm-exited 与主循环共用同一口径）----
# 修订前两条路径各写一套"本轮判据可用吗、LAST_* 什么时候改"：
#   主循环把取值直接盖进 LAST_ROUND/LAST_MAX（字段缺失时盖成空串 → 摘要行塌成 `ROUND=/`，
#   评审 N-2 只在 confirm 路径堵了，主循环那一半还活着）；confirm 路径则是"取到才盖、
#   取不到留上一轮"，且失败时既不计数也不统一 REASON 用词。
# 现在两边都只经由这两个函数改状态：失败 → PROBE_FAILS+1、REASON=check_unavailable、
# 轮次比保持上一轮；成功 → 计数清零、只有拿到合法值才落盘。
# PROBE_FAILS 的读取处只有一个：_withhold 的那一行 WARN（评审 Minor-1）。修订前这里是"只写不读"：
# WARN 只报 DROPPED（拦下的行数），探测失败这件事在诊断行上连个数字都没有。现在 WARN 行同时报两个
# 由我们自己算出的数字：累计行数 DROPPED、本轮轮数 PROBE_FAILS。
# 终审 M③（把注释改成与代码同形）：WARN 那一行的"判据不可用 N 轮"**不是累计值**。UNTRUSTED_WARNED
# 是一次性闩锁，第一次 _withhold 就消费掉它，而那一次 PROBE_FAILS 恰好是 1（上一轮成功时被 _probe_ok
# 归零，本轮 _probe_failed 加一），失败行自己又绝不重复报——所以现场里这个数恒为 1。跨轮的失败次数
# 要给人看只有两条路：判据行的 REASON=check_unavailable 每轮都在，宿主侧按 §八 自己数连续 3 次。
# 计数**不**接进判据：§八 的"连续 <3 次可重启"仍是宿主/AI 侧的跨进程计数，waiter 不在此擅自
# 加闸改退码（0/4/5/6/7/8 的含义是契约），也不新增 REASON 词。
PROBE_FAILS=0
DROPPED=0
UNTRUSTED_WARNED=0
_probe_failed() { # 本轮判据/探针不可信：跑不出、形状不对、被换行或重复键加料
  PROBE_FAILS=$((PROBE_FAILS + 1))
  LAST_REASON="check_unavailable"
  _withhold
}
_probe_ok() { # <REASON(可空=不改)> <ROUND(可空=沿用上一轮)> <MAX(可空=沿用上一轮)>
  PROBE_FAILS=0
  [ -n "$1" ] && LAST_REASON="$1"
  [ -n "$2" ] && LAST_ROUND="$2"
  [ -n "$3" ] && LAST_MAX="$3"
  return 0
}
# 外部文本永远不会被原样写进 waiter 自己的 stdout/stderr（评审 N-8 的 c 条）。
# 拦下来的行数够一行 WARN 才报，且只报我们自己算出的数字；宿主 AI 读到的诊断行
# 因此不可能是对端伪装的"waiter 说话了"。
_withhold() {
  local extra=0
  if [ "$_J_LINES" -gt 1 ]; then extra=$((_J_LINES - 1)); fi
  DROPPED=$((DROPPED + extra + _J_OTHER))
  if [ "$DROPPED" -gt 0 ] && [ "$UNTRUSTED_WARNED" != "1" ]; then
    UNTRUSTED_WARNED="1"
    printf 'WARN=check_untrusted_output 已拦下 %s 行非判据输出、判据不可用 %s 轮（黑板原文不转给人，判据按不可信处理）\n' \
      "$DROPPED" "$PROBE_FAILS" >&2
  fi
}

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
    # 探针行同样只经 _judge（评审 N-6：与主循环同一套采信规则与落盘时机）。
    # 必填键是 MISSING EXITED TOTAL 三个（复审 R-1）：下面那处 `all_exited` 判定要吃 TOTAL/EXITED
    # 两个数字，键不齐的行不是"探针成功"，是探针没给出人数 —— 按不可信走 _probe_failed。
    if ! _judge "MISSING=" "MISSING EXITED TOTAL" "$(confirm_probe)"; then
      # 一行都没打出来，或打出来的不是可信 KEY=VALUE（node 被 OOM 杀掉 / 安装残缺 / exit≠0）：
      # 仍是有界的——本轮什么都不认定，跳到下面的 timeout 判定与切片睡，最多 --timeout 后出码 4。
      _probe_failed
    else
      if [ "$_F_MISSING" = "1" ]; then
        # 同一个码 5，两种现场：投影读不出（rebuild 救得回）vs 条目真被擦（永不重启）
        if [ "$_F_CORRUPT" = "1" ]; then
          finish 5 projection_corrupt "$LAST_ROUND" "$LAST_MAX"
        fi
        finish 5 missing "$LAST_ROUND" "$LAST_MAX"
      fi
      _probe_ok waiting_peers "$_F_ROUND" "$_F_MAX"
      # TOTAL=0 不算齐：一个参与方都没登记就放行 wipe，等于把"没人确认"当成"所有人都确认了"
      # （走到这里的行必然带齐 MISSING/EXITED/TOTAL 三个键且值都过了 _is_uint，
      #   所以这两个算术位置既拿不到空值也拿不到超长值，不会漏 `[: : integer expected` 裸报错）
      if [ "$_F_TOTAL" -ge 1 ] && [ "$_F_EXITED" = "$_F_TOTAL" ]; then
        finish 3 all_exited "$LAST_ROUND" "$LAST_MAX"
      fi
    fi
  else
    # 判据只吃 check 的 **stdout**（评审 N-8）：过去 2>&1 把 stderr 折进来再 grep，等于让
    # relay 的 WARN 行与"黑板文本里的换行造出来的第二条行"共用同一个输入面，
    # 而 `grep '^PENDING=' | tail -1` 挑的正是最后一条 —— 对端写一句话就能定制我们的退出码。
    # 现在 stderr 由 waiter 直接继承（诊断原文照给人，不经过我们的解析器），
    # stdout 单独交给 _judge：它要求"恰好一行、只有这一行"，键值再各过形状。
    if ! _judge "PENDING=" PENDING "$(bash "$RELAY" "$BLACKBOARD" "$TOKEN" "$PLATFORM" check)"; then
      _probe_failed # 判据跑不出来/形状不对/被加料：不动手、继续等到超时（超时是有界的）
    else
      _probe_ok "$_F_REASON" "$_F_ROUND" "$_F_MAX"
      case "$_F_REASON" in
        terminal) finish 3 terminal "$LAST_ROUND" "$LAST_MAX" ;;
        missing)
          # check 把"条目不存在"和"投影读不出/损坏"折成同一个 missing（读侧只降级不重建），
          # 码仍是 5（有界、绝不自动重启），REASON 必须分档：前者是被人擦了（永不重启），
          # 后者跑一次 rebuild 就能救回来（评审 Important-3）。
          # 分档不再去嗅 check 的 stderr 文本（那是外部文本，见上），改用 confirm 探针那一份
          # 只读投影的判定：CORRUPT=1 = relay.json 读不出/形状不对 → projection_corrupt；
          # MISSING=1 且没坏 = 条目真被擦；MISSING=0 = 条目在、是日志区没了 → 仍算 missing。
          # 这一处只吃 MISSING/CORRUPT 两个键、不参与上面那处 all_exited 的算术判定，
          # 所以必填键清单仍按 R-1 之前的口径只写 MISSING（收紧它会把可救的 corrupt 说成 missing）。
          if ! _judge "MISSING=" MISSING "$(confirm_probe)"; then
            finish 5 missing "$LAST_ROUND" "$LAST_MAX"
          fi
          if [ "$_F_MISSING" = "1" ] && [ "$_F_CORRUPT" = "1" ]; then
            finish 5 projection_corrupt "$LAST_ROUND" "$LAST_MAX"
          fi
          finish 5 missing "$LAST_ROUND" "$LAST_MAX" ;;
        new_msg)
          if [ "$_F_PENDING" = "1" ]; then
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
