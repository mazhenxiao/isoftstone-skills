#!/usr/bin/env bash
# helpers.sh — share-task 零依赖测试脚手架（被 *.test.sh 用 . 引入，不单独执行）
# 用法（测试文件唯一一行样板）：
#   ROOT="$(cd "$(dirname "$0")/.." && pwd)"; . "$ROOT/test/helpers.sh"; setup_bb
# 提供：setup_bb / assert_eq / assert_contains / assert_not_contains / assert_file / assert_no_file / relay / done_testing
# 导出：ROOT（插件根）、RELAY、WAITER（两个脚本绝对路径）、BB（当前临时黑板）
# 约束：bash 3.2 兼容；被 source 的文件，不改调用方的 set -e/-u，也不留残留临时目录

# ROOT 允许调用方覆盖；未设置时自行从 helpers.sh 位置推导（bash 3.2 支持 BASH_SOURCE）
if [ -z "${ROOT:-}" ]; then
  ROOT="$(cd "$(dirname "${BASH_SOURCE:-$0}")/.." && pwd)"
fi
RELAY="$ROOT/scripts/relay.sh"
WAITER="$ROOT/scripts/waiter.sh"
export ROOT RELAY WAITER

PASS=0
FAIL=0
BB_KEEP="" # 本文件创建过的临时黑板，done_testing 时统一删除

# setup_bb —— 新建临时黑板并导出 BB。可在同一测试文件里多次调用以重置现场。
setup_bb() {
  local d
  d="$(mktemp -d "${TMPDIR:-/tmp}/share-task-bb.XXXXXX")" || {
    echo "FATAL: mktemp -d 失败" >&2
    exit 1
  }
  BB_KEEP="${BB_KEEP}${d}
"
  BB="$d"
  export BB
}

# _bb_cleanup —— 删除 setup_bb 建过的所有临时目录（内部用）
_bb_cleanup() {
  local d
  while IFS= read -r d; do
    # 用 if 而非 a && b && c：后者在目录已不存在时返回非零，会打断开了 set -e 的调用方
    if [ -n "$d" ] && [ -d "$d" ]; then
      rm -rf "$d"
    fi
  done <<EOF
${BB_KEEP}
EOF
  BB_KEEP=""
}

# _pass / _fail —— 计数与输出（成功走 stdout，失败详情走 stderr，保证正常跑批无噪声）
_pass() {
  PASS=$((PASS + 1))
  printf '  ok   %s\n' "$1"
}

_fail() {
  FAIL=$((FAIL + 1))
  printf '  FAIL %s\n' "$1" >&2
  printf '       %s\n' "$2" >&2
}

# assert_eq <desc> <actual> <expected>
assert_eq() {
  if [ "$2" = "$3" ]; then
    _pass "$1"
  else
    _fail "$1" "期望: [$3]  实际: [$2]"
  fi
  return 0
}

# assert_contains <desc> <haystack> <needle>
assert_contains() {
  case "$2" in
  *"$3"*) _pass "$1" ;;
  *) _fail "$1" "未找到子串: [$3]
       实际输出: $2" ;;
  esac
  return 0
}

# assert_not_contains <desc> <haystack> <needle> —— 断言"没有发生"（零副作用类断言）
assert_not_contains() {
  case "$2" in
  *"$3"*) _fail "$1" "不该出现却出现了: [$3]
       实际输出: $2" ;;
  *) _pass "$1" ;;
  esac
  return 0
}

# assert_file <desc> <path> —— 存在即通过（目录也算，用于 topics/ 这类路径）
assert_file() {
  if [ -e "$2" ]; then
    _pass "$1"
  else
    _fail "$1" "应存在但不存在: $2"
  fi
  return 0
}

# assert_no_file <desc> <path>
assert_no_file() {
  if [ ! -e "$2" ]; then
    _pass "$1"
  else
    _fail "$1" "应不存在但存在: $2"
  fi
  return 0
}

# relay <platform> <subcommand> [args...] —— 固定 token=report 的调用简写
relay() {
  bash "$RELAY" "$BB" report "$@"
}

# done_testing —— 汇总并以此决定退出码；测试文件的最后一行必须调用它
done_testing() {
  _bb_cleanup
  printf '合计 %d 通过 / %d 失败\n' "$PASS" "$FAIL"
  if [ "$FAIL" -eq 0 ]; then
    return 0
  fi
  return 1
}
