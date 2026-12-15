#!/usr/bin/env python3
"""纯 Markdown 后处理原语：表格识别、质量门槛与降级。

本模块只做字符串进出——不碰 PyMuPDF、不碰文件系统。convert.py（docx/pptx/xlsx 通道）与
PDF 通道共用这一份表格判定，GFM 口径不会分叉。
"""

from __future__ import annotations

import re
import unicodedata

# 判据阈值（计划 Task 3：fill >= 0.6 and 空列 == 0 and 单字列占比 < 0.5）。
# 要改判定只改这两个数，单测钉的就是它们。
TABLE_FILL_MIN = 0.6
TABLE_SINGLE_COL_MAX = 0.5
TABLE_MARKER = "> ⚠ 以下为表格线推断失败的原始文本，未还原为表格结构。"
WARNING_UNCLOSED_FENCE = (
    "Markdown 里有未闭合的代码围栏：其后的表格没有过质量门槛，本次降级数记为 -1（未校验），"
    "不是「全部合格」。"
)

_PIPE_SPLIT_RE = re.compile(r"(?<!\\)\|")   # 单元格内的 \| 是转义竖线，不是列分隔
_SEP_CELL_RE = re.compile(r":?-{3,}:?")     # GFM 分隔行单元：--- / :--- / ---: / :---:
_FENCE_RE = re.compile(r"^( {0,3})(`{3,}|~{3,})")
_INDENT_RE = re.compile(r"^(?: {4}|\t)")


def is_table_line(line: str) -> bool:
    text = line.strip()
    return text.startswith("|") and text.endswith("|")


def table_cells(line: str) -> list[str]:
    text = line.strip()
    if text.startswith("|"):
        text = text[1:]
    if text.endswith("|"):
        text = text[:-1]
    return [cell.strip() for cell in _PIPE_SPLIT_RE.split(text)]


def is_separator_row(line: str) -> bool:
    if not is_table_line(line):
        return False
    cells = table_cells(line)
    return bool(cells) and all(_SEP_CELL_RE.fullmatch(cell) for cell in cells)


def is_cjk_char(ch: str) -> bool:
    """汉字码位段。convert.analyze 的中文覆盖统计与下面的"单字列"判据共用同一份口径。"""
    o = ord(ch)
    return (
        0x3400 <= o <= 0x4DBF
        or 0x4E00 <= o <= 0x9FFF
        or 0xF900 <= o <= 0xFAFF
        or 0x20000 <= o <= 0x2FA1F
    )


def is_single_cjk(text: str) -> bool:
    """单个汉字。

    ASCII 数字/字母刻意**不算**：「序号 1/2/3」这类列是真表格的常见形态，而设计稿里的数字网格
    由填充率与空列拦下（实测设计稿 79 个表块全靠这两条），不必再放宽这一判据去误伤英文表格。
    """
    return len(text) == 1 and is_cjk_char(text)


def code_flags(lines: list[str]) -> tuple[list[bool], bool]:
    """逐行标出「这行是代码内容吗」，并回答文档结尾是否还卡在未闭合的围栏里。

    Markdown 里有三种代码：``` 围栏、~~~ 围栏（闭栏须同字符且不短于开栏）、以及块起点的
    4 空格/Tab 缩进。门槛只处理表格语法，把代码里的竖线当表格改写出的是伪造内容。
    """
    flags: list[bool] = []
    fence_char: str | None = None
    fence_len = 0
    in_indented = False
    at_block_start = True  # 文件开头或上一行为空：此时缩进才是代码块，否则是段落延续
    for line in lines:
        body = line.strip()
        if fence_char is not None:
            flags.append(True)
            if body and set(body) == {fence_char} and len(body) >= fence_len:
                fence_char = None
                at_block_start = True
            continue
        # 缩进按绝对值算：GFM 里列表项内缩进 4 空格的表格是内容不是代码，这里会保守判成代码而放过。
        # 方向是安全的（宁可少改写），markitdown 的 PDF 输出也不产列表套表格；真要收就按列表深度减基线。
        indented = bool(_INDENT_RE.match(line))
        if in_indented:
            if not body or indented:      # 块内空行也可能是代码块的一部分，先按代码留着
                flags.append(True)
                continue
            in_indented = False
        if not body:
            flags.append(False)
            at_block_start = True
            continue
        if indented and at_block_start:
            in_indented = True
            flags.append(True)
            at_block_start = False
            continue
        match = _FENCE_RE.match(line)
        if match:
            fence_char = match.group(2)[0]
            fence_len = len(match.group(2))
            flags.append(True)
            at_block_start = False
            continue
        flags.append(False)
        at_block_start = False
    return flags, fence_char is not None


