#!/usr/bin/env bash
# waiter.test.sh — Task 6：waiter.sh 的只读轮询与 §八 六档退出码契约
#                — 这是"约束 1 不能死循环 / 约束 2 无任务不留残留"的直接证据文件：
#                  码 5 必须**立刻**响应（不等一个 interval），pid 文件必须在任何出口都被清掉
# 起法无关性（评审 N-1）：本文件在 `bash test/waiter.test.sh`、`nohup bash test/waiter.test.sh`、
#   `bash test/waiter.test.sh &` 三种起法下必须给出**同一个结论**。SIGINT 那一组天生做不到
#   （POSIX 把后台套件的 SIGINT 置为 ignore，且继承来的 ignore 撤不掉），所以它自带可投递性探针：
#   投不到就打 SKIP（既不算通过也不算失败）并退化成结构钉，绝不产生"没有变异却红"的假红。
#   探针本身每跑必 fork（评审 N-9）：SKIP_INT_PROBE=1 可跳过它，直接走 SKIP + 结构钉分支。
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
# 临时开 monitor mode：POSIX 规定"无 job control 时异步命令忽略 SIGINT/SIGQUIT"，bash 3.2/5.3 都照做，
# set -m 让子进程自成进程组并按默认处置起步 —— 但这**只在套件自己没继承到 ignore 时有效**：
# 套件被 `&` 后台起时，它自身的 SIGINT 已经是 ignore，子进程继承下来，`set -m`/`trap - INT` 都救不回来
# （评审 N-1）。于是下面的 _probe_int_deliverable 是这一组的准入闸门，没有它 = 三条环境假红。
_start_waiter() {
  set -m
  "$WAITER" "$BB" "$@" >"$WORK/bg.out" 2>"$WORK/bg.err" &
  BG_PID=$!
  set +m
}
_lines() { grep -c 'RELAY_EXIT' <"$1"; }
# SKIP 计数不进 PASS/FAIL：环境不具备能力 ≠ 被测代码错了，但也绝不能算通过（假绿更难发现）。
SKIP=0
_skip() {
  SKIP=$((SKIP + 1))
  printf '  SKIP %s\n' "$1"
}
# 自测"本环境能否给后台子进程投递 SIGINT"，置 INT_DELIVERABLE=yes|no。
# 探针与 _start_waiter 用**完全相同**的起法（同一个 bash、同一层 set -m、同样 kill -INT），
# 只是被测对象换成最小壳。两个细节都是实测出来的：
#   · `sleep 5` 必须放后台再 `wait`：bash 在前台子命令运行期间会**推迟**执行 trap，
#     写成 `trap …; sleep 5` 时收到 INT 也要等睡完才退，探针会把"能投递"误判成"投不进"。
#     （waiter 自己不受此影响：它的切片睡是 0.5s，最坏延后 0.5s，远在 5s 上界之内。）
#   · 收得到 → 0.3s 内就退；收不到（继承来的 ignore）→ 睡满，这里只等 1.5s 判负并 SIGKILL，
#     所以不可投递的环境也只多花 ~1.8s。
_probe_int_deliverable() {
  local p i=0 rc=0
  set -m
  bash -c 'trap "exit 143" INT; sleep 5 & wait; exit 0' >/dev/null 2>&1 &
  p=$!
  set +m
  sleep 0.3
  kill -INT "$p" 2>/dev/null
  while [ "$i" -lt 6 ]; do
    kill -0 "$p" 2>/dev/null || break
    sleep 0.25
    i=$((i + 1))
  done
  if kill -0 "$p" 2>/dev/null; then
    INT_DELIVERABLE="no"
    kill -9 "$p" 2>/dev/null
  else
    INT_DELIVERABLE="yes"
  fi
  wait "$p" 2>/dev/null || rc=$?
  # 按 trap 退是 143；若环境把 INT 当默认动作（终止）则是 130。137 = 被我们的 SIGKILL 收掉 = 没投递成功
  if [ "$INT_DELIVERABLE" = "yes" ] && [ "$rc" != "143" ] && [ "$rc" != "130" ]; then
    INT_DELIVERABLE="no"
  fi
}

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
# 但先问一句"这里到底投不投得进 SIGINT"（评审 N-1）：套件被 `bash test/waiter.test.sh &` 或
# `nohup … &` 起时（job control 关闭 + 异步），本进程的 SIGINT 已是继承来的 ignore，
# POSIX 与 bash 都不允许把它复位（`set -m`、`trap - INT` 均无效，实测：未变异代码 前台 124/0、后台 121/3）。
# `nohup bash test/waiter.test.sh`（不后台）与 agent 的 run_in_background 实测**仍能**投递（rc=143），
# 所以坏的不是"nohup"也不是"任何后台任务"，就是"字面 & 起法"这一类。三条行为断言在坏的环境里
# 会红成"trap 坏掉了"的形状，把后来的人骗去改本来正确的代码 —— 所以：
#   投得进 → 跑行为断言（真信号、真退出码、真清文件）
#   投不进 → 三条 SKIP + 两条结构钉（少装 INT 的写法当场红，且与起法无关）
# 探针每跑必 fork 一个 sleep 子进程并固定花掉 ~1.8s（评审 N-9）。默认仍然探针（不改既有行为）；
# 需要压时间或在已知不可投递的环境里跑批时，`SKIP_INT_PROBE=1` 直接走 SKIP + 结构钉分支。
if [ "${SKIP_INT_PROBE:-0}" = "1" ]; then
  INT_DELIVERABLE="no"
  INT_PROBE_NOTE="（SKIP_INT_PROBE=1 主动跳过探针）"
