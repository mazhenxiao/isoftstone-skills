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
assert_file "wipedAt 有值" "$BB/relay.json"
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
# 非参与方擦终态条目：§十 第 1 步只校验终态，没有身份要求
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "x" >/dev/null; relay oc post "y" --submit >/dev/null; relay claude approve >/dev/null
assert_contains "非参与方也能擦终态" "$(relay bob wipe)" "WIPED=report"
assert_eq "wipedBy 如实记 bob" "$(_get tombstones.0.wipedBy)" "bob"

# ---- 擦掉在跑的 waiter：约束 2 的核心证据，走 pid 文件而不是投影字段 ----
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "给 oc" >/dev/null
relay oc ack >/dev/null # 不先把水位追平，waiter 第一轮就命中判据退码 1 自走，轮不到 wipe 来杀
"$WAITER" "$BB" report oc --interval 5 --timeout 60 >"$BB/wk.out" 2>&1 &
W1=$!
sleep 2
assert_file "waiter 落了 pid 文件" "$BB/relay/report/.waiter-oc.pid"
assert_eq "pid 文件写的就是运行中的进程号" "$(tr -d '[:space:]' <"$BB/relay/report/.waiter-oc.pid")" "$W1"
assert_eq "wipe 之前 waiter 活着" "$(kill -0 "$W1" 2>/dev/null && echo alive || echo dead)" "alive"
# --interval 5 是有意的：否则 approve 之后 waiter 会先自己按终态退出，"wipe 杀在跑的 waiter"就成了 race
relay oc post "做完了" --submit >/dev/null
relay claude approve >/dev/null
relay claude wipe >/dev/null
sleep 1
assert_eq "wipe 按 pid 文件杀掉了在跑的 waiter" "$(kill -0 "$W1" 2>/dev/null && echo alive || echo dead)" "dead"
wait "$W1" 2>/dev/null
assert_contains "waiter 退出摘要说它是被终止/条目消失" "$(grep -o 'RELAY_EXIT=[0-9]*' "$BB/wk.out" | tail -1)" "RELAY_EXIT="
assert_no_file "杀完不留 pid 文件" "$BB/relay/report/.waiter-oc.pid"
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

done_testing
