#!/usr/bin/env bash
# guard.test.sh — Task 3：check 介入判据（设计 §六 的唯一实现处）与 ack 水位推进
#                — check 的 stdout 是 Task 5 waiter 的退出码输入、Task 9 SKILL.md 的解析面，
#                  所以这里钉的不只是"判对没判对"，还有"键集合与取值形状"（契约一旦定死不再改形）
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; . "$ROOT/test/helpers.sh"; setup_bb

# 局部探针：test/helpers.sh 是受保护文件（只增不改），本 task 用到的读侧探针放在自己文件里
_log_count() { ls "$BB/relay/report/log" 2>/dev/null | wc -l | tr -d ' '; }
_stderr_bytes() { wc -c <"$1" | tr -d ' '; }
# 手工改投影 —— 设计 §十三 item 6 认可的损坏手段；running / 终态 / seq 说谎这些形状写侧到不了，
# 只能在此构造，属于合法的读侧降级测试（判据必须对"投影不干净"这件事表现确定）
_set_status() { node -e 'const fs=require("fs"),f=process.argv[1],j=JSON.parse(fs.readFileSync(f,"utf8"));j.relays.report.status=process.argv[2];fs.writeFileSync(f,JSON.stringify(j,null,2)+"\n")' "$BB/relay.json" "$1"; }
_set_proj_seq() { node -e 'const fs=require("fs"),f=process.argv[1],j=JSON.parse(fs.readFileSync(f,"utf8"));j.relays.report.seq=Number(process.argv[2]);fs.writeFileSync(f,JSON.stringify(j,null,2)+"\n")' "$BB/relay.json" "$1"; }
_has_key() { node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(Object.prototype.hasOwnProperty.call(j.relays.report.participants,process.argv[2]))' "$BB/relay.json" "$1"; }
# 改写尾部流痕：reject 动词要到 Task 4 才存在，而 §六 判据的尾记录分支现在就得钉住
_patch_tail() { node -e 'const fs=require("fs"),P=require("path"),d=process.argv[1];const ns=fs.readdirSync(d).filter(function(n){return /^[0-9]{9}\.json$/.test(n)}).sort();const f=P.join(d,ns[ns.length-1]);const j=JSON.parse(fs.readFileSync(f,"utf8"));j.kind=process.argv[2];j.to=process.argv[3];fs.writeFileSync(f,JSON.stringify(j,null,2)+"\n")' "$BB/relay/report/log" "$1" "$2"; }
# 整棵黑板的指纹（node 内置 crypto，零第三方依赖）：目录也计入，证明 check 一个字节、一个目录都不动
_tree_sum() { node -e 'const fs=require("fs"),P=require("path"),c=require("crypto"),root=process.argv[1];const walk=function(d,pre){const out=[];for(const n of fs.readdirSync(d).sort()){const rel=pre?pre+"/"+n:n,f=P.join(d,n);if(fs.statSync(f).isDirectory()){out.push("D "+rel);out.push.apply(out,walk(f,rel));}else{out.push("F "+rel+" "+fs.readFileSync(f,"utf8"));}}return out;};console.log(c.createHash("sha256").update(walk(root,"").join("\n")).digest("hex").slice(0,16));' "$BB"; }
# check 键集合（Task 5/9 假设"每次调用 10 键全在"，缺值用空串/0 占位）
_missing_keys() {
  local miss="" k
  for k in PENDING REASON MAX_SEQ MY_SEQ TURN STATUS TAIL_KIND TAIL_TO ROUND MAX_ROUNDS; do
    case "$1" in
    *"$k="*) : ;;
    *) miss="$miss $k" ;;
    esac
  done
  printf '%s\n' "${miss# }"
}

# ---- brief Step 1 原文（逐字采用；外层大括号只是把这段的 stderr 收进文件，
#      免得损坏投影场景必然打出的 WARN 行污染 test/run.sh 的批注输出）----
brief_err="${BB}/brief.err" # 块内首行就是 setup_bb，会换掉 BB，收集路径必须先钉住
{
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "给 oc" >/dev/null
assert_contains "oc 该动手"   "$(relay oc check)"   "PENDING=1"
assert_contains "oc 知道原因"  "$(relay oc check)"  "REASON=new_msg"
assert_contains "claude 不该动" "$(relay claude check)" "PENDING=0"
assert_contains "claude 原因是非持柄" "$(relay claude check)" "REASON=not_my_turn"
relay oc ack >/dev/null
assert_contains "ack 后无新流痕" "$(relay oc check)" "REASON=no_new"
printf 'broken{' > "$BB/relay.json"
assert_contains "投影损坏不崩" "$(relay oc check; echo rc=$?)" "rc=0"
assert_contains "损坏时按缺失降级" "$(relay oc check)" "REASON=missing"
} 2>"$brief_err"
assert_contains "brief 现场的损坏投影给了 WARN" "$(cat "$brief_err")" "WARN=projection_unreadable"
assert_eq "brief 现场两次降级 check 共两行 WARN" "$(wc -l <"$brief_err" | tr -d ' ')" "2"
# ---- 输出契约：单行 10 键、顺序与取值逐字钉死 ----
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "给 oc" >/dev/null
out="$(relay oc check)"
assert_eq "check 10 键齐全（持柄方视角）" "$(_missing_keys "$out")" ""
assert_eq "check 只输出一行" "$(printf '%s\n' "$out" | wc -l | tr -d ' ')" "1"
assert_eq "check 整行形状（该我动手）" "$out" \
  "PENDING=1 REASON=new_msg MAX_SEQ=3 MY_SEQ=2 TURN=oc STATUS=handoff TAIL_KIND=msg TAIL_TO=oc ROUND=1 MAX_ROUNDS=12"
assert_eq "check 整行形状（非持柄方视角）" "$(relay claude check)" \
  "PENDING=0 REASON=not_my_turn MAX_SEQ=3 MY_SEQ=3 TURN=oc STATUS=handoff TAIL_KIND=msg TAIL_TO=oc ROUND=1 MAX_ROUNDS=12"