else
  INT_PROBE_NOTE=""
  _probe_int_deliverable
fi
if [ "$INT_DELIVERABLE" = "yes" ]; then
  _start_waiter report oc --interval 1 --timeout 60
  FIRST=$BG_PID
  sleep 2
  kill -INT "$FIRST" 2>/dev/null
  _wait_gone "$FIRST"
  wait "$FIRST" 2>/dev/null; INT_RC=$?
  assert_eq "SIGINT 退出码同样是 143" "$INT_RC" "143"
  assert_contains "SIGINT 也打退出摘要" "$(cat "$WORK/bg.out")" "RELAY_EXIT=143 TOKEN=report PLATFORM=oc REASON=killed"
  assert_no_file "SIGINT 出口清掉 pid 文件" "$(_pid_file oc)"
else
  _skip "SIGINT 退出码同样是 143（本环境给后台子进程投不进 SIGINT，非被测代码问题）$INT_PROBE_NOTE"
  _skip "SIGINT 也打退出摘要（同上）$INT_PROBE_NOTE"
  _skip "SIGINT 出口清掉 pid 文件（同上）$INT_PROBE_NOTE"
  # 退化钉子：只钉"INT 与 TERM 共用同一条 finish 143 出口"这一结构事实（改写法前先改这两条）
  assert_eq "INT/TERM 共用同一条 143 出口（结构钉，恰好一处）" \
    "$(grep -c "trap 'finish 143 killed" "$ROOT/scripts/waiter.sh")" "1"
  assert_contains "那条 trap 同时挂了 INT 和 TERM（结构钉）" \
    "$(grep -E "trap 'finish 143 killed" "$ROOT/scripts/waiter.sh")" "INT TERM"
fi
# ---- pid 文件的释放权（评审 N-3：变异 M_RELGUARD 曾在 121 条断言下存活）----
# release_pid 只在"文件里仍是我的 pid"时 unlink。丢掉这道守卫后，A 退出时会把 B 刚接管写下的锁
# 删掉 —— 闸 6 对 B 当场失效，同一平台可以并发起第二个 waiter（约束 2 禁止的形状）。
# "两个 waiter 真并发接管"构造不出确定性窗口，但"A 的锁已被换成别人，然后 A 退出"是可以确定性造的：
# 让 A 正常持锁 → 把文件内容改成一个不存在的号（等价于别的实例已接管）→ SIGTERM 杀 A → 锁必须原样留着。
# （不用 SIGINT：那会把这条新钉子重新绑到 N-1 的环境依赖上。）
_start_waiter report oc --interval 1 --timeout 60
KEEP=$BG_PID
sleep 1
printf '999999\n' >"$(_pid_file oc)" # 999999：本机不可能存在的进程号，代表"主人已换成别人"
kill -TERM "$KEEP" 2>/dev/null
_wait_gone "$KEEP"
wait "$KEEP" 2>/dev/null
assert_eq "退出时不删别人的 pid 文件（只认自己那份）" \
  "$(tr -d '[:space:]' 2>/dev/null <"$(_pid_file oc)")" "999999"
assert_contains "被换掉锁之后的退出仍是 143 出口" "$(cat "$WORK/bg.out")" "RELAY_EXIT=143"
rm -f "$(_pid_file oc)" # 这份 999999 是人为造的，清掉再走下面的现场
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
# (5b) 同一现场 + `--confirm-exited`（评审 N-2）：owner 收尾路径曾漏掉 (5) 那份"探针没输出"守卫，
#      实测三件事同时坏掉 —— 摘要塌成 `ROUND=/`（不是 §八 的 ROUND=<n>/<max>）、每个 interval 往
#      stderr 吐一条 `[: : integer expected` 裸 shell 报错、REASON 把"判据跑不出"说成"同伴还没退"
#      （普通路径同一现场给的是 check_unavailable）。五条断言逐个钉住，且仍然要求有界退出。
( PATH="$WORK/fakebin:$PATH"; export PATH
  "$WAITER" "$BB" report claude --interval 1 --timeout 2 --confirm-exited >"$WORK/fnc.out" 2>"$WORK/fnc.err" )
