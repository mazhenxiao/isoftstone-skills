---
name: doc-to-markdown
description: 把 Word(docx/doc)、PPT(pptx/ppt)、Excel(xlsx/xls)、PDF、图片及其他文档转换为单文件 Markdown。默认 UTF-8 无 BOM、图片内联 base64、docx 补齐页眉/页脚/脚注/批注/文本框、pptx 保留备注、xlsx 展开合并单元格，并自动校验乱码与中文丢字。只要用户提到文档转换、提取/读取文档内容、Word 转 Markdown、docx 转 md、PPT/Excel 转表格、PDF 提取文字、文档解析、防止乱码、markitdown、mammoth，或给出 .docx/.pptx/.xlsx/.pdf 路径并要求处理内容，就使用本 skill，即使用户没有明确说“转 Markdown”。
compatibility: 需要 Python 3.10+；依赖 markitdown>=0.1.10,<0.2、python-docx、python-pptx、openpyxl、lxml、Pillow。扫描件 OCR 需要 tesseract(含 chi_sim) 与 pdftoppm；旧版 .doc/.xls/.ppt 需要 LibreOffice(soffice)。
---

# 文档转 Markdown

用本 skill 目录下的 `scripts/convert.py` 完成转换。它封装 MarkItDown，并补上 MarkItDown 原生会丢失的内容，最后做编码与中文完整性校验。不要直接调用 `markitdown` CLI 处理 docx——CLI 会丢掉图片、页眉/页脚，也没有校验。

## 快速开始

先把 `SKILL_DIR` 换成本文件所在目录（Claude Code 插件安装后通常是
`~/.claude/plugins/doc-to-markdown/skills/doc-to-markdown`）：

```bash
SKILL_DIR="/path/to/doc-to-markdown"

# 默认输出到输入文件同目录的 <同名>.md
python3 "$SKILL_DIR/scripts/convert.py" "/path/复杂文档.docx"

# 指定输出位置，并把机器可读报告存到文件
python3 "$SKILL_DIR/scripts/convert.py" "/path/报告.xlsx" -o /tmp/报告.md --json > /tmp/报告.json

# 只看正文、不要图片和附加内容
python3 "$SKILL_DIR/scripts/convert.py" "/path/文档.docx" --simple

# 扫描版 PDF 强制 OCR（默认 auto：文本为空时才 OCR）
python3 "$SKILL_DIR/scripts/convert.py" "/path/扫描件.pdf" --ocr force
```

转换完成后用 Read 工具读生成的 `.md`。默认摘要打印在 stderr；加 `--json` 时报告打印在 stdout（建议重定向到文件），字段包括 `chars`、`images`、`table_lines`、`sections`、`warnings`、`checks`。`table_lines` 是 Markdown 表格行数（含表头行和 `| --- |` 分隔行），不是业务数据行数。输出目录不存在时脚本会自动创建。

## 默认增强内容

| 格式 | 行为 |
|------|------|
| docx | mammoth 转正文与表格；图片内联 base64；补 `页眉`、`页脚`、`脚注`、`尾注`、`批注`、`文本框` 章节（与正文重复的不再加） |
| pptx | 每页标题/正文/表格/图表；演讲者备注；图片内联 base64 |
| xlsx | 每个工作表独立表格；合并单元格按锚点值展开；`|` 转义为 `\|`、换行转 `<br>`；无缓存值的公式保留为 `` `=...` ``；批注与嵌入图片附在表后 |
| pdf | MarkItDown 原生（pdfplumber 提取表格）；文本极少时提示扫描件，可 `--ocr` |
| doc/xls/ppt | 先用 LibreOffice 转 OOXML，再走对应增强管线 |
| 图片 | 内联 base64；装了 tesseract 时附加 OCR 文本 |
| 其他 | MarkItDown 原生（html/csv/json/ipynb/epub/msg/zip 等） |

“图片内联 base64”意味着输出是一个自包含的 `.md` 文件，不依赖外部 assets 目录；代价是文件体积变大，超大文档可加 `--no-images`。

## 无乱码约定

脚本始终以 **UTF-8 无 BOM、LF 换行** 写文件，并在写完后校验：

- `checks.replacement_chars` 必须为 0（即无 `�`）
- `checks.mojibake_hints` 应为空（`锟斤拷`、`ï¿½`、`â€™` 等典型乱码）
- `checks.cjk_missing_count` 必须为 0：把源文档里的中文字符集合与输出对比，确认没有整段丢字
- `warnings` 里不应有“输出为空”“转换失败”

加 `--strict` 时，任何一项不合格都会返回退出码 3，适合批处理/自动化。出现问题时按顺序处理：

1. 若源文件是旧格式或结构异常，先用 LibreOffice 重存：
   `soffice --headless --convert-to docx --outdir /tmp "/path/输入.doc"`，再转换重存后的文件。
2. PDF 乱码或空白：`--ocr force` 走 OCR；确认 `tesseract --list-langs` 含 `chi_sim`。
3. 仍丢字：用 `--json` 查看 `cjk_missing_sample`，确认缺的是隐藏文字、批注还是图形内文字，并在答复中说明，不要假装完整。

## 常用参数

| 参数 | 说明 |
|------|------|
| `-o, --output` | 输出 `.md` 路径；默认与输入同目录 |
| `--format` | 强制 `docx/pptx/xlsx/xls/doc/ppt/pdf/image/native`；默认按魔数+扩展名识别 |
| `--no-images` | 不内联图片 |
| `--no-extras` | 不补页眉/页脚/脚注/批注/文本框 |
| `--simple` | 等价于 `--no-images --no-extras` |
| `--ocr auto\|off\|force` | PDF/图片 OCR 策略，默认 `auto` |
| `--stdout` | Markdown 写到 stdout（不要与 `--json` 同用） |
| `--json` / `--strict` / `--quiet` | 机器报告 / 校验失败返回非零 / 不打印摘要 |

## 已知边界

- Markdown 表格无法表达合并单元格：docx 的跨行/跨列在正文表格中会退化为重复或空单元格，但文字不会丢；空表头会提升首个非空行以保留列名；xlsx 已按锚点值展开。
- docx 中的浮动图形、嵌入式 OLE（Excel 图表、Visio 等）只保留可提取的文字，不渲染图形。
- pptx 的 SmartArt 文字可能缺失（python-pptx 限制），如有需要建议先“另存为图片”或拆组。
- 加密文档无法解析，需先解除密码。
- 扫描 PDF 的准确性取决于 tesseract 与语言包；OCR 结果会标注 `ocr: true`。

更细的格式行为、排障顺序与验收命令见 `references/format-notes.md`。

## 依赖安装

```bash
pip install "markitdown[docx,pptx,xlsx,xls,pdf,outlook]>=0.1.10,<0.2" python-docx python-pptx openpyxl lxml Pillow
```

macOS 可选：`brew install tesseract tesseract-lang poppler libreoffice`。
