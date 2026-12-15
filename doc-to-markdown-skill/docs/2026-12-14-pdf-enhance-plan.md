# doc-to-markdown PDF 通道增强 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 PDF 通道产出可核对的 Markdown：中文丢字校验不再空转、视觉主导型 PDF 不再丢光内容、假表格不再冒充结构。

**Architecture:** 新增 `scripts/pdf_layer.py` 承载 PyMuPDF 侧的全部能力（文本层、画像判定、整页渲染、表格门槛、字形异常清洗），`convert.py` 只做编排与 CLI；`analyze()` 继续是所有格式共用的唯一校验出口，新指标以 `checks.*` 追加，不改既有语义。

**Tech Stack:** Python ≥3.10、PyMuPDF（新增依赖）、markitdown（既有）、stdlib `unittest`。

**Spec:** 共享黑板摘要 `doc2md-pdf-enhance/claude`（7 条改动清单）+ 本仓库 `docs/2026-12-10-doc-to-markdown-design.md`（单文件交付优先，见下「全局约束」第 2 条）。

> 存放位置偏离说明：writing-plans 默认写 `docs/superpowers/plans/`，本仓库既有约定是 `<plugin>-skill/docs/YYYY-MM-DD-*.md`（与 `2026-12-10-...-design.md`、`2026-12-14-wireframe-preview-design.md` 同级），按仓库约定入库。

## 实测基线（本计划所有阈值的出处）

`python3 scripts/convert.py <pdf> --json --strict` 当前结果：

| 文档 | 页数 | 文本层 CJK 种类 | 输出 CJK 种类 | 表格行 | 图片 | `cjk_source_chars` | exit |
|---|---|---|---|---|---|---|---|
| `物流样式和UI规范.pdf`（MasterGo 设计稿导出） | 17 | **546** | **546** | 237 | 0 | **0** | **0** |
| `零信任系统使用手册2.9.3.pdf`（截图手册） | 33 | 359 | 359 | 38 | **0**（PDF 内实际 5–6 图/页） | 0 | 0 |
| `hello.pdf`（CI 夹具，纯文本） | 1 | 0 | 0 | 0 | 0 | 0 | 0 |

（Task 1 实施时复测修正：原记「设计稿丢 35% 汉字」是把手册行的 359 错填到设计稿的输出列。实测两份样本 `missing=0`，汉字种类**没有**丢。被修的是机制而不是这个数字：`cjk_source_chars` 恒为 0 意味着这条校验对任何 PDF 都不可能被触发，包括真的丢字的文档 —— 由构造用例与变异测试证明它能触发，见 Task 1。）

真正丢失的是**图片**：手册每页 5–6 张截图、设计稿单页最多 206 张内嵌位图，`--strict` 全绿而 md 里 `data:image` 计数为 0。

PyMuPDF 侧画像（取前 12 页采样，与 `profile()` 的采样口径一致）：

| 文档 | chars/页（中位） | drawings/页（中位） | images/页（中位） | 页宽 |
|---|---|---|---|---|
| 设计稿 | 243 | **101.5** | 0.5（max 206） | 1440 |
| 手册 | 86.5 | **1** | **5** | 960 |
| hello.pdf 夹具 | 55 | 0 | 0 | 612 |

## Global Constraints

1. **PDF 之外的通道行为不变**：`convert_docx/pptx/xlsx/image/native` 与 `analyze()` 既有断言语义一律不动，新指标只追加。
2. **默认仍是单文件交付**（设计文档 §"单文件交付优先"）。`--assets-dir` 是显式 opt-in，不改变任何默认输出；设计文档需同步记一条 amendment。
3. **PyMuPDF 缺失时降级不报错**：`import pymupdf` 只允许出现在 `pdf_layer.py` 的函数内惰性导入（`fitz` 是已弃用别名，禁用）；缺依赖时 PDF 仍走 markitdown，但必须写出 `checks.pdf_text_source="none"` 并追加警告，不得静默。
4. **输出编码口径不变**：UTF-8 无 BOM、LF、末尾换行；`--strict` 的阻断条件只增不减。
5. 不新增 pip 依赖（除 PyMuPDF）；不联网、不连数据库；`requirements.txt` 与 `install.sh` 探测表必须同步。
6. 仓库 lint：入库文件不得出现本机绝对路径；shell 变量紧跟中文时必须 `${VAR}` 加界。
7. 提交一律 `git add -- <显式路径>`（本仓库含 `.qoder/worktrees/` 全量副本，禁止 `-A`）。

## Review Focus

规格里没写、但真人用到就会踩的输入类别，每条在对应任务里有钉死的用例：