FNC_RC=$?
assert_eq "confirm 判据空输出→有界码4（不崩不死等）" "$FNC_RC" "4"
assert_contains "confirm 判据空输出的 REASON=check_unavailable" "$(cat "$WORK/fnc.out")" \
  "RELAY_EXIT=4 TOKEN=report PLATFORM=claude REASON=check_unavailable"
assert_contains "confirm 摘要仍是 ROUND=<n>/<max>（不是 ROUND=/）" "$(cat "$WORK/fnc.out")" "ROUND=0/12"
assert_eq "confirm 现场 stderr 是 0 字节（无 integer expected 裸报错）" \
  "$(wc -c <"$WORK/fnc.err" | tr -d ' ')" "0"
assert_eq "confirm 现场也只打一行摘要" "$(grep -c 'RELAY_EXIT' <"$WORK/fnc.out")" "1"
assert_no_file "confirm 判据跑不出也不留 pid 文件" "$(_pid_file claude)"
# ---- R-1（复审轮 3 的直接回归）：confirm 探针的**键集完整性**（缺 EXITED/TOTAL ≠ 探针成功）----
# 修订前 `_judge` 的第三个参数只支持"单个必填键"，confirm 侧传的是 MISSING 一个。于是
# "形状合法但键不齐"的探针行（node 被 OOM 杀掉一半 / 安装残缺 / 投影字段被改写）被记成**成功**，
# 两件事同时坏掉：
#   ① 空值一路进 all_exited 那处的 `[ "$_F_TOTAL" -ge 1 ]` 算术位 → 每个 interval 往 stderr 漏一条
#      `…/scripts/waiter.sh: line NNN: [: : integer expected` 裸 shell 报错（带绝对路径 + 行号，
#      绕过 _withhold，正是 N-5 口径要盖住的形状），复审 EXP6 实测每轮一条；
#   ② _probe_ok 把"这行什么都没认定"当成成功 → REASON=waiting_peers、ROUND=1/2、探测失败计数清零，
#      而同一现场的主循环路径给的是 check_unavailable（与 N-6"两条路径同一计数与落盘口径"相反），
#      反死循环要攒的计数永远攒不起来，人只看见"还在等对端"。
# 现在 confirm 探针要求 MISSING / EXITED / TOTAL 三个键都在且都过 _is_uint，缺任一个 → _probe_failed。
_r1_run() { # <fake node 要打的探针输出（可多行）>：跑一次 --confirm-exited，结果进 R1_*
  printf '%s\n' "$1" >"$WORK/fakebin/r1.payload"
  printf '#!/bin/sh\ncat "%s/fakebin/r1.payload"\n' "$WORK" >"$WORK/fakebin/node"
  chmod +x "$WORK/fakebin/node"
  ( PATH="$WORK/fakebin:$PATH"; export PATH
    "$WAITER" "$BB" report claude --interval 1 --timeout 2 --confirm-exited \
      >"$WORK/r1.out" 2>"$WORK/r1.err" )
  R1_RC=$?
}
_r1_nail() { # <用例名> <探针行>：键不齐或值不过 _is_uint 形状 → 记探针失败，且 stderr 干净
  setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
  _r1_run "$2"
  assert_eq "R-1 $1→有界码4（不崩不死等）" "$R1_RC" "4"
  assert_contains "R-1 $1 记探针失败 REASON=check_unavailable" "$(cat "$WORK/r1.out")" \
    "RELAY_EXIT=4 TOKEN=report PLATFORM=claude REASON=check_unavailable"
  assert_contains "R-1 $1 摘要仍是 ROUND=<n>/<max>（不是 ROUND=/）" "$(cat "$WORK/r1.out")" "ROUND=0/12"
  assert_eq "R-1 $1 也只打一行摘要" "$(grep -c 'RELAY_EXIT' <"$WORK/r1.out")" "1"
  assert_eq "R-1 $1 stderr 无 integer expected 裸报错" \
    "$(grep -c 'integer .*expected' <"$WORK/r1.err")" "0"
  assert_eq "R-1 $1 stderr 是 0 字节（裸报错没绕过 _withhold）" \
    "$(wc -c <"$WORK/r1.err" | tr -d ' ')" "0"
  assert_no_file "R-1 $1 出口同样清 pid 文件" "$(_pid_file claude)"
}
_r1_nail "缺 EXITED" "MISSING=0 TOTAL=2 ROUND=1 MAX_ROUNDS=2"
_r1_nail "缺 TOTAL" "MISSING=0 EXITED=2 ROUND=1 MAX_ROUNDS=2"
_r1_nail "缺 EXITED+TOTAL（复审 EXP6 原现场）" "MISSING=0 ROUND=1 MAX_ROUNDS=2"
_r1_nail "EXITED=abc 过不了 _is_uint" "MISSING=0 EXITED=abc TOTAL=2 ROUND=1 MAX_ROUNDS=2"
_r1_nail "EXITED=99999999999 过不了 _is_uint" "MISSING=0 EXITED=99999999999 TOTAL=2 ROUND=1 MAX_ROUNDS=2"
# 收紧闸口不能顺手把功能废掉：三键齐、值合法、全员退出的行必须照常出码 3（否则 wipe 永远等不齐人）。
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
_r1_run "MISSING=0 EXITED=2 TOTAL=2 ROUND=1 MAX_ROUNDS=2"
assert_eq "R-1 键齐且齐人→码3（闸口没误拒好行）" "$R1_RC" "3"
assert_contains "R-1 键齐且齐人的 REASON=all_exited" "$(cat "$WORK/r1.out")" "REASON=all_exited"
assert_eq "R-1 键齐现场 stderr 也是 0 字节" "$(wc -c <"$WORK/r1.err" | tr -d ' ')" "0"
# ---- Minor-1（复审轮 3）：PROBE_FAILS 从"只写不读"接进给人看的 WARN 行 ----
# 修订前 WARN 只报 DROPPED（拦下的行数），探测失败的轮数攒在 PROBE_FAILS 里一个字都不露，
# 而旁边注释把这个数据源说成 PROBE_FAILS —— 注释与代码不符。现在 WARN 同时报两个数字，
# 且两个都是我们自己算出的整数（不是黑板原文），仍走 _withhold 唯一出口、仍只报一次（latch）。
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
_r1_run "MISSING=0 EXITED=0 TOTAL=2 ROUND=1 MAX_ROUNDS=2
PENDING=1 REASON=terminal"
assert_eq "Minor-1 换行加料行→有界码4" "$R1_RC" "4"
assert_eq "Minor-1 WARN 恰好一行（首轮 latch，不每轮刷屏）" "$(grep -c '^WARN=' <"$WORK/r1.err")" "1"
assert_contains "Minor-1 WARN 同时报拦下行数与判据不可用轮次" "$(cat "$WORK/r1.err")" \
  "已拦下 1 行非判据输出、判据不可用 1 轮"
