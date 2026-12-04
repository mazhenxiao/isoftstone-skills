#!/usr/bin/env bash
# waiter.test.sh — Task 6：waiter.sh 的只读轮询与 §八 六档退出码契约
#                — 这是"约束 1 不能死循环 / 约束 2 无任务不留残留"的直接证据文件：
#                  码 5 必须**立刻**响应（不等一个 interval），pid 文件必须在任何出口都被清掉
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; . "$ROOT/test/helpers.sh"; setup_bb

# waiter 的 stdout/stderr 一律落在黑板**之外**：$BB 里只许有 relay 自己的东西，
# 否则 §十 的"零残留"断言会被 w.out 这类测试文件先踩掉。
# 清理只在 done_testing 前显式做一次，**不挂 trap EXIT**：bash 3.2 会把 EXIT trap 带进
# 异步命令的子 shell里再跑一遍（实测中途 WORK 目录被删，后面每个断言都拿到 rc=1）。
WORK="$(mktemp -d "${TMPDIR:-/tmp}/share-task-waiter.XXXXXX")" || { echo "FATAL: mktemp -d 失败" >&2; exit 1; }
WORK="$(cd "$WORK" && pwd)"

# 局部探针
_pid_file() { printf '%s\n' "$BB/relay/report/.waiter-$1.pid"; }
_alive() { kill -0 "$1" 2>/dev/null && echo alive || echo dead; }
# 有界等进程消失（最多 5s）：WAIT_GONE=no 表示"信号没让它停"，此时直接 SIGKILL，
# 绝不让 wait 一路等到自然超时——那是把"残留后台 job"读成慢绿（评审 Important-1 的坑）。
_wait_gone() {
  local i=0
  while [ "$(_alive "$1")" = "alive" ] && [ "$i" -lt 10 ]; do sleep 0.5; i=$((i + 1)); done
  if [ "$(_alive "$1")" = "alive" ]; then WAIT_GONE="no"; kill -9 "$1" 2>/dev/null
  else WAIT_GONE="yes"; fi
}
# 跑一次 waiter 并回报 (退出码, stdout 摘要行, 耗时秒)
_run_waiter() {
  local t0 t1
  t0="$(date +%s)"
  "$WAITER" "$BB" "$@" >"$WORK/w.out" 2>"$WORK/w.err"
  W_RC=$?
  W_OUT="$(cat "$WORK/w.out")"
  W_ERR="$(cat "$WORK/w.err")"
  t1="$(date +%s)"
  W_SEC=$((t1 - t0))
}
# 后台起一个 waiter（输出落在 $WORK/bg.out / $WORK/bg.err，pid 进 BG_PID）。
# 必须临时开 monitor mode：POSIX 规定"无 job control 时异步命令忽略 SIGINT/SIGQUIT"，
# bash 3.2 照做，于是 kill -INT 对普通后台子进程完全无感（实测只能等 SIGKILL 退 137），
# INT 出口就成了测不到的死代码。set -m 让子进程自成进程组并恢复默认信号处置。
_start_waiter() {
  set -m
  "$WAITER" "$BB" "$@" >"$WORK/bg.out" 2>"$WORK/bg.err" &
  BG_PID=$!
  set +m
}
_lines() { grep -c 'RELAY_EXIT' <"$1"; }

# ---- brief Step 1 原文（逐字采用，只把 $? 接进断言）----
setup_bb
relay claude join >/dev/null; relay oc join >/dev/null
"$WAITER" "$BB" report oc --interval 1 --timeout 2 >/dev/null 2>&1; assert_eq "无留言→码4超时" "$?" "4"
relay claude post "给 oc" >/dev/null
"$WAITER" "$BB" report oc --interval 1 --timeout 8 >/dev/null 2>&1; assert_eq "有留言→码1" "$?" "1"
relay oc post "做完了" --submit >/dev/null; relay claude approve >/dev/null
"$WAITER" "$BB" report oc --interval 1 --timeout 8 >/dev/null 2>&1; assert_eq "终态→码3" "$?" "3"
rm -rf "$BB/relay/report"
"$WAITER" "$BB" report oc --interval 1 --timeout 8 >/dev/null 2>&1; assert_eq "条目消失→码5" "$?" "5"

