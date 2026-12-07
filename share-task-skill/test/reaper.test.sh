#!/usr/bin/env bash
# reaper.test.sh — scripts/reaper.sh 的回收判据、号头保护与"绝不越界"约束
# 契约（本文件钉住的部分，设计出处 = 2026-12-07 会话评审结论）：
#   1. 时钟一律可注入（--now），测试里用 touch -t 造龄，绝不 sleep
#   2. done/failed 按 **mtime** 计龄；queue 的 TTL 按 JSON 内 **timestamp**（与 consume 的滞留口径同源）
#   3. **号头保护**：一个 topic 里 id 最大的那个消息文件永远不单独删 —— produce.sh 的 maxId 是从
#      queue/done/failed 三目录现扫的，删掉号头会让号回退，之后新消息撞上别处残留的同名文件
#      就是覆盖未投递消息。整目录回收时号头随目录一起消失（三目录同灭，号从头开始是安全的）。
#   4. queue 到期 → **移入 failed/ 并 touch**（死信时钟从死亡时刻起算），不直接 rm
#   5. 摘要只在"不被 index.logs ∪ 任何 topic 的 queue/done/failed 引用"且超期时删
#   6. 垃圾只认形状：queue/.tmp.*（够老才删，避免打断并发写入）、.watcher-state.tmp.*、.DS_Store
#   7. 永不动 index.json / relay.json / relay/（§四 隔离口径，用整树指纹钉）
#   8. --dry-run 一字节不动，只把计划打到 stderr
#   9. 非法 topic 目录名（含 / 或以点开头）→ WARN 跳过，不删其中任何文件
#  10. 幂等：连跑两次，第二次零动作
#  11. 消息体解析不了 → WARN + 本轮跳过摘要回收（"无引用"证不出就不删）；死信搬运原样 rename，
#      绝不把读不懂的字节改写成标注
#  12. 夹具形状 == produce.sh 真实形状（数字 id、带目录的 summaryFile、无冒号时区）
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; . "$ROOT/test/helpers.sh"; setup_bb

REAPER="$ROOT/scripts/reaper.sh"
NOW="2026-12-07T12:00:00+0800"
# touch -t 的 202611010900 之类，按"距 --now 多少天"造龄（本文件只需要 3 个龄档）
OLD_TS=202601010900   # ~340 天前
MID_TS=202611200900   # ~17 天前
FRESH_TS=202612060900 # ~1 天前
LIVE_TS=202612071150  # 距 --now 仅 10 分钟：模拟"有人正在写"的临时文件

# id 必须是**数字字面量**（口径同 produce.sh:114-116 的 message.id = number）：
# 写成 000000001 是非法 JSON（前导零），会把"解析失败"的分支误当成主路径来测。
_mkmsg() { # <topic> <dir> <id> <summaryFile> <jsonTs>
  local d="$BB/topics/$1/$2"; mkdir -p "$d"
  printf '{"id":%d,"topic":"%s","token":"%s","source":"web","recipient":"%s","action":"set","summaryFile":"%s","timestamp":"%s"}\n' \
    "$((10#$3))" "$1" "${1%%.*}" "${1#*.}" "$4" "$5" > "$d/$3.json"
}
_age() { touch -t "$2" "$1"; }
_ids_in() { ls -A "$BB/topics/$1/$2" 2>/dev/null | tr '\n' ',' | sed 's/,$//'; }
# 整树指纹（与 guard.test.sh 同法，node 内置 crypto）：证明 reaper 没顺手改不该改的文件
_tree_sum() {
  node -e '
    const fs=require("fs"),P=require("path"),c=require("crypto"),root=process.argv[1];
    const walk=(d,pre)=>{const out=[];for(const n of fs.readdirSync(d).sort()){
      const rel=pre?pre+"/"+n:n,f=P.join(d,n);
      if(fs.statSync(f).isDirectory()){out.push("D "+rel);out.push.apply(out,walk(f,rel));}
      else{out.push("F "+rel+" "+fs.readFileSync(f,"utf8"));}}return out;};
    console.log(c.createHash("sha256").update(walk(root,"").join("\n")).digest("hex").slice(0,16));' "$1";
}
run() { bash "$REAPER" "$BB" --now "$NOW" "$@" 2>/tmp/reaper.err; }

