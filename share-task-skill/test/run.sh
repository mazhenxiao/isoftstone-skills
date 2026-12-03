#!/usr/bin/env bash
# run.sh — 依次执行 test/*.test.sh 并汇总；任一文件退出码非零即判定失败
# 用法：bash test/run.sh   或   npm test
# 约束：bash 3.2 兼容、零依赖；不加 set -e（单个测试失败要继续跑完其余文件）

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TEST_DIR="$ROOT/test"

# ---- 语法关卡：状态机主体是 JS，bash -n 查不了它，先过 node --check，失败即整体失败 ----
CORE="$ROOT/scripts/relay-core.cjs"
if ! command -v node >/dev/null 2>&1; then
  echo "FAIL: 未找到 node，无法执行 node --check $CORE" >&2
  exit 1
fi
if core_err="$(node --check "$CORE" 2>&1)"; then
  echo "语法关卡: node --check scripts/relay-core.cjs → OK"
else
  echo "FAIL: node --check scripts/relay-core.cjs 未通过，测试中止" >&2
  printf '%s\n' "$core_err" >&2
  exit 1
fi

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
