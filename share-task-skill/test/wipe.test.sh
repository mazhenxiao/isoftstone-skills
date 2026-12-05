#!/usr/bin/env bash
# wipe.test.sh — Task 7：wipe 终态擦黑板 / tombstone 防复活 / rebuild 日志重放
#              — 约束 3（终态必擦黑板）与约束 2（无任务不留残留）的直接证据文件
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/test/helpers.sh"; setup_bb

# 读投影里某个点号路径的值（键不存在 → 空串）；表达式不走 eval，只支持 a.b.c
_get() {
  node -e '
    const fs = require("fs");
    let j = {};
    try { j = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); } catch (e) {}
    let v = j;
    const ks = process.argv[2].split(".");
    for (let i = 0; i < ks.length; i++) {
      if (v === null || typeof v !== "object") { v = undefined; break; }
      v = v[ks[i]];
    }
    process.stdout.write(v == null ? "" : (typeof v === "object" ? JSON.stringify(v) : String(v)));
  ' "$BB/relay.json" "$1"
}
# DELETED= 清单（WIPED 行的后半段）
_deleted() { printf '%s\n' "$1" | grep '^WIPED=' | head -1 | sed 's/.*DELETED=//'; }
_tomb_tokens() {
  node -e '
    const fs = require("fs");
    let j = {};
    try { j = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); } catch (e) {}
    process.stdout.write((j.tombstones || []).map(function (t) { return t.token }).join(","));
  ' "$BB/relay.json"
}
_relay_keys() { _get relays; }
_log_count() { ls "$BB/relay/report/log" 2>/dev/null | wc -l | tr -d ' '; }
# tombstone 的键集合（评审 T-3：丢掉 wipedAt 当时无人发现，因为 :69 那条断言查的是文件不是值）
_tomb_keys() {
  node -e '
    const fs = require("fs");
    let j = {};
    try { j = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); } catch (e) {}
    const t = (j.tombstones || [])[0] || {};
    process.stdout.write(Object.keys(t).sort().join(","));
  ' "$BB/relay.json"
}
# 流痕号集合（seq 不变量与"零新增流痕"两条判据共用）
_seqs() { ls "$BB/relay/report/log" 2>/dev/null | sed 's/^0*//; s/\.json$//' | tr '\n' ' '; }
# 日期形状判定（不钉死秒值，只钉"是不是一个时间戳"）
_is_date() { case "$1" in [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*) echo dated ;; *) echo "${1:-（空）}" ;; esac; }

# ---- 仅测试的交错注入点（评审 C-1 / 控制器裁定 2）----
# RELAY_TEST_PAUSE_BEFORE_WRITE=<哨兵> 让动词停在"投影已读完、尚未写回"处，并先落 <哨兵>.started。
# 生产路径永不设它，函数第一次 existsSync 就返回；这里用它把毫秒级竞态钉成 100% 可复现。
_hold() { # <哨兵> <token> <platform> <动词...> → 后台起一个停在写前的动词，pid 进 _HOLD_PID
  local _s="$1" _t="$2" _p="$3"
  shift 3
  RELAY_TEST_PAUSE_BEFORE_WRITE="$_s" bash "$RELAY" "$BB" "$_t" "$_p" "$@" >/dev/null 2>&1 &
  _HOLD_PID=$!
}
_ready() { # <哨兵> → 等注入点生效（最多 5s；等不到就返回 1，让上面的断言响而不是变成 race）
  local i=0
  while [ "$i" -lt 50 ]; do
    if [ -e "$1.started" ]; then return 0; fi
    sleep 0.1
    i=$((i + 1))
  done
  return 1
}
# 注入点是否生效，判成可断言的字面值（node 启动要时间，直接 [-e] 会测到"还没起来"而不是"没停住"）
_seamed() { if _ready "$1"; then echo yes; else echo no; fi; }
# waiter 的摘要行：TERM 的响应可能晚于"进程可被判死"的那一刻（bash 要等前台子命令返回），
# 所以有界轮询到它打印为止；一直不打印本身就是断言要抓的东西（killWaiter 空操作时它根本不会 143）。
_wk_line() {
  local i=0
  while [ "$i" -lt 50 ]; do
    if grep -q 'RELAY_EXIT=' "$1" 2>/dev/null; then break; fi
    sleep 0.1
    i=$((i + 1))
  done
  cat "$1" 2>/dev/null
}

# ---- waiter 身份桩（评审 I-1 / T-5）----
# kill 前的核对三要素：命令行里同时出现 waiter.sh、本黑板、本 token。桩脚本必须照这三样摆，
# 否则测的是"没匹配上"而不是"匹配上之后杀不杀"。死亡用标记文件判定：SIGTERM 后子进程是僵尸，
# `kill -0` 对僵尸仍然成功，用它判"已杀"会假绿。
# 每个桩放在自己的目录里（脚本名恒为 waiter.sh）：共用一份 $BB/waiter.sh 会在启动后被下一次
# 调用覆写，bash 惰性读文件会跑飞。
_stub_waiter() { # <token> <platform> <死亡标记文件> <桩目录后缀> → stdout 进程号
  mkdir -p "$BB/stub-$4"
  printf '#!/usr/bin/env bash\ntrap "touch %s; exit 143" TERM INT\nwhile :; do sleep 0.2; done\n' "$3" \
    > "$BB/stub-$4/waiter.sh"
  chmod +x "$BB/stub-$4/waiter.sh"
  bash "$BB/stub-$4/waiter.sh" "$BB" "$1" "$2" >/dev/null 2>&1 &
  printf '%s' "$!"
}

# ============================================================================
# brief Step 1 原文（逐字采用，只把输出接进断言）
# ============================================================================
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
assert_contains "非终态拒绝擦" "$(relay claude wipe)" "ERR=not_terminal"
assert_file "relay 区仍在" "$BB/relay/report/log/000000001.json"
relay claude post "x" >/dev/null; relay oc post "y" --submit >/dev/null; relay claude approve >/dev/null
out="$(relay claude wipe)"; assert_contains "wipe 成功" "$out" "WIPED=report"
assert_no_file "整目录连带 pid/lock 消失" "$BB/relay/report"
assert_file "tombstone 留存" "$BB/relay.json"
assert_contains "迟到 join 被拦" "$(relay oc join)" "ERR=resurrect_denied"
setup_bb; relay claude join >/dev/null
relay claude stop "卡住" >/dev/null
assert_contains "blocked 需二次确认" "$(relay claude wipe)" "ERR=confirm_required"
assert_contains "带 force 可擦" "$(relay claude wipe --force)" "WIPED=report"
setup_bb; relay claude join >/dev/null; printf '{"version":1,"relays":{}}\n' > "$BB/relay.json"
assert_contains "重放复原投影" "$(relay claude rebuild)" "PARTICIPANTS=1"

# ---- approved 正常出口：删了什么、没删什么，一次钉死 ----
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "x" >/dev/null; relay oc post "y" --submit >/dev/null; relay claude approve >/dev/null
printf '%s\n' '{}' > "$BB/index.json"; mkdir -p "$BB/topics"; : > "$BB/topics/report.claude"
out="$(relay claude wipe)"
assert_contains "清单点名 relay 目录" "$(_deleted "$out")" "relay/report"
assert_contains "清单点名投影条目" "$(_deleted "$out")" "relay.json#relays.report"
assert_file "wipe 不碰 index.json" "$BB/index.json"
assert_file "wipe 不碰 topics 队列" "$BB/topics/report.claude"
assert_contains "relay.json 留在原位（删了 tombstone 就没了）" "$(cat "$BB/relay.json")" "tombstones"
assert_eq "条目已从投影摘掉" "$(_relay_keys)" "{}"
# tombstone 内容：§十 要它拦住迟到 join，也供人事后追查
assert_eq "tombstone 记 token" "$(_tomb_tokens)" "report"
assert_eq "finalStatus=approved" "$(_get tombstones.0.finalStatus)" "approved"
assert_eq "wipedBy 是动手那方" "$(_get tombstones.0.wipedBy)" "claude"
assert_eq "rounds 记的是实际交柄数" "$(_get tombstones.0.rounds)" "2"
assert_eq "tombstone 恒 5 键（T-3：原断言查的是文件不是值，丢 wipedAt 也能过）" "$(_tomb_keys)" \
  "finalStatus,rounds,token,wipedAt,wipedBy"