def table_is_fake(rows: list[list[str]]) -> bool:
    """rows = 表头行 + 数据行（分隔行已剔除），任一判据不过即为假表格。

    填充率的分母是「表头宽度 × 数据行数」，不是数据行实际单元数：各行参差的表块按自己短行的
    长度算分母，fill 恒为 1.0，正好绕过门槛（评审实测）。没有数据行（只有表头 + 分隔线的
    网格残骸）本身就是最典型的假表格。
    """
    if not rows:
        return True
    data = rows[1:]
    width = max(len(row) for row in rows)
    if not data or not width:
        return True
    filled = sum(1 for row in data for cell in row if cell)
    fill = filled / (width * len(data))
    empty_cols = single_cols = 0
    for col in range(width):
        present = [row[col] for row in rows if col < len(row) and row[col]]
        if not present:
            empty_cols += 1
        elif all(is_single_cjk(cell) for cell in present):
            single_cols += 1
    return not (
        fill >= TABLE_FILL_MIN
        and empty_cols == 0
        and single_cols / width < TABLE_SINGLE_COL_MAX
    )


def degrade_block(block: list[list[str]]) -> list[str]:
    """表格块 → 每行单元格用空格拼接的普通文本；空行（整行无内容）不产出。"""
    return [" ".join(cell for cell in row if cell) for row in block if any(row)]


def _starts_table(lines: list[str], index: int) -> bool:
    """`index` 处是**另一张**表格的起点：表头行下面紧跟着分隔行。

    GFM 里分隔行只属于它上面那一行。所以扫描数据行时一旦看到「表格行 + 分隔行」这对组合，
    当前表块就必须在这里切断 —— 否则两张之间缺空行时，第二张的表头会被并进第一张的块里，
    而它的分隔行因为「上一行不是表头」根本配不上对，整块逃过门槛（终评 M6，fail-open）。
    """
    return (
        is_table_line(lines[index])
        and index + 1 < len(lines)
        and is_separator_row(lines[index + 1])
    )


def gate_tables(md: str) -> tuple[str, int, str | None]:
    """PDF Markdown 里的表格逐个过质量门槛，未通过的降级为文本。

    返回 (改写后的 md, 降级数, 警告)。警告非空表示文档里有未闭合的围栏、其后的表格根本没被
    检查，此时降级数只覆盖检查到的部分——调用方要把它记成 -1，因为本模块的约定是未测不写 0，
    否则 0 会被读成「全查过且合格」。

    只删表格语法（竖线、分隔行），不删任何一个内容字符；降级位置留一行标记，让读者知道这段
    原本是表格线推断失败的产物。代码围栏与缩进代码里的竖线是原文内容，原样不动。

    表块边界：从表头行起，吃到「不是代码、不是分隔行、且不构成另一张表的 表头+分隔行」的表格行为止。
    两张表之间没有空行（markitdown 排版紧凑时的常态）也要各自过门槛，见 `_starts_table`。
    """
    lines = md.split("\n")
    code, unclosed = code_flags(lines)
    out: list[str] = []
    dropped = 0
    marker_open = False  # 上一条输出还在这段"原始文本"里：连续降级不重复标记
    index = 0
    while index < len(lines):
        line = lines[index]
        if code[index]:
            if line.strip():
                marker_open = False
            out.append(line)
            index += 1
            continue
        next_line = lines[index + 1] if index + 1 < len(lines) else ""
        if not is_table_line(line) or not is_separator_row(next_line):
            if line.strip():
                marker_open = False
            out.append(line)
            index += 1
            continue
        end = index + 2
        while (end < len(lines) and not code[end]
               and is_table_line(lines[end]) and not is_separator_row(lines[end])
               and not _starts_table(lines, end)):
            end += 1
        block = lines[index:end]
        rows = [table_cells(row) for row in block if not is_separator_row(row)]
        index = end
        if not table_is_fake(rows):
            out.extend(block)
            marker_open = False
            continue
        dropped += 1
        text_rows = degrade_block(rows)
        if not text_rows:  # 整块只有分隔线：没有内容可留，连标记行都不留
            continue
        if out and out[-1].strip():
            out.append("")
        if not marker_open:
            out.extend((TABLE_MARKER, ""))
            marker_open = True
        out.extend(text_rows)
        if end < len(lines) and lines[end].strip():
            out.append("")
    warning = WARNING_UNCLOSED_FENCE if unclosed else None
    return "\n".join(out), dropped, warning