- **没装 PyMuPDF 的机器**：PDF 必须仍能转换成功，且报告里能看出「中文覆盖未校验」，不能让 `--strict` 因为 `cjk_source_chars=0` 而假通过 → Task 1。
- **纯文本报告类 PDF（含 CI 夹具）**：绝不能因为字符少就被判成视觉主导而塞进整页 PNG（体积负优化）→ Task 2 Step 1 判定表。
- **扫描件（无文本层）**：OCR 通道既有行为不得被新逻辑抢跑，也不能 OCR 成功后又叠一遍整页图 → Task 2 Step 5 优先级链。
- **英文/无 CJK 的 PDF**：中文覆盖必须显式呈现为「不适用」，而不是 0/0 的假满分 → Task 1 Step 6。
- **修完之后报告口径的变化**：`cjk_source_chars` 从「恒为 0（校验不可能触发）」变成真实数字；确实丢字的 PDF 从此返回 exit 3，而视觉模式把「文本层缺字但整页图已承载」降为 warning。两件事都会被当成回归，必须在 SKILL.md/README 写清楚 → Task 4 Step 6 + Task 6 Step 3。

---

## 文件结构

| 文件 | 责任 |
|---|---|
| Create `skills/doc-to-markdown/scripts/pdf_layer.py` | PyMuPDF 侧全部能力：文本层、画像、整页 PNG、字号分层、表格门槛、字形异常统计 |
| Modify `skills/doc-to-markdown/scripts/convert.py` | `convert_pdf` 改走 pdf_layer；`analyze` 追加 checks；CLI 加 `--pdf-mode` / `--assets-dir`；体积阈值 15MB→4MB |
| Create `test/test_pdf_layer.py` | stdlib `unittest` 纯函数单测（`run.sh` 直接调用，不引 pytest） |
| Modify `test/make_fixtures.py` | 用 PyMuPDF 造 2 个 PDF 夹具：`cjk.pdf`（含中文文本层）、`visual.pdf`（矢量 + 中文 + 字号分层）；表格门槛用纯字符串单测覆盖，不再造 PDF |
| Modify `test/verify.py` | `--format pdf` 分支按新 checks 断言 |
| Modify `test/run.sh` | 新增 3 条端到端用例 + 跑单测 |
| Modify `skills/doc-to-markdown/requirements.txt`、`install.sh` | PyMuPDF 依赖与探测 |
| Modify `skills/doc-to-markdown/SKILL.md`、`evals/evals.json`、`README.md`、`package.json`、`.claude-plugin/marketplace.json`、`docs/2026-12-10-...-design.md` | 文档、用例、版本 1.0.0→1.1.0 |

---

### Task 1: PDF 文本层接入 —— 让中文丢字校验不再是空转

**Files:**
- Create: `doc-to-markdown-skill/skills/doc-to-markdown/scripts/pdf_layer.py`
- Modify: `doc-to-markdown-skill/skills/doc-to-markdown/scripts/convert.py:603-628`（`convert_pdf`）、`:852-858`（checks 初始化）
- Test: `doc-to-markdown-skill/test/test_pdf_layer.py`、`doc-to-markdown-skill/test/make_fixtures.py`

**Interfaces:**
- Produces:
  - `pdf_layer.HAVE_PYMUPDF: bool`（导入期探测，不抛异常）
  - `pdf_layer.open_pdf(path: Path)` → `pymupdf.Document | None`
  - `pdf_layer.text_layer(doc) -> str`
  - `convert.new_report() -> dict` —— 从 `main()` 的报告初始化块（`convert.py:840-859`）抽出，供测试构造空报告
  - `convert_pdf(path, ocr_mode, report) -> tuple[str, str]` —— 第二个返回值从今起是**真实文本层**（不再固定 `""`）；本任务**不动签名长度**，`pdf_mode` 形参由 Task 2 引入（否则就是一个无人使用的参数）
  - `report["checks"]["pdf_text_source"]`: `"pymupdf" | "none"`

- [x] **Step 1: 在 `make_fixtures.py` 里加中文 PDF 夹具**

`make_cjk_pdf(path)`：`pymupdf.open()` → `new_page()` → `insert_text((72,120), "物流样式与UI规范：中文覆盖校验", fontname="china-s", fontsize=24)` → `save(path)`。已实测 `china-s` 内置字体可离线写读中文。加入 `make_fixtures.py:211` 附近的产出清单。

夹具落在 `mktemp` 目录里（`run.sh:16` 的 `$TMP/fixtures`），所以单测**不能假定夹具已存在**：`test_pdf_layer.py` 的 `setUpClass` 自己 `sys.path` 挂上 `test/` 与 `scripts/`，调用 `make_fixtures.make_cjk_pdf(tmp/cjk.pdf)` 现造现用，`tearDownClass` 删临时目录。本机没装 PyMuPDF 时 `make_fixtures` 的 PDF 夹具函数打印 `SKIP: pymupdf 未安装` 后直接返回（不 `sys.exit`），单测用 `skipUnless(pdf_layer.HAVE_PYMUPDF)` 显式跳过 —— 跳过要看得见，不能变成静默通过；CI 装了 `requirements.txt`，这两条是实跑的。

- [x] **Step 2: 写失败单测**