assert_eq "wipedAt 是个时间戳" "$(_is_date "$(_get tombstones.0.wipedAt)")" "dated"
assert_contains "同 token 再 join 仍被拦（已擦的活不能悄悄复活）" "$(relay claude join)" "ERR=resurrect_denied"
assert_eq "被拦的 join 没把条目建回来" "$(_relay_keys)" "{}"
assert_no_file "被拦的 join 不建 relay 目录" "$BB/relay/report"
# 二次 wipe 与别的 token
assert_contains "二次 wipe 报 no_entry" "$(relay claude wipe)" "ERR=no_entry"
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
bash "$RELAY" "$BB" other bob join >/dev/null
relay claude post "x" >/dev/null; relay oc post "y" --submit >/dev/null; relay claude approve >/dev/null
relay claude wipe >/dev/null
assert_file "另一个 token 的日志区完好" "$BB/relay/other/log/000000001.json"
assert_eq "另一个 token 的条目完好（前缀不算命中）" "$(_get relays.other.status)" "running"
assert_eq "被擦的 token 确实摘掉了" "$(_get relays.report)" ""
assert_file "relay/ 因还有别人而留下" "$BB/relay"
# 空 relay 区不留残渣（约束 2）
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "x" >/dev/null; relay oc post "y" --submit >/dev/null; relay claude approve >/dev/null
relay claude wipe >/dev/null
assert_no_file "relay/{token} 消失" "$BB/relay/report"
assert_no_file "relay/ 空了就一并消失" "$BB/relay"
assert_eq "黑板根只剩 relay.json" "$(ls "$BB" | tr '\n' ' ')" "relay.json "

# ---- blocked 出口：不自动擦，且必须把现场摊给人看 ----
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "开工" >/dev/null
relay oc post "做完了" --submit >/dev/null
relay claude reject "接口缺分页参数" >/dev/null
relay claude stop "对端没响应" >/dev/null
out="$(relay claude wipe)"
assert_contains "blocked 拒绝无 force 的擦除" "$out" "ERR=confirm_required"
assert_contains "确认行带轮次" "$out" "ROUNDS=2"
assert_contains "确认行带状态" "$out" "STATUS=blocked"
assert_contains "确认行带最后一条流痕正文" "$out" "对端没响应"
assert_file "被拒后条目仍在（现场没被销毁）" "$BB/relay/report/log/000000006.json"
assert_eq "confirm_required 一条痕都没删" "$(_log_count)" "6"
assert_eq "confirm_required 不改 status" "$(_get relays.report.status)" "blocked"
assert_contains "显式 --force 才真擦" "$(relay claude wipe --force)" "WIPED=report"
assert_eq "blocked 的 tombstone 记 finalStatus" "$(_get tombstones.0.finalStatus)" "blocked"
# --force 不得越过终态守卫（否则"误擦进行中的任务"又回来了）
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
assert_contains "--force 也擦不掉非终态条目" "$(relay claude wipe --force)" "ERR=not_terminal"
assert_file "--force 被拒后日志仍在" "$BB/relay/report/log/000000002.json"
# 身份闸门（评审 I-6）：擦黑板是破坏性动作，陌生平台不能抹掉别人的接力现场。
# 有资格的是 owner / verifier / 已登记的参与方；--force 只是"blocked 也要擦"，不是身份通行证。
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "x" >/dev/null; relay oc post "y" --submit >/dev/null; relay claude approve >/dev/null
seqs_before="$(_seqs)"; proj_before="$(cat "$BB/relay.json")"
assert_contains "没 join 过的平台不能擦（评审 I-6）" "$(relay bob wipe)" "ERR=no_such_participant:bob"
assert_contains "陌生平台带 --force 也擦不掉" "$(relay bob wipe --force)" "ERR=no_such_participant:bob"
assert_eq "陌生 wipe 一条痕都没删" "$(_seqs)" "$seqs_before"
assert_eq "陌生 wipe 投影一个字节没动" "$(cat "$BB/relay.json")" "$proj_before"
assert_contains "被拒时点名该由谁动手" "$(relay bob wipe 2>&1)" "owner=claude"
assert_contains "参与方（非 owner）可以擦" "$(relay oc wipe)" "WIPED=report"
assert_eq "wipedBy 如实记 oc" "$(_get tombstones.0.wipedBy)" "oc"
# 参与表被手工损坏时，owner / verifier 的资格不能一起丢（约束 3 优先于身份细节）
setup_bb; printf '{"version":1,"relays":{"report":{"status":"approved","owner":"claude","verifier":"oc","round":1,"participants":{}}},"tombstones":[]}\n' > "$BB/relay.json"
assert_contains "participants 空表时 verifier 仍能擦" "$(relay oc wipe)" "WIPED=report"

# ---- 擦掉在跑的 waiter：约束 2 的核心证据，走 pid 文件而不是投影字段 ----
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "给 oc" >/dev/null
relay oc ack >/dev/null # 不先把水位追平，waiter 第一轮就命中判据退码 1 自走，轮不到 wipe 来杀
# --interval 30 是有意的：首轮判据立刻跑完（no_new），之后 30s 不再看黑板，
# 于是"条目进终态 → waiter 自己按码 3 退出"这条路被关掉，"dead/killed" 只可能是 wipe 杀的。
"$WAITER" "$BB" report oc --interval 30 --timeout 90 >"$BB/wk.out" 2>&1 &
W1=$!
sleep 2
assert_file "waiter 落了 pid 文件" "$BB/relay/report/.waiter-oc.pid"
assert_eq "pid 文件写的就是运行中的进程号" "$(tr -d '[:space:]' <"$BB/relay/report/.waiter-oc.pid")" "$W1"
assert_eq "wipe 之前 waiter 活着" "$(kill -0 "$W1" 2>/dev/null && echo alive || echo dead)" "alive"
relay oc post "做完了" --submit >/dev/null
relay claude approve >/dev/null
relay claude wipe >/dev/null
# 摘要行必须说"我是被终止的"，不能说"条目消失了我自己退的"：
# killWaiter 整段拿掉时 waiter 会靠 entry_gone 出码 5，只查 kill -0 的断言照样绿（评审 T 段 :132/:134）
wk_line="$(_wk_line "$BB/wk.out")"
assert_contains "waiter 自报被终止（143 而不是自发 5）" "$wk_line" "REASON=killed"
assert_eq "终止码是 143（SIGTERM，不是自发退出）" "$(printf '%s\n' "$wk_line" | grep -o '^RELAY_EXIT=143 ' | tr -d ' ')" "RELAY_EXIT=143"
assert_not_contains "waiter 不是自己按「条目消失」退的" "$wk_line" "RELAY_EXIT=5"
assert_eq "wipe 按 pid 文件杀掉了在跑的 waiter" "$(kill -0 "$W1" 2>/dev/null && echo alive || echo dead)" "dead"
kill "$W1" 2>/dev/null; wait "$W1" 2>/dev/null

# ---- T-5（评审）：wipe 必须扫全部 .waiter-*.pid，而不是只扫调用方那一个 ----
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
WA="$(_stub_waiter report claude "$BB/died-claude" a)"
WO="$(_stub_waiter report oc "$BB/died-oc" b)"
mkdir -p "$BB/relay/report"
printf '%s\n' "$WA" > "$BB/relay/report/.waiter-claude.pid"
printf '%s\n' "$WO" > "$BB/relay/report/.waiter-oc.pid"
relay claude post "x" >/dev/null; relay oc post "y" --submit >/dev/null; relay claude approve >/dev/null
relay claude wipe >/dev/null
sleep 1
assert_file "调用方自己的 waiter 被杀" "$BB/died-claude"
assert_file "另一平台的 waiter 也被杀（只扫一个平台会漏掉它）" "$BB/died-oc"
kill "$WA" "$WO" 2>/dev/null; wait "$WA" 2>/dev/null; wait "$WO" 2>/dev/null

