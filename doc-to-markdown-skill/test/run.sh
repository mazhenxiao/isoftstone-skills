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
# cjk 夹具只有 16 个文本层字符，按页数缩放的扫描件阈值(40/页)会触发 OCR；
# 装了 poppler+tesseract 的机器上 OCR 会整页替换输出，本用例要测的是画像判定，故关掉。
run_case pdf cjk.pdf cjk --strict --ocr off
run_case docx complex.docx simple --simple
# visual 夹具是矢量重的设计稿形态：整页图必须补上（此前 images 恒为 0）。
run_case pdf visual.pdf visual --strict --ocr off --pdf-mode visual
# assets 模式：--assets-dir 相对输出 md 所在目录解析，图片落盘、md 只引相对路径。
run_case pdf visual.pdf assets --strict --ocr off --pdf-mode visual --assets-dir 整页图

echo "全部通过"