```python
# test/test_pdf_layer.py
def test_text_layer_returns_actual_glyphs(self):
    doc = pdf_layer.open_pdf(CJK_PDF)
    self.assertIn("物流样式", pdf_layer.text_layer(doc))

def test_convert_pdf_no_longer_returns_empty_source(self):
    report = new_report()
    md, source = convert_pdf(CJK_PDF, "off", report)
    self.assertIn("中文覆盖校验", source)      # 修复前恒为 ""
    self.assertEqual(report["checks"]["pdf_text_source"], "pymupdf")
```

- [x] **Step 3: 跑单测确认失败**

Run: `python3 doc-to-markdown-skill/test/test_pdf_layer.py -v`
Expected: FAIL —— `pdf_layer` 模块不存在（或 `new_report` 未定义），两条用例都跑不起来

- [x] **Step 4: 实现 `pdf_layer.open_pdf` / `text_layer` / `HAVE_PYMUPDF`**

函数内惰性 `import pymupdf`；缺依赖时 `HAVE_PYMUPDF=False`、`open_pdf` 返回 `None`。页序拼接用 `"\n\n"` 分隔，与既有 `sections` 口径一致。同一步把 `main()` 里的报告初始化块抽成 `new_report()`，`main()` 改为调用它（行为不变，纯提取）。

- [x] **Step 5: `convert_pdf` 返回文本层并如实标注来源**

`source = pdf_layer.text_layer(doc) if doc else ""`；`report["checks"]["pdf_text_source"] = "pymupdf" if doc else "none"`；`"none"` 时 `report["warnings"].append("未安装 PyMuPDF：PDF 中文覆盖校验与视觉模式已跳过，当前仅 markitdown 文本。")`；返回 `(md, source)` 而非 `(md, "")`。

- [x] **Step 6: `analyze` 区分「校验跑了且没丢字」与「没得校验」**

在 `analyze()` 里，当 `source_text` 为空且 `report["format"] == "pdf"` 时置 `report["checks"]["cjk_source_chars"] = -1`（哨兵，表示不适用/未校验）；`main()` 的摘要行据此打印 `中文覆盖=未校验` 而不是 `0/0`。`has_blocking_issues()` 保持只看 `cjk_missing_count`，`-1` 不阻断——阻断条件是"确实丢了字"，不是"没装依赖"。

- [x] **Step 7: 把单测挂进 `run.sh` 并跑通**

`run.sh:16` 生成夹具之后插入一行 `"$PY" "$ROOT/test/test_pdf_layer.py"`（stdlib `unittest`，不引 pytest —— 本插件 CI 只装 `requirements.txt`）。

Run: `python3 doc-to-markdown-skill/test/test_pdf_layer.py -v && bash doc-to-markdown-skill/test/run.sh`
Expected: 单测全绿；`run.sh` 既有 5 条用例仍 exit 0（`hello.pdf` 无中文 → `cjk_source_chars=-1`，verify.py 的 `allow_missing` 逻辑不受影响）

- [x] **Step 8: 加真实行为回归（本机有样例才跑）**

```python
@unittest.skipUnless(os.environ.get("DOC2MD_SAMPLE_PDF"), "需要本机设计稿样例")
def test_design_pdf_coverage_is_measured_not_assumed(self):
    ...  # 断言 checks["cjk_source_chars"] > 0，并只在 cjk_source_chars > 0 时断言 missing 口径
```

只断言**覆盖度被真实测量出来**，不断言丢字：复测证明两份本机样本 `missing=0`（原文此处按「丢 35%」写，是基线表填错，已由 Ruling R9 更正）。丢字必须阻断这件事由构造用例（`source_text` 里放一个 md 中不存在的汉字）+ 变异测试证明。

Run: `DOC2MD_SAMPLE_PDF=<设计稿.pdf 路径> python3 doc-to-markdown-skill/test/test_pdf_layer.py -v`

- [x] **Step 9: 提交**

```bash
git add -- doc-to-markdown-skill/skills/doc-to-markdown/scripts/pdf_layer.py \
           doc-to-markdown-skill/skills/doc-to-markdown/scripts/convert.py \
           doc-to-markdown-skill/test/test_pdf_layer.py \
           doc-to-markdown-skill/test/make_fixtures.py
git commit -m "fix(doc-to-markdown): PDF 用真实文本层校验中文覆盖，--strict 不再假通过"
```

---

### Task 2: PDF 画像判定 —— `--pdf-mode auto` 与 sparse 口径修正

**Files:**
- Modify: `pdf_layer.py`、`convert.py`（`convert_pdf`、`build_parser`、`main`）
- Test: `test/test_pdf_layer.py`、`test/make_fixtures.py`（`make_visual_pdf`）

**Interfaces:**
- Consumes: `pdf_layer.open_pdf`
- Produces:
  - `pdf_layer.profile(doc) -> dict[str, int|float] | None`：`pages` / `chars_median` / `drawings_median` / `images_median` / `page_pt`（PostScript 点，非像素；采不到时返回 `None`，见 R18/R20）
  - `pdf_layer.is_visual(p: dict) -> bool`
  - `report["checks"]["ocr_ran"]: bool`
  - `convert.py` 新增 CLI `--pdf-mode auto|text|visual`（默认 `auto`），`report["pdf_mode"]: "text"|"visual"`