# ---- I-1（评审）：只"长得像"waiter 的进程一律不许杀 ----
# 评审员的现场：把 T1 的 pid 文件指向 T2 的**活** waiter → wipe 无关 token T1 时把 T2 杀了。
# 光匹配 /waiter.sh/ 还会杀掉 `vim scripts/waiter.sh`、`tail -f …/waiter.sh` 这类无辜进程。
# pid 文件的唯一写者是 waiter 本人，所以命令行必须同时含 waiter.sh、本黑板、本 token 三要素。
OTHER_BB="$(mktemp -d "${TMPDIR:-/tmp}/share-task-other.XXXXXX")"
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
printf '#!/usr/bin/env bash\ntrap "touch %s; exit 143" TERM INT\nwhile :; do sleep 0.2; done\n' "$OTHER_BB/died" > "$OTHER_BB/waiter.sh"
chmod +x "$OTHER_BB/waiter.sh"
_setup_pid() { mkdir -p "$BB/relay/report"; printf '%s\n' "$2" > "$BB/relay/report/.waiter-$1.pid"; }
# (1) 同黑板、别的 token 的真 waiter：token 不匹配
FT1="$(_stub_waiter other-token oc "$BB/died-other-token" c)"
_setup_pid oc "$FT1"
# (2) 同 token、别的黑板：blackboard 不匹配
FT2="$(bash "$OTHER_BB/waiter.sh" "$OTHER_BB" report oc >/dev/null 2>&1 & printf '%s' "$!")"
_setup_pid claude "$FT2"
# (3) 只是命令行里出现了 waiter.sh 这个路径（`vim scripts/waiter.sh`、`tail -f …/waiter.sh` 同型）：
#     脚本名对得上，黑板与 token 两个要素都对不上
FT3_MARK="$BB/died-editor"
bash -c "trap 'touch $FT3_MARK; exit 143' TERM INT; while :; do sleep 0.2; done" \
  "$ROOT/scripts/waiter.sh" >/dev/null 2>&1 &
FT3=$!
_setup_pid qoder "$FT3"
relay claude post "x" >/dev/null; relay oc post "y" --submit >/dev/null; relay claude approve >/dev/null
out="$(relay claude wipe 2>&1)"
sleep 1
assert_eq "别的 token 的活 waiter 没被杀（token 要素不匹配）" "$(kill -0 "$FT1" 2>/dev/null && echo alive || echo dead)" "alive"
assert_eq "别的黑板的同名 waiter 没被杀（黑板要素不匹配）" "$(kill -0 "$FT2" 2>/dev/null && echo alive || echo dead)" "alive"
assert_eq "只是路径里带 waiter.sh 的进程没被杀" "$(kill -0 "$FT3" 2>/dev/null && echo alive || echo dead)" "alive"
assert_no_file "陌生 pid 一律不碰（没发过 SIGTERM）" "$BB/died-other-token"
assert_no_file "别的黑板的 waiter 也没被通知退出" "$OTHER_BB/died"
assert_no_file "查看 waiter.sh 的进程也没被通知退出" "$FT3_MARK"
assert_contains "三处误杀都要吵出来" "$(printf '%s\n' "$out" | grep -c 'WARN=skip_kill')" "3"
kill "$FT1" "$FT2" "$FT3" 2>/dev/null
wait "$FT1" 2>/dev/null; wait "$FT2" 2>/dev/null; wait "$FT3" 2>/dev/null
rm -rf "$OTHER_BB"
# pid 被回收给无关进程时不得误杀（kill 前校验命令行）
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
sleep 30 & FOREIGN=$!
mkdir -p "$BB/relay/report"
printf '%s\n' "$FOREIGN" > "$BB/relay/report/.waiter-oc.pid"
relay claude post "x" >/dev/null; relay oc post "y" --submit >/dev/null; relay claude approve >/dev/null
out="$(relay claude wipe 2>&1)" # skip_kill 走 stderr（WARN 一律 stderr，与 stop 同口径）
assert_eq "无关进程没被误杀" "$(kill -0 "$FOREIGN" 2>/dev/null && echo alive || echo dead)" "alive"
assert_contains "跳过误杀要吵出来" "$out" "WARN=skip_kill"
kill "$FOREIGN" 2>/dev/null; wait "$FOREIGN" 2>/dev/null

# ---- rebuild：日志是唯一真相，投影可以从零复原 ----
# 现场：1 join claude(owner/verifier) 2 join oc 3 msg 4 msg+submit 5 reject → maxSeq=5，
# round 只在两条 msg 上交柄计 2，reject 不涨（§十一），turn 被 reject 挪回 oc
setup_bb; relay claude join --verifier claude --max-rounds 5 >/dev/null; relay oc join >/dev/null
relay claude post "x" >/dev/null
relay oc post "y" --submit >/dev/null
relay claude reject "不对" >/dev/null
printf '{"version":1,"relays":{}}\n' > "$BB/relay.json"
out="$(relay oc rebuild)"
assert_contains "rebuild 回报复原到的痕号" "$out" "REBUILT=5"
assert_contains "rebuild 回报参与方数" "$out" "PARTICIPANTS=2"
assert_eq "复原 turn" "$(_get relays.report.turn)" "oc"
assert_eq "复原 round（只有交柄 msg 计轮）" "$(_get relays.report.round)" "2"
assert_eq "复原 status" "$(_get relays.report.status)" "handoff"
assert_eq "复原 verifier" "$(_get relays.report.verifier)" "claude"
assert_eq "复原 maxRounds" "$(_get relays.report.maxRounds)" "5"
assert_eq "复原 owner" "$(_get relays.report.owner)" "claude"
assert_eq "复原参与方数（键数）" "$(_get 'relays.report.participants.claude.role')" "owner"
assert_eq "后入者是 peer" "$(_get 'relays.report.participants.oc.role')" "peer"
# 水位靠各自的动作复原：claude 写过 #3/#5，oc 写过 #4（join 时各自读到当条）
assert_eq "claude 水位复原到它该在的位置" "$(_get relays.report.participants.claude.lastSeenSeq)" "5"
assert_eq "oc 水位复原到它该在的位置" "$(_get relays.report.participants.oc.lastSeenSeq)" "4"
assert_contains "rebuild 后接力继续" "$(relay oc post "改好了" --submit)" "POSTED=6"
assert_contains "rebuild 后 check 仍可用" "$(relay claude check)" "PENDING=1"
# rebuild 幂等：跑两次结果一样，且第二次不多写痕
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "x" >/dev/null
printf '{"version":1,"relays":{}}\n' > "$BB/relay.json"
r1="$(relay claude rebuild)"; n1="$(_log_count)"; p1="$(cat "$BB/relay.json")"
r2="$(relay claude rebuild)"
assert_eq "rebuild 两次输出一致" "$r2" "$r1"
assert_eq "rebuild 两次投影一致" "$(cat "$BB/relay.json")" "$p1"
assert_eq "rebuild 不写流痕" "$(_log_count)" "$n1"
# 无日志 / 无条目：一律拒绝且零写入
setup_bb; printf '{"version":1,"relays":{}}\n' > "$BB/relay.json"
out="$(relay claude rebuild 2>&1)"; rc=$?
assert_contains "没有日志区时 rebuild 报 no_log" "$out" "ERR=no_log"
assert_eq "rebuild 无日志退出码 1" "$rc" "1"
assert_eq "rebuild 无日志零写入" "$(cat "$BB/relay.json")" '{"version":1,"relays":{}}'
assert_contains "wipe 无条目报 no_entry" "$(bash "$RELAY" "$BB" nosuch claude wipe)" "ERR=no_entry"

