#!/usr/bin/env bash
# relay.test.sh — Task 1：join 的身份回报、事件溯源写入、命名空间隔离、并发取号不丢流痕
#                — Task 2：post/submit 交柄、写侧持柄校验、拒绝时日志与投影零新增
#                — Task 2 修复 round 1：并发 post 入库、残缺 turn 的 fail-closed、终态/self_delivery/
#                  WARN/退出码等已实现出口的断言、拒绝后的空目录零残留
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
# ---- Task 2: post / submit ----
# 投影条目取值元组，用于证明"被拒的写请求连投影都不动"：
# 除 status/turn/seq/round 外还钉 updatedAt 与各方水位，否则"只 bump 了 updatedAt"或
# "只推进了别人 lastSeenSeq"这类回归会照样绿
_proj() { node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).relays.report;const ps=Object.keys(j.participants).sort().map(k=>j.participants[k].lastSeenSeq);console.log([j.status,j.turn,j.seq,j.round,j.updatedAt].concat(ps).join("|"))' "$BB/relay.json"; }
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
out="$(relay claude post "需 GET /api/list?kw=")"; assert_contains "post 交柄给 oc" "$out" "TURN=oc"
assert_contains "post 进 handoff" "$out" "STATUS=handoff"
assert_contains "轮次计一次" "$out" "ROUND=1"
# msg 记录同样受 §五 统一 9 键约束：缺键/多键都会先被上面两条既有断言打红
assert_eq "msg 记录 = 统一 9 键" "$(_log_keys "$BB/relay/report/log/000000003.json")" "actor,at,from,kind,round,seq,text,to,to_status"
assert_eq "msg 记录取值（from=变更前 status）" "$(_log_vals "$BB/relay/report/log/000000003.json")" "oc|需 GET /api/list?kw=|running|handoff|1|||"
_after_handoff="$(_proj)"
out="$(relay claude post "抢柄")"; assert_contains "非持柄方被拒" "$out" "ERR=not_your_turn"
assert_eq "拒绝不产生流痕" "$(ls "$BB/relay/report/log" | wc -l | tr -d ' ')" "3"
assert_eq "拒绝不改投影" "$(_proj)" "$_after_handoff"
out="$(relay oc post "接口就绪" --submit)"; assert_contains "submit 转终验" "$out" "STATUS=verifying"
assert_contains "submit 交柄给 verifier" "$out" "TURN=claude"
assert_eq "submit 记录取值（to=verifier / round 再 +1）" "$(_log_vals "$BB/relay/report/log/000000004.json")" "claude|接口就绪|handoff|verifying|2|||"
assert_no_file "post 仍释放锁" "$BB/relay/report/.lock"
# 多方（≥3）语义：缺省轮流没有正确答案，--to 必填（设计 §十一）
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null; relay qoder join >/dev/null
out="$(relay claude post "三方缺省收件人")"; assert_contains "≥3 方缺省 --to 被拒" "$out" "ERR=to_required"
out="$(relay claude post "乱投" --to nobody)"; assert_contains "--to 非参与方被拒" "$out" "ERR=no_such_participant:nobody"
assert_eq "≥3 方被拒同样零流痕" "$(ls "$BB/relay/report/log" | wc -l | tr -d ' ')" "3"
out="$(relay claude post "显式交 oc" --to oc)"; assert_contains "≥3 方显式 --to 可交柄" "$out" "TURN=oc"
assert_contains "≥3 方交柄后进 handoff" "$out" "STATUS=handoff"
# 正文以 -- 开头（贴命令行参数的常见情形）不能被当未知选项吃掉；--to 必须排在 -- 之前
out="$(relay oc post --to claude -- "--max-rounds 没透传")"; assert_contains "-- 结束选项解析" "$out" "TURN=claude"
assert_eq "-- 后的正文原样入痕" "$(_log_vals "$BB/relay/report/log/000000005.json")" "claude|--max-rounds 没透传|handoff|handoff|2|||"
# 入参/守卫类拒绝一律零写入：条目不存在时既不留投影也不留日志区（§九 守卫顺序第 1 条）
setup_bb
out="$(relay claude post "没人加入过")"; assert_contains "无条目时拒绝" "$out" "ERR=no_entry"
assert_no_file "无条目时不建投影" "$BB/relay.json"
assert_no_file "无条目时不建流痕" "$BB/relay/report/log"
assert_no_file "无条目时不留空目录" "$BB/relay/report"
assert_eq "无条目时黑板零残留" "$(ls -A "$BB" | wc -l | tr -d ' ')" "0"
# ---- Task 2 修复 round 1（评审发现）----
# 持柄/轮次/状态/seq 元组（不含 updatedAt），用于并发与残缺投影现场的绝对值断言
_held() { node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).relays.report;console.log([j.turn,j.status,j.seq,j.round].join(" "))' "$BB/relay.json"; }
_log_count() { ls "$BB/relay/report/log" | wc -l | tr -d ' '; }
# 手工改投影 —— 设计 §十三 item 6 明确认可的损坏手段
_set_status() { node -e 'const fs=require("fs"),f=process.argv[1],j=JSON.parse(fs.readFileSync(f,"utf8"));j.relays.report.status=process.argv[2];fs.writeFileSync(f,JSON.stringify(j,null,2)+"\n")' "$BB/relay.json" "$1"; }
_drop_turn() { node -e 'const fs=require("fs"),f=process.argv[1],j=JSON.parse(fs.readFileSync(f,"utf8"));delete j.relays.report.turn;fs.writeFileSync(f,JSON.stringify(j,null,2)+"\n")' "$BB/relay.json"; }
# 必修：--submit 的收件人恒为 verifier，而 §十五 规定发起方默认兼任 verifier，
# 于是"持柄的终验方 submit"= 把柄交给自己 + 隐含 ack 掉自己那条留言 → §六 判据永不命中（静默停滞）
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
_before="$(_proj)"
out="$(relay claude post "我这侧做完了" --submit)"; rc=$?
assert_contains "终验方持柄时 submit 被拒" "$out" "ERR=self_delivery"
assert_eq "终验方持柄时 submit 退出码 1" "$rc" "1"
assert_eq "终验方持柄时 submit 零流痕" "$(_log_count)" "2"
assert_eq "终验方持柄时 submit 不改投影" "$(_proj)" "$_before"
assert_contains "被拒后显式 --to 交柄可行" "$(relay claude post "我这侧做完了，oc 接手" --to oc)" "TURN=oc"
assert_contains "由对方 submit 才真正转 verifying" "$(relay oc post "接口就绪" --submit)" "STATUS=verifying"
# Minor 1：normalizeEntry 会把缺失的 turn 兜底成调用方，故持柄校验必须用原始 turn 判定（fail-closed）
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
_drop_turn
assert_contains "缺 turn 时调用方也被拒" "$(relay claude post "残缺投影也敢接")" "ERR=not_your_turn"
assert_contains "缺 turn 时换平台同样被拒" "$(relay oc post "残缺投影也敢接")" "ERR=not_your_turn"
assert_eq "缺 turn 时零流痕" "$(_log_count)" "2"
assert_no_file "缺 turn 时不留锁" "$BB/relay/report/.lock"
# Minor 2（§十三 item 11）：并发 post 真不丢写。同平台两个会话都自认持柄，
# 锁内重读投影 → 赢家落 1 条 msg，输家必吃 not_your_turn 且不得覆盖 turn/round
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "会话A" >"$BB/pa" 2>"$BB/pa.err" &
pa_pid=$!
relay claude post "会话B" >"$BB/pb" 2>"$BB/pb.err" &
pb_pid=$!
ok=0
if wait "$pa_pid"; then ok=$((ok + 1)); fi
if wait "$pb_pid"; then ok=$((ok + 1)); fi
out="$(cat "$BB/pa" "$BB/pb")"
assert_eq "并发 post 只有一方成功" "$ok" "1"
assert_contains "并发 post 赢家正常交柄" "$out" "POSTED=3 TURN=oc"
assert_contains "并发 post 输家吃到 not_your_turn" "$out" "ERR=not_your_turn"
assert_eq "并发 post 只落 1 条 msg" "$(_log_count)" "3"
assert_eq "并发 post seq 连续无重复" "$(node -e 'const fs=require("fs"),d=process.argv[1];console.log(fs.readdirSync(d).map(f=>JSON.parse(fs.readFileSync(d+"/"+f,"utf8")).seq).sort((a,b)=>a-b).join(" "))' "$BB/relay/report/log")" "1 2 3"
assert_eq "并发 post 输家不覆盖 turn/round" "$(_held)" "oc handoff 3 1"
assert_eq "并发 post 子进程 stderr 干净" "$(cat "$BB/pa.err" "$BB/pb.err" | wc -c | tr -d ' ')" "0"
assert_no_file "并发 post 不留锁" "$BB/relay/report/.lock"
# Minor 3：已实现却零断言的出口 —— 拒绝路径 rc/通道、self_delivery、terminal、submit 带 --to 的 WARN
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "先留一条痕" >/dev/null
out="$(relay claude post "抢柄" 2>"$BB/rej.err")"; rc=$?
assert_eq "拒绝路径退出码 1" "$rc" "1"
assert_eq "拒绝路径不写 stderr" "$(wc -c <"$BB/rej.err" | tr -d ' ')" "0"
assert_contains "拒绝路径 ERR 走 stdout" "$out" "ERR=not_your_turn"
assert_contains "拒绝路径仍回显当前持柄方" "$out" "TURN=oc"
assert_contains "显式 --to 自己被拒" "$(relay oc post "自问自答" --to oc)" "ERR=self_delivery"
assert_eq "self_delivery 零流痕" "$(_log_count)" "3"
_set_status approved
assert_contains "终态拒绝优先于持柄校验" "$(relay claude post "复活")" "ERR=terminal"
assert_eq "terminal 零流痕" "$(_log_count)" "3"
_set_status running
out="$(relay oc post "接口就绪" --submit --to qoder 2>"$BB/warn.err")"
assert_contains "submit 带 --to 只 WARN" "$(cat "$BB/warn.err")" "WARN: --submit 的收件人恒为 verifier(claude)"
assert_contains "submit 带 --to 仍交给 verifier" "$out" "TURN=claude"
assert_contains "submit 带 --to 仍进 verifying" "$out" "STATUS=verifying"
assert_eq "submit 带 --to 不多产流痕" "$(_log_count)" "4"
assert_eq "WARN 只写一行" "$(wc -l <"$BB/warn.err" | tr -d ' ')" "1"
# Minor 4：1 方（根本没人可发）与 ≥3 方（没有正确答案）不再共用 to_required
setup_bb; relay claude join >/dev/null
assert_contains "单方省 --to 报 no_peer" "$(relay claude post "只有我一个人")" "ERR=no_peer"
assert_contains "no_peer 带参与方计数" "$(relay claude post "只有我一个人")" "PARTICIPANTS=1"
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null; relay qoder join >/dev/null
assert_contains "≥3 方省 --to 仍是 to_required" "$(relay claude post "三方缺省收件人")" "ERR=to_required"
assert_contains "to_required 带参与方计数" "$(relay claude post "三方缺省收件人")" "PARTICIPANTS=3"
# ---- Task 3 Step 0：Task 2 复审遗留的 3 条硬化项 ----
# 投影 turn 的原始值（缺失回报 "-"）：join 侧 fail-closed 要钉的是"投影里到底有没有 turn"，
# 而不是 join 回显了什么——回显可以骗人，投影才是下一个动词读到的东西
_turn_raw() { node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).relays.report;console.log(j.turn||"-")' "$BB/relay.json"; }
# 硬化 1：自旋等锁的竞争者，父目录被赢家放锁后 rmdir 掉，不得因此永久 ENOENT 假超时。
# 现场（无条目时两个进程同时 post）：双方都只会走 no_entry 拒绝 = 零写入，但赢家在
# release_lock 之后 rmdir relay/report/，输家此刻正睡在 0.1s 重试里，它下一轮 mkdir .lock
# 拿到的是 ENOENT，而 _dir_mtime 读不出来 → 不判陈旧 → 一路自旋到 LOCK_RETRIES 上限，
# 表现为一次虚假的「ERROR: 获取 relay 锁超时」（rc=1、耗时数十秒）。
setup_bb
relay claude post "并发都要被拒" >"$BB/rk1" 2>"$BB/rk1.err" &
k1=$!
relay claude post "并发都要被拒" >"$BB/rk2" 2>"$BB/rk2.err" &
k2=$!
rk1=0; wait "$k1" || rk1=$?
rk2=0; wait "$k2" || rk2=$?
assert_contains "拿到锁的一方走 no_entry" "$(cat "$BB/rk1")" "ERR=no_entry"
assert_contains "自旋的一方也走 no_entry（不得假锁超时）" "$(cat "$BB/rk2")" "ERR=no_entry"
assert_eq "自旋的一方退出码 1" "$rk2" "1"
assert_eq "拿到锁的一方退出码 1" "$rk1" "1"
assert_eq "并发拒绝双方都不写 stderr" "$(cat "$BB/rk1.err" "$BB/rk2.err" | wc -c | tr -d ' ')" "0"
assert_no_file "并发拒绝后不留空目录" "$BB/relay"
assert_no_file "并发拒绝后不建投影" "$BB/relay.json"
# 硬化 2：join 不得给缺 turn 的条目重铸 turn —— 否则手工损坏投影后任何平台 join 一次即夺柄，
# 且已加入方的重复 join 是幂等的（零流痕），这次夺取根本不被 rebuild 重放（Task 2 复审实测）
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "给 oc" >/dev/null
_drop_turn
assert_contains "缺 turn 时已加入方 join 回报无人持柄" "$(relay oc join)" "TURN=-"
assert_eq "缺 turn 时 join 不给投影补 turn" "$(_turn_raw)" "-"
assert_contains "缺 turn 时 join 后 post 仍被拒" "$(relay oc post "join 夺柄")" "ERR=not_your_turn"
assert_eq "缺 turn 时幂等 join 零流痕" "$(_log_count)" "3"
assert_contains "缺 turn 时新平台 join 也不持柄" "$(relay qoder join)" "TURN=-"
assert_eq "缺 turn 时新 join 仍留痕（登记本身合法）" "$(_log_count)" "4"
assert_eq "缺 turn 时新 join 后投影仍无 turn" "$(_turn_raw)" "-"
assert_contains "新 join 方 post 仍被拒" "$(relay qoder post "join 夺柄")" "ERR=not_your_turn"
assert_eq "缺 turn 时 join 不改 status/round" "$(node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).relays.report;console.log([j.status,j.round].join(" "))' "$BB/relay.json")" "handoff 1"
assert_no_file "缺 turn 时 join 不留锁" "$BB/relay/report/.lock"
# 硬化 3（§十三 item 11 的另一半）：证明 O_EXCL 取号的 EEXIST 碰撞重试分支真的会被执行，
# 而不是只看"最后没丢记录"。同平台并发 post 只调用一次 appendLog，永远进不了该分支：
# 两个正常 relay 进程先在 mkdir 锁上串行化，第二个进程探到的 maxLogSeq 已经含第一条。
# 手段是测试专用的：把 relay-core.cjs 复制一份到临时目录，sed 掉 appendLog 开头那行
# 「未持锁即写流痕」断言（否则两个写者会在锁上串行化、根本撞不上号），把"探号→写号"之间
# 的窗口加宽 50ms（真实机器上这个窗口本来就存在，只是纳秒级），并在 EEXIST 分支插入标记串，
# 然后让 post ∥ join 两个无锁写者同时取号。生产代码里没有任何跳过锁的开关或环境变量，
# 生产 core 的那行断言由下面第 3 条钉住；取号语句本身（flag:"wx" + EEXIST→seq+1）一字未改。
# 投影不在断言范围：故意去锁会让投影读-改-写互相覆盖，而那正是 mkdir 锁负责防的事（§五 步骤 1/3），
# 本探针只问"取号这一半会不会覆盖输家"。
probe_dir="$(mktemp -d "${TMPDIR:-/tmp}/relay-oexcl.XXXXXX")" || { echo "FATAL: mktemp -d 失败" >&2; exit 1; }
probe_core="$probe_dir/core.cjs"
sed -e '/existsSync(lockDir)/d' \
    -e 's|let seq = maxLogSeq() + 1;|let seq = maxLogSeq() + 1; { const t0 = Date.now(); while (Date.now() - t0 < 50) {} }|' \
    -e 's|if (e.code === "EEXIST") continue;|if (e.code === "EEXIST") { console.error("OEXCL_RETRY"); continue; }|' \
    "$ROOT/scripts/relay-core.cjs" >"$probe_core"