assert_contains "未 join 的平台也能判（水位按 0 计）" "$(relay qoder check)" "PENDING=0 REASON=not_my_turn MAX_SEQ=3 MY_SEQ=0"
# check 是纯只读：不加锁、不写盘、不碰别人的锁（Task 5 每 5s 调一次，任何写入都是并发事故）
_before="$(_tree_sum)"
mkdir "$BB/relay/report/.lock"
out="$(relay oc check)"; c_rc=$?
assert_contains "别人持锁时 check 照样出判据（不等锁）" "$out" "PENDING=1"
assert_eq "别人持锁时 check 退出码 0" "$c_rc" "0"
assert_file "check 不碰别人的锁" "$BB/relay/report/.lock"
rmdir "$BB/relay/report/.lock"
assert_eq "check 不改黑板一个字节（含目录）" "$(_tree_sum)" "$_before"
relay oc check >/dev/null 2>"$BB/c.err"
assert_no_file "check 不自建锁目录" "$BB/relay/report/.lock"
assert_eq "check 正常路径不写 stderr" "$(_stderr_bytes "$BB/c.err")" "0"
# ---- §六 各短路分支 ----
# 条目不存在（未配置 / 已 wipe）：REASON=missing 且必须安静（waiter 常态轮询它）
setup_bb
relay oc check >"$BB/miss.out" 2>"$BB/miss.err"; miss_rc=$?
assert_eq "无条目 → check 退出码 0（不崩）" "$miss_rc" "0"
assert_contains "无条目 REASON=missing" "$(cat "$BB/miss.out")" "REASON=missing"
assert_contains "无条目 PENDING=0" "$(relay oc check)" "PENDING=0 REASON=missing"
assert_contains "无条目时数值键占位" "$(relay oc check)" "MAX_SEQ=0 MY_SEQ=0 TURN=- STATUS=-"
assert_eq "无条目时 10 键仍齐全" "$(_missing_keys "$(cat "$BB/miss.out")")" ""
assert_eq "无条目时不写 stderr" "$(_stderr_bytes "$BB/miss.err")" "0"
assert_no_file "无条目时 check 不建目录" "$BB/relay"
# status 前置条件（§六 判据第一条）：running 既不是终态也不在 {handoff,verifying} 里，
# 此时即使 turn==我、水位落后、尾痕是指向我的 msg，也不得判定该动手。写侧正常到不了这个
# 形状（交柄必进 handoff/verifying），只能手工构造 —— 契约不允许新增 REASON 值，故回 no_new。
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "给 oc" >/dev/null
_set_status running
assert_contains "running 下持柄方也不动手" "$(relay oc check)" "PENDING=0 REASON=no_new"
assert_contains "running 时水位仍如实回显" "$(relay oc check)" "MAX_SEQ=3 MY_SEQ=2"
_set_status approved
assert_contains "approved → terminal" "$(relay oc check)" "REASON=terminal"
_set_status blocked
assert_contains "blocked → terminal（Task 5 靠它出码 3）" "$(relay oc check)" "REASON=terminal"
assert_contains "终态优先于水位（同一现场只有一个 REASON）" "$(relay oc check)" "PENDING=0 REASON=terminal MAX_SEQ=3 MY_SEQ=2"
# 尾记录分支：join 这类痕不构成介入（maxSeq 前进了也不行）
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "给 oc" >/dev/null
relay oc ack >/dev/null
relay oc post "回 claude" >/dev/null
relay claude ack >/dev/null
relay qoder join >/dev/null
assert_eq "join 尾痕整行形状（水位前进了也不算介入）" "$(relay claude check)" \
  "PENDING=0 REASON=no_new MAX_SEQ=5 MY_SEQ=4 TURN=claude STATUS=handoff TAIL_KIND=join TAIL_TO=qoder ROUND=2 MAX_ROUNDS=12"
