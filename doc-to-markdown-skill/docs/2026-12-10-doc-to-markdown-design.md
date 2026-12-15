# doc-to-markdown 设计说明

日期：2026-12-10

## 背景

AI 工具读取 Word/PPT/Excel/PDF 时，直接调用 `markitdown` CLI 有三个问题：

1. **丢内容**：docx 的页眉、页脚、批注不渲染；xlsx 的合并单元格、批注、嵌入图片丢失。
2. **无校验**：转换成功不代表没丢字。编码错误、字体缺失、mammoth 降级都可能产出看似正常但缺段的 Markdown。
3. **不自包含**：图片默认落到外部 assets 目录，换机器或换会话后链接失效。

目标是把这些“看起来能用”的转换，变成**可验证的交付物**：一个 UTF-8 无 BOM 的 `.md`，图片内联，中文覆盖率可核对，不合格时明确失败。

## 目标与非目标

**目标**

- 覆盖 docx/doc、pptx/ppt、xlsx/xls、PDF、图片与 MarkItDown 原生格式。
- docx 补齐页眉、页脚、脚注、尾注、批注、文本框。
- xlsx 展开合并单元格，转义竖线与换行，保留公式、批注、嵌入图片。
- 输出单文件 Markdown，默认图片 base64 内联。
- 转换后做 U+FFFD、典型乱码、中文字符集覆盖三项检查。
- 以 Claude Code plugin 形式分发，同时提供本地安装与测试脚本。

**非目标**

- 不渲染浮动图形、OLE 对象、SmartArt 图形本身，只保留可提取文字。
- 不追求 Markdown 表达合并单元格；Markdown 表格没有这个语义。
- 不替代 OCR 引擎；扫描件质量取决于 tesseract 与语言包。

## 架构

```text
输入文件
  │
  ├─ detect_kind()：扩展名 + zip 魔数 + OLE 魔数
  │
  ├─ docx ──► DocxConverter(mammoth) ──► 正文/表格/图片/脚注
  │             └─ _docx_extras()：zip + lxml 补页眉/页脚/脚注/尾注/批注/文本框
  │             └─ _promote_empty_headers()：空表头提升
  │
  ├─ pptx ──► PptxConverter ──► 正文/表格/备注/图片
  │
  ├─ xlsx ──► openpyxl 双开（data_only / 公式）──► 逐表渲染 + 批注 + 图片
  │
  ├─ pdf  ──► MarkItDown(pdfplumber) ──► 文本稀疏时可选 OCR
  │
  ├─ doc/xls/ppt ──► LibreOffice 转 OOXML ──► 复用上面的管线
  │
  └─ _write_text()：UTF-8 无 BOM、LF
        │
        └─ analyze()：U+FFFD / 乱码特征 / CJK 覆盖率
              │
              └─ --strict：不合格退出码 3
```

## 关键决策

### 1. 包装 MarkItDown，而不是调用 CLI

CLI 没有钩子补页眉页脚，也不返回结构化报告。`convert.py` 直接使用 `DocxConverter` / `PptxConverter` 与 `StreamInfo`，并在外面套增强与校验层。

代价是依赖 MarkItDown 0.1.x 的私有入口（`markitdown._stream_info`）。因此：

- `requirements.txt` 锁定 `>=0.1.10,<0.2`；
- 运行时检查版本，低于 0.1.10 报错，高于等于 0.2 打警告；
- 升级前必须跑 `test/run.sh`。

### 2. 图片默认 base64 内联

单文件交付优先。base64 会让体积增大约 1/3，但避免了“md 和 assets 目录必须一起搬”的隐式依赖。超大文档用 `--no-images` 逃生。