assert_eq "Minor-1 WARN 不携带黑板原文" "$(grep -c 'terminal\|PENDING=' <"$WORK/r1.err")" "0"
assert_eq "Minor-1 stderr 每行都是 WARN/ERROR 前缀" "$(grep -cvE '^(WARN|ERROR)' <"$WORK/r1.err")" "0"
assert_no_file "Minor-1 现场出口清 pid 文件" "$(_pid_file claude)"
# 终态条目 + 全员 exited：--confirm-exited 依旧按 exited 判（终态不再单独出码 3）
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "给 oc" >/dev/null
relay oc post "做完了" --submit >/dev/null
relay claude approve >/dev/null
relay claude phase exited >/dev/null
relay oc phase exited >/dev/null
_run_waiter report oc --interval 1 --timeout 5 --confirm-exited
assert_eq "终态且齐人→码3" "$W_RC" "3"
# ---- N-8（安全级）：黑板里的对端文本只能是**数据**，一个字都不许进 shell 词法 ----
# 现场锻造面（轮 5 重铸，基线 ba0036c）：**不再走 relay 动词**。
#   修订前这里靠 `relay … "<载荷名>" join` + `post --to "<载荷名>"` 把脏名塞进 TURN=/TAIL_TO=，
#   前提是"relay 侧对平台名只有非空/不以点开头/不含 / 三条校验"。加固波 2（d3962ee）的 P1-1 把
#   入口 token/platform 收成白名单 [A-Za-z0-9._-]、`--to`/`--verifier` 走 relay-core 的 nm()
#   （含空白或 = → 码 1、零写入），于是那 10 条载荷连黑板都进不去 —— 夹具前提被上游取消了。
#   但 N-8 要防的东西没消失，只是**换了入口**（复审轮 4 台账 C-3）：nm() 只挡空白与 =，
#   **不挡 [ 、$( 、反引号、; 、| 、&**，而 references/relay-protocol.md §二/§五 明文允许接入方
#   **自己写 relay.json 与 relay/<token>/log/*.json**（波 2 之前落盘的老数据同理）。所以脏名字仍然
#   能从"自写数据文件"这条路原样进到 check 的 TURN=/TAIL_TO=，waiter 每 --interval 秒吃一次这行文本。
#   → 现在直接按 relay-core 的真实痕格式（seq/at/actor/kind/to/round/from/to_status/text，9 位痕号）
#     手写两条流痕 + 把该 token 的 turn 设成载荷，不依赖任何写侧校验。
# 两档载荷（轮 5 重分档，总数只增不减：A 档 7 条 + B 档 5 条）：
#   A 档 = nm() 放行、但进词法/算术就出事（无空白、无 =）→ 只许当数据吃掉，REASON=not_my_turn；
#   B 档 = nm()/形状闸门该整行不采信（空白、换行伪造整行、重复键）→ REASON=check_unavailable。
#   终审 M⑧：A 档 tag 5（`a|touch${IFS}N8SENT_5`）的牙**不在**变异 M1b 上——`_judge` 先把 `|` 归一成
#     空格、无 `=` 的残片直接丢弃，M1b 摘掉它这条载荷照样绿；它真正钉住的是"前置上屏"那条逐字比对
#     （`|` 必须原样当 TURN 取值吃掉）与 REASON=not_my_turn，读的时候别把 M1b 当成它的覆盖面。
#   1) 哨兵一律写成 `touch${IFS}N8SENT_n` 这类**无空格**形式：带空格的 `$(touch N8SENT)` 会被 bash
#      词切成不完整替换、什么都不执行，那只会拿到假绿（本项目踩过两次）。哨兵落 ${WORK}，不进黑板；
#   2) B 档载荷前面垫 N8_PAD（48 字符）：伪造段因此落在 nm 那条 ERROR 引文 slice(0,40) 之外。
#      不垫的话，relay 自己的拒绝信息会把 `REASON=terminal`/`fake_peer` 这段黑板原文打进 waiter 继承的
#      stderr，与下面"载荷不回显到 stderr"那条既有钉子正面相撞（那是 relay 写侧的报错文案，不是 waiter
#      转述）；垫高后这条钉子测的仍是"waiter 不把伪造段端给人"，而泄漏窗口本身另由 §四 的引文形状钉住；
#   3) **反假绿前置**：每条钉子跑之前先证明载荷真的上了台面（A 档逐字比对 TURN=/TAIL_TO= 的取值，
#      B 档 grep 脏值确实在 relay.json 与流痕里、且 check 确实拒拼）。载荷没上去 → 当场红，
#      绝不允许静默退化成 no_new 而"通过"（本轮 10 条红就是这么来的）。
#      采信规则也一并钉住：check 的 stdout 必须**恰好一行**且以 PENDING= 开头，多出来的行既不是
#      判据也不许被原样转给人；同一个键出现两次 = 整行加料 = 整行不采信。
#   4) 摘要行必须是 §八 那一行本身：整行严格正则，顺手证明载荷没被回显进 stdout。
_N8D="$WORK/n8"; mkdir -p "$_N8D"
# 整行 = RELAY_EXIT=4 TOKEN=report PLATFORM=oc REASON=<判据词表> ROUND=<n>/<max>
_N8_RE='^RELAY_EXIT=4 TOKEN=report PLATFORM=oc REASON=(no_new|not_my_turn|check_unavailable) ROUND=[0-9]+/[0-9]+$'
N8_PAD='needlefree-padding-aaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
N8LF=$'\n'
_n8_setup() { # <写进 turn 与流痕 to 的值>：自写投影 + 流痕（不经 relay 写侧校验）
  setup_bb
  mkdir -p "$BB/relay/report/log"
  printf '{"version":1,"relays":{"report":{"token":"report","status":"handoff","turn":"%s","round":1,"maxRounds":12,"seq":2,"participants":{"oc":{"platform":"oc","joinedAt":"2026-01-01T00:00:00Z","lastSeenSeq":1},"zz":{"platform":"zz","joinedAt":"2026-01-01T00:00:00Z","lastSeenSeq":1}}}}}\n' "$1" >"$BB/relay.json"
  printf '{"seq":1,"at":"2026-01-01T00:00:00Z","actor":"oc","kind":"join","to":"","round":0,"from":"","to_status":"handoff","text":""}\n' >"$BB/relay/report/log/000000001.json"
  printf '{"seq":2,"at":"2026-01-01T00:00:00Z","actor":"zz","kind":"msg","to":"%s","round":1,"from":"handoff","to_status":"handoff","text":"relay body"}\n' "$1" >"$BB/relay/report/log/000000002.json"
}
# 自己跑一次 check 并切出 TURN=/TAIL_TO=/REASON=（只用带引号的参数切片，不借 sed/awk，避免夹具
# 自己先踩一遍词法）；结果置 _N8_COUT/_N8_CRC/_N8_LINES/_N8_TURN/_N8_TAILTO/_N8_REASON。
_n8_probe() {
  _N8_COUT="$(bash "$RELAY" "$BB" report oc check 2>/dev/null)"
  _N8_CRC=$?
  _N8_LINES=0; _N8_TURN=""; _N8_TAILTO=""; _N8_REASON=""
  local _s="$_N8_COUT" _head _t2 _tok
  while [ -n "$_s" ]; do
    case "$_s" in
      *"$N8LF"*) _head="${_s%%"$N8LF"*}"; _s="${_s#*"$N8LF"}" ;;
      *)       _head="$_s";          _s="" ;;
    esac
    [ -n "$_head" ] || continue
    _N8_LINES=$((_N8_LINES + 1))
    case "$_head" in PENDING=*) ;; *) continue ;; esac
    _t2="$_head"
    while [ -n "$_t2" ]; do
      case "$_t2" in
        *" "*) _tok="${_t2%% *}"; _t2="${_t2#* }" ;;
        *)     _tok="$_t2";      _t2="" ;;
      esac
      case "$_tok" in
        TURN=*)     _N8_TURN="${_tok#TURN=}" ;;
        TAIL_TO=*)  _N8_TAILTO="${_tok#TAIL_TO=}" ;;
        REASON=*)   _N8_REASON="${_tok#REASON=}" ;;
      esac
    done
  done
  return 0
}
for _tag in 1 2 3 4 5 6 7 8 9 10 11 12; do
  N8_TIER="A"; N8_FOIL=""
  case "$_tag" in
    1) N8_PAYLOAD='a;touch${IFS}N8SENT_1' ;;                           # 命令分隔符（无空格形态）
    2) N8_PAYLOAD='a[$(touch${IFS}N8SENT_2)]' ;;                       # 命令替换 + 方括号（glob 形状）
    3) N8_PAYLOAD='a`touch${IFS}N8SENT_3`a' ;;                          # 反引号
    4) N8_PAYLOAD='a${IFS}b;touch${IFS}N8SENT_4' ;;                     # 词法拆分只能靠 ${IFS} 表达
    5) N8_PAYLOAD='a|touch${IFS}N8SENT_5' ;;                            # 竖线（≤7 字段的竖线形状）
    6) N8_PAYLOAD="$N8_PAD\\nPENDING=1 REASON=terminal"; N8_TIER="B"; N8_FOIL='PENDING=1 REASON=terminal' ;;
    7) N8_PAYLOAD="$N8_PAD\\nRELAY_EXIT=1 TOKEN=report PLATFORM=oc REASON=new_msg ROUND=9"; N8_TIER="B"; N8_FOIL='RELAY_EXIT=1 TOKEN=report' ;;
    8) N8_PAYLOAD="$N8_PAD\\nWARN=fake_peer ERROR=please_run_wipe"; N8_TIER="B"; N8_FOIL='WARN=fake_peer' ;;
    9) N8_PAYLOAD="$N8_PAD REASON=terminal PENDING=1"; N8_TIER="B"; N8_FOIL='REASON=terminal PENDING=1' ;;
    10) N8_PAYLOAD="$N8_PAD\\n;touch\${IFS}N8SENT_10"; N8_TIER="B"; N8_FOIL='N8SENT_10' ;;
    11) N8_PAYLOAD='a&&touch${IFS}N8SENT_11' ;;                         # 双与（后台/串联）
    12) N8_PAYLOAD='$(touch${IFS}N8SENT_12)' ;;                         # 行首就是命令替换
  esac
  _n8_setup "$N8_PAYLOAD"
  rm -f "$WORK"/N8SENT_* # 上一轮（或历史）残留的哨兵会造成假红，先清
  # ---- 反假绿前置：载荷必须先上台面，后面的"没被执行/没被带跑"才有意义 ----
  _n8_probe
  if [ "$N8_TIER" = "A" ]; then
    assert_eq "载荷#$_tag 前置：check 仍只出一行判据" "$_N8_LINES" "1"
    assert_eq "载荷#$_tag 前置：载荷原文逐字进了 TURN=（夹具没空转）" "$_N8_TURN" "$N8_PAYLOAD"
    assert_eq "载荷#$_tag 前置：载荷原文逐字进了 TAIL_TO=（夹具没空转）" "$_N8_TAILTO" "$N8_PAYLOAD"
    assert_eq "载荷#$_tag 前置：判据本身仍是 not_my_turn（没被载荷改成词表外值）" "$_N8_REASON" "not_my_turn"
  else
    assert_eq "载荷#$_tag 前置：伪造段确实写进了投影 relay.json" \
      "$(grep -cF "$N8_FOIL" "$BB/relay.json")" "1"
    assert_eq "载荷#$_tag 前置：伪造段确实写进了流痕 000000002.json" \
      "$(grep -cF "$N8_FOIL" "$BB/relay/report/log/000000002.json")" "1"
    assert_eq "载荷#$_tag 前置：nm() 拒拼 → check 零判据行且码 1" "$_N8_LINES:$_N8_CRC" "0:1"
  fi
  ( cd "$WORK" && "$WAITER" "$BB" report oc --interval 1 --timeout 2 >"$_N8D/o" 2>"$_N8D/e" )
  N8_RC=$?
  assert_eq "载荷#$_tag 有界退出→码4（没被拽成 1/3，也没死循环）" "$N8_RC" "4"
  assert_eq "载荷#$_tag 摘要行仍是 §八 那一行（整行严格正则）" \
    "$(grep -E -c "$_N8_RE" <"$_N8D/o")" "1"
  assert_eq "载荷#$_tag 摘要恰好一行（没多出伪造的 RELAY_EXIT）" "$(_lines "$_N8D/o")" "1"
  assert_eq "载荷#$_tag 未被执行（$WORK 下零哨兵文件）" \
    "$(ls -A "$WORK" | grep -c '^N8SENT')" "0"
  assert_no_file "载荷#$_tag 哨兵文件 N8SENT_$_tag 不存在" "$WORK/N8SENT_$_tag"
  assert_eq "载荷#$_tag 不回显到 stderr（只许 WARN/ERROR 形状）" \
    "$(grep -c 'N8SENT\|fake_peer\|please_run_wipe\|RELAY_EXIT\|REASON=terminal' <"$_N8D/e")" "0"
  assert_eq "载荷#$_tag stderr 每行都是 WARN/ERROR 前缀" \
    "$(grep -cvE '^(WARN|ERROR)' <"$_N8D/e")" "0"
  assert_no_file "载荷#$_tag 出口同样清掉 pid 文件" "$(_pid_file oc)"
  case "$_tag" in
    6 | 7 | 8 | 9 | 10) # 换行/重复键 = 这行文本已经不能整体采信（多出来的行既不是判据也不该转给人）
      assert_contains "载荷#$_tag 伪造判据→REASON=check_unavailable" "$(cat "$_N8D/o")" \
        "REASON=check_unavailable" ;;
    *) # 形状合法的元字符只当数据吃掉，判据本身不许被带跑（TURN/TAIL_TO 不参与判定）
      assert_contains "载荷#$_tag 判据未被带跑（REASON=not_my_turn）" "$(cat "$_N8D/o")" \
        "REASON=not_my_turn" ;;
  esac
  # 加一条与"上屏"对称的反向钉子，且**不依赖**上面那份写死的 needle 清单：
  # 载荷里最该被伪造的那一段（A 档整串、B 档伪造段）在 waiter 自己的两条流上一个字都不许出现。
  # 之所以单独钉：B 档的伪造段被 N8_PAD 推到 relay 拒绝引文的 40 字符窗口之外，写死的 needle
  # 清单挡不住"整段复制"这种泄漏形状，这条能（relay 一旦改成不截断地引原文，这条当场红）。
  case "$N8_TIER" in
    A) N8_LEAK="$N8_PAYLOAD" ;;
    *) N8_LEAK="$N8_FOIL" ;;
  esac
  assert_eq "载荷#$_tag 外部原文不进 waiter 的 stdout/stderr（零命中）" \
    "$(cat "$_N8D/o" "$_N8D/e" | grep -cF "$N8_LEAK")" "0"