# ---- 崩溃复原：条目已摘、日志区还在（wipe 在 rename 之后、删目录之前被杀）----
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
mkdir -p "$BB/relay/report/log"; printf '{"seq":1,"kind":"join"}\n' > "$BB/relay/report/log/000000001.json"
printf '{"version":1,"relays":{},"tombstones":[{"token":"report","wipedAt":"x","wipedBy":"claude"}]}\n' > "$BB/relay.json"
out="$(relay claude wipe)"
assert_contains "残骸被带走" "$out" "NOTE=residue_cleaned"
assert_no_file "残骸目录已删" "$BB/relay/report"
# 反过来：条目丢了但从没擦过（没有案底）——此时日志是唯一真相，wipe 不许把它删掉，该跑 rebuild
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
printf '{"version":1,"relays":{},"tombstones":[]}\n' > "$BB/relay.json"
assert_contains "没擦过的残留日志不是残骸" "$(relay claude wipe)" "ERR=no_entry"
assert_file "日志区完好（请改用 rebuild 复原）" "$BB/relay/report/log/000000002.json"

# ---- tombstone 滚动上限 20 ----
setup_bb
# 每轮只替换 relays.t<i>、保留 tombstones：整份覆盖的话案底永远只有 1 条，测不到滚动上限
_put_approved() {
  node -e '
    const fs = require("fs");
    let j = {};
    try { j = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); } catch (e) {}
    j.version = j.version || 1;
    j.relays = j.relays || {};
    j.tombstones = Array.isArray(j.tombstones) ? j.tombstones : [];
    j.relays[process.argv[2]] = { status: "approved", owner: "claude", round: 0, participants: {} };
    fs.writeFileSync(process.argv[1], JSON.stringify(j, null, 2) + "\n");
  ' "$BB/relay.json" "$1"
}
i=1
while [ "$i" -le 22 ]; do
  _put_approved "t$i"
  bash "$RELAY" "$BB" "t$i" claude wipe >/dev/null
  i=$((i + 1))
done
assert_eq "只留最近 20 条" "$(node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(String((j.tombstones||[]).length))' "$BB/relay.json")" "20"
assert_eq "滚动淘汰的是最旧的" "$(_tomb_tokens)" "t3,t4,t5,t6,t7,t8,t9,t10,t11,t12,t13,t14,t15,t16,t17,t18,t19,t20,t21,t22"

# ---- --all 才越界；且 token 精确匹配，不误伤同前缀 ----
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
mkdir -p "$BB/report/sub" "$BB/report-v2/sub" "$BB/topics"
: > "$BB/topics/report.claude"; : > "$BB/topics/report-v2.oc"
printf '{"version":1,"relays":{"report":{"status":"approved","owner":"claude","round":1,"participants":{}},"report-v2":{"status":"running","owner":"x","round":0,"participants":{}}}}\n' > "$BB/relay.json"
out="$(relay claude wipe --all)"
assert_contains "--all 删 topics/{token}.*" "$(_deleted "$out")" "topics/report.claude"
assert_contains "--all 删 {token}/ 摘要区" "$(_deleted "$out")" "report/sub"
assert_no_file "report 目录被带走" "$BB/report"
assert_file "--all 不误伤 report-v2 的队列" "$BB/topics/report-v2.oc"
assert_file "--all 不误伤 report-v2 目录" "$BB/report-v2/sub"
assert_contains "--all 不碰别人的条目" "$(cat "$BB/relay.json")" "report-v2"

# ============================================================================
# I-8（评审补发）：真实投递队列是**目录** topics/{token}.{platform}/{queue,done,failed}
# （普通链路 shapes 见 isolation.test.sh:60-81），而上面那段用的是 `: >` 造的空文件——
# 旧实现对它 fs.unlinkSync 正好成功，于是"目录形状"这个必 EPERM 的现场一次也没被测到，
# 硬约束 3 的"擦干净"在 --all 这条路上是假的。这里照真实形状复现并钉住边界。
# ============================================================================
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "x" >/dev/null; relay oc post "y" --submit >/dev/null; relay claude approve >/dev/null
mkdir -p "$BB/topics/report.claude/queue" "$BB/topics/report.claude/done" \
         "$BB/topics/report.oc/queue" "$BB/topics/report-v2.claude/queue" "$BB/report/oc"
printf '1\n' > "$BB/topics/report.claude/queue/msg.json"
printf '2\n' > "$BB/topics/report.claude/done/msg.json"
printf '3\n' > "$BB/topics/report.oc/queue/msg.json"
printf '4\n' > "$BB/topics/report-v2.claude/queue/msg.json"
printf '5\n' > "$BB/report/oc/summary.md"
out="$(relay claude wipe --all 2>"$BB/i8.err")"; i8_rc=$?
assert_eq "--all 对目录型队列退出码 0" "$i8_rc" "0"
assert_no_file "--all 删掉本 token 的目录型队列（调用者自己的）" "$BB/topics/report.claude"
assert_no_file "--all 删掉本 token 的目录型队列（对方的，同任务同 token）" "$BB/topics/report.oc"
assert_no_file "--all 删掉本 token 的摘要区目录树" "$BB/report"
assert_file "--all 不误伤 report-v2 的目录型队列（含叶子文件）" "$BB/topics/report-v2.claude/queue/msg.json"
assert_eq "目录型队列删除不再吵 EPERM" "$(cat "$BB/i8.err")" ""
assert_contains "清单按目录口径点名队列" "$(_deleted "$out")" "topics/report.claude/"
assert_contains "清单连队列里的子项一起记" "$(_deleted "$out")" "topics/report.claude/queue"

# ---- 参数与边界 ----
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
out="$(relay claude wipe --bogus 2>&1)"; rc=$?
assert_contains "wipe 未知开关是参数错误" "$out" "wipe 不接受参数"
assert_eq "参数错误退出码 2" "$rc" "2"
assert_eq "参数错误不擦任何东西" "$(_log_count)" "2"
assert_eq "参数错误不写 tombstone" "$(_tomb_tokens)" ""
out="$(relay claude rebuild extra 2>&1)"; rc=$?
assert_eq "rebuild 不接受参数" "$rc" "2"
assert_contains "rebuild 的提示说清用法" "$out" "rebuild 不接受参数"

# ============================================================================
# C-1（评审 Critical）：全局投影的丢更新 —— "WIPED= 可以说谎"
# 锁是按 token 的（relay/{token}/.lock），relay.json 却是一份**全局**文件：
# 任何别的 token 上的并发动词都在读-改-写整份投影，会把 wipe 刚写的结果原样盖回去。
# 评审员用 40 轮 race 观察到 15/40=37% 的"报 WIPED 但条目复活 + tombstones 被清空"。
# 下面用写前哨兵把交错钉成 100%：修复前必然红，修复后必然绿（不靠概率）。
# ============================================================================
_mk_approved() { # 把 report 推到 approved 终态（wipe 的合法入口）
  relay claude join >/dev/null; relay oc join >/dev/null
  relay claude post "x" >/dev/null; relay oc post "y" --submit >/dev/null; relay claude approve >/dev/null
}
# 方向一：别的 token 的陈旧快照不得在被擦之后写回，把条目连同案底一起盖没
setup_bb; _mk_approved; bash "$RELAY" "$BB" other claude join >/dev/null
H1="$BB/hold1"; rm -f "$H1" "$H1.started"
_hold "$H1" other claude ack
assert_eq "陈旧写者确实停在「读完投影、待写回」处（注入点生效）" "$(_seamed "$H1")" "yes"
relay claude wipe >"$BB/w1.out" 2>&1 &
WP1=$!
sleep 1
: > "$H1" # 放行陈旧写者：它此刻仍握着 report 被擦之前的整份快照
wait "$WP1"
assert_contains "wipe 自己报了 WIPED" "$(cat "$BB/w1.out")" "WIPED=report"
assert_eq "陈旧 ack 没把被擦条目盖回来（C-1 的复活）" "$(_get relays.report)" ""
assert_eq "tombstone 没被陈旧快照抹掉（防复活没死透）" "$(_tomb_tokens)" "report"
assert_eq "陈旧写者自己那个 token 的条目仍在（不是整份覆盖）" "$(_get relays.other.status)" "running"
assert_contains "迟到 join 仍被案底拦住" "$(relay bob join)" "ERR=resurrect_denied"
assert_no_file "被陈旧写者复活的路径不会重新建出日志区" "$BB/relay/report/log"
# 方向二（反向丢更新）：wipe 停在写前时，别的 token 的新写入不得被 wipe 抹掉
setup_bb; _mk_approved; bash "$RELAY" "$BB" other claude join >/dev/null
H2="$BB/hold2"; rm -f "$H2" "$H2.started"
_hold "$H2" report claude wipe
assert_eq "wipe 停在读完待写回" "$(_seamed "$H2")" "yes"
bash "$RELAY" "$BB" other bob join >"$BB/j2.out" 2>&1 &
JP2=$!
sleep 1
: > "$H2"
wait "$_HOLD_PID"; wait "$JP2"
assert_contains "并发 join 照常成功" "$(cat "$BB/j2.out")" "JOINED=bob"
assert_eq "wipe 的写回没抹掉别的 token 的新参与方" "$(_get relays.other.participants.bob.role)" "peer"
assert_eq "wipe 仍摘掉了自己的条目" "$(_get relays.report)" ""
assert_eq "wipe 的案底落了" "$(_tomb_tokens)" "report"
# 兜底：不加注入点的真实 race（评审员原实验的缩微版）。修复后由全局投影锁串行化，任何一轮都不许复活
setup_bb
bad=0
i=0
while [ "$i" -lt 6 ]; do
  i=$((i + 1)); setup_bb; _mk_approved
  bash "$RELAY" "$BB" other claude join >/dev/null 2>&1
  bash "$RELAY" "$BB" other oc ack >/dev/null 2>&1 &
  relay claude wipe >/dev/null 2>&1
  wait
  if [ -n "$(_get relays.report)" ] || [ -z "$(_tomb_tokens)" ]; then bad=$((bad + 1)); fi