# ---- 退出摘要行（§二 实测结论：宿主通知只带退出码，靠这一行定位现场）----
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
_run_waiter report oc --interval 1 --timeout 2
assert_contains "超时摘要点名退出码" "$W_OUT" "RELAY_EXIT=4"
assert_contains "超时摘要点名 token" "$W_OUT" "TOKEN=report"
assert_contains "超时摘要点名 platform" "$W_OUT" "PLATFORM=oc"
assert_contains "超时摘要带 REASON" "$W_OUT" "REASON=no_new"
assert_contains "超时摘要带轮次比" "$W_OUT" "ROUND=0/12"
assert_eq "摘要只有一行" "$(_lines "$WORK/w.out")" "1"
assert_eq "waiter 一个字节都不写 stderr" "$(wc -c <"$WORK/w.err" | tr -d ' ')" "0"
relay claude post "给 oc" >/dev/null
_run_waiter report oc --interval 1 --timeout 8
assert_contains "码1 摘要带判据原文" "$W_OUT" "RELAY_EXIT=1 TOKEN=report PLATFORM=oc REASON=new_msg"
assert_contains "码1 摘要如实回显轮次" "$W_OUT" "ROUND=1/12"
assert_eq "命中即退（不等满超时）" "$([ "$W_SEC" -le 2 ] && echo yes || echo no)" "yes"
# ---- 码 5 必须立刻：擦黑板是最强急停，不能等到下一轮采样 ----
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay bob join >/dev/null
( sleep 2; rm -rf "$BB/relay/report" ) &
ERASER=$!
_run_waiter report oc --interval 5 --timeout 40
wait "$ERASER" 2>/dev/null
assert_eq "擦黑板后立刻码5（不等 interval）" "$W_RC" "5"
assert_eq "码5 响应快于一个采样周期" "$([ "$W_SEC" -le 3 ] && echo yes || echo no)" "yes"
assert_contains "码5 摘要说明条目消失" "$W_OUT" "RELAY_EXIT=5"
assert_contains "码5 摘要 REASON=missing" "$W_OUT" "REASON=missing"
# ---- 投影损坏 ≠ 条目被擦（评审 Important-3）：两者都是码 5（有界、绝不重启），但 REASON 必须分档。
#      check 在损坏时另往 stderr 打 WARN=projection_unreadable + "复原请跑 rebuild"，
#      混成 missing 会让 AI 以为"被人擦了"（该永不重启），而实际上 rebuild 就能救回来。
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
printf '{"relays": {"report": BROKEN\n' >"$BB/relay.json" # 日志区完好、投影是垃圾
_run_waiter report oc --interval 1 --timeout 8
assert_eq "投影损坏→仍是码5（有界不死循环）" "$W_RC" "5"
assert_contains "投影损坏的 REASON=projection_corrupt" "$W_OUT" "REASON=projection_corrupt"
assert_eq "损坏现场即刻返回（不等超时）" "$([ "$W_SEC" -le 3 ] && echo yes || echo no)" "yes"
assert_contains "check 的 rebuild 提示原样转给人" "$W_ERR" "projection_unreadable"
assert_no_file "码5(corrupt) 出口同样清 pid 文件" "$(_pid_file oc)"
# 真·条目被擦（投影读得出、只是没有本条目）→ 仍叫 missing，两种现场不得互冒充
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
printf '{"version":1,"relays":{}}\n' >"$BB/relay.json"
_run_waiter report oc --interval 1 --timeout 8
assert_eq "条目被擦→码5" "$W_RC" "5"
assert_contains "条目被擦的 REASON=missing" "$W_OUT" "REASON=missing"
assert_not_contains "条目被擦不得冒充 projection_corrupt" "$W_OUT" "projection_corrupt"
# --confirm-exited（owner 收尾）读的是同一份投影，同样要分档：否则收尾时误判"已被擦"
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude phase exited >/dev/null
relay oc phase exited >/dev/null
printf 'not json at all\n' >"$BB/relay.json"
_run_waiter report claude --interval 1 --timeout 8 --confirm-exited
assert_eq "confirm 模式投影损坏→码5" "$W_RC" "5"
assert_contains "confirm 模式也分档" "$W_OUT" "REASON=projection_corrupt"
# ---- 单实例（闸 6）与陈旧 pid 接管 ----
setup_bb; relay claude join --max-rounds 4 >/dev/null; relay oc join >/dev/null
printf '999999\n' > "$(_pid_file oc)" # 机器上不可能存在的 pid：陈旧，必须接管而不是拒起
_run_waiter report oc --interval 1 --timeout 2
assert_eq "陈旧 pid 被接管而不是拒起" "$W_RC" "4"
assert_no_file "waiter 退出即清掉 pid 文件" "$(_pid_file oc)"
_start_waiter report oc --interval 1 --timeout 60
FIRST=$BG_PID
sleep 2
assert_file "运行期 pid 文件确实落盘" "$(_pid_file oc)"
assert_eq "pid 文件写的就是运行中的进程号" "$(tr -d '[:space:]' <"$(_pid_file oc)")" "$FIRST"
_run_waiter report oc --interval 1 --timeout 5
assert_contains "双实例被拒→码6" "$W_RC" "6"
assert_contains "双实例摘要也带这一行" "$W_OUT" "RELAY_EXIT=6 TOKEN=report PLATFORM=oc"
assert_eq "第二个实例没删掉第一个的 pid 文件" "$(tr -d '[:space:]' <"$(_pid_file oc)")" "$FIRST"
assert_eq "被拒的第二个实例即刻返回（没并发跑）" "$([ "$W_SEC" -le 2 ] && echo yes || echo no)" "yes"
# ---- 闸 6 必须 fail-closed（评审 Important-4）：pid 文件在、但读不出主人时**不许**静默接管。
#      原实现唯一守卫是 `[ -n "$old" ]`：截成 0 字节 → old="" → 第二个 waiter 与活着的 A 并发跑完
#      并返回 4，而 A 早就放开了单实例锁 —— 约束 2 禁止的形状；Task 7 的 wipe 还靠这份文件杀进程。
#      用 claude 这一侧做现场：此刻 oc 上挂着上面那个 --timeout 60 的 FIRST，不能互相干扰。
_start_waiter report claude --interval 1 --timeout 20
LIVE=$BG_PID
sleep 2
: >"$(_pid_file claude)" # 截空：文件存在、内容读不出主人
_run_waiter report claude --interval 1 --timeout 5
assert_eq "pid 文件被截空→第二个 waiter 码6" "$W_RC" "6"
assert_eq "截空现场的 pid 文件没被覆写" "$(wc -c <"$(_pid_file claude)" | tr -d ' ')" "0"
assert_eq "码6 即刻返回（没并发跑满超时）" "$([ "$W_SEC" -le 2 ] && echo yes || echo no)" "yes"
assert_contains "码6 摘要 REASON=already_running" "$W_OUT" "REASON=already_running"
assert_eq "活着的第一个 waiter 不受影响" "$(_alive "$LIVE")" "alive"
kill "$LIVE" 2>/dev/null
wait "$LIVE" 2>/dev/null
# 内容是垃圾（不是 pid 号）→ 同样按"有人在跑"处理：判不出主人就不能赌它不在
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
printf 'waiter?\n' > "$(_pid_file oc)"
_run_waiter report oc --interval 1 --timeout 5
assert_eq "pid 文件是垃圾→码6（不接管）" "$W_RC" "6"
assert_contains "垃圾 pid 文件的摘要行" "$W_OUT" "RELAY_EXIT=6 TOKEN=report PLATFORM=oc"
assert_eq "垃圾文件保持原样" "$(cat "$(_pid_file oc)")" "waiter?"
assert_eq "垃圾文件现场即刻返回" "$([ "$W_SEC" -le 2 ] && echo yes || echo no)" "yes"
rm -f "$(_pid_file oc)" # 这份是人为造的，清掉再走下面的现场
# pid 文件在、但**读不出来**（权限位 000）：闸 6 同样按"有人在跑"处理，且 stderr 必须一个字节都不漏。
# 这是 Minor-4 唯一可确定性复现的现场：黑板被 wipe 后的 `[ -f ]` 竞争窗口测不到，而权限位读取失败
# 是稳定失败的 —— bash 的重定向按左到右生效，`tr … <"$PID_FILE" 2>/dev/null` 会让 shell 自己把
# "Permission denied" 打到父 stderr（实测），只有 2>/dev/null 排在 < 之前才盖得住。root 下权限位无效 → 跳过。
if [ "$(id -u)" != "0" ]; then
  setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
  printf '999999\n' > "$(_pid_file oc)"; chmod 000 "$(_pid_file oc)"
  _run_waiter report oc --interval 1 --timeout 5
  assert_eq "pid 文件不可读→码6（判不了主人就 fail-closed）" "$W_RC" "6"
  assert_contains "不可读现场的 REASON=already_running" "$W_OUT" "REASON=already_running"
  assert_eq "不可读现场的 stderr 是 0 字节（不漏裸重定向报错）" \
    "$(wc -c <"$WORK/w.err" | tr -d ' ')" "0"
  chmod 600 "$(_pid_file oc)"; rm -f "$(_pid_file oc)"