- [x] **Step 1: 写判定表用例（阈值直接钉基线数字）**

```python
CASES = [
    # pages, chars_median, drawings_median, images_median, expect_visual
    (17, 243, 101, 0,   True),    # MasterGo 设计稿：矢量线为主
    (33,  86,   1, 5,   True),    # 截图手册：正文稀薄 + 每页多图
    (1,   55,   0, 0,   False),   # hello.pdf 纯文本夹具
    (10, 1800, 40, 2,   False),   # 图多但正文充分的报告 —— 整页截图是体积负优化
]
```

规则：`(drawings_median >= 20 or images_median >= 1) and chars_median < 600`。`chars_median` 是**逃生阀**而不是判据：正文已经足够承载信息时不再叠整页图。600 取自基线（前 12 页采样）——设计稿中位 243、手册中位 86，留 2.4 倍余量；报告类通常 >1000。判成文本而确实漏了图，用户显式 `--pdf-mode visual` 兜底（写进 SKILL.md 已知边界）。

- [x] **Step 2: 跑用例确认失败** → `AttributeError: ... 'profile'`

- [x] **Step 3: 实现 `profile` / `is_visual`**

`drawings` 用 `len(page.get_drawings())`、`images` 用 `len(page.get_images(full=True))`；中位数用 `statistics.median`。页数 >12 时只取前 12 页采样（设计稿 17 页全量 `get_drawings()` 明显变慢，采样够用）。采样窗口必须是**前 12 页连续**并断言到页序号，不是"读到 12 条为止"。

两条硬约束（评审后补，R18/R19）：一页都没读到时 `profile()` 返回 `None`，调用方回落 `text` **并追加警告**，绝不允许"空画像"伪装成"测出来是文本主导"；`profile()` 只在 `pdf_mode == "auto"` 且 OCR 未成功时调用（实测矢量重的设计稿 12 页 `get_drawings()` 约 7.3s），扫描触发条件需要的页数直接取 `doc.page_count`。

- [x] **Step 4: `convert_pdf` 按 `pdf_mode` 分流**

`auto` → `is_visual(profile)` 决定；结果写 `report["pdf_mode"]`。本任务里 `visual` 分支先只 `report["warnings"].append("视觉主导：整页图与层级还原在 Task 4 落地，当前仍为文本输出")`，把行为变更留给下一个任务，保证本任务可独立验收。

- [x] **Step 5: `sparse` 判定改用画像，并钉死 OCR 与 visual 的先后**

`convert.py:607` 的 `sparse = len(visible_nonspace) < 20` 改为：**OCR 触发条件 = 文本层可见字符 < `max(SCAN_CHARS_MIN, SCAN_CHARS_PER_PAGE * pages)` 且 markitdown 输出的可见文本同样低于该阈值**（两侧阈值常量与视觉判据一样具名）。只看文本层是单边判据（原 R17 裁定推翻本条旧措辞）：pymupdf 逐页读取失败而 markitdown 正常时，单边规则会用 OCR 整体替换掉一份健康输出。扫描件两侧都接近 0，设计稿/手册两侧都饱满，不会被误判为扫描件。既有 `--ocr auto|off|force` 语义不变。

优先级必须是 **OCR 先、visual 后**，且二者不叠加：文本层为空 → 先跑 OCR；OCR 出了文本 → `pdf_mode="text"`（不再整页截图，否则等于把同一页交两遍）；OCR 关闭/失败/仍为空 → `pdf_mode` 才由画像决定。用例钉这条链：`chars_median == 0 and images_median == 1`（扫描件）→ `pdf_mode` 取决于 OCR 是否可用，断言 `checks["ocr_ran"]` 与 `pdf_mode` 不会同时出现「OCR 成功 + visual」。

- [x] **Step 6: 跑单测 + 端到端 + 手工确认**

`run.sh` 补 1 条 `run_case pdf cjk.pdf cjk --strict`（→ 共 6 条；`verify.py` 的 `--mode` 取值随之扩到 `cjk|visual|assets`，`run_case` 用 `${kind}-${mode}` 命名才不会和 `pdf-enhanced` 撞车），`verify.py` 的 pdf 分支开始断言 `pdf_mode` / `pdf_text_source`。OCR 与视觉的优先级链（Step 5）放在**单测**里、用桩替换 OCR 函数来断言 —— 本机 tesseract 缺 `chi_sim`，端到端不能依赖它。

Run: `bash doc-to-markdown-skill/test/run.sh`
Expected: 6 条全绿；`--pdf-mode text` 对设计稿输出与今天一致；`--pdf-mode visual` 目前只多一条 warning。

- [x] **Step 7: 提交** `feat(doc-to-markdown): PDF 画像判定与扫描件口径修正`

---

### Task 3: 表格质量门槛 —— 假表格降级为文本，不冒充结构

**Files:**
- Modify: `pdf_layer.py`、`convert.py`
- Test: `test/test_pdf_layer.py`（纯函数字符串输入，不需要 PDF）

