#!/usr/bin/env bash
# waiter.test.sh — Task 6：waiter.sh 的只读轮询与 §八 六档退出码契约
#                — 这是"约束 1 不能死循环 / 约束 2 无任务不留残留"的直接证据文件：
#                  码 5 必须**立刻**响应（不等一个 interval），pid 文件必须在任何出口都被清掉
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; . "$ROOT/test/helpers.sh"; setup_bb

# 局部探针
_pid_file() { printf '%s\n' "$BB/relay/report/.waiter-$1.pid"; }
_alive() { kill -0 "$1" 2>/dev/null && echo alive || echo dead; }
# 跑一次 waiter 并回报 (退出码, stdout 摘要行, 耗时秒)
_run_waiter() {
  local t0 t1
  t0="$(date +%s)"
  "$WAITER" "$BB" "$@" >"$BB/w.out" 2>"$BB/w.err"
  W_RC=$?
  W_OUT="$(cat "$BB/w.out")"
  W_ERR="$(cat "$BB/w.err")"
  t1="$(date +%s)"
  W_SEC=$((t1 - t0))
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
assert_eq "摘要只有一行" "$(printf '%s\n' "$W_OUT" | grep -c RELAY_EXIT)" "1"
assert_eq "waiter 一个字节都不写 stderr" "$(wc -c <"$BB/w.err" | tr -d ' ')" "0"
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
# ---- 单实例（闸 6）与陈旧 pid 接管 ----
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
printf '999999\n' > "$(_pid_file oc)" # 机器上不可能存在的 pid：陈旧，必须接管而不是拒起
_run_waiter report oc --interval 1 --timeout 2
assert_eq "陈旧 pid 被接管而不是拒起" "$W_RC" "4"
assert_no_file "waiter 退出即清掉 pid 文件" "$(_pid_file oc)"
"$WAITER" "$BB" report oc --interval 1 --timeout 30 >"$BB/first.out" 2>&1 &
FIRST=$!
sleep 2
assert_file "运行期 pid 文件确实落盘" "$(_pid_file oc)"
assert_eq "pid 文件写的就是运行中的进程号" "$(tr -d '[:space:]' <"$(_pid_file oc)")" "$FIRST"
_run_waiter report oc --interval 1 --timeout 5
assert_contains "双实例被拒→码6" "$W_RC" "6"
assert_contains "双实例摘要也带这一行" "$W_OUT" "RELAY_EXIT=6 TOKEN=report PLATFORM=oc"
assert_eq "第二个实例没删掉第一个的 pid 文件" "$(tr -d '[:space:]' <"$(_pid_file oc)")" "$FIRST"
kill "$FIRST" 2>/dev/null; wait "$FIRST" 2>/dev/null
sleep 1
assert_no_file "被 SIGTERM 的 waiter 也清掉了 pid 文件" "$(_pid_file oc)"
# ---- 宿主已退出 → 码 5（孤儿防线，约束 2）----
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
sleep 30 & DEAD=$!; kill "$DEAD"; wait "$DEAD" 2>/dev/null
_run_waiter report oc --interval 1 --timeout 30 --parent-pid "$DEAD"
assert_eq "宿主已死→立即码5" "$W_RC" "5"
assert_eq "宿主探活不等满超时" "$([ "$W_SEC" -le 2 ] && echo yes || echo no)" "yes"
assert_no_file "码5 出口同样清 pid 文件" "$(_pid_file oc)"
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
# 终态条目 + 全员 exited：--confirm-exited 依旧按 exited 判（终态不再单独出码 3）
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "给 oc" >/dev/null
relay oc post "做完了" --submit >/dev/null
relay claude approve >/dev/null
relay claude phase exited >/dev/null
relay oc phase exited >/dev/null
_run_waiter report oc --interval 1 --timeout 5 --confirm-exited
assert_eq "终态且齐人→码3" "$W_RC" "3"
# ---- 参数错误一律码 2，且不碰黑板 ----
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
before="$(cat "$BB/relay.json")"
"$WAITER" "$BB" report oc --interval 0 >/dev/null 2>&1; assert_eq "interval=0 参数错→码2" "$?" "2"
"$WAITER" "$BB" report oc --timeout nope >/dev/null 2>&1; assert_eq "timeout 非数字→码2" "$?" "2"
"$WAITER" "$BB" report oc --bogus >/dev/null 2>&1; assert_eq "未知开关→码2" "$?" "2"
"$WAITER" "$BB" report oc --interval 1 --timeout 2 --parent-pid "$$" >/dev/null 2>&1
assert_eq "宿主存活则正常跑到超时" "$?" "4"
assert_eq "参数错误不改投影" "$(cat "$BB/relay.json")" "$before"
assert_no_file "参数错误不建 pid 文件" "$(_pid_file oc)"
# 黑板 / 条目不存在
"$WAITER" "$BB/nope" report oc --interval 1 --timeout 2 >/dev/null 2>&1
assert_eq "黑板目录不存在→码2" "$?" "2"
setup_bb
"$WAITER" "$BB" report oc --interval 1 --timeout 2 >/dev/null 2>&1
assert_eq "条目不存在→码5（不是 2）" "$?" "5"
assert_no_file "条目不存在时不建 relay 目录" "$BB/relay"
done_testing