fi
# 接管的写路径形状：两条写都必须走 noclobber（裸 truncate 会让两个同时接管的 waiter 都"赢"）。
# 这个竞争窗口在 bash 里没有可靠的确定性现场，所以钉在"唯一写路径"这一结构不变量上。
assert_eq "pid 文件只有 noclobber 两处创建点" \
  "$(grep -c 'set -o noclobber' "$ROOT/scripts/waiter.sh")" "2"
assert_eq "两处创建点各配一条 printf，没有多余的裸覆写" \
  "$(grep -c 'printf .*"\$PID_FILE"' "$ROOT/scripts/waiter.sh")" "2"
# ---- SIGTERM：约束 2 的直接证据。信号必须让 waiter **立刻死透 + 退码 143 + 打了摘要 + 清掉 pid 文件**。
#      只断言"pid 文件没了"是不够的：降级成 release_pid 的 trap 会自己清文件、什么都不打、
#      然后一路跑到超时——残留后台 job 且早已放开单实例锁，正是被禁止的形状（评审 Important-1）。
t0="$(date +%s)"
kill -TERM "$FIRST" 2>/dev/null
_wait_gone "$FIRST"
KILL_SEC=$(( $(date +%s) - t0 ))
wait "$FIRST" 2>/dev/null; TERM_RC=$?
assert_eq "SIGTERM 后进程消失（不放任活到自然超时）" "$WAIT_GONE" "yes"
assert_eq "SIGTERM 响应在 5s 内" "$([ "$KILL_SEC" -le 5 ] && echo yes || echo no)" "yes"
assert_eq "SIGTERM 退出码是 143" "$TERM_RC" "143"
assert_contains "SIGTERM 也打退出摘要" "$(cat "$WORK/bg.out")" "RELAY_EXIT=143 TOKEN=report PLATFORM=oc REASON=killed"
assert_contains "killed 摘要如实带轮次（不是写死的 0/0）" "$(cat "$WORK/bg.out")" "ROUND=0/4"
assert_eq "SIGTERM 摘要只有一行" "$(_lines "$WORK/bg.out")" "1"
assert_no_file "SIGTERM 出口清掉 pid 文件" "$(_pid_file oc)"
assert_eq "SIGTERM 出口的 stderr 也不漏裸重定向报错" "$(wc -c <"$WORK/bg.err" | tr -d ' ')" "0"
# ---- SIGINT（Ctrl-C）走同一条出口：trap 只写 TERM 的话这一组立刻红 ----
_start_waiter report oc --interval 1 --timeout 60
FIRST=$BG_PID
sleep 2
kill -INT "$FIRST" 2>/dev/null
_wait_gone "$FIRST"
wait "$FIRST" 2>/dev/null; INT_RC=$?
assert_eq "SIGINT 退出码同样是 143" "$INT_RC" "143"
assert_contains "SIGINT 也打退出摘要" "$(cat "$WORK/bg.out")" "RELAY_EXIT=143 TOKEN=report PLATFORM=oc REASON=killed"
assert_no_file "SIGINT 出口清掉 pid 文件" "$(_pid_file oc)"
# ---- 宿主已退出 → 码 5（孤儿防线，约束 2）----
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
_run_waiter report oc --interval 1 --timeout 2 --parent-pid "$$"
assert_eq "宿主存活则正常跑到超时（不是码5）" "$W_RC" "4"
assert_contains "存活宿主的 REASON 不是 parent_gone" "$W_OUT" "REASON=no_new"
sleep 30 & DEAD=$!; kill "$DEAD"; wait "$DEAD" 2>/dev/null
_run_waiter report oc --interval 1 --timeout 30 --parent-pid "$DEAD"
assert_eq "宿主已死→立即码5" "$W_RC" "5"
assert_eq "宿主探活不等满超时" "$([ "$W_SEC" -le 2 ] && echo yes || echo no)" "yes"
# REASON 必须把"宿主自己死了"和"被人擦了黑板"分开：两者都是码 5，但排查动作完全不同
assert_contains "宿主已死的 REASON=parent_gone" "$W_OUT" "REASON=parent_gone"
assert_not_contains "宿主已死不得冒充 missing" "$W_OUT" "REASON=missing"
assert_no_file "码5 出口同样清 pid 文件" "$(_pid_file oc)"
# ---- 宿主在 waiter **跑的过程中**死掉：这才是 §九 孤儿防线的真实形状（起手式放行 → 0.5s 切片探针击杀）。
#      只测"起手式就发现死父"的话，循环里那两处 parent_gone 的 REASON 全没人管（变异可存活）。
sleep 30 & PARENT=$!
_start_waiter report oc --interval 1 --timeout 30 --parent-pid "$PARENT"
LIVE2=$BG_PID
sleep 2
assert_file "宿主活着时 waiter 正常在跑（pid 文件在）" "$(_pid_file oc)"
kill "$PARENT" 2>/dev/null
wait "$PARENT" 2>/dev/null
t0="$(date +%s)"
_wait_gone "$LIVE2"
wait "$LIVE2" 2>/dev/null
assert_eq "宿主中途死亡→waiter 自己消失" "$WAIT_GONE" "yes"
assert_eq "中途死亡不等满 timeout（3s 内）" \
  "$([ $(( $(date +%s) - t0 )) -le 3 ] && echo yes || echo no)" "yes"
