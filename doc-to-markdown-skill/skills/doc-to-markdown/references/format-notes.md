# 各格式行为、验收与排障

本文件是 `SKILL.md` 的补充。只有遇到格式细节或转换异常时再读。下文 `$SKILL_DIR` 指本 skill 目录。

## 通用验收

每次重要转换后，至少确认：

```bash
python3 "$SKILL_DIR/scripts/convert.py" "输入.docx" -o /tmp/out.md --json --strict > /tmp/report.json
```

- 退出码 `0`
- `checks.replacement_chars == 0`
- `checks.mojibake_hints == []`
- `checks.cjk_missing_count == 0`
- `checks.empty_output == false`（加密/损坏而什么都读不出来的 PDF 走这条阻断，不再被 `chars=1` 放过）
- `warnings` 不含“输出为空”“转换失败”

`--strict` 只在四项不合格时返回退出码 `3`：`chars` 为 0（空输出）、`checks.replacement_chars`、
`checks.mojibake_hints`、`checks.cjk_missing_count`。其余告警（字形残留、假表格降级数、体积、未闭合围栏）
不参与判定。`--simple` 会主动跳过页眉/页脚/脚注/批注/文本框，因此 `cjk_missing_count` 可能大于 0，这是预期行为，不要误判为乱码。

## docx

### 转换链路

1. `DocxConverter`（mammoth）转正文、表格、图片、脚注。
2. `_docx_extras()` 直接读 zip 里的 XML，补：
   - `header*.xml` → `## 页眉`
   - `footer*.xml` → `## 页脚`
   - `footnotes.xml` / `endnotes.xml` → `## 脚注` / `## 尾注`
   - `comments.xml` → `## 批注`（格式：`作者：内容`）
   - `w:txbxContent` → `## 文本框`
3. `_promote_empty_headers()` 修正 Word 合并单元格造成的空表头。代码块里的表格示例**不参与提升**：
   代码判定与 PDF 表格门槛共用 `md_post.code_flags` 这一份 GFM 口径（``` 与 `~~~` 围栏、4 空格/Tab 缩进都算代码），
   否则文档里“如何写表格”的示例会被当成空表头改写掉——那是伪造内容，不是修结构。
4. `_append_novel()` 与正文去重：同一条内容已经在正文出现时不再追加章节。

### 常见现象

| 现象 | 原因 | 处理 |
|---|---|---|
| 页眉/页脚没出现在正文位置 | mammoth 不渲染页眉页脚 | 看文末 `## 页眉` / `## 页脚`，这是预期输出 |
| 表格第一行是空的 | Word 合并单元格/空表头 | 已自动提升首个非空行；若仍为空，检查源表是否整行空白 |
| 合并单元格内容重复 | Markdown 无法表达合并 | 文字不丢；需要严格结构时看源文档或转 HTML |
| 正文标题重复出现 | 页眉/文本框内容与正文相同 | `_append_novel()` 会去重；重复说明空白/标点不完全一致 |
| 脚注缺失 | 脚注在 `footnotes.xml`，mammoth 版本差异 | 看 `## 脚注`；仍缺失时用 `--json` 看 `warnings` |
| 批注缺失 | 批注不属于正文 | 看 `## 批注`；作者名会作为前缀 |

### mammoth 失败时

脚本会降级到 `python-docx` 解析正文与表格，并在 `warnings` 写明“图片无法导出”。此时：

1. 用 LibreOffice 重存为标准 docx：
   ```bash
   soffice --headless --convert-to docx --outdir /tmp "输入.docx"
   ```
2. 再转换重存后的文件。
3. 确认 `warnings` 里不再出现 mammoth 失败。

## pptx

- MarkItDown 原生输出标题、正文、表格、图表。
- `python-pptx` 读取演讲者备注，保留在 `### Notes:` 下。
- 图片以 base64 内联。
- SmartArt 文字可能缺失（python-pptx 限制）；需要时在 PowerPoint 里“另存为图片”或取消组合后再转。
- 备注中的中文会计入 `cjk_source_chars`，若缺失优先检查备注页是否被删除。

## xlsx

- 每个工作表输出一个 `## 工作表：<名称>`；隐藏表标注“（隐藏）”。
- 合并单元格按左上角锚点值展开到整个区域，因此会出现重复值。
- 单元格内的 竖线转义为 `\|`，换行转 `<br>`。
- 公式单元格：有缓存值时输出值；无缓存值时输出 `` `=公式` ``。
- 批注附在表后：``- `A1`（作者）：内容``。
- 嵌入图片附在表后，标注行列位置。
- 空工作表输出“（空工作表）”。
- 图片依赖 Pillow；只有 `openpyxl` 没有 Pillow 时图片会被跳过。

## PDF