> **Amendment（2026-12-15，v1.1.0）**：PDF 视觉模式把每页整页 PNG 内联进来，实测设计稿单文件 8.07MB，
> 只靠 `--no-images` 逃生等于在"丢内容"和"打不开的体积"之间二选一。新增 `--assets-dir` 作为**显式 opt-in**
> 出口（图片落盘、md 改引相对路径），默认行为一字不变，仍然单文件交付优先；本决定不被推翻。
> 体积告警阈值随之从 15MB 降到 4MB（基线 8.07MB 正好落在旧阈值的静默区里）。

### 3. docx 附加内容直接读 XML

mammoth 不渲染页眉页脚，批注也不在正文。用 `zipfile` 读 `header*.xml`、`footer*.xml`、`footnotes.xml`、`comments.xml`、`document.xml` 中的 `w:txbxContent`，按章节追加。

安全上：

- lxml `XMLParser(resolve_entities=False, no_network=True, huge_tree=False)`；
- 单个 XML part 上限 64 MB；
- 只读 zip 内已知路径，不执行宏、不跟随外部关系。

### 4. 空表头提升

Word 合并单元格常让 mammoth 生成：

```markdown
|  |  |  |
| --- | --- | --- |
| 跨列合并表头 | | |
```

首行全空时，把第一个非空数据行提升为表头，并重建分隔行。这样列名不会丢，AI 读取时也能正确理解表结构。

### 5. 校验用字符集覆盖，不做全文比对

全文比对会被空格、标点、转义差异干扰。这里只比较**源文档出现过的中文字符集合**是否都出现在输出中：

- 优点：能抓“整段丢失”“字体导致缺字”，误报少；
- 局限：不能发现同一字符的重复次数变化，也不覆盖纯英文内容；
- 因此报告同时给出 `replacement_chars` 与 `mojibake_hints` 作为补充信号。

### 6. plugin 分发 + 本地 install.sh

按仓库现有 `<name>-skill/` 结构打包：

- `.claude-plugin/plugin.json` 声明插件；
- `skills/doc-to-markdown/` 放 SKILL.md、脚本、依赖、参考文档、evals；
- `install.sh` 默认软链到 `~/.claude/plugins/doc-to-markdown` 并注册，拒绝覆盖已有非软链目录；
- `test/run.sh` 生成小型 fixture，端到端验证四种格式与 simple 模式。

## 失败模式与处理

| 失败 | 行为 |
|---|---|
| mammoth 抛异常 | 降级 python-docx，正文/表格仍输出，图片丢失并在 `warnings` 说明 |
| xlsx 加密/损坏 | 抛 `ConversionError`，不输出空文件 |
| PDF 文本极少 | 提示扫描件；有 OCR 工具时可 `--ocr force` |
| 中文丢字 | `warnings` 给出缺失字符示例；`--strict` 退出码 3 |
| 检测到乱码 | `warnings` 列出特征；`--strict` 退出码 3 |
| 图片 base64 过大 | 提示体积，建议 `--no-images` |

## 验证记录

真实文档：4.0 MB、31 张表、12 张图、含页眉页脚的需求规格说明书。

- 输出 5.1 MiB、12 张图内联；
- 814/814 中文字符覆盖；
- 0 个 U+FFFD，0 个乱码特征；
- 31/31 张表列数一致，正文/表格/媒体数量与源一致。

自动测试覆盖：

- docx：空表头 + 合并表头 + 图片 + 页眉 + 页脚 + 脚注 + 批注 + 文本框；
- pptx：正文 + 表格 + 图片 + 演讲者备注；
- xlsx：合并单元格 + `|` + 换行 + 公式 + 批注 + 嵌入图片；
- PDF：文本型最小 PDF；
- `--simple`：不出现 base64 与附加章节。

## 后续

- 若 MarkItDown 0.2 稳定，评估迁移并解除 `<0.2` 限制；
- 需要严格表格结构时，可增加 HTML 旁路输出，而不是继续挤压 Markdown；
- 扫描件场景可考虑把 OCR 语言包检查前置到 `install.sh check`（已检查 `chi_sim`）。