# ---------------------------------------------------------------- 字形污染清洗
#
# markitdown/pdfplumber 从 PDF 抠字时会漏下三类脏东西，全是"读者看不出来、复制出来不能用"：
#   - `(cid:12)`：字体没有 ToUnicode 映射时 pdfplumber 吐的内部字符 id
#   - 部首补充区码位（U+2E80–U+2FDF）：字形回退产物，`⼀`(U+2F00) 本该是 `一`(U+4E00)
#   - `物 流 样 式`：PDF 按字形定位插的空格被当成真空格，中文词被切碎
# 两种 PDF 模式都要过这道工序：它们在文本层提取这一层是同一个来源。

CID_TOKEN_RE = re.compile(r"\(cid:\d+\)")
RADICAL_MIN, RADICAL_MAX = 0x2E80, 0x2FDF
_CJK_CLASS = "".join(
    f"{chr(o)}-{chr(hi)}"
    for o, hi in ((0x3400, 0x4DBF), (0x4E00, 0x9FFF), (0xF900, 0xFAFF), (0x20000, 0x2FA1F))
)
_SPACES_RE = re.compile(r" {2,}")
_SPACED_CJK_RE = re.compile(f"[{_CJK_CLASS}](?: {{1,2}})[{_CJK_CLASS}]")


def is_radical_char(ch: str) -> bool:
    """部首补充区 / Kangxi 部首区码位（正常中文排版不会出现）。"""
    return RADICAL_MIN <= ord(ch) <= RADICAL_MAX


def _normalize_radicals(text: str) -> tuple[str, int]:
    """能靠 NFKC 映射回规范汉字的就改，改不动的原样留着并计入残留。"""
    kept = []
    residue = 0
    for ch in text:
        if not is_radical_char(ch):
            kept.append(ch)
            continue
        mapped = unicodedata.normalize("NFKC", ch)
        if len(mapped) == 1 and is_cjk_char(mapped):
            kept.append(mapped)
        else:
            kept.append(ch)
            residue += 1
    return "".join(kept), residue


def _join_spaced_cjk(text: str) -> tuple[str, int]:
    """合并中文之间被字形定位插出来的空格。

    只碰 CJK↔CJK 的 1–2 个空格，且必须**反复**替换：`物 流 样 式` 一次替换只吃掉第一处，
    不循环就只剩 `物流 样式`。英文排版（`Hello World`）与非 CJK 两侧一律不动。
    """
    joined = text
    merges = 0
    while True:
        step = _SPACED_CJK_RE.sub(lambda m: m.group(0)[0] + m.group(0)[-1], joined)
        if step == joined:
            return joined, merges
        merges += len(_SPACED_CJK_RE.findall(joined))
        joined = step


def sanitize(md: str) -> tuple[str, dict]:
    """清掉三类字形污染，返回 (改写后的 md, 统计)。

    统计口径（Task 6 要写进 SKILL.md，别读成同一个意思）：
      - `pdf_cid_tokens`  清掉的 (cid:N) 令牌数（清完后输出里为 0）
      - `pdf_radical_chars` **残留**的部首区码位数，0 才算干净（能 NFKC 归一的已就地归一）
      - `pdf_spaced_cjk`  合并掉的中文内部空格处数
    代码围栏与缩进代码里的内容一个字节都不改：那是原文，不是提取污染。
    """
    lines = md.split("\n")
    code, _ = code_flags(lines)
    stats = {"pdf_cid_tokens": 0, "pdf_radical_chars": 0, "pdf_spaced_cjk": 0}
    for index, line in enumerate(lines):
        if code[index] or not line.strip():
            continue
        cleaned, hits = CID_TOKEN_RE.subn("", line)
        if hits:
            # 令牌删掉后剩下的空格是提取残骸，不是排版：连续的会挤歪中文合并判据，
            # 行尾两个空格在 CommonMark 里还是硬换行。只在真的删过东西的行上收拾。
            cleaned = _SPACES_RE.sub(" ", cleaned).rstrip()
        cleaned, residue = _normalize_radicals(cleaned)
        cleaned, merges = _join_spaced_cjk(cleaned)
        stats["pdf_cid_tokens"] += hits
        stats["pdf_radical_chars"] += residue
        stats["pdf_spaced_cjk"] += merges
        lines[index] = cleaned
    return "\n".join(lines), stats