**Interfaces:**
- Produces: `md_post.gate_tables(md: str) -> tuple[str, int, str | None]`（改写后的 md、降级数、未闭合围栏警告；修复轮按 R23/R25 从 `pdf_layer` 迁到 `md_post` 并加第三项）；`report["checks"]["pdf_tables_dropped"]: int`，未校验（visual 分支或未闭合围栏）记 `-1`

- [x] **Step 1: 写门槛用例**

```python
GOOD = "| 状态 | 数量 | 占比 |\n| --- | --- | --- |\n| 已发布 | 12 | 40% |\n| 草稿 | 3 | 10% |\n"
SPLIT = "| 状 | 态 | 数 | 量 |\n| --- | --- | --- | --- |\n| 已 | 发 | 布 | 12 |\n"
HOLES = "| 名称 |  | 说明 |\n| --- | --- | --- |\n| A |  | ok |\n"
SPARSE = "| a | b | c |\n| --- | --- | --- |\n| x |  |  |\n"
```

断言：`GOOD` 原样保留、dropped=0；`SPLIT`（列全是单字，即"操作"被切成"操"/"作"）、`HOLES`（整列空）、`SPARSE`（填充率 <0.6）三种均 dropped=1，且降级后**字符一个不少**（转成 `|` 分隔的行内文本），只是不再是表格语法。

- [x] **Step 2: 跑用例确认失败** → `AttributeError: ... 'gate_tables'`

- [x] **Step 3: 实现门槛**

逐表计算：填充率 = 非空单元格/总单元格；空列数；单字列占比（列内非空值全为 1 个 CJK 字符）。判据 `fill >= 0.6 and 空列 == 0 and 单字列占比 < 0.5`，否则降级：表头行 + 数据行按 `a b c` 拼接成普通段落行，分隔行删除。降级数计入 `pdf_tables_dropped`，并在 md 里该位置留一行 `> ⚠ 以下为表格线推断失败的原始文本，未还原为表格结构。`

- [x] **Step 4: 接到 `convert_pdf`**（仅 `report["pdf_mode"] == "text"` 时调用——visual 分支的表格已在整页图里；docx/xlsx 表格不经此门）

- [x] **Step 5: 跑单测 + 基线复测**

Run: `bash doc-to-markdown-skill/test/run.sh`
Expected: 设计稿基线 `table_lines` 从 237 降到 **< 40**（其余降级为文本），`verify.py` 的 `cjk_missing_count==0` 仍成立（降级不丢字）。

- [x] **Step 6: 提交** `feat(doc-to-markdown): PDF 表格质量门槛，未过门槛降级为文本`

---

### Task 4: 视觉模式输出 —— 整页 PNG + 字号分层标题

**Files:**
- Modify: `pdf_layer.py`、`convert.py`
- Test: `test/test_pdf_layer.py`、`test/make_fixtures.py`（`make_visual_pdf` 复用）

**Interfaces:**
- Consumes: `pdf_layer.profile` / `is_visual` / `open_pdf`
- Produces:
  - `pdf_layer.render_page_png(doc, index: int, scale: float = 1.0) -> bytes`
  - `pdf_layer.heading_level(size: float) -> int`（返回 0 表示不进标题层）
  - `pdf_layer.visual_md(doc) -> str`
  - `pdf_layer.sanitize(md: str) -> tuple[str, dict]`
  - `report["checks"]` 新增 `pdf_cid_tokens` / `pdf_radical_chars` / `pdf_spaced_cjk` / `cjk_missing_soft`

- [x] **Step 1: 写字号分层与图片数用例**

夹具 `visual.pdf`：两页，每页 `insert_text` 三行（fontsize 64 / 28 / 12，`fontname="china-s"`）+ `draw_rect` 若干。断言：

```python
self.assertEqual(pdf_layer.heading_level(64), 2)
self.assertEqual(pdf_layer.heading_level(48), 2)   # 37–59 落在最大档与 H3 之间，归 H2
self.assertEqual(pdf_layer.heading_level(28), 3)
self.assertEqual(pdf_layer.heading_level(20), 0)   # 导语级不进标题
self.assertEqual(pdf_layer.heading_level(12), 0)
md = pdf_layer.visual_md(doc)
self.assertEqual(md.count("data:image/png;base64,"), 2)   # 页数 == 图数
self.assertIn("## ", md)
self.assertNotIn("##### ", md)
```

- [x] **Step 2: 跑用例确认失败**

- [x] **Step 3: 实现 `sanitize`（两种模式都要过，不只是视觉模式）**

`pdf_layer.sanitize(md) -> tuple[str, dict]`：统计并清零 `(cid:N)` 令牌、部首补充区码位 `U+2E80–U+2FDF`、CJK 之间被空格拆开的片段（合并 `物 流 样 式` → `物流样式`，只处理 CJK↔CJK 单空格，不动英文排版）。写入 `checks.pdf_cid_tokens` / `pdf_radical_chars` / `pdf_spaced_cjk`，非零即追加 warning。基线实测设计稿的 CJK 空格污染只有 2–4 处，所以这里是**统计 + 保守合并**，不是激进去空格：断言 `pdf_spaced_cjk` 是"修掉的处数"而不是阈值告警。

