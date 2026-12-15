# doc-to-markdown — 文档转单文件 Markdown

把 Word(docx/doc)、PPT(pptx/ppt)、Excel(xlsx/xls)、PDF、图片转换成**一个自包含的 Markdown 文件**：UTF-8 无 BOM、图片内联 base64、保留 docx 页眉/页脚/脚注/批注/文本框、pptx 演讲者备注、xlsx 合并单元格，并在转换后校验乱码与中文丢字。PDF 还会按页面画像自动区分文本型与视觉主导型（设计稿/截图手册），后者补齐整页图与字号分层。

## 解决什么问题

直接调用 `markitdown` CLI 处理复杂 docx 会丢图片、页眉页脚，也不告诉你有没有丢字。本插件在 MarkItDown 之上补了三层：

1. **补齐内容**：docx 的页眉、页脚、脚注、尾注、批注、文本框；pptx 备注；xlsx 批注与嵌入图片。
2. **修正结构**：xlsx 合并单元格按锚点值展开；docx 空表头提升首个非空行；竖线、换行做 Markdown 转义。
3. **事后校验**：U+FFFD、典型乱码、源文档中文字符集覆盖率三项硬检查，`--strict` 不合格直接非零退出；PDF 另校验表格质量门槛与字形污染。

## 安装

### Claude Code（推荐）

```bash
/plugin marketplace add mazhenxiao/isoftstone-skills
/plugin install doc-to-markdown@isoftstone-skills
```

### 本地 clone

```bash
bash doc-to-markdown-skill/install.sh install    # 软链到 ~/.claude/plugins 并注册
bash doc-to-markdown-skill/install.sh check      # 检查 Python 依赖与可选工具
bash doc-to-markdown-skill/install.sh deps       # 安装 Python 依赖
```

`install.sh` 只创建指向本目录的软链；目标已存在且不是该软链时会停止，不会覆盖或删除现有目录。

### Python 依赖

需要 Python 3.10+：

```bash
python3 -m pip install -r skills/doc-to-markdown/requirements.txt
```

可选工具：

| 工具 | 用途 |
|---|---|
| `soffice`（LibreOffice） | 转换旧版 `.doc/.xls/.ppt` |
| `tesseract` + `chi_sim` | 扫描版 PDF / 图片 OCR |
| `pdftoppm`（poppler） | PDF 转图片后再 OCR |
| `PyMuPDF` | PDF 文本层校验与视觉模式（软依赖：缺了仍能转 PDF，报告会写明） |

## 快速开始

下文 `$SKILL_DIR` 指本 skill 所在目录。Claude Code 插件安装后通常是
`~/.claude/plugins/doc-to-markdown/skills/doc-to-markdown`；用户级 Qoder skill 是
`~/.qoder/skills/doc-to-markdown`。

```bash
SKILL_DIR="/path/to/doc-to-markdown"

# 默认输出到输入文件同目录的 <同名>.md
python3 "$SKILL_DIR/scripts/convert.py" "/path/复杂文档.docx"

# 指定输出位置，并把机器可读报告存到文件
python3 "$SKILL_DIR/scripts/convert.py" "/path/报告.xlsx" -o /tmp/报告.md --json > /tmp/报告.json

# 只看正文、不要图片和页眉页脚等附加内容
python3 "$SKILL_DIR/scripts/convert.py" "/path/文档.docx" --simple

# 扫描版 PDF 强制 OCR
python3 "$SKILL_DIR/scripts/convert.py" "/path/扫描件.pdf" --ocr force

# 设计稿/截图型 PDF：默认自动判视觉主导，整页图 + 字号分层
python3 "$SKILL_DIR/scripts/convert.py" "/path/设计稿.pdf" --json --strict

# 只要可检索文本 / 把图片落到 assets 目录
python3 "$SKILL_DIR/scripts/convert.py" "/path/设计稿.pdf" --pdf-mode text
python3 "$SKILL_DIR/scripts/convert.py" "/path/设计稿.pdf" --assets-dir assets
```