assert_contains "中途死亡的 REASON=parent_gone（不是 missing）" \
  "$(cat "$WORK/bg.out")" "RELAY_EXIT=5 TOKEN=report PLATFORM=oc REASON=parent_gone"
assert_eq "中途死亡的摘要只有一行" "$(_lines "$WORK/bg.out")" "1"
assert_no_file "中途死亡出口同样清掉 pid 文件" "$(_pid_file oc)"
# 轮首探针与切片探针在同一个 tick 内竞争谁先命中，测试无法稳定指定；所以钉结构：
# 任何一处 parent_gone 探针都不许冒充 missing（改任意一处即红，加第三处探针也不会误红）。
assert_eq "没有 parent_gone 探针冒充 missing" \
  "$(grep -c 'if parent_gone; then finish 5 missing' "$ROOT/scripts/waiter.sh")" "0"
assert_eq "没有 entry_gone 探针冒充 parent_gone" \
  "$(grep -c 'if entry_gone; then finish 5 parent_gone' "$ROOT/scripts/waiter.sh")" "0"
# ---- --confirm-exited：owner 收尾判定（§十 自动擦除的前置）----
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
_run_waiter report claude --interval 1 --timeout 2 --confirm-exited
assert_eq "未齐人→码4" "$W_RC" "4"
assert_contains "未齐人 REASON=waiting_peers" "$W_OUT" "REASON=waiting_peers"
relay claude phase exited >/dev/null
relay oc phase exited >/dev/null
_run_waiter report claude --interval 1 --timeout 5 --confirm-exited
assert_eq "全员exited→码3" "$W_RC" "3"
assert_contains "全员 exited 的 REASON" "$W_OUT" "REASON=all_exited"
# 部分参与方已 exited、还有一方没退出时必须继续等（码 4），否则 wipe 会把活人的现场擦掉
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null; relay bob join >/dev/null
relay claude phase exited >/dev/null
relay oc phase exited >/dev/null
_run_waiter report claude --interval 1 --timeout 2 --confirm-exited
assert_eq "还有一方未退出→码4 不收尾" "$W_RC" "4"
# ---- 四个承重点（评审 Important-5：变异后原套件全绿）----
# (1) --timeout 默认 540：宿主对后台命令有 10 分钟强停线，waiter 必须自己先到点返回码 4，
#     否则"这一轮是谁结束的"无法区分、链条静默断裂。行为上测不了 540s，钉三处：文档、源码、上界。
_help="$(bash "$WAITER" -h 2>&1)"
assert_contains "-h 声明默认超时 540" "$_help" "默认 540"
_default_timeout="$(grep -E '^TIMEOUT=[0-9]+' "$ROOT/scripts/waiter.sh" | head -1 | cut -d= -f2)"
assert_eq "源码里的 timeout 默认值就是 540" "$_default_timeout" "540"
assert_eq "默认值必须留在宿主 600s 强停线之内" "$([ "$_default_timeout" -lt 600 ] && echo yes || echo no)" "yes"
# (2) 零参与方不算齐人：删掉 `-ge 1` 就是把"没人确认"当成"所有人都确认了"，wipe 会当场销毁活人现场
setup_bb
mkdir -p "$BB/relay/report/log"
printf '{"version":1,"relays":{"report":{"token":"report","status":"handoff","turn":"claude","round":0,"maxRounds":12,"participants":{}}}}\n' >"$BB/relay.json"
_run_waiter report claude --interval 1 --timeout 2 --confirm-exited
assert_eq "participants 为空→码4（不算齐人）" "$W_RC" "4"
assert_contains "participants 为空的 REASON=waiting_peers" "$W_OUT" "REASON=waiting_peers"
# (3) MAX_ROUNDS 透传：join --max-rounds 4 的条目，摘要必须回显 4 而不是写死 12
setup_bb; relay claude join --max-rounds 4 >/dev/null; relay oc join >/dev/null
_run_waiter report oc --interval 1 --timeout 2
assert_contains "超时摘要回显真实 maxRounds" "$W_OUT" "ROUND=0/4"
relay claude post "给 oc" >/dev/null
_run_waiter report oc --interval 1 --timeout 8
assert_contains "码1 摘要同样回显真实 maxRounds" "$W_OUT" "ROUND=1/4"
_run_waiter report claude --interval 1 --timeout 2 --confirm-exited
assert_contains "confirm 模式也回显真实 maxRounds" "$W_OUT" "ROUND=1/4"
# (4) 投影里没有 maxRounds 时，waiter 的兜底值必须等于 relay-core 的默认值（两处 12 会漂移）
setup_bb; relay claude join >/dev/null
_core_default="$(relay claude status | head -1 | sed -n 's|.*轮次 *\([0-9]*\) */ *\([0-9]*\).*|\2|p')"
assert_eq "能从 status 取到 core 的默认轮次上限" "$_core_default" "12"
printf '{"version":1,"relays":{"report":{"token":"report","status":"handoff","turn":"claude","round":3,"participants":{"claude":{"platform":"claude"},"oc":{"platform":"oc"}}}}}\n' >"$BB/relay.json"
_run_waiter report claude --interval 1 --timeout 2 --confirm-exited
assert_contains "缺 maxRounds 的兜底值 = relay-core 默认值" "$W_OUT" "ROUND=3/$_core_default"
# (5) 判据本身跑不出来（这里用空壳 node 造现场，等价于 node 被 OOM 杀掉/安装残缺）：
#     waiter 不许动手、不许崩、不许死等，且不能往 stderr 塞裸空行（Minor-4 的另一半）。
mkdir -p "$WORK/fakebin"
printf '#!/bin/sh\nexit 0\n' >"$WORK/fakebin/node"
chmod +x "$WORK/fakebin/node"
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
( PATH="$WORK/fakebin:$PATH"; export PATH
  "$WAITER" "$BB" report oc --interval 1 --timeout 2 >"$WORK/fn.out" 2>"$WORK/fn.err" )