- [x] **Step 4: 实现 `render_page_png` / `heading_level` / `visual_md`**

分层阈值取自黑板结论：`>=60 → H2`、`22–36 → H3`、`19–21 → 加粗导语`、`15–18 → 正文`、`<=14 → <details> 折叠标注`；黑板没覆盖的 `37–59` 归 H2（设计稿里这一档只出现在跨页大标题，与 60 同级）。`heading_level` 对 `None`/异常字号返回 0（设计稿首页只有 1 个字号档、7 个字符，必须能空手而归）。`visual_md` 用 `page.get_text("dict")` 取带字号的 span 按上述分层落地，再在每页末尾追加该页整页 PNG（`scale=1.0`，基线 17 页 ≈ 6.33MB 原始 / ≈8.5MB base64），页序稳定 —— **文本与图并存**，不能只导图，否则 Markdown 变成不可检索的图片堆。

- [x] **Step 5: 接入 `convert_pdf`**

文本分支：`md = sanitize(md)[0]`。视觉分支：`md = visual_md(doc)` 后同样过 `sanitize`，写 `report["pdf_mode"]="visual"`；`report["images"]` 由 `analyze()` 的 `md.count("data:image/")` 自然得出（顶层键，不是 `checks.*`），视觉模式下应恰好等于页数 —— 断言结果而不是赋值。`pdf_mode` 的判定已在 Task 2 完成，本步只补输出。

- [x] **Step 6: 视觉模式下把「丢字」从阻断降为警告**

整页 PNG 已经承载了页面内容，文本层缺字不再是"内容丢失"。规则：`report["pdf_mode"] == "visual"` 时，`cjk_missing_count > 0` 走 warning（文案点明"文本层缺 N 个字，已由整页图承载，可复制文本不全"）并置 `checks["cjk_missing_soft"] = True`；`text` 模式维持 Task 1 之后的硬阻断。

用例不靠夹具造丢字（`china-s` 生成的文本层能干净提取，观察不到该分支），而是**直接喂 `analyze()`**：`source_text` 里放一个 md 中不存在的汉字，分别在 `pdf_mode="visual"` 与 `"text"` 下断言分叉，再各接一条 `has_blocking_issues()` 断言：

```python
def test_text_mode_missing_glyphs_blocks_under_strict(self): ...   # has_blocking_issues True → exit 3
def test_visual_mode_missing_glyphs_warns_but_passes(self): ...    # cjk_missing_soft True，不阻断
```

- [x] **Step 7: `verify.py` 的 pdf 分支加断言 + 补视觉 e2e 用例**

`--format pdf --mode enhanced` 时要求 `pdf_cid_tokens == 0`、`pdf_radical_chars == 0`；`--mode visual` 时额外要求 `images >= pages`。`run.sh` 补 `run_case pdf visual.pdf visual --strict`（→ 共 7 条）。

- [x] **Step 8: 跑全套** → `bash doc-to-markdown-skill/test/run.sh` 全绿

- [x] **Step 9: 基线复测（设计稿 + 手册）**

```bash
python3 .../convert.py <设计稿.pdf> -o /tmp/ui.md --json --strict   # 期望 exit 0，pdf_mode=visual，images==17（此前 0）
python3 .../convert.py <设计稿.pdf> -o /tmp/ui.md --json --strict --pdf-mode text  # 期望 exit 0，cjk_source_chars==546（此前恒 0）
python3 .../convert.py <手册.pdf> -o /tmp/zt.md --json --strict     # 期望 exit 0，images>=33（此前为 0）
```
Expected: 三条都符合括号内结果 —— 视觉模式补回丢失的图片（黑板清单 ③），文本模式让覆盖度第一次成为真实数字（清单 ①）。设计稿本身 `missing=0`，因此两种模式都不该返回 3；真丢字的文档才阻断。

- [x] **Step 10: 提交** `feat(doc-to-markdown): PDF 视觉模式（整页图 + 字号分层 + 字形清洗）`

---

### Task 5: `--assets-dir` 与体积阈值

**Files:**
- Modify: `convert.py`（`build_parser`、`main`、`analyze:759`）
- Test: `test/test_pdf_layer.py` 同级新建断言（放 `test/test_pdf_layer.py` 的 `TestAssets` 类）

**Interfaces:**
- Produces: `convert.externalize_images(md: str, assets_dir: Path, md_path: Path) -> tuple[str, int]`；CLI `--assets-dir DIR`

- [x] **Step 1: 写用例**

一段含 2 个 `data:image/png;base64,...` 的 md → 断言 `externalize_images` 后：md 内 `data:image` 计数为 0、出现 `![](assets/xxx.png)` 相对路径、目录里落 2 个可解码 PNG、返回 count==2；且**未给 `--assets-dir` 时 md 一字不变**。

- [x] **Step 2: 跑用例确认失败**