done
# ---- 留言正文里的同一批载荷：正文不进摘要行，判据必须照常命中码 1（防止"加固"把功能一起废掉）----
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "$(printf '给 oc;touch N8SENT_BODY `id` $(id) a b|c')" >/dev/null
( cd "$WORK" && "$WAITER" "$BB" report oc --interval 1 --timeout 5 >"$_N8D/bo" 2>"$_N8D/be" )
assert_eq "正文载荷不影响判据→码1" "$?" "1"
assert_contains "正文载荷的摘要行仍是判据原文" "$(cat "$_N8D/bo")" \
  "RELAY_EXIT=1 TOKEN=report PLATFORM=oc REASON=new_msg"
assert_eq "正文载荷未被执行（无 N8SENT_BODY）" "$([ -e "$WORK/N8SENT_BODY" ] && echo yes || echo no)" "no"
assert_eq "正文载荷不回显到 stderr" "$(wc -c <"$_N8D/be" | tr -d ' ')" "0"
# ---- 黑板上另一处外部输入：pid 文件内容（wipe/对端都能写这份文件）----
# 取值路径 _read_pid_file 只做"纯数字"校验，而 `[ -gt 0 ]` 用 intmax 解析：
# 20 位纯数字会先往 stderr 吐一条 shell 裸报错（与评审 N-5 同形状，只是数据源换成了黑板文件）。
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
printf '99999999999999999999\n' >"$(_pid_file oc)"
_run_waiter report oc --interval 1 --timeout 2
assert_eq "pid 文件是 20 位数字→仍码6（fail-closed）" "$W_RC" "6"
assert_eq "pid 文件超长数字不漏 shell 算术裸报错" "$W_ERR" ""
rm -f "$(_pid_file oc)"
# 结构钉（与起法、时序无关，改写法前先改这三条）：注入面的三种复活形状当场红。
# 只扫非注释行 —— 本文件的注释里会点名这些禁用写法（含 eval 字样），整文件 grep 会自我误伤。
assert_eq "waiter.sh 里不存在 eval" \
  "$(grep -v '^[[:space:]]*#' "$ROOT/scripts/waiter.sh" | grep -cE '(^|[;&|[:space:]])eval([[:space:]]|$)')" "0"
