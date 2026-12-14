#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SKILL="$ROOT/skills/doc-to-markdown"
PY="${PYTHON:-python3}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/doc-to-markdown-test.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

if ! "$PY" -c 'import markitdown, docx, pptx, openpyxl, lxml, PIL, pymupdf' 2>/dev/null; then
  echo "缺少测试依赖，请先执行：" >&2
  echo "  $PY -m pip install -r \"$SKILL/requirements.txt\"" >&2
  exit 1
fi

"$PY" "$ROOT/test/make_fixtures.py" --out "$TMP/fixtures" >/dev/null
"$PY" "$ROOT/test/test_pdf_layer.py" -v

run_case() {
  local kind="$1" input="$2" mode="$3"
  shift 3
  local name="${kind}-${mode}"
  echo "==> ${name}"
  "$PY" "$SKILL/scripts/convert.py" "$TMP/fixtures/$input" \
    -o "$TMP/$name.md" --json "$@" > "$TMP/$name.json"
  "$PY" "$ROOT/test/verify.py" \
    --report "$TMP/$name.json" --md "$TMP/$name.md" \
    --format "$kind" --mode "$mode"
}

run_case docx complex.docx enhanced --strict
run_case pptx demo.pptx enhanced --strict
run_case xlsx demo.xlsx enhanced --strict
run_case pdf hello.pdf enhanced --strict
run_case docx complex.docx simple --simple

echo "全部通过"