# ================================================================= 1. done/ 按 mtime 老化
setup_bb
printf '%s\n' 'x' > "$BB/index.json"; _age "$BB/index.json" "$FRESH_TS"
_mkmsg report.claude done 000000001 "report/web/2026-11-20-090000.md" "2026-11-20T09:00:00+0800"
_mkmsg report.claude done 000000002 "report/web/2026-11-20-090000.md" "2026-11-20T09:00:00+0800"
_age "$BB/topics/report.claude/done/000000001.json" "$MID_TS"
_age "$BB/topics/report.claude/done/000000002.json" "$FRESH_TS"
run --archive-days 14 >/dev/null
assert_eq "done/ 超 14d 的号头被保、非号头删除" "$(_ids_in report.claude done)" "000000002.json"

# 号头保护的另一半：超期的是号头本身 → 不许删（否则 produce 重号）
setup_bb
_mkmsg report.claude done 000000007 "report/web/a.md" "2026-11-20T09:00:00+0800"
_age "$BB/topics/report.claude/done/000000007.json" "$OLD_TS"
run --archive-days 14 >/dev/null
assert_file "号头（最高 id）即便超期也不删" "$BB/topics/report.claude/done/000000007.json"

# ================================================================= 2. failed/ 死信老化 + 时钟起点
setup_bb
_mkmsg report.claude failed 000000003 "report/web/a.md" "2026-11-20T09:00:00+0800"
_mkmsg report.claude failed 000000004 "report/web/a.md" "2026-11-20T09:00:00+0800"
_mkmsg report.claude queue 000000005 "report/web/a.md" "2026-11-20T09:00:00+0800" # 号头在这里
_age "$BB/topics/report.claude/failed/000000003.json" "$OLD_TS"
_age "$BB/topics/report.claude/failed/000000004.json" "$MID_TS"
run --dlq-days 90 >/dev/null
assert_eq "failed/ 超 90d 删除，未超期保留" "$(_ids_in report.claude failed)" "000000004.json"

# ================================================================= 3. queue TTL → 死信（不直接删）
setup_bb
_mkmsg report.claude queue 000000001 "report/web/a.md" "2026-01-01T09:00:00+0800" # JSON 里 340 天
_mkmsg report.claude queue 000000002 "report/web/a.md" "2026-11-20T09:00:00+0800" # 17 天
_mkmsg report.claude queue 000000003 "report/web/a.md" "2026-12-06T09:00:00+0800" # 1 天，兼号头
run --queue-days 30 >/dev/null
assert_eq "queue 超 30d 移入 failed/" "$(_ids_in report.claude failed)" "000000001.json"
assert_eq "未超期的留在 queue（含号头）" "$(_ids_in report.claude queue)" "000000002.json,000000003.json"
assert_contains "死信记录带上死因" "$(cat "$BB/topics/report.claude/failed/000000001.json")" "ttl-expired"
# 死信时钟从死亡时刻起算：老 JSON timestamp 不该让它立刻满足 dlq-days 90
run --dlq-days 90 >/dev/null
assert_file "刚死信的消息不被同批按 90d 清掉" "$BB/topics/report.claude/failed/000000001.json"

# TTL 关闭态：不给 --queue-days 时，queue 一律不动
setup_bb
_mkmsg report.claude queue 000000001 "report/web/a.md" "2026-01-01T09:00:00+0800"
run >/dev/null
assert_file "缺省不给 --queue-days 时未读消息不被动" "$BB/topics/report.claude/queue/000000001.json"

# ================================================================= 4. 垃圾文件
setup_bb
mkdir -p "$BB/topics/report.claude/queue"
printf '{}' > "$BB/topics/report.claude/queue/.tmp.12345.1700000000000"
printf '{}' > "$BB/topics/report.claude/queue/.tmp.99999.1700000099999"
_age "$BB/topics/report.claude/queue/.tmp.12345.1700000000000" "$MID_TS"
_age "$BB/topics/report.claude/queue/.tmp.99999.1700000099999" "$LIVE_TS"
printf 'junk' > "$BB/topics/.DS_Store"
printf 'junk' > "$BB/report/.DS_Store" 2>/dev/null || { mkdir -p "$BB/report"; printf 'junk' > "$BB/report/.DS_Store"; }
printf 'stale' > "$BB/.watcher-state.tmp.4242"; _age "$BB/.watcher-state.tmp.4242" "$MID_TS"
run >/dev/null
assert_no_file "queue 里的陈旧 .tmp.* 被清" "$BB/topics/report.claude/queue/.tmp.12345.1700000000000"
assert_file "1h 内的 .tmp.* 视为并发写入中，不动" "$BB/topics/report.claude/queue/.tmp.99999.1700000099999"
assert_no_file ".DS_Store 清掉（实测占黑板 56% 字节）" "$BB/topics/.DS_Store"
assert_no_file "陈旧 .watcher-state.tmp.* 清掉" "$BB/.watcher-state.tmp.4242"