- 文本型 PDF 走 MarkItDown（pdfplumber）提取文字与表格；PyMuPDF 另读一遍文本层，用作中文覆盖校验的
  比对依据，并按页面画像判定 `text`/`visual`（见 SKILL.md 的 pdf 行）。未装 PyMuPDF 时仍能转换，
  报告里 `checks.pdf_text_source=none` 并出警告。
- 文本模式的表格逐个过质量门槛（填充率 ≥0.6、无空列、单字列 <0.5）；不合格的不删内容，只去掉表格语法并留
  `> ⚠` 标记，降级数记在 `checks.pdf_tables_dropped`。文档里有未闭合代码围栏时其后表格未被校验，该值写 `-1`。
- 扫描件判定按页数缩放：**两侧**（PDF 文本层、markitdown 可见正文）都少于 `max(20, 40 × 页数)` 才算“文本极少”：
  - 有 `tesseract` + `pdftoppm`：`--ocr auto` 会自动尝试 OCR；`--ocr force` 强制 OCR。
  - 没有工具：报告会提示安装；不要假装转换完整。
- OCR 有两条成本闸（改成本只改这两个具名常量）：`OCR_MAX_PAGES = 120` 用 `pdftoppm -l` 限制栅格化页数
  （不是渲染完再丢），`OCR_TIME_BUDGET_S = 600` 是整段 OCR 的总时长预算，每页最长再等 180 秒。
  任一超限都只交已识别的部分，并在 `warnings` 里点名“只 OCR/只处理了前 N 页”+ 出路（分页处理后分别转换、
  或 `--ocr off`）。几十页的扫描件不要指望一次跑完。
- 加密 / 损坏 / 无文本层的 PDF：markitdown 抛异常时按空文本继续，由 PyMuPDF 侧的三值归因接管
  （`checks.pdf_text_source` = `pymupdf`/`unreadable`/`none`），警告会说“最常见原因是设了打开密码，先解密
  （`qpdf --password=… --decrypt`）再转”。此时**不会**再提示“可能是扫描件/去装 tesseract”——打不开的文件不是扫描件。
- 视觉主导（`pdf_mode=visual`）的整页图只渲染**前 40 页**（`VISUAL_MAX_PAGES`）：超出的页照常输出字号分层文本，
  md 内逐页留一行注释、报告里给一条总警告。加 `--no-images` 则一张整页图都不渲染（连前 40 页也没有），
  表格结构因此无人承载——需要整页图就去掉这个参数。
- `--pdf-mode visual` 与 OCR 冲突时文本优先：OCR 已补齐文本层就不再整页截图（报告仍是 `pdf_mode=text` 并出警告），
  确实要图请配 `--ocr off`。
- 中文 OCR 需要 `tesseract` 的 `chi_sim` 语言包：
  ```bash
  tesseract --list-langs | grep chi_sim
  ```
- OCR 结果会在报告里标 `ocr: true`。

## 旧版 doc / xls / ppt

- 先调用 LibreOffice 转 OOXML：
  ```bash
  soffice --headless --convert-to docx --outdir /tmp "输入.doc"
  ```
- 转换后的文件再走对应增强管线。
- 没有 LibreOffice 时脚本会直接报错，不会静默输出空文件。
- 结构异常的旧文件建议先手动用 Office/LibreOffice 打开并“另存为”新格式。

## 图片

- 图片本身内联 base64，输出以文件名作为标题。
- 装了 tesseract 时会尝试 OCR 并附文字；没有语言包时只保留图片。
- 超大图片会让 Markdown 体积迅速膨胀；批量处理时考虑 `--no-images`。

## 报告字段速查

| 字段 | 说明 |
|---|---|
| `format` | 识别出的格式 |
| `mode` | `enhanced` / `simple` |
| `images` | 本次见过的内联图片总数（`--assets-dir` 落盘后仍是这个口径，等于 md 里的链接数） |
| `base64_chars` | md 里**剩余**的内联 base64 字符数（估算体积用；`--assets-dir` 之后按交付文件重算） |
| `table_lines` | Markdown 表格行数，含表头与分隔行 |
| `chars` | 交付那份 Markdown 的字符数（`--assets-dir` 之后是改写后的长度） |
| `sections` | 追加的附加章节 |
| `warnings` | 转换提示 |
| `checks` | 乱码与中文覆盖检查 |
| `ocr` | 是否执行了 OCR |

`checks` 里以 `pdf_` 开头的字段与 `pdf_mode` 属 PDF 通道，**只在 PDF 转换的报告里出现**；其他格式的报告
里没有这些键（既不是 `0` 也不是 `-1`）。`cjk_missing_soft`/`replacement_soft` 更窄一层：**视觉模式真发生软化时
才写入**，文本模式 PDF 与非 PDF 报告都没有这两个键，读取一律 `.get()`。

## 安全边界

docx/pptx/xlsx 本质是 zip + XML。脚本用 lxml 解析时关闭实体展开、禁止网络访问、限制单个 XML part 为 64 MB，避免 XXE 与实体膨胀。加密文档无法解析，需先解除密码。