assert_eq "判据捕获不把 stderr 折进 stdout（2>&1 会把对端文本变成判据输入）" \
  "$(grep -v '^[[:space:]]*#' "$ROOT/scripts/waiter.sh" | grep -c 'check 2>&1')" "0"
assert_eq "外部行只能过 _judge 这一道闸口（_kv 那套外命令解析已下线）" \
  "$(grep -v '^[[:space:]]*#' "$ROOT/scripts/waiter.sh" | grep -c '_kv')" "0"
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
# ---- 超长数字（评审 N-5）：判定本来就是 fail-closed 的码 2，但纯数字串超过 intmax 时
#      `[ "$1" -gt 0 ]` 会先往 stderr 吐一条 shell 裸报错（3.2 写 "integer expression expected"、
#      5.3 写 "integer expected"，两种措辞都要盖住）。本轮刚把 stderr 收成"只许 ERROR/WARN"，
#      参数校验路径不能再漏回去。三个开关各钉一条（--parent-pid 曾另写一份校验，最容易漏）。
for _spec in "--interval bad_interval" "--timeout bad_timeout" "--parent-pid bad_parent_pid"; do
  set -- $_spec # bash 3.2 兼容：不用数组，位置参数即 (开关名, 期望 REASON)
  _run_waiter report oc "$1" 99999999999999999999
  assert_eq "超长数字 $1→码2" "$W_RC" "2"
  assert_contains "超长数字 $1 的摘要行" "$W_OUT" "REASON=$2"
  assert_eq "超长数字 $1 不漏 shell 算术报错" \
    "$(printf '%s\n' "$W_ERR" | grep -c 'integer .*expected')" "0"