# ================================================================= 5. 摘要回收与引用面
setup_bb
mkdir -p "$BB/report/web" "$BB/report/claude"
printf 'A' > "$BB/report/web/referenced.md"
printf 'B' > "$BB/report/web/orphan.md"; _age "$BB/report/web/orphan.md" "$OLD_TS"
printf 'C' > "$BB/report/claude/in-logs.md"
_age "$BB/report/web/referenced.md" "$OLD_TS"
printf '%s\n' '{"blackboard":"'"$BB"'","tasks":{"report":{"web":{"status":"set","logs":["in-logs.md"],"created":"","updated":""},"claude":{"status":"set","logs":["claude/x.md"],"created":"","updated":""}}}}' > "$BB/index.json"
_age "$BB/report/claude/in-logs.md" "$OLD_TS"
_mkmsg report.claude queue 000000009 "report/web/referenced.md" "2026-12-06T09:00:00+0800"
run --summary-days 90 >/dev/null
assert_file "仍被 queue 引用的摘要不删" "$BB/report/web/referenced.md"
assert_file "仍被 index.logs 引用的摘要不删" "$BB/report/claude/in-logs.md"
assert_no_file "零引用且超期的摘要回收" "$BB/report/web/orphan.md"

# ================================================================= 6. 空骨架目录 GC
setup_bb
_mkmsg report.claude queue 000000001 "report/web/a.md" "2026-12-06T09:00:00+0800"
mkdir -p "$BB/topics/dead.claude/queue" "$BB/topics/dead.claude/failed" "$BB/topics/dead.claude/done"
_age "$BB/topics/dead.claude" "$OLD_TS"
run --topic-days 30 >/dev/null
assert_no_file "三目录全空且够老的孤儿 topic 整目录回收" "$BB/topics/dead.claude"
assert_file "queue 非空的 topic 不动" "$BB/topics/report.claude/queue/000000001.json"

# ================================================================= 7. --dry-run 零副作用
setup_bb
_mkmsg report.claude done 000000001 "report/web/a.md" "2026-11-20T09:00:00+0800"
_mkmsg report.claude queue 000000002 "report/web/a.md" "2026-01-01T09:00:00+0800"
mkdir -p "$BB/topics/report.claude/queue"; printf '{}' > "$BB/topics/report.claude/queue/.tmp.7.7"
_age "$BB/topics/report.claude/queue/.tmp.7.7" "$MID_TS"
BEFORE="$(_tree_sum "$BB")"
run --dry-run --archive-days 14 --queue-days 30 >/dev/null
assert_eq "--dry-run 整树指纹不变" "$(_tree_sum "$BB")" "$BEFORE"
assert_contains "--dry-run 把计划打到 stderr" "$(cat /tmp/reaper.err)" "DRY"

# ================================================================= 8. 隔离面：index.json / relay/ 一字不动
setup_bb
printf '%s\n' '{"blackboard":"'"$BB"'","tasks":{"report":{"web":{"status":"set","logs":["a.md"],"created":"","updated":""}}}}' > "$BB/index.json"
mkdir -p "$BB/relay/report/log"; printf '{"keep":1}' > "$BB/relay/report/log/000000001.json"
printf '%s\n' '{"relays":{}}' > "$BB/relay.json"
_age "$BB/index.json" "$MID_TS"; _age "$BB/relay.json" "$MID_TS"
IDX_BEFORE="$(cat "$BB/index.json")"
_mkmsg report.claude done 000000001 "report/web/a.md" "2026-11-20T09:00:00+0800"
_age "$BB/topics/report.claude/done/000000001.json" "$MID_TS"
run --archive-days 14 --summary-days 3 >/dev/null
assert_eq "index.json 内容未被改写" "$(cat "$BB/index.json")" "$IDX_BEFORE"
assert_file "relay/ 命名空间不受影响" "$BB/relay/report/log/000000001.json"
assert_file "relay.json 不受影响" "$BB/relay.json"