转换完成后直接用 Read 工具读生成的 `.md`。默认摘要打印在 stderr；加 `--json` 时报告打印在 stdout。

## 增强矩阵

| 格式 | 行为 |
|---|---|
| docx | mammoth 转正文与表格；图片内联 base64；补 `页眉`、`页脚`、`脚注`、`尾注`、`批注`、`文本框` 章节（与正文重复的不再加）；空表头提升首个非空行 |
| pptx | MarkItDown 原生（标题/正文/表格/图表）；演讲者备注；图片内联 base64 |
| xlsx | openpyxl 逐表渲染；合并单元格按锚点值展开；`\|` 转义、换行转 `<br>`；无缓存值的公式保留为 `` `=...` ``；批注与嵌入图片附在表后 |
| pdf | MarkItDown（pdfplumber）取正文与表格，PyMuPDF 读文本层做中文覆盖校验；`auto` 按版面画像分两态：`text` 假表格过质量门槛降级为文本、`visual`（`drawings≥20` 或 `images≥1` 且 `chars<600`）按字号分层重建 + 每页整页 PNG（前 40 页）；文本极少时按页数缩放判为扫描件，可 `--ocr`（单次最多 120 页 / 600 秒） |
| doc/xls/ppt | 先用 LibreOffice 转 OOXML，再走对应增强管线 |
| 图片 | 内联 base64；装了 tesseract 时附加 OCR 文本 |
| 其他 | MarkItDown 原生（html/csv/json/ipynb/epub/msg/zip 等） |

“图片内联 base64”意味着输出是一个自包含的 `.md`，不依赖外部 assets 目录；代价是文件体积变大。超大文档可加 `--no-images` 丢弃图片（**PDF 同样生效**：文本层带出的图会被剥掉，视觉主导也不再渲染整页图，只留字号分层文本），或 `--assets-dir assets` 把图片落盘、md 改引相对路径（显式 opt-in，输出不再是单文件）。

## 无乱码契约

脚本始终以 **UTF-8 无 BOM、LF 换行** 写文件，并在写完后校验：

| 检查项 | 合格标准 |
|---|---|
| `checks.replacement_chars` | `0`（无 `�`） |
| `checks.mojibake_hints` | `[]`（无 `锟斤拷`、`ï¿½`、`â€™` 等典型乱码） |
| `checks.cjk_missing_count` | `0`（源文档中文字符集全部出现在输出中） |
| `checks.empty_output` | `false`（转换确实产出了可见内容；空输出看这个键，`chars` 至少为 1） |
| `warnings` | 不含“输出为空”“转换失败” |

PDF 通道追加的校验字段（`-1` = 没测，区别于 `0` = 测了且合格）。**这些字段只出现在 PDF 转换的报告里**：
其他通道的报告里一个都没有，不会以 `0` 或 `-1` 的形式占位：

| 字段 | 合格标准 |
|---|---|
| `checks.pdf_text_source` | `pymupdf`；`none`/`unreadable` 表示中文覆盖未校验或读不出文本层（伴随警告） |
| `checks.pdf_pages` | 与文档实际页数一致；读不到为 `-1` |
| `checks.ocr_ran` | 本次是否真跑了 OCR（与顶层 `ocr` 同源） |
| `checks.pdf_tables_dropped` | 文本模式下被降级的假表格数；视觉模式/围栏未闭合为 `-1` |
| `checks.pdf_cid_tokens` | 清掉的 `(cid:N)` 令牌数（输出里为 0） |
| `checks.pdf_radical_chars` | 残留的部首区码位数，`0` 才算干净 |
| `checks.pdf_spaced_cjk` | 合并掉的中文内部空格处数（修掉的个数，不是阈值告警） |
| `checks.cjk_missing_soft` / `checks.replacement_soft` | **软化真发生时才写入**的 `true`：文本层缺陷已由整页图承载，降为警告；未软化则没有这两个键，读取用 `.get()` |