done
# 长度上限只能挡住"解析不了"的数，不能顺手挡掉合法的大值：9 位数仍然是好参数，
# 而巨大的 interval 必须被 --timeout 封顶（这条同时是"切片睡里带超时判定"的防死循环钉）。
_run_waiter report oc --interval 999999999 --timeout 2
assert_eq "9 位 interval 不被误拒→跑到超时码4" "$W_RC" "4"
# 上界取 6s 而不是 3s：到点判定排在 check 之后，一次 node 调用（~0.5s）+ 0.5s 切片就会把
# 实测耗时抬到 timeout+1~2s（复审 §4 同一现场实测 `--interval 99999 --timeout 3` 用掉 4s）。
# 这条要钉的是"没有按 999999999 秒空转"，不是耗时精度，余量给足以免偶发机器负载变成假红。
assert_eq "巨大 interval 也被 timeout 封顶（不等满一轮）" \
  "$([ "$W_SEC" -le 6 ] && echo yes || echo no)" "yes"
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
# SKIP 不并进 PASS/FAIL，但必须显眼：只写"合计 124 通过 / 0 失败"会把"环境测不到"读成"全测到了"。
if [ "$SKIP" -gt 0 ]; then
  printf '跳过 %d 条：SIGINT 投不进后台子进程（套件被 & 方式起时按 POSIX 就是 ignore），或 SKIP_INT_PROBE=1 主动跳过，\n' "$SKIP"
  printf '        该组已退化为结构钉；用 `bash test/waiter.test.sh` 前台起可跑满。\n'
fi
done_testing