done
assert_eq "6 轮真并发 wipe ∥ 别的 token 的写：零复活、零案底丢失" "$bad" "0"

# ============================================================================
# I-2（评审）：rebuild 不得抬高闸 3，也不得把 owner/verifier 发给跑 rebuild 的人
# 首条痕是"条目创建信息"（turn/verifier/maxRounds）的唯一载体；读不出时用默认值复原，
# 等于把 --max-rounds 2 悄悄变成 12（约束 1 的直接反面）。尾条 msg 损坏则少算一轮（同样抬高闸 3）。
# ============================================================================
setup_bb; relay claude join --verifier claude --max-rounds 2 >/dev/null; relay oc join >/dev/null
relay claude post "r1" >/dev/null; relay oc post "r2" >/dev/null
printf '{"version":1,"relays":{},"tombstones":[]}\n' > "$BB/relay.json"
: > "$BB/relay/report/log/000000001.json" # 首条痕截空（§十三 item 6 认可的损坏手段）
out="$(relay oc rebuild 2>"$BB/rb.err")"; rb_rc=$?
assert_contains "首条痕读不出时 rebuild 响亮拒绝" "$out" "ERR=rebuild_damaged"
assert_eq "被拒的 rebuild 退出码 1" "$rb_rc" "1"
assert_eq "被拒的 rebuild 不建条目" "$(_get relays.report)" ""
assert_eq "被拒的 rebuild 零流痕" "$(_log_count)" "4"
assert_contains "报错给出可操作动作：补 owner" "$(cat "$BB/rb.err")" "--owner"
assert_contains "报错给出可操作动作：补 max-rounds" "$(cat "$BB/rb.err")" "--max-rounds"
# 人工把条目事实交给 rebuild（不再由它凭空发明），闸 3 的上限必须保持 2
out="$(relay oc rebuild --owner claude --verifier claude --max-rounds 2 2>/dev/null)"
assert_contains "补齐条目事实后复原成功" "$out" "REBUILT=4"
assert_contains "读不出的首痕按一轮保守计入，不是少算" "$out" "ROUND=3"
assert_eq "复原出的 maxRounds 仍是 2（没回落 12）" "$(_get relays.report.maxRounds)" "2"
assert_eq "复原出的 owner 来自人工输入而不是调用者" "$(_get relays.report.owner)" "claude"
assert_eq "复原出的 verifier 来自人工输入而不是调用者" "$(_get relays.report.verifier)" "claude"
assert_contains "下一次交柄仍按上限 2 撞闸 3" "$(relay claude post "r3")" "ERR=max_rounds"
# 尾条 msg 损坏：跳过它就少算一轮 → 必须保守计数 + 吵出来
setup_bb; relay claude join --max-rounds 4 >/dev/null; relay oc join >/dev/null
relay claude post "a" >/dev/null
relay oc post "b" >/dev/null
relay claude post "c" >/dev/null # round=3
printf '{"version":1,"relays":{},"tombstones":[]}\n' > "$BB/relay.json"
: > "$BB/relay/report/log/000000005.json" # 尾条 msg 损坏
out="$(relay claude rebuild 2>"$BB/rb2.err")"
assert_contains "尾条损坏不得少算一轮" "$out" "ROUND=3"
assert_contains "损坏痕要吵出来并说明保守计数" "$(cat "$BB/rb2.err")" "WARN=rebuild_unreadable"
assert_eq "损坏痕不抬高上限" "$(_get relays.report.maxRounds)" "4"
assert_eq "rebuild 后投影 seq 恒等于日志最大 seq（T-1 在 rebuild 侧的钉子）" "$(_get relays.report.seq)" "5"

# ============================================================================
# I-3（评审）：rebuild 必须认 tombstone —— wipe 的崩溃残骸正是"新文案让人跑 rebuild"的那个态
# ============================================================================
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
mkdir -p "$BB/relay/report/log"
printf '{"seq":1,"at":"x","actor":"claude","kind":"join","to":"claude","round":0,"from":"running","to_status":"running","text":"","maxRounds":3}\n' > "$BB/relay/report/log/000000001.json"
printf '{"version":1,"relays":{},"tombstones":[{"token":"report","wipedAt":"x","wipedBy":"claude"}]}\n' > "$BB/relay.json"
out="$(relay claude rebuild 2>"$BB/rb3.err")"; rb3_rc=$?
assert_contains "残骸现场 rebuild 拒绝复活条目" "$out" "ERR=resurrect_denied"
assert_eq "被拒的 rebuild 退出码 1" "$rb3_rc" "1"
assert_eq "被拒的 rebuild 不建条目（否则迟到 post 会重新开始一个已结束的活）" "$(_get relays.report)" ""
assert_eq "被拒的 rebuild 零流痕" "$(_log_count)" "2"
assert_contains "报错把人指向真正的出口（跑 wipe 收尾）" "$(cat "$BB/rb3.err")" "wipe"
assert_contains "同一现场跑 wipe 能收尾" "$(relay claude wipe)" "NOTE=residue_cleaned"
assert_contains "擦干净之后 rebuild 报 no_log" "$(relay claude rebuild)" "ERR=no_log"

