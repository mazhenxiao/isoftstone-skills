#!/usr/bin/env bash
# 仓库级一致性检查：把 docs/adding-a-skill.md 里的注册面变成机器判定。
# 用法: bash scripts/skill-lint.sh [--strict]
#   默认   FAIL 才非零退出（旧插件的骨架缺失记 WARN，不阻塞）
#   --strict WARN 也非零退出
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
exec "${PYTHON:-python3}" "$ROOT/scripts/skill_lint.py" "$@"
