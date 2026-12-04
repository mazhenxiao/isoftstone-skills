#!/usr/bin/env bash
# isolation.test.sh — Task 8：接力命名空间与既有链路互不感知（§四），且不改坏任何既有文件
#                    — 本文件是"约束守卫"，长期驻留：将来谁在 relay 里顺手写了 index.json，这里就红
# (a) 接力全程不产生 index.json / topics/    (b) 同 token 的 push 消息数不受接力影响（双向）
# (c) 中文 + 空格路径的黑板跑得通            (d) 四个既有脚本相对 branch-base 一个字节都没变
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; . "$ROOT/test/helpers.sh"; setup_bb
PRODUCE="$ROOT/scripts/produce.sh"
CONSUME="$ROOT/scripts/consume.sh"

# ---- (a) 跑完一轮接力：index.json 与 topics/ 一个都不许出现 ----
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "x" >/dev/null
assert_no_file "接力进行中不建 index.json" "$BB/index.json"
assert_no_file "接力进行中不建 topics/" "$BB/topics"
assert_eq "黑板根只有 relay 的两样" "$(ls "$BB" | tr '\n' ' ')" "relay relay.json "
relay oc post "y" --submit >/dev/null
relay claude approve >/dev/null
assert_no_file "终态后仍没有 index.json" "$BB/index.json"
assert_no_file "终态后仍没有 topics/" "$BB/topics"
relay claude wipe >/dev/null
assert_no_file "wipe 后 index.json 还是没被建出来" "$BB/index.json"
assert_no_file "wipe 后 topics/ 还是没被建出来" "$BB/topics"
assert_eq "wipe 后黑板根空了" "$(ls "$BB" | tr '\n' ' ')" "relay.json "

# ---- (b) 同 token 已在跑普通 push/pull：接力既不进它的队列，也不碰它的注册表 ----
setup_bb
mkdir -p "$BB/report/oc"
printf '{"version":1,"tasks":{"report":{"oc":{"platform":"oc"},"claude":{"platform":"claude"}}}}\n' > "$BB/index.json"
printf '# 摘要\n\n普通链路的投递\n' > "$BB/report/oc/2026-12-04-101500.md"
bash "$PRODUCE" "$BB" report oc "report/oc/2026-12-04-101500.md" >/dev/null
before="$(bash "$CONSUME" --list --blackboard "$BB" --platform claude)"
assert_contains "普通链路确实投出了一条" "$before" "共 1 条待消费"
relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "接力的话" >/dev/null
relay oc post "接力做完" --submit >/dev/null
relay claude approve >/dev/null
after="$(bash "$CONSUME" --list --blackboard "$BB" --platform claude)"
assert_eq "接力留言没混进待消费队列" "$after" "$before"
assert_file "接力的流痕仍在自己的区里" "$BB/relay/report/log/000000005.json"
# 反方向：接力也不得吃掉队列里那条消息
assert_file "topics 队列文件仍在" "$BB/topics/report.claude"
assert_no_file "接力不碰摘要区" "$BB/report/claude"
bash "$CONSUME" --blackboard "$BB" --platform claude >/dev/null
assert_file "消费掉消息后接力现场完好" "$BB/relay/report/log/000000001.json"
assert_contains "消费数归零" "$(bash "$CONSUME" --list --blackboard "$BB" --platform claude)" "共 0 条待消费"
# 默认 wipe 不越界带走别人的队列与注册表（§十 删除边界，这里做集成级复证）
setup_bb
mkdir -p "$BB/topics" "$BB/report/oc"
printf '{"version":1,"tasks":{"report":{"oc":{}}}}\n' > "$BB/index.json"
: > "$BB/topics/report.claude"
relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "x" >/dev/null; relay oc post "y" --submit >/dev/null; relay claude approve >/dev/null
relay claude wipe >/dev/null
assert_file "不带 --all 的 wipe 不删队列" "$BB/topics/report.claude"
assert_file "不带 --all 的 wipe 不删注册表" "$BB/index.json"

# ---- (c) 中文 + 空格路径：黑板根是 AI 配的，不能只认 ASCII 无空格 ----
setup_bb_cjk() {
  local d
  d="$(mktemp -d "${TMPDIR:-/tmp}/中文 目录.XXXXXX")" || {
    echo "FATAL: mktemp -d 失败" >&2
    exit 1
  }
  BB_KEEP="${BB_KEEP}${d}
"
  BB="$d"
  export BB
}
setup_bb_cjk
assert_eq "黑板路径确实含中文与空格" "$(basename "$BB" | grep -c '中文 ')" "1"
relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "路径里有空格" >/dev/null
assert_contains "脏路径下 check 照常判据" "$(relay oc check)" "PENDING=1 REASON=new_msg"
relay oc ack >/dev/null
relay oc post "做完了" --submit >/dev/null
assert_contains "脏路径下 submit 交柄给终验方" "$(relay claude check)" "STATUS=verifying"
relay claude approve >/dev/null
assert_contains "脏路径下 wipe 照常擦" "$(relay claude wipe)" "WIPED=report"
assert_no_file "脏路径下也留不下 relay/" "$BB/relay"

# ---- (d) 四个既有脚本相对 branch-base 未被改动（本 task 的"不污染"回归）----
# 基线值取自主线基线提交 be07c1e8d（branch-base），生成命令（在仓库任意层级都能跑）：
#   for f in consume produce sync-index watcher; do
#     git show be07c1e8d:share-task-skill/scripts/$f.sh | md5 -q; done
# 写成常数而不是 git show 现取：断言不依赖 git 历史（浅克隆、包被拷出去跑测试都照常有效）。
# 若这里变红：说明既有链路被改到了 —— 那是真污染，改实现而不是改常数。
BASE_MD5_CONSUME=3b44fe9f097caf2bcad04b1ccb0ef919
BASE_MD5_PRODUCE=388f7cabbdd4430c80b45d50b9a09a73
BASE_MD5_SYNC_INDEX=64340d3d20bb0ee02b20ade938c68bee
BASE_MD5_WATCHER=48c0fb403f275c57b8b6898931638c3d
_md5() {
  # macOS 用 md5，Linux 兜底 md5sum；两边都要给出同一个 32 位十六进制串
  if command -v md5 >/dev/null 2>&1; then
    md5 -q
  else
    md5sum | cut -d' ' -f1
  fi
}
for name in consume produce sync-index watcher; do
  var="BASE_MD5_$(echo "$name" | tr 'a-z-' 'A-Z_')"
  assert_eq "scripts/$name.sh 与 branch-base be07c1e8d 一致" \
    "$(_md5 <"$ROOT/scripts/$name.sh")" "${!var}"
done
# 接力只在自己的地盘加东西：scripts/ 下除了既有 4 个脚本，只多 relay 的 3 个新文件
assert_eq "scripts/ 目录内容 = 既有 4 + 接力 3" \
  "$(ls "$ROOT/scripts" | sort | tr '\n' ' ')" \
  "consume.sh produce.sh relay-core.cjs relay.sh sync-index.sh waiter.sh watcher.sh "

done_testing
