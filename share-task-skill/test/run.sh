#!/usr/bin/env bash
# run.sh — 依次执行 test/*.test.sh 并汇总；任一文件退出码非零即判定失败
# 用法：bash test/run.sh   或   npm test
# 约束：bash 3.2 兼容、零依赖；不加 set -e（单个测试失败要继续跑完其余文件）

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TEST_DIR="$ROOT/test"

files_total=0
files_failed=0
failed_names=""

for f in "$TEST_DIR"/*.test.sh; do
  [ -e "$f" ] || continue # 无测试文件时 glob 不展开，跳过字面量
  files_total=$((files_total + 1))
  name="$(basename "$f")"
  echo "==== $name ===="
  if bash "$f"; then
    echo "---- $name: PASS"
  else
    rc=$?
    files_failed=$((files_failed + 1))
    failed_names="${failed_names}${name}(${rc}) "
    echo "---- $name: FAIL (exit ${rc})"
  fi
  echo
done

echo "==== 测试文件 ${files_total} 个，失败 ${files_failed} 个 ===="
if [ "$files_failed" -gt 0 ]; then
  echo "失败清单: ${failed_names% }" >&2
  exit 1
fi
exit 0