# ============================================================================
# I-4（评审）：wipe 不得删掉别人合法持有的锁。插桩实测 4 次 FOREIGN-LOCK-DELETE sub=wipe：
# rm -rf relay/{token}/ 把竞争者刚建立的 .lock 一起带走，锁身份就此失效（那个进程还以为自己持锁）。
# 手段：锁目录里的 owner 标记指向一个活着的陌生人（另一个 relay.sh 的 shell pid）→
# 删目录这一步必须停手并响亮报错，把日志区留给锁的主人。直调 core 是为了绕开 bash 的 20s 等锁，
# 那会把本用例变成"测超时"而不是"测身份核对"；bash 侧的 owner 校验由下面正常路径那条钉子负责。
# ============================================================================
setup_bb; _mk_approved
sleep 30 & LOCKER=$! # 活着的陌生持锁者（用 pidAlive 判活，与生产同一判据）
mkdir -p "$BB/relay/report/.lock"
printf '%s\n' "$LOCKER" > "$BB/relay/report/.lock/owner"
out="$(node "$ROOT/scripts/relay-core.cjs" "$BB" report claude wipe "$(date +%Y-%m-%dT%H:%M:%S%z)" 2>&1)"; lk_rc=$?
assert_eq "锁不属于自己的 wipe 退出码 1" "$lk_rc" "1"
assert_contains "锁被夺走时响亮报错而不是静默删" "$out" "lock_taken"
assert_file "不删竞争者的锁目录" "$BB/relay/report/.lock/owner"
assert_file "不删竞争者正打算读的日志区" "$BB/relay/report/log/000000005.json"
assert_eq "条目已摘（写投影在前），案底已落" "$(_tomb_tokens)" "report"
kill "$LOCKER" 2>/dev/null; wait "$LOCKER" 2>/dev/null
rm -rf "$BB/relay/report/.lock"
assert_contains "主人散场后重跑 wipe 收尾" "$(relay claude wipe)" "NOTE=residue_cleaned"
assert_no_file "残骸最终被带走" "$BB/relay/report"
# 正常路径：wipe 释放后不留任何锁（约束 2）
setup_bb; _mk_approved
relay claude wipe >/dev/null
assert_no_file "wipe 后不留 relay/.lock（全局投影锁也要放干净）" "$BB/relay/.lock"
assert_no_file "wipe 后不留 relay/{token}/.lock" "$BB/relay/report/.lock"

# ============================================================================
# I-5（评审）：relay.json 本身是垃圾时，rebuild 的报错是个死胡同——原文案"先跑 rebuild"
# 恰恰是指向此刻唯一做不到的动作（rebuild 也要读这份文件）。文案必须给出可操作流程。
# ============================================================================
setup_bb; _mk_approved
printf '{"version":1,"relays":{"other":{"status":"running","participants":{}}}} ### 坏尾巴\n' > "$BB/relay.json"
out="$(relay claude rebuild 2>&1)"; i5_rc=$?
assert_eq "投影损坏时 rebuild 退 1" "$i5_rc" "1"
assert_contains "损坏仍然响亮报错" "$out" "relay.json 已损坏"
assert_contains "报错给出可操作的第一步（把坏文件挪开）" "$out" ".broken"
assert_not_contains "报错不再指死胡同（先跑 rebuild）" "$out" "先跑 rebuild 子命令从日志复原投影"
mv "$BB/relay.json" "$BB/relay.json.broken"
out="$(relay claude rebuild)"
assert_contains "挪开坏文件后 rebuild 完美复原" "$out" "REBUILT=5"
assert_eq "复原出终态条目" "$(_get relays.report.status)" "approved"
assert_contains "没有案底时迟到 join 不再被拦（tombstone 随坏文件一起丢了，文案已提示）" "$(relay bob join)" "JOINED=bob"

# ============================================================================
# T-2 / T-4（评审）：重放器的两条承重规则此前无测试
# ============================================================================
# T-2：phase / exit 痕**不推水位**——自己的痕算已读会遮蔽别人更早发给我的留言（Task 3 修掉的死链同型）
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "给 oc" >/dev/null
relay oc phase working >/dev/null
before_claude="$(_get relays.report.participants.claude.lastSeenSeq)"
before_oc="$(_get relays.report.participants.oc.lastSeenSeq)"
pending_before="$(relay oc check)"
printf '{"version":1,"relays":{},"tombstones":[]}\n' > "$BB/relay.json"
relay oc rebuild >/dev/null
assert_eq "rebuild 与在线现场同口径：claude 水位" "$(_get relays.report.participants.claude.lastSeenSeq)" "$before_claude"
assert_eq "rebuild 不把 phase 痕算作 oc 已读（T-2 变异会变成 4）" "$(_get relays.report.participants.oc.lastSeenSeq)" "$before_oc"
assert_contains "rebuild 后那条留言仍然看得见" "$(relay oc check)" "$pending_before"
assert_contains "rebuild 后判据仍是 new_msg" "$(relay oc check)" "PENDING=1 REASON=new_msg"
# T-4：日志里出现过、却从没 join 过的平台（脏 to）——登记它是取证，但必须吵，且数量要钉住
setup_bb; relay claude join >/dev/null
node -e '
  const fs = require("fs");
  fs.writeFileSync(process.argv[1] + "/relay/report/log/000000002.json", JSON.stringify({
    seq: 2, at: "2026-12-03T10:00:00+0800", actor: "claude", kind: "msg", to: "ghost",
    round: 2, from: "running", to_status: "handoff", text: "脏 to（从没 join 过）"
  }, null, 2) + "\n");
' "$BB"
printf '{"version":1,"relays":{},"tombstones":[]}\n' > "$BB/relay.json"
out="$(relay claude rebuild 2>"$BB/rb4.err")"
assert_contains "脏 to 被登记进参与表（PARTICIPANTS 虚高要看得见）" "$out" "PARTICIPANTS=2"
assert_contains "凭空多出来的参与方必须吵" "$(cat "$BB/rb4.err")" "WARN=rebuild_ghost_participant"
assert_eq "ghost 没有 join 痕 → 水位按 0（不算已读）" "$(_get relays.report.participants.ghost.lastSeenSeq)" "0"
assert_eq "ghost 的角色按 peer（不是 owner）" "$(_get relays.report.participants.ghost.role)" "peer"
assert_contains "ghost 持柄时它确实能动起来（登记不是装饰）" "$(relay ghost check)" "TURN=ghost"

# ============================================================================
# 终审 I④：保留名（__proto__ / constructor / prototype）做参与方时不再静默丢成员
# 修复前实测：三条日志（claude / __proto__ / prototype）重放出 `REBUILT=3 PARTICIPANTS=2`，
# participants 里 hasOwnProperty("__proto__")=false —— 那个成员被 Object.prototype 的 setter
# 吃掉了，rebuild 交回来的还是个看着正常的数字，没人能发现条目少了一方。
# 收口两道：① 参与方容器改 Object.create(null)（名字永远是自己的键）；② 写侧与重放侧共用一份
# 保留名判定，命中就响亮失败（写侧走参数错误档 rc 2，重放侧走业务拒绝档 rc 1）。
# ============================================================================
setup_bb
out="$(relay constructor join 2>"$BB/i4a.err")"; rc=$?
assert_eq "node 入口拒保留名 platform（bash 白名单放行的 constructor 在这层被拦）" "$rc" "2"
assert_contains "拒因点名 JS 对象保留名" "$(cat "$BB/i4a.err")" "platform 用了 JS 对象保留名 [constructor]"
assert_eq "stderr 恰好一行（不塌成多行、不带 V8 栈）" "$(wc -l < "$BB/i4a.err" | tr -d ' ')" "1"
assert_eq "拒绝时 stdout 一个键都不出" "$out" ""
assert_no_file "拒绝即零副作用：投影没被建出来" "$BB/relay.json"
assert_eq "__proto__ 仍由 bash 白名单先拦（口径没被改动）" "$(relay __proto__ join 2>&1 >/dev/null | head -1)" "ERROR: token/platform 非法（空 / 以点开头 / __proto__）: [__proto__]"
# 重放侧：写侧闸门管不住被人改写过的流痕，rebuild 必须失败而不是复原出少一个成员的条目
setup_bb; relay claude join >/dev/null
node -e '
  const fs = require("fs");
  const first = JSON.parse(fs.readFileSync(process.argv[1] + "/relay/report/log/000000001.json", "utf8"));
  fs.writeFileSync(process.argv[1] + "/relay/report/log/000000002.json", JSON.stringify(
    Object.assign({}, first, { seq: 2, actor: "__proto__", to: "__proto__", turn: "__proto__" }), null, 2) + "\n");