- [x] **Step 3: 实现**

格式无关的后处理（放在 `main()` 里 `analyze()` **之后**、写文件之前），因此 docx/pptx/xlsx/pdf 共用，且 `checks.images` / `checks.base64_chars` 继续反映真实图片数（若先落盘再统计，视觉用例的 `images >= pages` 断言会集体变成 0）。`assets/` 目录名 = `--assets-dir` 相对输出 md 的路径；文件名用内容 sha1 前 12 位，重复图片自然去重。

- [x] **Step 4: 体积阈值 15MB → 4MB，且告警文案给出出路**

`analyze()` 内 `report["base64_chars"] > 15_000_000` 改 `> 4_000_000`（基线设计稿 base64 ≈8.5MB，正好落在原来 15MB 的静默区），文案改为「可用 `--assets-dir assets` 把图片落盘、md 内改引相对路径（输出不再是单文件），或用 `--no-images` 丢弃图片」。

- [x] **Step 5: 跑全套** → 全绿；`run.sh` 增加 `run_case pdf visual.pdf assets --assets-dir "$TMP/assets-out"` 一条（→ 共 8 条；`assets` 模式分支放宽 `data:image` 断言，改为断言落盘文件数 == 报告里的 `images`）

- [x] **Step 6: 提交** `feat(doc-to-markdown): 加 --assets-dir 出口，体积告警阈值降到 4MB`

---

### Task 6: 依赖、文档、evals、版本

**Files:**
- Modify: `requirements.txt`、`install.sh:155-169`、`SKILL.md`、`evals/evals.json`、`README.md`、`package.json`、`.claude-plugin/marketplace.json`、`docs/2026-12-10-doc-to-markdown-design.md`

- [x] **Step 1: `requirements.txt` 加 `PyMuPDF>=1.24,<2`**；`install.sh` 依赖探测表加 `"PyMuPDF": "pymupdf"` 一项（探测失败按既有风格给提示，不 hard fail）；`run.sh:10` 的导入探测加 `pymupdf`（测试套件按声明依赖硬校验，与 markitdown 等一致；`convert.py` 对最终用户仍是软降级）。

- [x] **Step 2: SKILL.md 四处同步**：默认增强表 pdf 行（写清 text/visual 两态与判据 `drawings>=20 或 images>=1，且 chars<600`）、参数表加 `--pdf-mode` / `--assets-dir`、校验字段清单加 7 个新 `checks.*`（`pdf_text_source` / `ocr_ran` / `pdf_tables_dropped` / `pdf_cid_tokens` / `pdf_radical_chars` / `pdf_spaced_cjk` / `cjk_missing_soft`）、已知边界加一条「设计稿导出型 PDF 的表格线为矢量绘制，结构不可自动还原，已降级为文本；正文充分的报告类 PDF 不会被判为视觉主导，需要整页图时显式 `--pdf-mode visual`」。

- [x] **Step 3: 写明报告口径与退出码的行为变更**（Review Focus 第 5 条）：SKILL.md 与 README 各一段——修复前 `cjk_source_chars` 对 PDF 恒为 0，中文覆盖校验不可能被触发；修复后它是真实的汉字种类数，确实丢字的文档会返回 3，这是把「假通过」变成真失败，不是回归。顺带记录已知噪声：markitdown 的 pdfplumber 路径对某些字体每页刷 `Could not get FontBBox`（本机设计稿样本 782 行，`--strict` 不受影响），属上游行为，写进已知边界。

- [x] **Step 4: `evals/evals.json` 加第 4 例**「设计稿导出型 PDF」：prompt 用 `visual.pdf` 夹具；expected_output 断言 `pdf_cid_tokens == 0`、`radical == 0`、`images >= pages`、`cjk_missing_count == 0`、表格不得出现单字列。

- [x] **Step 5: 版本 1.0.0 → 1.1.0**：`doc-to-markdown-skill/package.json` 与 `.claude-plugin/marketplace.json` 的 `doc-to-markdown` 条目同步（lint 校验两者一致）；`test/run.sh` 通过数写进 README。

- [x] **Step 6: 设计文档 amendment**：在 `docs/2026-12-10-doc-to-markdown-design.md` 的「单文件交付优先」段后追加一句：`--assets-dir` 为显式 opt-in，默认不变，不推翻该决定。

- [x] **Step 7: 全量验证**（`scripts/skill-lint.sh` 在本分支不存在，改为等价自检：`/Users/` 绝对路径 0 处、frontmatter 三键齐全、Markdown 表格转义竖线逐行核对，见台账 Task 6）

```bash
bash doc-to-markdown-skill/test/run.sh     # 期望：全部通过
bash scripts/skill-lint.sh                  # 期望：0 FAIL
python3 -c "import sys; sys.path.insert(0,'doc-to-markdown-skill/skills/doc-to-markdown/scripts')"  # 无循环导入
```

- [x] **Step 8: 提交** `docs(doc-to-markdown): PDF 增强文档、evals 与依赖同步，升 1.1.0`

---

## 剩余任务 TODO（可见清单）

