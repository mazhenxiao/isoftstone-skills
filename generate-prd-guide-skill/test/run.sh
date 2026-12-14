#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SKILL="$ROOT/skills/generate-prd-guide"
PY="${PYTHON:-python3}"

if ! command -v "$PY" >/dev/null 2>&1; then
  echo "未找到 $PY" >&2
  exit 1
fi

if ! "$PY" -c 'import pytest' 2>/dev/null; then
  echo "缺少测试运行器，请先执行：$PY -m pip install pytest" >&2
  exit 1
fi

# 两侧 suite 都依赖 sys.path 指向各自 scripts/，必须在技能根执行
cd "$SKILL"

echo "==> fullstack"
"$PY" -m pytest -q tests/fullstack

echo "==> backend"
"$PY" -m pytest -q backend/tests

echo "全部通过"