assert_contains "join 尾痕不构成介入" "$(relay claude check)" "PENDING=0 REASON=no_new"
# MAX_SEQ 来自日志（真相），不是投影里那个可能说谎的 seq
_set_proj_seq 99
assert_contains "投影 seq 说谎不影响 MAX_SEQ" "$(relay claude check)" "MAX_SEQ=5"
assert_contains "投影 seq 说谎时判据不变" "$(relay claude check)" "PENDING=0 REASON=no_new"
# reject 尾痕：§六 的 (kind == reject || to == 我) 前半。reject 动词到 Task 4 才落地，
# 这里手工把尾痕改成 kind=reject/to=""，把读侧分支提前钉住（日志由测试自己写，可确定复现）
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "给 oc" >/dev/null
_patch_tail reject ""
assert_contains "reject 尾痕如实回显" "$(relay oc check)" "TAIL_KIND=reject TAIL_TO="
assert_contains "reject 尾痕构成介入" "$(relay oc check)" "PENDING=1 REASON=new_msg"
assert_contains "reject 尾痕下非持柄方仍不动" "$(relay claude check)" "PENDING=0 REASON=not_my_turn"
# ---- ack：水位推进 ----
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "给 oc" >/dev/null
assert_contains "ack 回报水位" "$(relay oc ack)" "ACKED=3"
assert_eq "ack 只输出一行" "$(printf '%s\n' "$(relay oc ack)" | wc -l | tr -d ' ')" "1"
assert_contains "ack 幂等（重复 ack 不回退水位）" "$(relay oc ack)" "ACKED=3"
assert_eq "ack 不产生流痕（§五 8 种 kind 里没有 ack）" "$(_log_count)" "3"
assert_contains "ack 后水位追平 maxSeq" "$(relay oc check)" "MAX_SEQ=3 MY_SEQ=3"
assert_contains "ack 后 no_new" "$(relay oc check)" "PENDING=0 REASON=no_new"
assert_contains "ack 不改 turn/status" "$(relay oc check)" "TURN=oc STATUS=handoff"
assert_no_file "ack 释放锁" "$BB/relay/report/.lock"
# 终态下 ack 仍允许（§八 码 3：各方读到终态要推水位再标 exited，否则 owner 的 --confirm-exited
# 永远等不齐；计划 Task 4 明确 ack 豁免终态守卫，因为 ack 一条流痕都不写）
_set_status approved
assert_contains "终态下 ack 仍可行" "$(relay oc ack)" "ACKED=3"
# 未 join 的平台：绝不静默新建参与者（参与者只能由 join 登记），按既有拒绝码返回
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "给 oc" >/dev/null
out="$(relay qoder ack 2>"$BB/ack.err")"; ack_rc=$?
assert_contains "未 join 的平台 ack 被拒" "$out" "ERR=no_such_participant:qoder"
assert_eq "ack 被拒退出码 1" "$ack_rc" "1"
assert_eq "ack 被拒不写 stderr" "$(_stderr_bytes "$BB/ack.err")" "0"
assert_eq "ack 被拒零流痕" "$(_log_count)" "3"
assert_eq "ack 被拒不新建参与者" "$(_has_key qoder)" "false"
assert_no_file "ack 被拒不留锁" "$BB/relay/report/.lock"
# 条目不存在 → 既有码 no_entry（写侧拒绝走 stdout，与 post 同口径）
setup_bb
out="$(relay claude ack 2>"$BB/ack2.err")"; ack_rc=$?
assert_contains "无条目时 ack 被拒" "$out" "ERR=no_entry"
assert_eq "无条目时 ack 退出码 1" "$ack_rc" "1"
assert_eq "无条目时 ack 不写 stderr" "$(_stderr_bytes "$BB/ack2.err")" "0"
assert_no_file "无条目时 ack 不建投影" "$BB/relay.json"
assert_no_file "无条目时 ack 不留空目录" "$BB/relay"
# 投影损坏时 ack 必须响亮失败：它是投影写者，绝不能按空投影覆盖（Task 1 的既有裁定）
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "给 oc" >/dev/null
printf 'broken{' > "$BB/relay.json"
out="$(relay oc ack 2>"$BB/ack3.err")"; ack_rc=$?
assert_eq "损坏投影时 ack 退出码 1" "$ack_rc" "1"
assert_contains "损坏投影时 ack 报错指向损坏" "$(cat "$BB/ack3.err")" "relay.json 已损坏"
assert_eq "损坏投影时 ack 不追加流痕" "$(_log_count)" "3"
assert_contains "损坏投影时 ack 不覆盖原文" "$(cat "$BB/relay.json")" "broken{"
# 损坏投影下的 check：日志仍是真相，水位/尾记录照旧，只有投影侧字段降级
out="$(relay oc check 2>"$BB/c2.err")"
assert_contains "损坏时 MAX_SEQ 仍来自日志" "$out" "MAX_SEQ=3"
assert_contains "损坏时尾记录仍在" "$out" "TAIL_KIND=msg TAIL_TO=oc"
assert_contains "损坏时投影字段占位" "$out" "MY_SEQ=0 TURN=- STATUS=-"
assert_contains "损坏时给出 WARN" "$(cat "$BB/c2.err")" "WARN=projection_unreadable"
assert_eq "WARN 只写一行" "$(wc -l <"$BB/c2.err" | tr -d ' ')" "1"
assert_eq "损坏时 10 键仍齐全" "$(_missing_keys "$out")" ""
assert_contains "check 绝不重建投影（坏文件原样留着）" "$(cat "$BB/relay.json")" "broken{"
assert_eq "check 降级路径同样不写日志" "$(_log_count)" "3"
# ---- 介入判据必须扫区间，不能只看尾记录（Task 3 评审 Important 2）----
# 现场：claude post 给 oc(3) 之后第三方 bob join(4) 成为尾记录。只看尾记录时 oc 的介入信号
# 永久不成立（其余方全是 not_my_turn，只会 ack 把水位推过去），那条留言就此被遮蔽 —— 这正是
# 设计 §二 点名的"无人继续的死链"，由判据自身制造，不需要任何损坏。
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "给 oc 的留言" >/dev/null
relay bob join >/dev/null
assert_contains "尾记录是别人的 join 也不遮蔽给我的留言" "$(relay oc check)" "PENDING=1 REASON=new_msg"
assert_contains "遮蔽现场尾记录仍如实回显" "$(relay oc check)" "TAIL_KIND=join TAIL_TO=bob"
assert_contains "遮蔽现场第三方照样不动" "$(relay bob check)" "PENDING=0 REASON=not_my_turn"
assert_contains "遮蔽现场发起方非持柄" "$(relay claude check)" "PENDING=0 REASON=not_my_turn"
# 0 字节尾文件（写坏一半的现场）同样不得吞掉区间里未读的留言
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "给 oc 的留言" >/dev/null
: > "$BB/relay/report/log/000000004.json"
assert_contains "0 字节尾文件不遮蔽留言" "$(relay oc check)" "PENDING=1 REASON=new_msg"
relay oc ack >/dev/null
assert_contains "ack 追平水位后才 no_new" "$(relay oc check)" "PENDING=0 REASON=no_new"
# 区间下界是"我已读到的水位"，不是 0：已经 ack 过的旧留言不得被后来者重新点亮
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "给 oc 的留言" >/dev/null
relay oc ack >/dev/null
relay bob join >/dev/null
assert_contains "已 ack 的留言不复活" "$(relay oc check)" "PENDING=0 REASON=no_new"
# ---- 日志区读不出（非 ENOENT）必须降级，不许 die（Task 3 评审 Important 1）----
# log 目录被改成普通文件 → readdirSync 抛 ENOTDIR。写侧 die 是对的（无声降级会丢流痕），
# 读侧 die 会让 waiter 拿到 rc=1 + 空 stdout，Task 5/9 依赖的"10 键永远都在"就此塌陷。
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "给 oc" >/dev/null
rm -rf "$BB/relay/report/log"; printf 'not-a-dir' > "$BB/relay/report/log"
out="$(relay oc check 2>"$BB/log.err")"; log_rc=$?
assert_eq "日志区不可读时 check 退出码 0" "$log_rc" "0"
assert_contains "日志区不可读 → PENDING=0 REASON=missing" "$out" "PENDING=0 REASON=missing"
assert_contains "日志区不可读 → WARN=log_unreadable" "$(cat "$BB/log.err")" "WARN=log_unreadable"
assert_eq "日志区不可读只写一行 WARN" "$(wc -l <"$BB/log.err" | tr -d ' ')" "1"
assert_eq "日志区不可读时 10 键仍齐全" "$(_missing_keys "$out")" ""
assert_contains "日志区不可读时数值键归零（不谎报进度）" "$out" "MAX_SEQ=0 MY_SEQ=2"
assert_contains "日志区不可读时投影状态照实回显" "$out" "TURN=oc STATUS=handoff"
assert_contains "日志区不可读时轮次照实回显" "$out" "ROUND=1 MAX_ROUNDS=12"
assert_contains "日志区不可读时不动日志区原文" "$(cat "$BB/relay/report/log")" "not-a-dir"
# 终态优先于日志读不出：waiter 要靠 terminal 出码 3 干净退出，不能因为日志脏了就干等到超时
_set_status approved
assert_contains "日志脏且投影终态 → 仍报 terminal" "$(relay oc check 2>/dev/null)" "PENDING=0 REASON=terminal"
# ---- 投影写者同样必须持锁（Task 3 评审 Important 3）----
# ack 是纯投影写（不写流痕，所以 appendLog 的断言拦不到它）。绕过 relay.sh 直接调 core 模拟
# "needs_lock 漏登记 ack"：未持锁的读-改-写会把持锁者刚写进去的参与者整块撕掉。
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "给 oc" >/dev/null # 让水位确实落后，未持锁的 ack 若真写下去会留下可见差异
before_proj="$(cat "$BB/relay.json")"
out="$(node "$ROOT/scripts/relay-core.cjs" "$BB" report oc ack 2>"$BB/wp.err")"; wp_rc=$?
assert_eq "未持锁写投影 → 退出码 1" "$wp_rc" "1"
assert_contains "未持锁写投影响亮报错" "$(cat "$BB/wp.err")" "未持锁即写投影"
assert_eq "未持锁写投影不改 relay.json" "$(cat "$BB/relay.json")" "$before_proj"
assert_eq "未持锁写投影不留临时文件" "$(ls "$BB"/.relay.json.* 2>/dev/null | wc -l | tr -d ' ')" "0"
# 正面：ack 必须像 post 一样排队等锁，而不是抢在持锁者中间写
relay oc ack >/dev/null                 # 先跑通一次正常路径，排除排队失败另有原因
relay bob join >/dev/null               # 第三方推进 maxSeq（claude 此时不持柄，post 会被拒）
holding="$(cat "$BB/relay.json")"
mkdir "$BB/relay/report/.lock"
( relay oc ack >"$BB/ack.wait" 2>/dev/null ) &
ack_pid=$!
sleep 1
assert_eq "别人持锁时 ack 仍在排队（没抢先写）" "$(kill -0 "$ack_pid" 2>/dev/null && echo running || echo done)" "running"
assert_eq "排队期间投影一个字节没动" "$(cat "$BB/relay.json")" "$holding"
rmdir "$BB/relay/report/.lock"
wait "$ack_pid"
assert_contains "松锁后 ack 正常完成" "$(cat "$BB/ack.wait")" "ACKED=4"
assert_no_file "ack 用完释放锁" "$BB/relay/report/.lock"
# 读第 n 条流痕的关键字段（actor|kind|to|from|to_status|round|text）——Task 5 两条闸要看清痕的形状
_rec() { node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log([j.actor,j.kind,j.to,j.from,j.to_status,j.round,j.text].join("|"))' "$BB/relay/report/log/$(printf '%09d' "$1").json"; }

# ============================================================================
# Task 5：防死循环闸 3（轮次上限）与闸 4（ping-pong 指纹）
# 两条闸命中都必须是：原动词不落地 + 一条 kind=blocked 痕 + status=blocked + ERR=<code>
# ============================================================================
setup_bb; relay claude join --max-rounds 2 >/dev/null; relay oc join >/dev/null
relay claude post "r1" >/dev/null
relay oc post --submit "r2" >/dev/null
out="$(relay claude reject "接口缺分页参数")"
assert_contains "打回不判上限：每圈必有一跳 submit 计轮，闸 3 绕不开" "$out" "REJECTED=5"
assert_eq "打回理由原样落痕（超限那跳没被吞掉）" "$(_rec 5)" "claude|reject|oc|verifying|handoff|2|接口缺分页参数"
out="$(relay oc post "改好了" --submit)"
assert_contains "下一跳交柄才撞上限" "$out" "ERR=max_rounds"
assert_eq "撞闸的首行就是 ERR，不同时回显 POSTED（防既落痕又转终态的双写）" "$(printf '%s\n' "$out" | head -1 | cut -d= -f1)" "ERR"
assert_contains "超限的 ERR 行本身标 blocked" "$out" "STATUS=blocked"
assert_contains "超限即 blocked" "$(relay claude check)" "REASON=terminal"
assert_file "blocked 流痕是第 6 条" "$BB/relay/report/log/000000006.json"
assert_eq "blocked 痕取值（kind=blocked、不交柄、不写 to）" "$(_rec 6)" "oc|blocked||handoff|blocked|2|max_rounds: 3>2"
assert_eq "超限只多这一条痕" "$(_log_count)" "6"
assert_eq "超限不再涨轮次" "$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).relays.report.round)' "$BB/relay.json")" "2"
assert_eq "超限不挪柄" "$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).relays.report.turn)' "$BB/relay.json")" "oc"
assert_contains "blocked 后续写一律 terminal（终态守卫排在持柄之前）" "$(relay claude post "r4")" "ERR=terminal"
assert_eq "terminal 被拒不再写痕" "$(_log_count)" "6"
# 边界：正好等于上限放行，越过才拦（round 按一次交柄计，§十一）
setup_bb; relay claude join --max-rounds 1 >/dev/null; relay oc join >/dev/null
assert_contains "第 1 次交柄等于上限放行" "$(relay claude post "r1")" "POSTED=3 TURN=oc ROUND=1"
out="$(relay oc post "r2")"
assert_contains "第 2 次交柄越过上限被拦" "$out" "ERR=max_rounds"
assert_contains "等于上限那次仍写 msg 痕" "$(_rec 3)" "claude|msg|oc|running|handoff|1|r1"
assert_eq "越限时 blocked 痕紧跟在 msg 之后" "$(_rec 4)" "oc|blocked||handoff|blocked|1|max_rounds: 2>1"
# 闸 4：同方向连续两条 kind=msg 正文指纹相同 → blocked
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "同一句话" >/dev/null
relay oc post "x" >/dev/null
out="$(relay claude post "同一句话")"
assert_contains "同向重复被拦" "$out" "ERR=ping_pong"
assert_contains "重复被拦也进 blocked 终态" "$out" "STATUS=blocked"
assert_eq "重复那次没写出 msg 痕" "$(_rec 5)" "claude|blocked||handoff|blocked|2|ping_pong: claude->oc"
assert_eq "拦截只多一条痕" "$(_log_count)" "5"
assert_contains "blocked 后对方也动不了手" "$(relay oc check)" "REASON=terminal"
# 反向同文不算重复（指纹按 from&&to 定向）；换正文也不算
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "同一句话" >/dev/null
assert_contains "反向同样正文放行" "$(relay oc post "同一句话")" "POSTED=4"
assert_contains "同向换正文放行" "$(relay claude post "换一句")" "POSTED=5"
assert_eq "三个正向都没有 blocked 痕" "$(_log_count)" "5"
# 三方：同 actor 不同收件人是两个方向，各自独立算连续
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null; relay bob join >/dev/null
relay claude post "同样内容" --to oc >/dev/null
relay oc post "别的" --to claude >/dev/null
assert_contains "同发起方换收件人不算同向重复" "$(relay claude post "同样内容" --to bob)" "POSTED=6"
# 跨多种 kind 的干扰记录不打断"连续"（区间里只有 msg 进指纹序列）
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "旧话" >/dev/null
relay oc phase working >/dev/null
relay oc post "别的" >/dev/null
relay claude phase done >/dev/null
assert_contains "夹了 phase 仍算同向连续重复" "$(relay claude post "旧话")" "ERR=ping_pong"
# reject 的正文不参与同向指纹序列：终验方用同一句理由打回两次是常态（对方没改到位）。
# 判别力来自 #6 之后 claude->oc 方向上一条真 msg 是 #3"开工"：若 reject 入序列，#7 会撞上 #5"不合规"
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "开工" >/dev/null
relay oc post "做完了" --submit >/dev/null
assert_contains "第一次打回" "$(relay claude reject "不合规")" "REJECTED=5"
relay oc post "改好了" >/dev/null
assert_contains "与打回同句的留言不算空转重复" "$(relay claude post "不合规")" "POSTED=7"
assert_eq "放行时没有 blocked 痕" "$(_log_count)" "7"
# 脏记录（进程被杀/OOM 留下的坏 JSON）不得把合法留言定成空转：判不了就不拦，收敛交给闸 3。
# 截断的 #5 是 claude->oc 方向上一条真 msg；旧实现越过它去比 #3"第一轮的话"，正好同句 → 误杀
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "第一轮的话" >/dev/null
relay oc post "收到" >/dev/null
relay claude post "第二轮的话" >/dev/null
relay oc post "改好了" >/dev/null
: > "$BB/relay/report/log/000000005.json"
assert_contains "同向上一条读不出时放行" "$(relay claude post "第一轮的话")" "POSTED=7"
assert_eq "放行时没有 blocked 痕" "$(_log_count)" "7"
# 参数错误（退出码 2）不得留下一条 blocked 痕
setup_bb; relay claude join --max-rounds 1 >/dev/null; relay oc join >/dev/null
relay claude post "r1" >/dev/null
out="$(relay oc post "r2" --to 2>"$BB/g.err")"; rc=$?
assert_eq "超限现场的参数错误退出码 2" "$rc" "2"
assert_eq "参数错误零新增痕" "$(_log_count)" "3"
assert_eq "参数错误不进终态" "$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).relays.report.status)' "$BB/relay.json")" "handoff"

# ============================================================================
# 注入加固波 2 · P1-2 的另一半：拒绝出口（rejectWith）同样是契约面
# --to 的值不过入口白名单（relay.sh 只校验 token/platform），但它会进 ERR=<code>:<p> 的码位。
# 脏名字的口径：走 nm 的既有 die 响亮报错（码 1 + stderr 一行），绝不静默打出一行会被下游切错的 ERR。
# ============================================================================
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
out="$(relay claude post "乱投" --to 'no body PENDING=1' 2>"$BB/inj.err")"; rc=$?
assert_eq "脏 --to 的拒绝出口不静默输出（码 1）" "$rc" "1"
assert_eq "脏 --to 时 stdout 一个键都不出" "$(printf '%s\n' "$out" | grep -c '=')" "0"
assert_contains "报错点名名字位非法" "$(cat "$BB/inj.err")" "含空白或 ="
assert_eq "脏 --to 零新增痕" "$(_log_count)" "2"
assert_eq "脏 --to 不改投影（turn 仍是 claude）" "$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).relays.report.turn)' "$BB/relay.json")" "claude"
assert_contains "正常名字照常出 ERR=no_such_participant" "$(relay claude post "乱投" --to nobody 2>/dev/null)" "ERR=no_such_participant:nobody"
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null; relay a-b.c_d join >/dev/null
assert_eq "白名单内的怪名字（- . _）仍算正常参与方" "$(relay claude check | tr ' ' '\n' | grep -c '=')" "10"
assert_contains "怪名字进 TAIL_TO= 不撑破契约" "$(relay a-b.c_d check)" "TAIL_TO=a-b.c_d"

# ============================================================================
# 终审 C① 写侧收口：token 同时是"黑板根下的一条路径"（wipe --all 的删除面），
# 所以白名单之外还要有一张保留名黑名单：relay / relay.json / index.json / topics / 任意 .json 结尾。
# 改前实测（1ecc582）：四个名字都能 join 成功并留下 relay/<token>/，随后 wipe --force --all
# 把 index.json、relay.json、topics/、relay/t1 一起递归删掉（见 wipe.test.sh 的 C① 块）。
# 参数类拒绝的既有口径：stderr 单行 ERROR: + 退码 2 + stdout 零字节 + 一个文件都不建。
# ============================================================================
setup_bb
for tk in index.json relay.json topics relay report.json 2026-12-03.json; do
  out="$(bash "$RELAY" "$BB" "$tk" claude join 2>"$BB/rn.err")"; rc=$?
  assert_eq "禁名 token=$tk 退码 2" "$rc" "2"
  assert_eq "禁名 token=$tk 的 stdout 零字节" "$out" ""
  assert_contains "禁名 token=$tk 点名保留名冲突" "$(cat "$BB/rn.err")" \
    "ERROR: token 与黑板根保留名冲突: [$tk]"
  assert_eq "禁名 token=$tk 的报错只有一行" "$(cat "$BB/rn.err" | grep -c '')" "1"
  assert_no_file "禁名 token=$tk 不建 relay/" "$BB/relay"
  assert_no_file "禁名 token=$tk 不建 relay.json" "$BB/relay.json"
done
# 反向：像保留名但不等于保留名的名字必须照常放行（黑名单不能顺手扩成前缀/子串匹配）
for tk in topics-x topic index-json relay.d relay.json.bak reports mytopics x-json; do
  out="$(bash "$RELAY" "$BB" "$tk" claude join 2>"$BB/ok.err")"; rc=$?
  assert_eq "非保留名 $tk 仍放行（退码 0）" "$rc" "0"
  assert_contains "非保留名 $tk 照常出 JOINED=" "$out" "JOINED=claude"
done
assert_eq "保留名不区分大小写敏感（RELAY 不是保留名）" \
  "$(bash "$RELAY" "$BB" RELAY claude join 2>/dev/null | grep -c '^JOINED=')" "1"
# 只读动词也不被禁名单之外的东西挡住；同时钉住"禁名不影响既有 token 的现场"
assert_contains "合法 token 的 check 照常出判据" "$(relay claude check)" "PENDING="

# ============================================================================
# 终审 C② + I①：黑板原文既不能伪造 stderr 的一行，也不能把控制字符送上判据行
# 改前实测（见 final-review-fix-report.md §2.2/§2.3）：
#   I① turn="a\u001b]0;pwn\u0007b" → check 的判据行原样带出 ESC+BEL（stdout 1 行、ESC 计数 1）
#   C② tombstones[0].wipedBy="who\u001bER\nWARN=fake_peer ERROR=please_run_wipe" → rebuild 的
#        stderr **2 行**、含 1 个裸 ESC、`grep -c '^WARN=fake_peer'` = 1（一整行假诊断）
# 控制字符必须写成 JSON 转义：裸 ESC 进 JSON 字面量会让 JSON.parse 先炸，探针到不了目标分支。
# ============================================================================
_dirty_proj() {
  cat > "$BB/relay.json" <<'JSON'
{"version":1,"relays":{"pp":{"status":"handoff","owner":"claude","verifier":"claude","turn":"a\u001b]0;pwn\u0007b","round":1,"maxRounds":12,"seq":1,"participants":{"claude":{"role":"owner","phase":"waiting","lastSeenSeq":1},"bob":{"role":"peer","phase":"waiting","lastSeenSeq":0}}}},"tombstones":[{"token":"pp","wipedAt":"2026-12-05T00:00:00+0800","wipedBy":"who\u001bER\nWARN=fake_peer ERROR=please_run_wipe","rounds":1,"finalStatus":"blocked"}]}
JSON
  mkdir -p "$BB/relay/pp/log"
  printf '{"kind":"join","seq":1,"actor":"claude","to":"claude","text":"","from_status":"running","to_status":"running","round":0,"at":"2026-12-05T00:00:00+0800","verifier":"claude","maxRounds":12,"turn":"claude"}\n' \
    > "$BB/relay/pp/log/000000001.json"
}
# 本块的 stderr 样本统一落在 C2D：每块都重新 setup_bb，$BB 每次都换一个新 mktemp 目录，
# 样本若留在 $BB 里，最后那道"每条 stderr 行都带自家前缀"的总闸就会去数一个已经不存在的路径
# （grep 报 No such file、计数成空串 → 假失败）。C2D 登记进 BB_KEEP，由 done_testing 统一 rm -rf。
C2D="$(mktemp -d "${TMPDIR:-/tmp}/share-task-bb.XXXXXX")" || { echo "FATAL: mktemp -d 失败" >&2; exit 1; }
BB_KEEP="${BB_KEEP}${C2D}
"
export C2D
# ① 判据行/拒绝行通道：脏 turn 一律响亮失败，stdout 一个键都不出
setup_bb; _dirty_proj
out="$(bash "$RELAY" "$BB" pp claude check 2>"$C2D/i1.err")"; rc=$?
assert_eq "I① 脏 turn 的 check 退码 1" "$rc" "1"
assert_eq "I① 脏 turn 时 stdout 零字节" "$out" ""
assert_eq "I① 报错行里没有裸 ESC/BEL" "$(tr -cd '\033\007' <"$C2D/i1.err" | wc -c | tr -d ' ')" "0"
assert_contains "I① 报错点名名字位非法" "$(cat "$C2D/i1.err")" "含空白或 ="
assert_contains "I① 脏值折叠成 \\u001b 后可读" "$(cat "$C2D/i1.err")" 'a\u001b]0;pwn\u0007b'
out="$(bash "$RELAY" "$BB" pp bob post hi 2>"$BB/i1b.err")"; rc=$?
assert_eq "I① 脏 turn 的拒绝行同样退码 1" "$rc" "1"
assert_eq "I① 拒绝行（rejectWith 同一条 nm 通道）不输出脏 TURN=" "$out" ""
# CLI 入参侧：ESC / DEL 名字进 --to → nm 拒绝（码 1 + stdout 零字节）
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
for dirty in "$(printf 'a\x1bb')" "$(printf 'a\x7fb')" "$(printf 'a\x01b')"; do
  out="$(relay claude post "x" --to "$dirty" 2>"$BB/d.err")"; rc=$?
  assert_eq "I① 控制字符 --to 退码 1" "$rc" "1"
  assert_eq "I① 控制字符 --to 的 stdout 零字节" "$out" ""
  assert_eq "I① 控制字符 --to 的报错只有一行" "$(grep -c '' <"$BB/d.err")" "1"
  assert_eq "I① 控制字符 --to 不泄漏裸控制字符" "$(tr -cd '\001\033\177' <"$BB/d.err" | wc -c | tr -d ' ')" "0"
done
assert_eq "正常 --to 不受影响" "$(relay claude post "x" --to nobody 2>/dev/null | grep -c '^ERR=no_such_participant')" "1"
# ② 带 ESC + 真换行的投影值触发拒绝 → stderr 恰 1 行、以自家前缀开头、伪造段不成行
setup_bb; _dirty_proj
out="$(bash "$RELAY" "$BB" pp claude rebuild 2>"${C2D}/c2.err")"; rc=$?
assert_eq "C② rebuild 拒绝仍是退码 1（不顺手改退码）" "$rc" "1"
assert_contains "C② rebuild 仍走 stdout ERR= 口径" "$out" "ERR=resurrect_denied"
assert_eq "C② rebuild 的 stderr 恰 1 行" "$(grep -c '' <"${C2D}/c2.err")" "1"
assert_eq "C② rebuild 的 stderr 以 ERROR: 开头" "$(cut -c1-7 <"${C2D}/c2.err")" "ERROR: "
assert_eq "C② 伪造行在 stderr 上不再成行" "$(grep -c '^WARN=fake_peer' "${C2D}/c2.err")" "0"
assert_eq "C② 伪造行在 stdout 上零命中" "$(printf '%s\n' "$out" | grep -c '^WARN=fake_peer')" "0"
assert_eq "C② stderr 没有裸 ESC" "$(tr -cd '\033' <"${C2D}/c2.err" | wc -c | tr -d ' ')" "0"
assert_contains "C② 引文折叠后仍可诊断（\\u001b 与 \\n 字面量）" "$(cat "${C2D}/c2.err")" 'who\u001bER\nWARN=fake_peer'
# join 命中 tombstone（:723 现场）：前缀从 WARN: 冒号式改成 WARN=<码>，且只有一行
setup_bb
cat > "$BB/relay.json" <<'JSON'
{"version":1,"relays":{},"tombstones":[{"token":"jj","wipedAt":"2026-12-05T00:00:00+0800","wipedBy":"who\u001bER\nWARN=fake_join ERROR=x","rounds":1,"finalStatus":"blocked"}]}
JSON
bash "$RELAY" "$BB" jj bob join >"$BB/j.out" 2>"${C2D}/j.err"; rc=$?
assert_eq ":723 join tombstone 退码 1 不变" "$rc" "1"
assert_eq ":723 stderr 恰 1 行" "$(grep -c '' <"${C2D}/j.err")" "1"
assert_eq ":723 前缀是 WARN=<码> 而非冒号式" "$(cut -c1-6 <"${C2D}/j.err")" "WARN=r"
assert_contains ":723 行首码位可读" "$(cat "${C2D}/j.err")" "WARN=resurrect_denied token jj 已于"
assert_eq ":723 伪造段不成行" "$(grep -c '^WARN=fake_join' "${C2D}/j.err")" "0"
# :742 / :1570（纯静态行也要有前缀）
setup_bb; relay claude join >/dev/null
relay claude join --verifier claude >"$BB/a.out" 2>"${C2D}/a.err"
assert_eq ":742 重复 join 带旗标 → WARN=<码> 单行" "$(cat "${C2D}/a.err")" \
  "WARN=join_flags_ignored 条目已存在，--verifier / --max-rounds 只在发起时生效，本次忽略"
relay claude post m >/dev/null
relay claude rebuild --owner claude --max-rounds 9 >/dev/null 2>"${C2D}/b.err"
assert_eq ":1570 旗标被日志否决 → WARN=<码> 单行" "$(cat "${C2D}/b.err")" \
  "WARN=rebuild_facts_from_log 首条流痕读得出条目事实，--owner/--verifier/--max-rounds 以日志为准，本次忽略"
# :1408 blocked 二次确认（rc 1 与 stdout 的 ERR=confirm_required 都不许动）
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay oc stop "$(printf 'a\x1b[31m卡住\nWARN=fake_w')" >/dev/null
out="$(relay claude wipe 2>"${C2D}/w.err")"; rc=$?
assert_eq ":1408 二次确认仍是码 1" "$rc" "1"
assert_contains ":1408 stdout 仍带 LAST= 现场" "$out" "LAST="
assert_eq ":1408 stderr 恰 1 行" "$(grep -c '' <"${C2D}/w.err")" "1"
assert_eq ":1408 stderr 以 WARN= 开头" "$(cut -c1-6 <"${C2D}/w.err")" "WARN=w"
assert_contains ":1408 提示原文照旧可读" "$(cat "${C2D}/w.err")" "blocked 需二次确认"
assert_eq ":1408 黑板正文没爬上 stderr" "$(grep -c 'fake_w' "${C2D}/w.err")" "0"
# :1383 wipe 身份闸门（platform/token/参与表都来自黑板）
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post m >/dev/null; relay oc post n --submit >/dev/null; relay claude approve >/dev/null
relay bob wipe --force >/dev/null 2>"${C2D}/f.err"
assert_eq ":1383 身份闸门 stderr 恰 1 行" "$(grep -c '' <"${C2D}/f.err")" "1"
assert_eq ":1383 stderr 以 ERROR: 开头" "$(cut -c1-7 <"${C2D}/f.err")" "ERROR: "
assert_contains ":1383 点名 owner/verifier/参与方" "$(cat "${C2D}/f.err")" "既不是 token report 的 owner/verifier"
# :832 --submit 带 --to（收件人恒为 verifier）：verifier 原值来自投影，可脏
setup_bb
cat > "$BB/relay.json" <<'JSON'
{"version":1,"relays":{"qq":{"status":"running","owner":"bob","verifier":"v\u001bER\nWARN=fake_ver ERROR=x","turn":"bob","round":1,"maxRounds":12,"seq":1,"participants":{"bob":{"role":"owner","phase":"waiting","lastSeenSeq":1},"claude":{"role":"peer","phase":"waiting","lastSeenSeq":1}}}},"tombstones":[]}
JSON
mkdir -p "$BB/relay/qq/log"
printf '{"kind":"join","seq":1,"actor":"bob","to":"bob","text":"","from_status":"running","to_status":"running","round":0,"at":"2026-12-05T00:00:00+0800"}\n' >"$BB/relay/qq/log/000000001.json"
bash "$RELAY" "$BB" qq bob post done --submit --to bob2 >/dev/null 2>"${C2D}/s.err"
# 这个现场出两行：第一行是 :832 的 WARN=<码> 软忽略，第二行是 nm("TO", 脏 verifier) 的 ERROR: 拒绝
# （I① 之后脏收件人必然响亮失败）。两行都带自家前缀，正是 C② 要的契约形状。
assert_eq ":832 stderr 恰 2 行（软忽略 + 脏收件人拒绝）" "$(grep -c '' <"${C2D}/s.err")" "2"
assert_eq ":832 首行前缀是 WARN=<码>" "$(head -1 "${C2D}/s.err" | cut -c1-6)" "WARN=s"
assert_eq ":832 次行前缀是 ERROR:" "$(tail -1 "${C2D}/s.err" | cut -c1-7)" "ERROR: "
assert_eq ":832 伪造段不成行" "$(grep -c '^WARN=fake_ver' "${C2D}/s.err")" "0"
assert_eq ":832 无裸 ESC" "$(tr -cd '\033' <"${C2D}/s.err" | wc -c | tr -d ' ')" "0"
assert_contains ":832 折叠后仍报出收件人" "$(cat "${C2D}/s.err")" 'v\u001bER\nWARN=fake_ver'
# 全局不变式：这个文件里每一条 stderr 行都必须带自家前缀（写侧契约的唯一可机读形状）
for f in "${C2D}/c2.err" "${C2D}/j.err" "${C2D}/a.err" "${C2D}/b.err" "${C2D}/w.err" "${C2D}/f.err" "${C2D}/s.err" "${C2D}/i1.err"; do
  assert_eq "stderr 每行都以 WARN= 或 ERROR: 开头（$(basename "$f")）" \
    "$(grep -cvE '^(WARN=|ERROR: )' "$f")" "0"
done

# ============================================================================
# 终审 I②：waiter 的 --timeout 过去只有下界（_is_pos_int），于是 `--timeout 999999999`
# 会被完整接受。改前实测（eb82a84，有活现场的 4s 探针）：进程 4 秒后仍活着、stdout 与 stderr
# 都是 0 字节 —— 31 年的等待窗口 = 宿主侧定时任务挂死，而 §八 承诺的"有界等待"只剩注释。
# 改后走既有 bad_timeout 档：退码 2 + 一行 `ERROR: --timeout 超过上限 21600: [值]` + 一行退出摘要。
# 上界 21600（6h）本身必须仍放行（闭区间）；默认 540 不变。
# --interval 不钳制（裁过再决定）：主循环 0.5s 切片睡、每片回头比 SECONDS 与 TIMEOUT，
# 所以极大 interval 的上界仍由 --timeout 单独决定 —— 后面三条钉子实测这个封顶真的生效。
# ============================================================================
setup_bb
relay claude join >/dev/null; relay oc join >/dev/null
for big in 21601 999999999 216000001; do
  out="$(bash "$WAITER" "$BB" report claude --timeout "$big" --interval 1 2>"$BB/t.err")"; rc=$?
  assert_eq "超限 --timeout $big 退码 2" "$rc" "2"
  assert_eq "超限 --timeout $big 的 stderr 恰 1 行" "$(grep -c '' <"$BB/t.err")" "1"
  assert_contains "超限 --timeout $big 点名上限与来值" "$(cat "$BB/t.err")" \
    "ERROR: --timeout 超过上限 21600: [$big]"
  assert_eq "超限 --timeout $big 只出一行摘要" "$(printf '%s\n' "$out" | grep -c '')" "1"
  assert_contains "超限 --timeout $big 仍走 bad_timeout 档" "$out" "REASON=bad_timeout"
done
# 闭区间：21600 本身要放行。现场推到 approved 终态，waiter 立刻以码 3 出场（不会真等 6 小时）。
relay claude post x --to oc >/dev/null 2>&1
relay oc post y --submit >/dev/null 2>&1
relay claude approve >/dev/null 2>&1
out="$(bash "$WAITER" "$BB" report claude --timeout 21600 --interval 1 2>"$BB/t2.err")"; rc=$?
assert_eq "上界值 21600 照常放行" "$rc" "3"
assert_eq "放行时 stderr 零字节" "$(wc -c <"$BB/t2.err" | tr -d ' ')" "0"
assert_contains "21600 走的是正常判据出口" "$out" "REASON=terminal"
# 极大 interval + 短 timeout：等待上界仍是 --timeout，不需要给 interval 另立上界
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
out="$(bash "$WAITER" "$BB" report claude --timeout 2 --interval 999999999 2>"$BB/t3.err")"; rc=$?
assert_eq "极大 --interval 被 --timeout 封顶（码 4）" "$rc" "4"
assert_contains "极大 --interval 的摘要照常出" "$out" "REASON=no_new"
assert_eq "极大 --interval 不往 stderr 漏东西" "$(wc -c <"$BB/t3.err" | tr -d ' ')" "0"
assert_eq "默认 540 的字面量没被顺手改" "$(grep -c '^TIMEOUT=540' "$WAITER")" "1"
assert_eq "上限只有一个数字来源" "$(grep -c '^TIMEOUT_MAX=21600' "$WAITER")" "1"
assert_eq "usage 里的上限与常量同源" "$(bash "$WAITER" -h 2>&1 | grep -c '上限 21600')" "1"

done_testing