assert_eq "探针副本已去掉未持锁断言（否则两个写者会串行化）" "$(grep -c 'existsSync(lockDir)' "$probe_core")" "0"
assert_contains "探针副本已插入 EEXIST 标记（否则测不到分支）" "$(cat "$probe_core")" "OEXCL_RETRY"
assert_contains "探针副本已加宽探号→写号窗口（真实窗口只有纳秒级，不加宽基本撞不上）" "$(cat "$probe_core")" "while (Date.now() - t0 < 50)"
assert_contains "探针副本未改动取号 flag" "$(cat "$probe_core")" 'flag: "wx"'
assert_contains "生产 core 保留未持锁写流痕断言（不给生产开后门）" "$(cat "$ROOT/scripts/relay-core.cjs")" "未持锁即写流痕"
assert_contains "生产 core 保留未持锁写投影断言" "$(cat "$ROOT/scripts/relay-core.cjs")" "未持锁即写投影"
probe_ts="$(date +%Y-%m-%dT%H:%M:%S%z)"
markers=0
probe_round=0
while [ "$markers" -eq 0 ] && [ "$probe_round" -lt 8 ]; do
  probe_round=$((probe_round + 1))
  setup_bb
  relay claude join >/dev/null; relay oc join >/dev/null
  relay claude post "种一条" >/dev/null
  probe_err="$probe_dir/err.$probe_round"
  : >"$probe_err"
  node "$probe_core" "$BB" report oc post "无锁并发 post" "$probe_ts" 2>>"$probe_err" &
  w1=$!
  node "$probe_core" "$BB" report qoder join "$probe_ts" 2>>"$probe_err" &
  w2=$!
  wait "$w1" || true
  wait "$w2" || true
  markers=$((markers + $(grep -c 'OEXCL_RETRY' "$probe_err")))
done
assert_eq "post ∥ join 撞号时 O_EXCL 重试分支被命中（$probe_round 轮命中 $markers 次）" "$markers" "1"
assert_eq "post ∥ join 两条记录俱在" "$(_log_count)" "5"
assert_eq "post ∥ join seq 连续无重复（未被 rename 式覆盖）" "$(node -e 'const fs=require("fs"),d=process.argv[1];console.log(fs.readdirSync(d).map(f=>JSON.parse(fs.readFileSync(d+"/"+f,"utf8")).seq).sort((a,b)=>a-b).join(" "))' "$BB/relay/report/log")" "1 2 3 4 5"
assert_eq "post ∥ join 撞号后日志区无空文件" "$(node -e 'const fs=require("fs"),d=process.argv[1];console.log(fs.readdirSync(d).filter(f=>fs.statSync(d+"/"+f).size===0).length)' "$BB/relay/report/log")" "0"
rm -rf "$probe_dir"
assert_no_file "探针临时目录已清理" "$probe_dir"
done_testing