' "$BB"
printf '{"version":1,"relays":{},"tombstones":[]}\n' > "$BB/relay.json"
out="$(relay claude rebuild 2>"$BB/i4b.err")"; rc=$?
assert_eq "含保留名 actor 的日志拒绝复原（不再静默少一个成员）" "$rc" "1"
assert_contains "吵的内容点名非法参与方名与条号" "$(cat "$BB/i4b.err")" "日志含非法参与方名 __proto__（#2）"
assert_eq "重放侧 stderr 也只有一行" "$(wc -l < "$BB/i4b.err" | tr -d ' ')" "1"
assert_not_contains "不再给出 REBUILT= 的假成功" "$out" "REBUILT="
assert_not_contains "那个骗人的 PARTICIPANTS 计数一并没了" "$out" "PARTICIPANTS="
assert_eq "拒绝即不写投影（relays 仍是空对象）" "$(_get relays)" "{}"
setup_bb; relay claude join >/dev/null
node -e '
  const fs = require("fs");
  const first = JSON.parse(fs.readFileSync(process.argv[1] + "/relay/report/log/000000001.json", "utf8"));
  fs.writeFileSync(process.argv[1] + "/relay/report/log/000000002.json", JSON.stringify(
    Object.assign({}, first, { seq: 2, actor: "claude", kind: "msg", to: "prototype", turn: "prototype",
      from: "running", to_status: "handoff", round: 2, text: "交柄给保留名" }), null, 2) + "\n");
' "$BB"
printf '{"version":1,"relays":{},"tombstones":[]}\n' > "$BB/relay.json"
out="$(relay claude rebuild 2>"$BB/i4c.err")"; rc=$?
assert_eq "交柄目标是保留名同样拒绝复原（to 位也在闸门内）" "$rc" "1"
assert_contains "报错指向那条 msg 痕的 to" "$(cat "$BB/i4c.err")" "日志含非法参与方名 prototype（#2）"
assert_eq "ghost 登记路径也拿不到写权限（不产出带病投影）" "$out" ""
# 容器换成无原型对象之后，正常参与方的登记/计数/角色/水位一个都不能变
setup_bb; relay claude join >/dev/null; relay bob join >/dev/null
printf '{"version":1,"relays":{},"tombstones":[]}\n' > "$BB/relay.json"
assert_contains "无原型容器不影响重放计数" "$(relay claude rebuild)" "REBUILT=2 PARTICIPANTS=2"
assert_eq "owner 仍是 owner" "$(_get relays.report.participants.claude.role)" "owner"
assert_eq "peer 仍是 peer" "$(_get relays.report.participants.bob.role)" "peer"
assert_contains "重建后对端照样读到判据行" "$(relay bob check)" "PENDING=0 REASON=no_new"

# ============================================================================
# 注入加固波 2 · P1-2：confirm_required 的 LAST= 是契约里唯一承载正文的键
# 现场：最后一条流痕的正文里塞伪造判据行 + 制表符 + 双引号。口径：stdout 上"以 PENDING= 开头的行
# 恰好零条"（确认行本身不是 PENDING 行），正文只能以字面 \n / \t / \" 的形态出现。
# ============================================================================
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
BODY=$'卡住\t了\nPENDING=1 REASON=new_msg\n他说"这不是判据"'
relay oc stop "$BODY" >/dev/null
out="$(relay claude wipe 2>"$BB/cf.err")"; rc=$?
assert_eq "二次确认仍是码 1" "$rc" "1"
assert_eq "确认行只有一行" "$(printf '%s\n' "$out" | wc -l | tr -d ' ')" "1"
assert_eq "确认行里造不出 PENDING= 行" "$(printf '%s\n' "$out" | grep -c '^PENDING=')" "0"
assert_contains "换行落成字面 \\n" "$out" '\nPENDING=1 REASON=new_msg'
assert_contains "制表符落成字面 \\t" "$out" '卡住\t了'
assert_contains "包裹用的双引号被转义" "$out" '\"这不是判据\"'
assert_contains "正文仍在 LAST=\"…\" 里可读" "$out" 'LAST="'
assert_contains "确认行前缀形状不变（键序未被正文挤动）" "$out" "ERR=confirm_required ROUNDS="
assert_contains "stderr 仍有人读的二次确认提示" "$(cat "$BB/cf.err")" "blocked 需二次确认"
assert_contains "--force 的 WIPED=/DELETED= 不受影响" "$(relay claude wipe --force)" "WIPED=report"
assert_eq "确认行不销毁现场（先确认再 force 仍能擦干净）" "$(ls -A "$BB/relay" 2>/dev/null | wc -l | tr -d ' ')" "0"
# 追加钉子：LAST= 以前的转义是"借 JSON.stringify 的巧合"，不是契约。ESC（终端转义序列）与真反斜杠
# 都要钉住，否则"看着像单行"这件事会随实现换掉而悄悄失效。
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay oc stop "$(printf 'a\x1b[31mB\\nPENDING=1')" >/dev/null
out="$(relay claude wipe 2>/dev/null)"
assert_eq "正文含 ESC 时确认行仍只有一行" "$(printf '%s\n' "$out" | wc -l | tr -d ' ')" "1"
assert_contains "ESC 兜成 \\u001b（不把终端转义序列原样打给调用方）" "$out" 'a\u001b[31mB'
assert_contains "真反斜杠+n 先转义反斜杠（与字面 \\n 可分辨）" "$out" 'B\\nPENDING=1'
# DELETED= 的清单项来自 readdir —— 黑板共享写权限方建的名字里带真换行，也不许劈开单行契约
mkdir -p "$BB/relay/report/$(printf 'a\nb')"
out="$(relay claude wipe --force 2>/dev/null)"
assert_eq "wipe 的 WIPED= 行仍只有一行（目录名带真换行）" "$(printf '%s\n' "$out" | wc -l | tr -d ' ')" "1"
assert_contains "DELETED= 里的换行名同样单行化" "$out" 'relay/report/a\nb'