执行方式（用户 2026-12-15 决定）：控制器亲自实现 T3 修复轮与 Task 4/5/6，只在两处叫外部评审 ——
门禁①（md_post 重构 + Task 3 的 4 条 Important）、门禁②（整分支终评）。

### T3 修复轮（进行中，fix base `e0602da`）

- [x] 新建 `scripts/md_post.py`：表格原语与 `gate_tables` 迁入，`pdf_layer.py` 回归「只碰 PyMuPDF」（R23）
- [x] `convert.py` 的 `_is_table_line`/`_table_cells`/`_is_separator` 改为从 `md_post` 导入；`complex.docx`/`demo.xlsx` 输出逐字节不变
- [x] 围栏守卫认 ``` 与 `~~~`（同字符、长度 ≥ 开栏）及 4 空格/Tab 缩进代码块（R25）
- [x] 围栏未闭合时出警告，`pdf_tables_dropped` 写 `-1` 而非静默 `0`（R25/R26）
- [x] 填充率分母改 `width × 数据行数`（R25）
- [x] 断言助手放行 `:` 并补对齐行用例；`assert_characters_kept` 扩到全部降级用例 + 一次真夹具（R26）
- [x] 视觉模式下 `pdf_tables_dropped = -1`
- [x] 门禁①：scoped re-review（两轮：4 条 Important 全修 + 复评通过）

### Task 4 视觉模式

- [x] `render_page_png(scale=1.0)` + `heading_level` 字号分层：≥37（含 37–59）→H2、22–36→H3、19–21→加粗导语、15–18→正文、≤14→`<details>` 折叠；H1 与 H4 永不产出
- [x] `visual_md` 用文本层 span 重建正文 + 每页整页 PNG；显式断言 md 里无 pdfplumber 表格残留（R21）
- [x] `sanitize` 落 `md_post.py`，`render_page_png`/`heading_level`/`visual_md` 留 `pdf_layer.py`（R24）
- [x] 丢字校验：视觉模式降为 warning，文本模式仍硬阻断（R6）
- [x] 视觉模式下 U+FFFD 同样降为 warning（`checks.replacement_soft`）——手册实测 2 处来自被裁字形，整页图已承载（R28）
- [x] 顺手收 Task 2 deferred：单边形状读取失败判 unmeasured（四维度全读到才算画像）；`page_pt` 采样守卫
- [x] 基线复测（设计稿 17 页 / 手册 33 页）：视觉模式 `images == pdf_pages`、`--pdf-mode text` 下 `cjk_source_chars=546`、三条全部 exit 0

### Task 5 图片出口与体积阈值

- [x] `externalize_images(md, assets_dir, md_path)`：内容寻址文件名（sha1 前 12 位）+ 相对 md 的链接，排在 `analyze()` 之后、写文件之前（R3）
- [x] `--assets-dir` 相对**输出 md 所在目录**解析（不是 cwd）：图片与 md 是一套东西，换目录打开也得能看到图（R30）
- [x] `--stdout` + `--assets-dir` 直接拒绝（exit 2）：管道里没有相对路径可引，落盘等于偷偷写 cwd（R7）
- [x] 坏数据不半成品落盘：base64 严格校验（先摘空白以容忍折行）、建目录/写盘失败该图留内联（R31）
- [x] 体积告警阈值 15MB → 4MB（`SIZE_WARN_CHARS`），文案给两条出路（`--assets-dir` / `--no-images`）
- [x] `run.sh` 第 8 条 `pdf-assets` + `verify.py --mode assets`（断言无 `data:image`、每个相对链接都指向真实文件、`images == 链接数`）

### Task 6 对外契约与交付物

- [x] `install.sh` 探测表加 PyMuPDF
- [x] `SKILL.md` 四处同步（新 checks 键 / 新参数 / text-visual 判据 / 已知边界）+ `references/format-notes.md:79` 陈旧口径
- [x] `evals/evals.json` 第 4 例（设计稿导出型 PDF）
- [x] 版本 1.0.0 → 1.1.0（`package.json` + `.claude-plugin/marketplace.json`）
- [x] `README.md` 文件树补 `pdf_layer.py`/`md_post.py`/`test_pdf_layer.py`
- [x] 门禁②：整分支终评 → **REQUEST CHANGES**（0 Critical / I-1..I-6 / M1..M10，报告 `final-review.md`）
- [x] 终评修复轮：单个 subagent 一次收完 16 条 → commit `8a8341c`（155 单测 / 9 端到端全绿，非 PDF 通道逐字节不变）
- [x] 修复轮 scoped 复评（`a965753..2dff77c`）：15 项里 14 项判定成立，**I-3 判「修了但修错」**
      （locked.pdf 在 `--strict` 下返回 0）+ `chars == 0` 这道门结构性不可达 → 控制器按 breaker 规则亲自收口
      （新增 `checks.empty_output` 真判据、OCR 缺页不再一律指上限、`assets_dir` 键只在落盘时出现）
- [ ] `superpowers:finishing-a-development-branch`（合并方式由人决定）