FN_RC=$?
assert_eq "判据空输出→有界码4（不崩不死等）" "$FN_RC" "4"
assert_contains "判据空输出的 REASON=check_unavailable" "$(cat "$WORK/fn.out")" "REASON=check_unavailable"
assert_eq "判据空输出只打一行摘要" "$(grep -c 'RELAY_EXIT' <"$WORK/fn.out")" "1"
assert_eq "判据空输出不往 stderr 塞空行" "$(grep -c '^$' <"$WORK/fn.err")" "0"
assert_no_file "判据跑不出也不留 pid 文件" "$(_pid_file oc)"
# 终态条目 + 全员 exited：--confirm-exited 依旧按 exited 判（终态不再单独出码 3）
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "给 oc" >/dev/null
relay oc post "做完了" --submit >/dev/null
relay claude approve >/dev/null
relay claude phase exited >/dev/null
relay oc phase exited >/dev/null
_run_waiter report oc --interval 1 --timeout 5 --confirm-exited
assert_eq "终态且齐人→码3" "$W_RC" "3"
# ---- 参数错误一律码 2、不碰黑板，但**摘要行照样要打**（§八"退出前必须往 stdout 打一行"，
#      brief 的退出摘要不分码）。die2 曾是绕开 finish 的第二出口，实测所有码 2 路径
#      stdout 是 0 字节 → 人/AI 拿不到"是哪个 token 配错了"（评审规格 ❌ + Important-2）。
_run_raw() { # 完整透传参数（缺参 / 空黑板这类不走 _run_waiter 的现场）
  "$@" >"$WORK/r.out" 2>"$WORK/r.err"
  R_RC=$?
  R_OUT="$(cat "$WORK/r.out")"
  R_ERR="$(cat "$WORK/r.err")"
}
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
before="$(cat "$BB/relay.json")"
_run_waiter report oc --interval 0
assert_eq "interval=0 参数错→码2" "$W_RC" "2"
assert_contains "interval 错的摘要行" "$W_OUT" "RELAY_EXIT=2 TOKEN=report PLATFORM=oc REASON=bad_interval"
assert_contains "interval 错的人类说明仍在 stderr" "$W_ERR" "--interval"
assert_eq "interval 错的摘要只有一行" "$(_lines "$WORK/w.out")" "1"
_run_waiter report oc --timeout nope
assert_eq "timeout 非数字→码2" "$W_RC" "2"
assert_contains "timeout 错的摘要行" "$W_OUT" "REASON=bad_timeout"
_run_waiter report oc --interval
assert_eq "开关缺值→码2" "$W_RC" "2"
assert_contains "开关缺值的摘要行" "$W_OUT" "REASON=bad_interval"
_run_waiter report oc --bogus
assert_eq "未知开关→码2" "$W_RC" "2"
assert_contains "未知开关的摘要行" "$W_OUT" "RELAY_EXIT=2 TOKEN=report PLATFORM=oc REASON=unknown_arg"
_run_waiter report oc --interval 1 --timeout 2 --parent-pid x
assert_eq "parent-pid 非数字→码2" "$W_RC" "2"
assert_contains "parent-pid 错的摘要行" "$W_OUT" "REASON=bad_parent_pid"
_run_waiter "../evil" oc --interval 1 --timeout 2
assert_eq "token 含路径分隔符→码2" "$W_RC" "2"
assert_contains "非法 token 的摘要行也要能定位" "$W_OUT" "REASON=bad_name"
_run_raw "$WAITER" "$BB" report
assert_eq "位置参数不足→码2" "$R_RC" "2"
assert_contains "位置参数不足也打摘要" "$R_OUT" "RELAY_EXIT=2 TOKEN=report PLATFORM= REASON=missing_args"
assert_contains "位置参数不足仍给人用法提示" "$R_ERR" "用法"
_run_raw "$WAITER" "" report oc --interval 1 --timeout 2
assert_eq "黑板为空→码2" "$R_RC" "2"
assert_contains "黑板为空的摘要行" "$R_OUT" "RELAY_EXIT=2 TOKEN=report PLATFORM=oc REASON=empty_blackboard"
_run_raw "$WAITER" "$BB/nope" report oc --interval 1 --timeout 2
assert_eq "黑板目录不存在→码2" "$R_RC" "2"
assert_contains "黑板不存在的摘要行" "$R_OUT" "RELAY_EXIT=2 TOKEN=report PLATFORM=oc REASON=no_blackboard"
assert_eq "参数错误不改投影" "$(cat "$BB/relay.json")" "$before"
assert_no_file "参数错误不建 pid 文件" "$(_pid_file oc)"
# 码 2 的出口也不能"顺手"创建/删除黑板上的任何路径（trap 提前装好后的回归防线）
setup_bb
_run_waiter report oc --interval 0
assert_no_file "空黑板上的参数错不建 relay 目录" "$BB/relay"
assert_eq "参数错不在黑板上留任何文件" "$(ls -A "$BB" | wc -l | tr -d ' ')" "0"
"$WAITER" "$BB" report oc --interval 1 --timeout 2 >/dev/null 2>&1
assert_eq "条目不存在→码5（不是 2）" "$?" "5"
assert_no_file "条目不存在时不建 relay 目录" "$BB/relay"
rm -rf "$WORK" # 测试自己的输出目录，收尾删掉（不进黑板，也不留 TMPDIR 垃圾）
done_testing