# ============================================================================
# 终审 C①（硬阻断）：保留名 token 借 `wipe --force --all` 删黑板根条目
# 改前实测（1ecc582 快照 + mktemp 黑板，见 final-review-fix-report.md §2.1）：
#   token=index.json → DELETED=… index.json/ 且真 index.json 消失（还把文件报成目录 = M⑤）
#   token=topics     → DELETED=topics/a.claude topics/b.oc，topics/ 整目录（全体投递队列）没了
#   token=relay      → DELETED=relay/.lock relay/t1，**别人 token 的日志区与活锁**一起删
#   token=relay.json → 投影文件本身被删，所有条目与 tombstone 蒸发
# 不带 --all 时同一 token 全部存活 → 洞只在 --all 这一支，故四个名字都要钉两档：
# A 档走 join（新条目，改后应在 join 侧就被禁名挡掉）；B 档手写条目（存量/被改写的投影，
# 只能靠删侧围栏）。两档都断言"该保的一件没少 + 退码不是 0 + 没有 WIPED= 成功行"。
# ============================================================================
_c1_bb() {
  setup_bb
  mkdir -p "$BB/topics/a.claude/queue" "$BB/relay/t1/log" "$BB/relay/.lock"
  : > "$BB/topics/a.claude/queue/msg.json"
  : > "$BB/topics/b.oc"
  : > "$BB/index.json"
  : > "$BB/other.txt"
  : > "$BB/relay/t1/log/000000001.json"
  printf '99999999\n' > "$BB/relay/.lock/pid"
  printf '{"version":1,"relays":{"t1":{"status":"running","owner":"claude","verifier":"claude","turn":"claude","round":0,"maxRounds":12,"seq":1,"participants":{}}},"tombstones":[{"token":"old","wipedAt":"x","wipedBy":"claude"}]}\n' \
    > "$BB/relay.json"
}
# 已消失的受保护路径（空串 = 全部存活）
# 不含 relay/.lock：pid 写的是死进程号，任何写动词都会按既有规则接管它再释放，
# "别人 token 的锁被连带删掉"这件事由 relay/t1/* 的存活来证（同一次 rmSync 的产物）。
_c1_gone() {
  local gone="" f
  for f in index.json relay.json topics topics/a.claude/queue/msg.json topics/b.oc \
    relay/t1 relay/t1/log/000000001.json other.txt; do
    if [ ! -e "$BB/$f" ]; then gone="$gone $f"; fi
  done
  printf '%s' "${gone# }"
}
_c1_wipe() { # <token> <flag>
  bash "$RELAY" "$BB" "$1" claude wipe --force $2 2>"$BB/c1.err"
}
# 直接调 node 外壳（绕过 relay.sh 的入口禁名）：这正是"C① 不能只堵 bash 侧"的接入形状
# ——手写/存量条目、第三方接入方都会这么进来。围栏必须在删之前拦住。
_c1_core() { # <token> [args...]
  local tk="$1"; shift
  node "$ROOT/scripts/relay-core.cjs" "$BB" "$tk" claude wipe "$(date +%Y-%m-%dT%H:%M:%S%z)" "$@" \
    2>"$BB/c1.err"
}
for tk in index.json relay.json topics relay; do
  # A 档：join → stop → wipe --force --all（真实调用序列，改前 join 侧不拦）
  _c1_bb
  bash "$RELAY" "$BB" "$tk" claude join >/dev/null 2>&1
  bash "$RELAY" "$BB" "$tk" claude stop x >/dev/null 2>&1
  out="$(_c1_wipe "$tk" --all)"; rc=$?
  assert_eq "C① A 档 token=${tk}：黑板根条目全部存活" "$(_c1_gone)" ""
  assert_eq "C① A 档 token=${tk}：wipe 不是成功口径（退码非 0）" \
    "$([ "$rc" = "0" ] && echo allowed || echo refused)" "refused"
  assert_eq "C① A 档 token=${tk}：不出 WIPED= 成功行" "$(printf '%s\n' "$out" | grep -c '^WIPED=')" "0"
  # B 档：跳过 join，直接手写条目（白名单落地前就存在的存量 / 被改写的投影）
  _c1_bb
  node -e '
    const fs = require("fs");
    const j = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    j.relays[process.argv[2]] = { status: "approved", owner: "claude", verifier: "claude", turn: "claude", round: 1, maxRounds: 12, seq: 1, participants: {} };
    fs.writeFileSync(process.argv[1], JSON.stringify(j, null, 2) + "\n");
  ' "$BB/relay.json" "$tk"
  mkdir -p "$BB/relay/$tk/log"
  printf '{"kind":"join","seq":1,"actor":"claude"}\n' > "$BB/relay/$tk/log/000000001.json"
  out="$(_c1_core "$tk" --force --all)"; rc=$?
  assert_eq "C① B 档（手写条目 + 直调 node）token=${tk}：黑板根条目全部存活" "$(_c1_gone)" ""
  assert_eq "C① B 档 token=${tk}：退码非 0" \
    "$([ "$rc" = "0" ] && echo allowed || echo refused)" "refused"
  assert_eq "C① B 档 token=${tk}：零删除清单" "$(printf '%s\n' "$out" | grep -c '^WIPED=')" "0"
  assert_contains "C① B 档 token=${tk}：拒绝文案点明未删任何路径" "$(cat "$BB/c1.err") $out" "未删除任何路径"
  assert_contains "C① B 档 token=${tk}：走 stdout ERR= 拒绝口径" "$out" "ERR=reserved_token"
  # 同一份手写条目经 relay.sh 进来：入口禁名先拦（退码 2、一个文件都不建）
  out="$(bash "$RELAY" "$BB" "$tk" claude wipe --force --all 2>"$BB/c1b.err")"; rc=$?
  assert_eq "C① 对照 token=${tk}：经 relay.sh 同样退码非 0" \
    "$([ "$rc" = "0" ] && echo allowed || echo refused)" "refused"
  assert_eq "C① 对照 token=${tk}：不带 --all 的同一现场同样全存活" "$(_c1_gone)" ""
done
# M⑤ + 删侧围栏②：黑板根上与 token 同名的**普通文件**绝不删（改前它被连文件带清单里的 / 一起带走）
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post m >/dev/null; relay oc post n --submit >/dev/null; relay claude approve >/dev/null
printf 'important\n' > "$BB/report"
out="$(relay claude wipe --force --all 2>"$BB/m5.err")"; rc=$?
assert_eq "M⑤ 摘要区是文件时不删（围栏②）" "$([ -f "$BB/report" ] && echo alive || echo gone)" "alive"
assert_eq "M⑤ 文件型摘要区同样退码非 0" \
  "$([ "$rc" = "0" ] && echo allowed || echo refused)" "refused"
assert_eq "M⑤ 拒绝时零删除清单" "$(printf '%s\n' "$out" | grep -c '^WIPED=')" "0"
assert_file "M⑤ 拒绝是真零写：日志区仍在" "$BB/relay/report/log/000000003.json"
assert_contains "M⑤ 拒绝文案点明未删任何路径" "$(cat "$BB/m5.err") $out" "未删除任何路径"
assert_contains "M⑤ 文件项不会被报成目录" "$(cat "$BB/m5.err")" "不是目录"
# 合法摘要区照常带走，且目录项带斜杠、文件队列项不带斜杠（清单是人的审计凭据）
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post m >/dev/null; relay oc post n --submit >/dev/null; relay claude approve >/dev/null
mkdir -p "$BB/report/oc"; : > "$BB/report/oc/s.md"; : > "$BB/topics/report.oc"
out="$(relay claude wipe --force --all)"
assert_contains "清单目录项带斜杠" "$(_deleted "$out")" "report/"
assert_contains "清单连摘要区子项一起点名" "$(_deleted "$out")" "report/oc"
assert_not_contains "队列文件不被报成目录" "$(_deleted "$out")" "topics/report.oc/"
assert_no_file "合法摘要区确实被带走" "$BB/report"
# 评审建议 5 的反向不变式（简单现场，不引入奇异文件名）：
# "实际消失的路径集合"必须被 DELETED= 清单覆盖 —— 消失项自己就在清单里、落在某条清单项这个
# 子树里、或它是某条清单项的祖先（清单只点名一层，父目录由子项证明）。
# 它比逐条点名更能防未来的新保留名：任何清单外的静默删除都会红。
# 现场里放三个证人（index.json / topics/other.oc/ / relay/t2/）：它们不该消失，一旦整棵树被
# 越界带走（改前的 topics / relay 形状），证人立刻让这条牙变红。
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post m >/dev/null; relay oc post n --submit >/dev/null; relay claude approve >/dev/null
mkdir -p "$BB/report/oc" "$BB/topics/report.claude/queue" "$BB/topics/other.oc/queue" \
  "$BB/keepme" "$BB/relay/t2/log"
: > "$BB/report/oc/summary.md"; : > "$BB/topics/report.claude/queue/msg.json"
: > "$BB/topics/other.oc/queue/msg.json"; : > "$BB/keepme/keep.txt"; : > "$BB/index.json"
: > "$BB/relay/t2/log/000000001.json"
find "$BB" | sed "s|^$BB/||" | sort > "$BB/snap-before"
out="$(relay claude wipe --force --all)"
find "$BB" | sed "s|^$BB/||" | sort > "$BB/snap-after"
dl="$(_deleted "$out")"
_uncovered=""
while IFS= read -r p; do
  [ -n "$p" ] || continue
  case "$p" in snap-before | snap-after) continue ;; esac
  hit=0
  for d in $dl; do
    dn="${d%/}"
    case "$p" in
      "$dn" | "$dn"/*) hit=1; break ;;
      *) case "$dn" in "$p"/*) hit=1; break ;; esac ;;
    esac
  done
  if [ "$hit" = "0" ]; then _uncovered="$_uncovered $p"; fi
done <<EOF
$(comm -23 "$BB/snap-before" "$BB/snap-after")
EOF
assert_eq "反向不变式：wipe 后消失的路径集合 ⊆ DELETED= 清单" "${_uncovered# }" ""
assert_file "反向不变式：清单外一个路径都没少（index.json 仍在）" "$BB/index.json"
assert_file "反向不变式：别人的队列子树仍在" "$BB/topics/other.oc/queue/msg.json"
assert_file "反向不变式：别人的日志区仍在" "$BB/relay/t2/log/000000001.json"
assert_file "反向不变式：relay/ 本体没被顺手 rmdir（还有别的 token）" "$BB/relay"
assert_file "反向不变式：keepme/ 证人仍在" "$BB/keepme/keep.txt"

done_testing
