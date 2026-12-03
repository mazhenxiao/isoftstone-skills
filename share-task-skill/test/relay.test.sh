#!/usr/bin/env bash
# relay.test.sh — Task 1：join 的身份回报、事件溯源写入、命名空间隔离、并发取号不丢流痕
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; . "$ROOT/test/helpers.sh"; setup_bb
out="$(relay claude join)"; assert_contains "join 回报身份" "$out" "JOINED=claude"
assert_contains "首条流痕 seq=1" "$out" "SEQ=1"
assert_file "投影已建" "$BB/relay.json"
assert_file "日志区已建" "$BB/relay/report/log/000000001.json"
out="$(relay oc join)"
assert_contains "双方参与" "$out" "PARTICIPANTS=2"
assert_contains "后来者不夺柄" "$out" "TURN=claude"
out="$(relay oc join)"
assert_contains "重复 join 幂等（不再写流痕）" "$out" "SEQ=2"
assert_contains "重复 join 不夺柄" "$out" "TURN=claude"
# 流痕键集合钉死（设计 §五）：所有记录统一 9 键；只有首次建条目的 join 额外带 turn/verifier/maxRounds
_log_keys() { node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(Object.keys(j).sort().join(","))' "$1"; }
_log_vals() { node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log([j.to,j.text,j.from,j.to_status,j.round,j.turn,j.verifier,j.maxRounds].join("|"))' "$1"; }
assert_eq "首建 join 记录 = 9 键 + turn/verifier/maxRounds" "$(_log_keys "$BB/relay/report/log/000000001.json")" "actor,at,from,kind,maxRounds,round,seq,text,to,to_status,turn,verifier"
assert_eq "后来 join 记录 = 统一 9 键（不带 turn/verifier/maxRounds）" "$(_log_keys "$BB/relay/report/log/000000002.json")" "actor,at,from,kind,round,seq,text,to,to_status"
assert_eq "首建 join 记录取值（to=自己/text 空/3 个额外键）" "$(_log_vals "$BB/relay/report/log/000000001.json")" "claude||running|running|0|claude|claude|12"
assert_eq "后来 join 记录取值（to=自己/text 空）" "$(_log_vals "$BB/relay/report/log/000000002.json")" "oc||running|running|0|||"
assert_no_file "不碰 index.json" "$BB/index.json"
assert_no_file "不碰 topics 队列" "$BB/topics"
# 投影坏了必须拒绝写入：按空投影覆盖会静默丢掉其他 token 的条目（§五 日志为准，恢复走 rebuild）
printf '{"version":1,"relays":{"other":{"turn":"x"}},"tombstones":[]} ### broken\n' > "$BB/relay.json"
out="$(relay qoder join 2>&1)"; rc=$?
assert_eq "损坏投影时 join 退出码 1" "$rc" "1"
assert_contains "损坏投影时报错指向 rebuild" "$out" "relay.json 已损坏"
assert_eq "损坏投影时不追加流痕" "$(ls "$BB/relay/report/log" | wc -l | tr -d ' ')" "2"
assert_contains "损坏投影时原文未被覆盖" "$(cat "$BB/relay.json")" "other"
assert_no_file "损坏退出仍释放锁" "$BB/relay/report/.lock"
setup_bb; relay claude join >/dev/null 2>&1 & relay oc join >/dev/null 2>&1 & wait
assert_eq "并发 join 不丢流痕" "$(ls "$BB/relay/report/log" | wc -l | tr -d ' ')" "2"
# ls 出来的文件名天然唯一，旧断言的 sort -u 永不可能失败：改成读记录里的 seq 字段判重
assert_eq "seq 无重复" "$(node -e 'const fs=require("fs"),d=process.argv[1];const s=fs.readdirSync(d).map(f=>JSON.parse(fs.readFileSync(d+"/"+f,"utf8")).seq);console.log(new Set(s).size)' "$BB/relay/report/log")" "2"
done_testing