加 `--strict` 时，只有 `empty_output`（空输出，注意不是 `chars == 0`）、`replacement_chars`、`mojibake_hints`、`cjk_missing_count`
四项不合格返回退出码 `3`，适合批处理/CI；其余字段（含 `pdf_radical_chars`、`pdf_tables_dropped`、未闭合围栏
提示、体积告警）只出警告、不阻断。视觉模式还会把缺字与 U+FFFD 降为警告（`cjk_missing_soft`/`replacement_soft`）。

> 1.1.0 口径变更：修复前 `checks.cjk_source_chars` 对 PDF 恒为 0（校验没有比对依据，任何 PDF 都不可能因丢字
> 返回 3），现在它是真实的汉字种类数——**确实丢字的文档从此返回 3**。这是把假通过变成真失败，不是回归。
> 视觉模式则把“文本层缺字 / U+FFFD”降为警告，因为整页 PNG 已经承载了这些内容。

`--json` 报告字段：

| 字段 | 含义 |
|---|---|
| `chars` | 交付那份 `.md` 的字符数（用了 `--assets-dir` 时按落盘改写后的文件算） |
| `images` | 本次**见过**的内联图片总数；`--assets-dir` 落盘后仍按“见过”算，与 md 里的链接数一致 |
| `base64_chars` | 仍留在 md 里的内联 base64 字符数（用于估算体积）；`--assets-dir` 之后按交付文件重算，体积告警也随之撤销或改写 |
| `table_lines` | Markdown 表格行数（含表头行与 `\| --- \|` 分隔行，不是业务数据行数） |
| `sections` | 额外追加的章节名（页眉/页脚/脚注/批注/文本框等） |
| `warnings` | 转换过程中的提示 |
| `checks` | 上述完整性检查结果 |
| `pdf_mode` | PDF 实际走的分支（`text`/`visual`），仅 PDF 有 |
| `assets_dir` | 用了 `--assets-dir` 且有图片落盘时为目录路径 |

## 验证记录

用 4.0 MB 的真实需求规格说明书（含 31 张表、12 张图、页眉页脚）做回归：

- 输出 5.1 MiB 单文件 Markdown，12 张图片全部内联
- 814/814 个源中文字符全部覆盖，`cjk_missing_count=0`
- `replacement_chars=0`，无乱码特征
- 31/31 张表列数一致，210 行 Markdown 表格
- 正文段落、表格单元格段落、媒体文件数量与源文档一致

测试用例覆盖：复杂 docx（空表头/合并表头/图片/页眉/页脚/脚注/批注/文本框）、pptx（备注/图片/表格）、xlsx（合并单元格/竖线/换行/公式/批注/图片）、文本 PDF、中文 PDF 夹具、视觉主导 PDF（整页图 + `--assets-dir` 落盘 + 41 页的整页图上限）、`--no-images` / `--simple`（PDF 两条通道都不出图）、带打开口令的 PDF（归因 + JSON 报告）、OCR 的页数与时长两道闸，以及代码块内的示例表不被改写。

```bash
bash test/run.sh
# 155 个单测（1 个用例需本机设计稿样例，设 DOC2MD_SAMPLE_PDF 才跑）+ 9 条端到端用例
```

真实样例回归（本机两份中文 PDF）：

| 文档 | 修复前 | 修复后 |
|---|---|---|
| 设计稿导出（17 页，206 张内嵌位图/页） | 图片 0 张、237 行假表格、`cjk_source_chars=0` | 整页图 17 张、假表格 0 行、`cjk_source_chars=546`；`--assets-dir` 后 md 从 8.07MB 降到 10KB |
| 零信任使用手册（33 页截图） | 图片 0 张 | 整页图 33 张，`--strict` 通过 |

## 已知边界

