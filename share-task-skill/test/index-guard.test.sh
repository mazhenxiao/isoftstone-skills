#!/usr/bin/env bash
# index-guard.test.sh — sync-index.sh 的入参闸门与上一版备份
# 缘起：需求方会话实测 —— 上游脚本取参写错（node 用了 process.argv[1] = 脚本路径），
#       拼出的 JSON 是空串，`sync-index.sh "$BB" ""` 照样 mktemp+mv 成功落盘，
#       index.json 当场变 0 字节 = 整个注册表静默清空，且无任何副本可回滚。
# 契约（本文件钉住的部分）：
#   - 空/纯空白内容 → 拒绝：exit 非 0、stderr 一行 ERROR、index.json 原字节不动、不建目录副本
#   - 非 JSON / JSON 顶层不是对象 / 缺 tasks 或 tasks 非对象 → 同上一条拒绝口径
#     （tasks 是 produce.sh:63 `index.tasks[token]` 与 get/clear 的读取根，缺它等于发一张废板）
#   - 合法内容照常写入（现有 start/set/clear 四个调用方口径不变）
#   - 覆盖已存在的 index.json 时留一份 {blackboard}/.index.bak（内容 = 被替换掉的上一版）
#   - 首次写入（此前无 index.json）不凭空造 .index.bak
#   - 落盘模式仍取"应有模式"（豁免记录 8 的成果，闸门不许把它退化回 600）
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; . "$ROOT/test/helpers.sh"; setup_bb

SYNC="$ROOT/scripts/sync-index.sh"
IDX="$BB/index.json"

# 预置一个合法注册表，作为"被污染前的原样"
_seed() {
  printf '%s\n' '{"blackboard":"'"$BB"'","tasks":{"report":{"oc":{"status":"set","logs":["a.md"]}}}}' > "$IDX"
}
# 拒绝类断言的公共口径：非零退出 + 有 ERROR 行 + 原文件一字节未动 + 没有 bak 冒出来
_assert_rejected() {
  local desc="$1" payload="$2" before after rc err
  before="$(cat "$IDX")"
  err="$("$SYNC" "$BB" "$payload" 2>&1 >/dev/null)" && rc=0 || rc=$?
  after="$(cat "$IDX" 2>/dev/null)"
  assert_eq "${desc}：退出码非 0" "$([ "$rc" -eq 0 ] && echo zero || echo nonzero)" "nonzero"
  assert_contains "${desc}：stderr 有 ERROR 行" "$err" "ERROR"
  assert_eq "${desc}：index.json 未被改动" "$after" "$before"
  assert_no_file "${desc}：不产生 .index.bak" "$BB/.index.bak"
}

# ---- 1. 空串（本次真实事故形状）----
_seed
_assert_rejected "空串内容" ""

# ---- 2. 纯空白：换行/空格/制表 ----
_seed
_assert_rejected "纯空白内容（换行+空格+tab）" "$(printf ' \t\n ')"

# ---- 3. 非法 JSON ----
_seed
_assert_rejected "JSON 语法错误" '{"tasks": '

# ---- 4. 合法 JSON 但顶层不是对象 ----
_seed
_assert_rejected "顶层是数组" '[]'
_seed
_assert_rejected "顶层是字符串" '"just a string"'

# ---- 5. 合法对象但缺 tasks / tasks 类型不对 ----
_seed
_assert_rejected "缺 tasks 键" '{"blackboard":"'"$BB"'"}'
_seed
_assert_rejected "tasks 不是对象" '{"blackboard":"'"$BB"'","tasks":"nope"}'

# ---- 6. 回归：合法内容必须照写（四个调用方的真实形状）----
_seed
if out="$("$SYNC" "$BB" '{"blackboard":"'"$BB"'","tasks":{}}' 2>&1)"; then
  assert_eq "合法空 tasks 对象写入成功" "$(cat "$IDX")" '{"blackboard":"'"$BB"'","tasks":{}}'
else
  assert_eq "合法空 tasks 对象写入成功" "exit=$? out=$out" "0"
fi
# clear 全量模式的重置形状
_seed
"$SYNC" "$BB" '{"blackboard":"'"$BB"'","tasks":{}}' >/dev/null 2>&1
assert_eq "clear 重置形状可写入" "$(node -e 'process.stdout.write(String(Object.keys(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).tasks).length))' "$IDX")" "0"
# start 首次注册的形状（键序不同也认）
_seed
"$SYNC" "$BB" '{"tasks":{"js":{"report":{"status":"set","logs":["x.md"]}}},"blackboard":"'"$BB"'"}' >/dev/null 2>&1
assert_eq "tasks 在前的形状可写入" "$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).tasks.js.report.status)' "$IDX")" "set"

# ---- 7. 黑板目录不存在时仍自动建（既有行为，闸门不许顺手改掉）----
NEWD="$BB/child-board"
if "$SYNC" "$NEWD" '{"blackboard":"'"$NEWD"'","tasks":{}}' >/dev/null 2>&1; then
  assert_file "目录不存在时自动 mkdir 并写入" "$NEWD/index.json"
else
  assert_eq "目录不存在时自动 mkdir 并写入" "exit=$?" "0"
fi

# ---- 8. 覆盖写留 .index.bak；首写不造 bak ----
_seed
"$SYNC" "$BB" '{"blackboard":"'"$BB"'","tasks":{"report":{"oc":{"status":"pending","logs":[]}}}}' >/dev/null 2>&1
assert_file "覆盖已有 index.json 时留 .index.bak" "$BB/.index.bak"
assert_contains ".index.bak 内容是被替换掉的上一版" "$(cat "$BB/.index.bak" 2>/dev/null)" '"status":"set"'
assert_contains "index.json 已是新版" "$(cat "$IDX")" '"status":"pending"'

# 首次写入：换一块干净黑板（setup_bb 建的临时目录由 done_testing 统一回收）
setup_bb
"$SYNC" "$BB" '{"blackboard":"'"$BB"'","tasks":{}}' >/dev/null 2>&1
assert_no_file "首次写入（无既有 index.json）不造 .index.bak" "$BB/.index.bak"

# ---- 9. 落盘模式：新建仍按 0666&~umask（豁免记录 8 的成果不许被闸门带回 600）----
setup_bb
( umask 022; "$SYNC" "$BB" '{"blackboard":"'"$BB"'","tasks":{}}' ) >/dev/null 2>&1
assert_eq "新建 index.json 模式 = 644" \
  "$(stat -f '%Lp' "$BB/index.json" 2>/dev/null || stat -c '%a' "$BB/index.json" 2>/dev/null)" "644"

done_testing