# ================================================================= 9. 非法 topic 名只 WARN 不动手
setup_bb
mkdir -p "$BB/topics"; mv_ok=1
if mkdir "$BB/topics/bad*name.claude" 2>/dev/null; then
  mkdir -p "$BB/topics/bad*name.claude/done"
  printf '{"id":1,"timestamp":"2026-11-20T09:00:00+0800","summaryFile":"../../etc/passwd"}' \
    > "$BB/topics/bad*name.claude/done/000000001.json"
  _age "$BB/topics/bad*name.claude/done/000000001.json" "$MID_TS"
  run --archive-days 14 >/dev/null
  assert_file "非法 topic 名里的文件不被删" "$BB/topics/bad*name.claude/done/000000001.json"
  assert_contains "非法 topic 名有 WARN" "$(cat /tmp/reaper.err)" "WARN"
else
  assert_eq "非法 topic 名里的文件不被删" "无法创建含星号的目录名（文件系统限制）" "skipped-when-unsupported"
fi

# ================================================================= 10. 幂等 + 空黑板
setup_bb
_mkmsg report.claude done 000000001 "report/web/a.md" "2026-11-20T09:00:00+0800"
_mkmsg report.claude done 000000002 "report/web/a.md" "2026-11-20T09:00:00+0800"
_age "$BB/topics/report.claude/done/000000001.json" "$MID_TS"
_age "$BB/topics/report.claude/done/000000002.json" "$MID_TS"
run --archive-days 14 >/dev/null; A="$(_ids_in report.claude done)"
run --archive-days 14 >/dev/null; B="$(_ids_in report.claude done)"
assert_eq "第二次跑零动作（幂等）" "$B" "$A"

setup_bb
if bash "$REAPER" "$BB" --now "$NOW" >/dev/null 2>&1; then
  assert_eq "空黑板（无 topics/）退码 0" "ok" "ok"
else
  assert_eq "空黑板（无 topics/）退码 0" "exit=$?" "0"
fi

# ================================================================= 11. 缺黑板参数
if bash "$REAPER" >/dev/null 2>&1; then
  assert_eq "缺参数时非零退出" "zero" "nonzero"
else
  assert_eq "缺参数时非零退出" "nonzero" "nonzero"
fi

# ================================================================= 12. 消息体读不出 → 宁晚不误
setup_bb
_mkmsg report.claude queue 000000002 "report/web/a.md" "2026-12-06T09:00:00+0800"
_mkmsg report.claude queue 000000003 "report/web/a.md" "2026-12-06T09:00:00+0800" # 号头
printf '%s\n' '{"id":000000001,broken' > "$BB/topics/report.claude/queue/000000001.json"
_age "$BB/topics/report.claude/queue/000000001.json" "$MID_TS" # 17d > TTL 14d，按 mtime 回退计龄
mkdir -p "$BB/report/web"; printf 'S' > "$BB/report/web/orphan.md"; _age "$BB/report/web/orphan.md" "$OLD_TS"
run --queue-days 14 --summary-days 90 >/dev/null
assert_contains "消息体解析不了要 WARN" "$(cat /tmp/reaper.err)" "不是合法 JSON"
assert_file "引用面不完整时摘要一律不删（漏删可补，误删不可逆）" "$BB/report/web/orphan.md"
assert_eq "读不懂的消息照样进死信" "$(_ids_in report.claude failed)" "000000001.json"
assert_contains "死信搬运保留原始字节，不改写" "$(cat "$BB/topics/report.claude/failed/000000001.json")" "broken"
assert_not_contains "解析不了时不臆造 deadReason 标注" "$(cat "$BB/topics/report.claude/failed/000000001.json")" "deadReason"

# ================================================================= 13. 真实黑板形状（produce.sh 的字段口径）
setup_bb
# produce.sh 写的是数字 id + 带目录的 summaryFile + 无冒号时区；这里按它的形状造一份，
# 防止 reaper 只对自己的测试夹具成立（12 节之前测到的解析失败，正是夹具与真实形状不一致暴露的）
mkdir -p "$BB/topics/smartpark.backend/queue" "$BB/smartpark/backend"
printf '{"id":7,"topic":"smartpark.backend","token":"smartpark","source":"advisor","recipient":"backend","action":"set","summaryFile":"smartpark/backend/2026-11-20-090000.md","timestamp":"2026-11-20T09:00:00+0800"}\n' \
  > "$BB/topics/smartpark.backend/queue/000000007.json"
printf 'M\n' > "$BB/smartpark/backend/2026-11-20-090000.md"
run --queue-days 14 --summary-days 90 >/dev/null
assert_file "被真实形状消息引用的摘要不删" "$BB/smartpark/backend/2026-11-20-090000.md"
assert_eq "未超 TTL 的消息留在 queue" "$(_ids_in smartpark.backend queue)" "000000007.json"

rm -f /tmp/reaper.err
done_testing