- Markdown 表格无法表达合并单元格：docx 的跨行/跨列在正文表格中会退化为重复或空单元格，但文字不会丢；xlsx 已按锚点值展开。
- docx 中的浮动图形、嵌入式 OLE（Excel 图表、Visio 等）只保留可提取文字，不渲染图形。
- pptx 的 SmartArt 文字可能缺失（python-pptx 限制）；需要时先“另存为图片”或拆组。
- 加密文档无法解析，需先解除密码（`qpdf --password=… --decrypt`）。这类 PDF 现在仍交付 JSON 报告：
  `checks.pdf_text_source=unreadable` + 一句点名“打开密码”的警告，不再被上游异常抛成退出码 2，
  也不会被误判为扫描件。
- 扫描 PDF 的准确性取决于 tesseract 与语言包；OCR 结果会标注 `ocr: true`。
- OCR 有成本闸：单次转换最多栅格化并识别**前 120 页**（`pdftoppm -l`），整段 OCR 另有 **600 秒**总预算；
  任一超限都只做前面几页，`warnings` 里写明“只 OCR 了前 N 页”并建议分页处理或 `--ocr off`。
- 视觉模式的整页图**只渲染前 40 页**（41 页起仍输出字号分层文本，md 内逐页留注释 + 一条总警告）：
  整页 PNG 全部进内存再拼字符串，必须有上限；嫌大用 `--no-images` 或 `--pdf-mode text`。
- `--pdf-mode visual` 在 OCR 已补齐文本层时会被拒并退回 `text`（这是设计：整页图会盖掉更准确的 OCR 文本），
  要强制整页图请配 `--ocr off`。
- 设计稿导出型 PDF 的表格线是矢量版面网格，结构不可自动还原：文本模式降级为文本并留 `> ⚠` 标记，视觉模式改由整页图承载。
- 部分设计稿 PDF 文本层混用部首区码位，能 NFKC 归一的已归一，残留数记在 `checks.pdf_radical_chars` 并出警告。
- markitdown 的 pdfplumber 路径对某些字体每页刷 `Could not get FontBBox` 到 stderr（本机样本 782 行），属上游行为，不影响 `--strict`。
- 测试口径的两处坦白：① 扫描件夹具是用 `make_pdf(blank, text="")` 造的“没有文字的页”，**不是真无文本层**
  （PDF 里仍有隐藏文字），所以“文本极少 → 触发 OCR”这条判据目前只在桩（stub）下被证明，缺一份真扫描件夹具；
  ② `test_pdf_layer.py` 里 `pdf_tables_dropped == 1` 的真夹具用例依赖 markitdown/pdfplumber 的分块排版，
  上游 0.1.x 排版一变这条测试就会红——**这是预期信号**（提示该重跑回归、必要时锁 `test/requirements.lock`），
  不是转换坏了。

更细的格式行为、排障顺序与验收命令见
[skills/doc-to-markdown/references/format-notes.md](skills/doc-to-markdown/references/format-notes.md)。

## 目录结构

```text
doc-to-markdown-skill/
├── .claude-plugin/plugin.json
├── README.md
├── package.json
├── install.sh
├── docs/
│   ├── 2026-12-10-doc-to-markdown-design.md
│   └── 2026-12-14-pdf-enhance-plan.md
├── test/
│   ├── run.sh
│   ├── make_fixtures.py
│   ├── test_pdf_layer.py
│   └── verify.py
└── skills/
    └── doc-to-markdown/
        ├── SKILL.md
        ├── requirements.txt
        ├── scripts/
        │   ├── convert.py     # 编排与 CLI
        │   ├── pdf_layer.py   # PyMuPDF 侧：文本层、画像、整页图、字号分层
        │   └── md_post.py     # 纯 Markdown 后处理：表格门槛、字形污染清洗
        ├── references/format-notes.md
        └── evals/evals.json
```

## 维护说明

本仓库是插件的源码事实源。`~/.qoder/skills/doc-to-markdown` 若保留了一份副本，更新时需要手动同步；也可以把它换成指向本目录
`skills/doc-to-markdown` 的软链，避免两份实现漂移。

`convert.py` 依赖 MarkItDown 0.1.x 的若干私有入口，因此 `requirements.txt` 锁定 `>=0.1.10,<0.2`。升级 MarkItDown 前请先跑 `bash test/run.sh`。
