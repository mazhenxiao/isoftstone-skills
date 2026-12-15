#!/usr/bin/env python3
"""把文档转换为单文件 Markdown：UTF-8、无 BOM、图片内联 base64、带完整性校验。

增强点：
- docx：正文用 MarkItDown/mammoth，图片内联；补充页眉、页脚、脚注、尾注、批注、文本框
- pptx：MarkItDown 原生（表格/图表/备注），图片内联
- xlsx：openpyxl 逐表渲染，展开合并单元格、转义竖线、保留公式与批注、导出图片
- pdf：MarkItDown 原生（pdfplumber 表格）+ PyMuPDF 文本层；扫描件可选 OCR（pdftoppm + tesseract）；
  按页面画像判定文本/视觉主导（--pdf-mode auto|text|visual）；文本模式下未过质量门槛的假表格降级为文本
- doc/xls/ppt：优先用 LibreOffice 转成 OOXML 后走增强管线
- 图片：内联 base64，可选 OCR
- 其他：MarkItDown 原生
"""

from __future__ import annotations

import argparse
import hashlib
import os
import base64
import contextlib
import datetime as dt
import json
import mimetypes
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

import md_post
import pdf_layer

try:
    from lxml import etree as LET
except ImportError:
    LET = None

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
REPLACEMENT = "\ufffd"
MOJIBAKE_HINTS = ("锟斤拷", "ï¿½", "Ã©", "Ã¤", "Ã»", "â€™", "â€œ", "â€", "Â£", "銆", "鈥")
MAX_XML_PART = 64 * 1024 * 1024
DATA_IMAGE_RE = re.compile(r"!\[[^\]]*\]\(data:[^)]*\)")
IMAGE_LINK_RE = re.compile(r"!\[[^\]]*\]\((?!https?://)[^)]*\)")
# 扫描件阈值与 pdf_layer 的视觉判据同一套纪律（R20）：要改判定只改这两个数，用例表钉的就是它们。
SIZE_WARN_CHARS = 4_000_000      # 内联图片超过 ~3MB 原文就告警：基线设计稿 base64 ≈8.5MB 曾在 15MB 的静默区
SCAN_CHARS_MIN = 20              # 下界：单页文档至少要有这么多可见字符才算有正文
SCAN_CHARS_PER_PAGE = 40         # 每页字符数：让"每页几十字"的多页薄文档也判得出来

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".tif", ".tiff", ".svg"}
KIND_BY_EXT = {
    ".docx": "docx",
    ".docm": "docx",
    ".doc": "doc",
    ".pptx": "pptx",
    ".pptm": "pptx",
    ".ppt": "ppt",
    ".xlsx": "xlsx",
    ".xlsm": "xlsx",
    ".xls": "xls",
    ".pdf": "pdf",
}
for _ext in IMAGE_EXTS:
    KIND_BY_EXT[_ext] = "image"


class ConversionError(Exception):
    pass


# ---------------------------------------------------------------- 依赖

def _pkg_version(name: str) -> str:
    try:
        from importlib.metadata import version

        return version(name)
    except Exception:
        return "0"


def _version_tuple(text: str) -> tuple:
    parts = []
    for part in re.split(r"[.\-+]", text):
        if part.isdigit():
            parts.append(int(part))
        else:
            break
    return tuple(parts)


def _load_markitdown():
    try:
        from markitdown import MarkItDown
        from markitdown._stream_info import StreamInfo
        from markitdown.converters import DocxConverter, PptxConverter
    except ImportError as exc:
        raise ConversionError(
            "缺少 markitdown 依赖。请执行：\n"
            '  pip install "markitdown[docx,pptx,xlsx,xls,pdf,outlook]>=0.1.10,<0.2" python-docx openpyxl'
        ) from exc
    parsed = _version_tuple(_pkg_version("markitdown"))
    if len(parsed) >= 2 and parsed < (0, 1, 10):
        raise ConversionError(
            f"markitdown 版本过低（{_pkg_version('markitdown')}），请升级到 >=0.1.10,<0.2。"
        )
    if len(parsed) >= 2 and parsed >= (0, 2, 0):
        print(
            f"警告：markitdown {_pkg_version('markitdown')} 超出已验证范围（>=0.1.10,<0.2），"
            "私有接口可能变化。",
            file=sys.stderr,
        )
    return MarkItDown, StreamInfo, DocxConverter, PptxConverter


def _soffice() -> str | None:
    return shutil.which("soffice") or (
        "/Applications/LibreOffice.app/Contents/MacOS/soffice"
        if Path("/Applications/LibreOffice.app/Contents/MacOS/soffice").exists()
        else None
    )


# ---------------------------------------------------------------- 通用工具

# 汉字码位段在 md_post：表格"单字列"判据与这里的中文覆盖统计必须同口径。
_is_cjk = md_post.is_cjk_char


def _natural_key(text: str):
    return [int(p) if p.isdigit() else p.lower() for p in re.split(r"(\d+)", text)]


def _norm_key(text: str) -> str:
    return re.sub(r"\s+", "", text)


def _append_novel(md: str, heading: str, lines: list[str], report: dict) -> str:
    normalized = _norm_key(md)
    novel, seen = [], set()
    for line in lines:
        key = _norm_key(line)
        if not key or key in seen or key in normalized:
            continue
        seen.add(key)
        novel.append(line.strip())
    if not novel:
        return md
    report["sections"].append(heading)
    return md.rstrip() + f"\n\n## {heading}\n\n" + "\n\n".join(novel) + "\n"


def _strip_images(md: str) -> str:
    return DATA_IMAGE_RE.sub("", IMAGE_LINK_RE.sub("", md))


# 表格原语在 md_post：PDF 门槛与这里的 docx 空表头提升共用一份 GFM 口径，避免两处判定分叉。
_is_table_line = md_post.is_table_line
_table_cells = md_post.table_cells
_is_separator = md_post.is_separator_row


def _promote_empty_headers(md: str) -> str:
    """Word 合并单元格常让 Mammoth 生成空表头；把首个非空行提升为表头，避免表格结构失真。"""
    lines = md.split("\n")
    out = []
    in_fence = False
    i = 0
    while i < len(lines):
        line = lines[i]
        if line.strip().startswith("```"):
            in_fence = not in_fence
            out.append(line)
            i += 1
            continue
        if not in_fence and _is_table_line(line) and i + 1 < len(lines) and _is_separator(lines[i + 1]):
            j = i + 2
            while j < len(lines) and _is_table_line(lines[j]) and not _is_separator(lines[j]):
                j += 1
            block = lines[i:j]
            if all(not cell for cell in _table_cells(block[0])):
                promote = next(
                    (k for k in range(2, len(block)) if any(_table_cells(block[k]))),
                    None,
                )
                if promote is not None:
                    header = block[promote]
                    width = len(_table_cells(header))
                    out.append(header)
                    out.append("|" + "|".join(" --- " for _ in range(width)) + "|")
                    out.extend(block[k] for k in range(2, len(block)) if k != promote)
                    i = j
                    continue
            out.extend(block)
            i = j
            continue
        out.append(line)
        i += 1
    return "\n".join(out)


def _write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text.encode("utf-8"))


# ---------------------------------------------------------------- docx

def _xml_root(data: bytes):
    if LET is None:
        return None
    try:
        return LET.fromstring(
            data,
            parser=LET.XMLParser(resolve_entities=False, no_network=True, huge_tree=False),
        )
    except LET.XMLSyntaxError:
        return None


def _paragraph_texts(root) -> list[str]:
    out = []
    if root is None:
        return out
    for p in root.iter(W + "p"):
        text = "".join(t.text or "" for t in p.iter(W + "t")).strip()
        if text:
            out.append(text)
    return out


def _all_wt_text(root) -> str:
    if root is None:
        return ""
    return "".join(t.text or "" for t in root.iter(W + "t"))


def _docx_extras(path: Path) -> dict:
    info = {
        "headers": [],
        "footers": [],
        "footnotes": [],
        "endnotes": [],
        "comments": [],
        "textboxes": [],
        "source_text": "",
    }
    try:
        with zipfile.ZipFile(path) as zf:
            names = sorted(zf.namelist(), key=_natural_key)
            source_parts = []
            for name in names:
                if not name.startswith("word/") or not name.endswith(".xml"):
                    continue
                base = name.rsplit("/", 1)[-1]
                if not (
                    base == "document.xml"
                    or re.fullmatch(r"header\d*\.xml", base)
                    or re.fullmatch(r"footer\d*\.xml", base)
                    or base in {"footnotes.xml", "endnotes.xml", "comments.xml"}
                ):
                    continue
                try:
                    if zf.getinfo(name).file_size > MAX_XML_PART:
                        continue
                    raw = zf.read(name)
                except KeyError:
                    continue
                root = _xml_root(raw)
                if root is None:
                    continue
                source_parts.append(_all_wt_text(root))
                for box in root.iter(W + "txbxContent"):
                    text = "".join(t.text or "" for t in box.iter(W + "t")).strip()
                    if text:
                        info["textboxes"].append(text)
                if re.fullmatch(r"header\d*\.xml", base):
                    info["headers"].extend(_paragraph_texts(root))
                elif re.fullmatch(r"footer\d*\.xml", base):
                    info["footers"].extend(_paragraph_texts(root))
                elif base in {"footnotes.xml", "endnotes.xml"}:
                    target = info["footnotes"] if base == "footnotes.xml" else info["endnotes"]
                    for node in root.iter(W + ("footnote" if base == "footnotes.xml" else "endnote")):
                        if node.get(W + "type") in {"separator", "continuationSeparator", "continuationNotice"}:
                            continue
                        if node.get(W + "id") in {"-1", "0"}:
                            continue
                        text = "".join(t.text or "" for t in node.iter(W + "t")).strip()
                        if text:
                            target.append(text)
                elif base == "comments.xml":
                    for node in root.iter(W + "comment"):
                        author = node.get(W + "author") or "未知作者"
                        text = "".join(t.text or "" for t in node.iter(W + "t")).strip()
                        if text:
                            info["comments"].append(f"{author}：{text}")
            info["source_text"] = "".join(source_parts)
    except (zipfile.BadZipFile, OSError) as exc:
        raise ConversionError(f"无法读取 docx（可能已加密或损坏）：{exc}") from exc
    return info


def _docx_fallback(path: Path, report: dict) -> str:
    try:
        from docx import Document
        from docx.table import Table
        from docx.text.paragraph import Paragraph
    except ImportError as exc:
        raise ConversionError("缺少 python-docx，无法执行降级解析。") from exc

    doc = Document(str(path))
    blocks = []
    for child in doc.element.body.iterchildren():
        if child.tag == W + "p":
            para = Paragraph(child, doc)
            text = para.text.strip()
            if not text:
                continue
            style = (para.style.name or "") if para.style is not None else ""
            style_id = (para.style.style_id or "") if para.style is not None else ""
            level = None
            for pattern in (r"(?:Heading|标题)\s*([1-6])", r"^Heading([1-6])$"):
                m = re.search(pattern, style, re.I) or re.search(pattern, style_id, re.I)
                if m:
                    level = int(m.group(1))
                    break
            blocks.append(("#" * level + " " + text) if level else text)
        elif child.tag == W + "tbl":
            table = Table(child, doc)
            rows = []
            for row in table.rows:
                cells = []
                for cell in row.cells:
                    text = (cell.text or "").replace("\r\n", "\n").replace("\r", "\n")
                    text = text.replace("|", "\\|").replace("\n", "<br>").strip()
                    cells.append(text)
                while cells and not cells[-1]:
                    cells.pop()
                if cells:
                    rows.append(cells)
            if not rows:
                continue
            width = max(len(r) for r in rows)
            rows = [r + [""] * (width - len(r)) for r in rows]
            lines = ["| " + " | ".join(rows[0]) + " |", "|" + "|".join(" --- " for _ in range(width)) + "|"]
            lines += ["| " + " | ".join(r) + " |" for r in rows[1:]]
            blocks.append("\n".join(lines))
    report["warnings"].append("mammoth 转换失败，已降级为 python-docx 解析；图片无法导出。")
    return "\n\n".join(blocks)


def convert_docx(path: Path, images: bool, extras: bool, report: dict) -> tuple[str, str]:
    _, StreamInfo, DocxConverter, _ = _load_markitdown()
    try:
        with open(path, "rb") as f:
            md = DocxConverter().convert(
                f, StreamInfo(extension=".docx"), keep_data_uris=images
            ).markdown
        if not images:
            md = _strip_images(md)
    except Exception as exc:
        report["warnings"].append(f"mammoth 失败：{exc}")
        md = _docx_fallback(path, report)

    info = _docx_extras(path)
    if extras:
        for heading, lines in (
            ("页眉", info["headers"]),
            ("页脚", info["footers"]),
            ("脚注", info["footnotes"]),
            ("尾注", info["endnotes"]),
            ("批注", info["comments"]),
            ("文本框", info["textboxes"]),
        ):
            md = _append_novel(md, heading, lines, report)
    md = _promote_empty_headers(md)
    return md, info["source_text"]


# ---------------------------------------------------------------- pptx

def _pptx_source_text(path: Path) -> str:
    chunks = []
    try:
        with zipfile.ZipFile(path) as zf:
            names = [n for n in zf.namelist() if re.fullmatch(r"ppt/(slides|notesSlides)/[^/]+\.xml", n)]
            for name in sorted(names, key=_natural_key):
                root = _xml_root(zf.read(name))
                if root is None:
                    continue
                chunks.append("".join(t.text or "" for t in root.iter(A + "t")))
    except (zipfile.BadZipFile, OSError):
        pass
    return "".join(chunks)


def convert_pptx(path: Path, images: bool, report: dict) -> tuple[str, str]:
    _, StreamInfo, _, PptxConverter = _load_markitdown()
    with open(path, "rb") as f:
        md = PptxConverter().convert(
            f, StreamInfo(extension=".pptx"), keep_data_uris=images
        ).markdown
    if not images:
        md = _strip_images(md)
    return md, _pptx_source_text(path)


# ---------------------------------------------------------------- xlsx

def _cell_md(value_cell, formula_cell) -> str:
    value = value_cell.value
    if value is None:
        formula = formula_cell.value if formula_cell is not None else None
        if isinstance(formula, str) and formula.startswith("="):
            return "`" + formula.replace("`", "\\`") + "`"
        return ""
    if isinstance(value, dt.datetime):
        text = value.isoformat(sep=" ")
    elif isinstance(value, (dt.date, dt.time)):
        text = value.isoformat()
    elif isinstance(value, float) and value.is_integer():
        text = str(int(value))
    else:
        text = str(value)
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    return text.replace("|", "\\|").replace("\n", "<br>").strip()


def _sheet_md(ws, ws_f, images: bool, report: dict) -> tuple[str, str]:
    merged = {}
    for rng in ws.merged_cells.ranges:
        anchor_text = _cell_md(
            ws.cell(rng.min_row, rng.min_col), ws_f.cell(rng.min_row, rng.min_col)
        )
        for row in range(rng.min_row, rng.max_row + 1):
            for col in range(rng.min_col, rng.max_col + 1):
                merged[(row, col)] = anchor_text

    max_row = ws.max_row or 0
    max_col = ws.max_column or 0
    rows: list[list[str]] = []
    comments: list[str] = []
    source: list[str] = []

    for row in range(1, max_row + 1):
        cells = []
        for col in range(1, max_col + 1):
            key = (row, col)
            text = merged.get(key) if key in merged else _cell_md(ws.cell(row, col), ws_f.cell(row, col))
            cells.append(text)
            source.append(text.replace("\\|", "|").replace("<br>", "\n"))
            comment = getattr(ws.cell(row, col), "comment", None)
            if comment is not None and getattr(comment, "text", None):
                author = getattr(comment, "author", None) or "未知作者"
                body = str(comment.text).replace("\n", " ")
                comments.append(f"- `{ws.cell(row, col).coordinate}`（{author}）：{body}")
        while cells and not cells[-1]:
            cells.pop()
        rows.append(cells)

    while rows and not any(rows[-1]):
        rows.pop()
    while rows and not any(rows[0]):
        rows.pop(0)

    parts = [f"## 工作表：{ws.title}"]
    if ws.sheet_state != "visible":
        parts[0] += "（隐藏）"

    if rows:
        width = max(len(r) for r in rows)
        rows = [r + [""] * (width - len(r)) for r in rows]
        table = ["| " + " | ".join(rows[0]) + " |", "|" + "|".join(" --- " for _ in range(width)) + "|"]
        table += ["| " + " | ".join(r) + " |" for r in rows[1:]]
        parts.append("\n".join(table))
    else:
        parts.append("（空工作表）")

    if comments:
        parts.append("### 批注\n\n" + "\n".join(comments))

    image_md = []
    if images:
        for index, image in enumerate(getattr(ws, "_images", []) or [], 1):
            try:
                data = image._data()
            except Exception:
                continue
            fmt = (getattr(image, "format", None) or "png").lower()
            mime = "image/jpeg" if fmt in {"jpg", "jpeg"} else f"image/{fmt}"
            b64 = base64.b64encode(data).decode("ascii")
            pos = ""
            try:
                frm = image.anchor._from
                pos = f"（第 {frm.row + 1} 行第 {frm.col + 1} 列）"
            except Exception:
                pass
            image_md.append(f"![工作表图片 {index}{pos}](data:{mime};base64,{b64})")
            report["images"] += 1
            report["base64_chars"] += len(b64)
    if image_md:
        parts.append("### 嵌入图片\n\n" + "\n\n".join(image_md))

    return "\n\n".join(parts), "".join(source) + "".join(comments)


def convert_xlsx(path: Path, images: bool, extras: bool, report: dict) -> tuple[str, str]:
    try:
        from openpyxl import load_workbook
    except ImportError as exc:
        raise ConversionError("缺少 openpyxl。请执行：pip install openpyxl") from exc

    try:
        wb = load_workbook(str(path), data_only=True)
        wb_formula = load_workbook(str(path), data_only=False)
    except Exception as exc:
        raise ConversionError(f"无法读取 xlsx（可能已加密或损坏）：{exc}") from exc

    chunks, sources = [], []
    for ws in wb.worksheets:
        chunk, source = _sheet_md(ws, wb_formula[ws.title], images, report)
        chunks.append(chunk)
        sources.append(source)
    wb.close()
    wb_formula.close()

    md = "\n\n".join(chunks) if chunks else "（空工作簿）"
    return md, "".join(sources)


# ---------------------------------------------------------------- pdf / 图片

def _tesseract_langs() -> list[str]:
    if not shutil.which("tesseract"):
        return []
    try:
        result = subprocess.run(
            ["tesseract", "--list-langs"], capture_output=True, text=True, timeout=20
        )
    except Exception:
        return []
    available = set(re.findall(r"[A-Za-z_]+", result.stdout or ""))
    langs = [lang for lang in ("chi_sim", "eng") if lang in available]
    return langs


def _ocr_image_file(path: Path, langs: list[str]) -> str:
    if not langs:
        return ""
    try:
        result = subprocess.run(
            ["tesseract", str(path), "stdout", "-l", "+".join(langs)],
            capture_output=True,
            timeout=180,
        )
    except Exception:
        return ""
    if result.returncode != 0:
        return ""
    return result.stdout.decode("utf-8", errors="replace")


def _ocr_pdf(path: Path, langs: list[str]) -> str:
    pdftoppm = shutil.which("pdftoppm")
    if not pdftoppm or not langs:
        return ""
    with tempfile.TemporaryDirectory(prefix="doc2md-ocr-") as tmp:
        prefix = os.path.join(tmp, "page")
        try:
            subprocess.run(
                [pdftoppm, "-r", "200", "-png", str(path), prefix],
                check=True,
                capture_output=True,
                timeout=300,
            )
        except Exception:
            return ""
        pages = sorted(
            Path(tmp).glob("page*.png"),
            key=lambda p: int(m.group(1)) if (m := re.search(r"(\d+)", p.stem)) else 0,
        )
        texts = []
        for page in pages:
            text = _ocr_image_file(page, langs).strip()
            if text:
                texts.append(text)
        return "\n\n".join(texts)


def _ocr_ready(langs: list[str]) -> bool:
    """OCR 能不能真跑：语言包与 pdftoppm 缺一不可。"""
    return bool(langs and shutil.which("pdftoppm"))


def _visible_chars(text: str) -> int:
    """可见字符数（去掉空白与内联图片），扫描件判定的统一口径。"""
    return len(re.sub(r"\s", "", DATA_IMAGE_RE.sub("", text)))


def _scan_suspected(source: str, md: str, pages: int) -> bool:
    """是否疑似扫描件：**两侧**都 < max(SCAN_CHARS_MIN, SCAN_CHARS_PER_PAGE * 页数)。

    两侧 = PDF 自己的文本层，以及 markitdown 真正吐出来的可见正文（裁决 R17）。
    只看文本层是单边判据：pymupdf 逐页读失败（损坏、加密、版本差异）而 markitdown 正常时，
    单边规则会判成扫描件，再用 OCR 文本把一份健康输出整体换掉。真正的扫描件两侧都接近 0，
    设计稿/手册两侧都饱满，两侧规则下结论不变。
    pages 取 doc.page_count（不是画像，R19）；不知道页数时（没装 PyMuPDF、文档打不开）阈值为
    SCAN_CHARS_MIN，此时文本层必然也是空的，判定实际落在 markitdown 输出上 —— 与旧口径一致。
    """
    threshold = max(SCAN_CHARS_MIN, SCAN_CHARS_PER_PAGE * max(pages, 0))
    return _visible_chars(source) < threshold and _visible_chars(md) < threshold


def _decide_pdf_mode(requested: str, profile: dict | None, visual_possible: bool) -> str:
    """OCR 先、visual 后，二者不叠加；没有可整页截图的依据就一律走文本。

    visual_possible = 文档打得开（Task 4 要它渲染整页）且本次 OCR 没有补齐文本层。
    profile 为 None 只可能是 auto 分支：没有画像就没有视觉判定依据，调用方必须已经出过警告。
    """
    if not visual_possible or requested == "text":
        return "text"
    if requested == "visual":
        return "visual"
    if profile is None:
        return "text"
    return "visual" if pdf_layer.is_visual(profile) else "text"


def convert_pdf(path: Path, ocr_mode: str, report: dict, pdf_mode: str = "auto") -> tuple[str, str]:
    MarkItDown, _, _, _ = _load_markitdown()
    md = MarkItDown(enable_plugins=False).convert(str(path), keep_data_uris=True).markdown or ""
    doc = pdf_layer.open_pdf(path)
    source = ""
    profile = None
    # 画像要趁文档还开着算，所以整段判定都在 closing() 里；文档没打开时也要照常走完。
    with contextlib.closing(doc) if doc is not None else contextlib.nullcontext():
        if doc is None:
            label, warning = pdf_layer.text_source(None, "")
            pages = 0
            report["checks"]["pdf_pages"] = -1   # 没打开文档就不知道页数，未测不写 0
        else:
            source = pdf_layer.text_layer(doc)
            label, warning = pdf_layer.text_source(doc, source)
            pages = pdf_layer.page_count(doc)
            report["checks"]["pdf_pages"] = pages
        report["checks"]["pdf_text_source"] = label
        if warning:
            report["warnings"].append(warning)
        sparse = _scan_suspected(source, md, pages)
        langs = _tesseract_langs()
        if ocr_mode != "off" and (ocr_mode == "force" or sparse):
            if _ocr_ready(langs):
                text = _ocr_pdf(path, langs)
                if text.strip():
                    report["ocr"] = True
                    md = text if ocr_mode == "force" or sparse else md + "\n\n## OCR 文本\n\n" + text
            elif ocr_mode == "force":
                report["warnings"].append("未找到 tesseract/pdftoppm，无法执行 OCR。")
        # ocr_ran 由 report["ocr"] 派生（R20）：一次 OCR 只留一处事实来源，Task 5 读报告不会读到矛盾。
        report["checks"]["ocr_ran"] = bool(report.get("ocr"))
        if sparse and not report.get("ocr"):
            if not langs:
                report["warnings"].append(
                    "PDF 文本极少，可能是扫描件；未找到 tesseract。安装 tesseract+chi_sim 与 pdftoppm 后可用 --ocr force。"
                )
            elif "chi_sim" not in langs:
                report["warnings"].append(
                    "PDF 文本极少，可能是扫描件；tesseract 缺少 chi_sim 中文语言包，OCR 可能不准确。"
                )
            else:
                report["warnings"].append("PDF 文本极少，可能是扫描件；可用 --ocr force 强制 OCR。")

        # 画像只在"要自动判视觉主导"时才算（R19）：实测矢量重的设计稿 12 页 get_drawings() 约 7.3s，
        # 而 --pdf-mode text / --pdf-mode visual / OCR 已成功的分支根本不用它。
        visual_possible = doc is not None and not report.get("ocr")
        if visual_possible and pdf_mode == "auto":
            profile = pdf_layer.profile(doc)
            if profile is None:
                report["warnings"].append(
                    "PyMuPDF 打开了这份 PDF，但画像采样全部失败"
                    f"（前 {pdf_layer.PROFILE_SAMPLE_PAGES} 页读不出文本层或图形）："
                    "无法判定是否视觉模式，本次按文本模式输出。"
                )
        report["pdf_mode"] = _decide_pdf_mode(pdf_mode, profile, visual_possible)
        if pdf_mode == "visual" and report["pdf_mode"] == "text":
            report["warnings"].append(
                "已请求 --pdf-mode visual，但本次不能整页截图（OCR 已补齐文本层，或 PyMuPDF 打不开这份 PDF），仍按文本模式输出。"
            )
        # 门槛只过文本分支：visual 分支的表格在整页图里，没有可降级成文本的对象，记 -1（未测≠0）。
        if report["pdf_mode"] == "text":
            md, dropped, gate_warning = md_post.gate_tables(md)
            report["checks"]["pdf_tables_dropped"] = -1 if gate_warning else dropped
            if gate_warning:
                report["warnings"].append(gate_warning)
            if dropped:
                report["warnings"].append(
                    f"{dropped} 个表格未通过质量门槛（多为版面网格线被误判成表格线），已降级为普通文本，内容未删减。"
                )
        else:
            report["checks"]["pdf_tables_dropped"] = -1
            built = pdf_layer.visual_md(doc)
            if built.strip():
                md = built
                report["warnings"].append(
                    "视觉主导：正文按字号分层重建，并为每页追加整页 PNG。表格不再还原为 GFM，改由整页图承载。"
                )
            else:
                report["pdf_mode"] = "text"
                md, dropped, gate_warning = md_post.gate_tables(md)
                report["checks"]["pdf_tables_dropped"] = -1 if gate_warning else dropped
                report["warnings"].append(
                    "判定为视觉主导，但整页渲染与文本层重建都没产出可用内容，已回退文本模式输出。"
                )
                if gate_warning:
                    report["warnings"].append(gate_warning)
        # 字形污染清洗两种模式都要过：脏文本层不会因为它走了 visual 分支就变干净。
        md, glyph_stats = md_post.sanitize(md)
        report["checks"].update(glyph_stats)
        if glyph_stats["pdf_cid_tokens"]:
            report["warnings"].append(
                f"清理了 {glyph_stats['pdf_cid_tokens']} 处 (cid:N) 令牌：这份 PDF 的字体缺 ToUnicode 映射。"
            )
        if glyph_stats["pdf_radical_chars"]:
            report["warnings"].append(
                f"输出里仍有 {glyph_stats['pdf_radical_chars']} 个部首区码位（U+2E80–U+2FDF）无法归一成规范汉字，请核对用字。"
            )
        if glyph_stats["pdf_spaced_cjk"]:
            report["warnings"].append(
                f"合并了 {glyph_stats['pdf_spaced_cjk']} 处中文字符间的空格（PDF 按字形定位插入，不是原文排版）。"
            )
    return md, source


DATA_URI_RE = re.compile(r"!\[[^\]]*\]\(data:([^;,)]+)?(;base64)?,([^)]*)\)")
MIME_EXT = {
    "image/png": ".png", "image/jpeg": ".jpg", "image/jpg": ".jpg", "image/gif": ".gif",
    "image/webp": ".webp", "image/bmp": ".bmp", "image/tiff": ".tiff", "image/svg+xml": ".svg",
}


def externalize_images(md: str, assets_dir: Path, md_path: Path) -> tuple[str, int]:
    """把内联 base64 图片落到 assets_dir，md 里换成相对输出文件的链接；返回 (新 md, 改写处数)。

    文件名取内容的 sha1 前 12 位：同图自然去重，改名重传也不会撞车。解码失败/写盘失败的一张都不落，
    原文留在 md 里 —— 半成品文件比内联大字符串更难排查。链接必须相对 md 所在目录算，不是相对 cwd。
    """
    moved = 0

    def replace(match: re.Match) -> str:
        nonlocal moved
        mime, _, payload = match.group(1), match.group(2), match.group(3)
        try:
            # 先摘掉空白再严格校验：有些转换器会把 base64 折行，那是排版不是坏数据；真解不动的
            # 一张都不落盘，宁可 md 里留个内联大图，也别留半截文件。
            raw = base64.b64decode("".join(payload.split()), validate=True)
        except Exception:
            return match.group(0)
        digest = hashlib.sha1(raw).hexdigest()[:12]
        ext = MIME_EXT.get((mime or "").lower(), "")
        if not ext:
            sub = re.sub(r"[^a-z0-9+.-]", "", (mime or "").split("/")[-1]) or "bin"
            ext = "." + sub
        target = assets_dir / f"{digest}{ext}"
        try:
            assets_dir.mkdir(parents=True, exist_ok=True)
            target.write_bytes(raw)
        except OSError:
            return match.group(0)
        alt = match.group(0)[2:match.group(0).index("](")]
        moved += 1
        return f"![{alt}]({PurePosixPath(os.path.relpath(target, md_path.parent)).as_posix()})"

    return DATA_URI_RE.sub(replace, md), moved


def convert_image(path: Path, ocr_mode: str, report: dict) -> tuple[str, str]:
    mime = mimetypes.guess_type(str(path))[0] or "image/png"
    b64 = base64.b64encode(path.read_bytes()).decode("ascii")
    report["images"] += 1
    report["base64_chars"] += len(b64)
    md = f"# {path.stem}\n\n![{path.stem}](data:{mime};base64,{b64})\n"
    if ocr_mode != "off" and mime != "image/svg+xml":
        langs = _tesseract_langs()
        text = _ocr_image_file(path, langs) if langs else ""
        if text.strip():
            report["ocr"] = True
            md += "\n## OCR 文本\n\n" + text.strip() + "\n"
    return md, ""


# ---------------------------------------------------------------- 其他格式 / 旧格式

def convert_native(path: Path) -> tuple[str, str]:
    MarkItDown, _, _, _ = _load_markitdown()
    md = MarkItDown(enable_plugins=False).convert(str(path), keep_data_uris=True).markdown or ""
    return md, ""


def _soffice_convert(path: Path, target_ext: str) -> Path:
    soffice = _soffice()
    if not soffice:
        raise ConversionError(
            f"{path.suffix} 是旧版 Office 格式，需要 LibreOffice。请安装后重试，或先另存为 .{target_ext}。"
        )
    tmpdir = Path(tempfile.mkdtemp(prefix="doc2md-office-"))
    result = subprocess.run(
        [soffice, "--headless", "--convert-to", target_ext, "--outdir", str(tmpdir), str(path)],
        capture_output=True,
        timeout=300,
    )
    candidates = list(tmpdir.glob(f"*.{target_ext}"))
    if result.returncode != 0 or not candidates:
        shutil.rmtree(tmpdir, ignore_errors=True)
        raise ConversionError(
            f"LibreOffice 转换失败：{result.stderr.decode('utf-8', errors='replace')[:500]}"
        )
    return candidates[0]


def _convert_with_soffice(path: Path, target_ext: str, kind: str, images: bool, extras: bool, report: dict) -> tuple[str, str]:
    converted = _soffice_convert(path, target_ext)
    try:
        if kind == "docx":
            return convert_docx(converted, images, extras, report)
        if kind == "xlsx":
            return convert_xlsx(converted, images, extras, report)
        if kind == "pptx":
            return convert_pptx(converted, images, report)
    finally:
        shutil.rmtree(converted.parent, ignore_errors=True)
    raise ConversionError(f"不支持的转换目标：{kind}")


# ---------------------------------------------------------------- 格式识别

def detect_kind(path: Path) -> str:
    ext = path.suffix.lower()
    try:
        with open(path, "rb") as f:
            head = f.read(8)
    except OSError as exc:
        raise ConversionError(f"无法读取文件：{exc}") from exc

    if head.startswith(b"%PDF-"):
        return "pdf"
    if head.startswith(b"PK"):
        try:
            with zipfile.ZipFile(path) as zf:
                names = zf.namelist()
            if any(n.startswith("word/") for n in names):
                return "docx"
            if any(n.startswith("ppt/") for n in names):
                return "pptx"
            if any(n.startswith("xl/") for n in names):
                return "xlsx"
        except zipfile.BadZipFile:
            pass
    if head == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1":
        return KIND_BY_EXT.get(ext, "ole")
    return KIND_BY_EXT.get(ext, "native")


# ---------------------------------------------------------------- 校验

def analyze(md: str, source_text: str, report: dict) -> None:
    visible = DATA_IMAGE_RE.sub("", md)
    report["chars"] = len(md)
    report["images"] = md.count("data:image/")
    report["base64_chars"] = sum(
        len(match) for match in re.findall(r"data:image/[^;]+;base64,[A-Za-z0-9+/=]+", md)
    )
    report["table_lines"] = report.get("table_lines", 0) + sum(
        1 for line in visible.splitlines() if line.strip().startswith("|") and line.strip().endswith("|")
    )
    report["checks"]["replacement_chars"] = md.count(REPLACEMENT)
    report["checks"]["mojibake_hints"] = [h for h in MOJIBAKE_HINTS if h in visible]

    for key, default in (
        ("pdf_cid_tokens", 0),
        ("pdf_radical_chars", 0),
        ("pdf_spaced_cjk", 0),
        ("cjk_missing_soft", False),
        ("replacement_soft", False),
    ):
        report["checks"].setdefault(key, default)

    if source_text:
        source_cjk = {ch for ch in source_text if _is_cjk(ch)}
        output_cjk = {ch for ch in visible if _is_cjk(ch)}
        missing = sorted(source_cjk - output_cjk)
        report["checks"]["cjk_source_chars"] = len(source_cjk)
        report["checks"]["cjk_missing_count"] = len(missing)
        report["checks"]["cjk_missing_sample"] = "".join(missing[:30])
    elif report.get("format") == "pdf":
        # -1 表示没有可比对的文本层（扫描件或未装 PyMuPDF），区别于校验通过的 0
        report["checks"]["cjk_source_chars"] = -1

    if not md.strip():
        report["warnings"].append("输出为空，转换可能失败。")
    if report["checks"]["replacement_chars"]:
        # R28（Task 9 基线实测）：手册类 PDF 的文本层里，被裁掉的字形会以 U+FFFD 出现
        # （实测 33 页手册命中 2 处："IDAAS认证\ufffd"）。视觉模式下整页 PNG 已经承载了这个字，
        # 所以和丢字走同一条软化规则；文本模式与其他格式仍硬阻断。
        if report.get("pdf_mode") == "visual":
            report["checks"]["replacement_soft"] = True
            report["warnings"].append(
                f"输出含 {report['checks']['replacement_chars']} 个 U+FFFD 替换字符（PDF 文本层缺字形映射），"
                "已由整页图承载：可复制文本不全，需要完整可检索文本请用 --pdf-mode text。"
            )
        else:
            report["warnings"].append(
                f"输出含 {report['checks']['replacement_chars']} 个 U+FFFD 替换字符，原文可能编码异常。"
            )
    if report["checks"]["mojibake_hints"]:
        report["warnings"].append("检测到疑似乱码片段：" + "、".join(report["checks"]["mojibake_hints"]))
    missing_count = report["checks"].get("cjk_missing_count", 0)
    if missing_count:
        if report.get("pdf_mode") == "visual":
            # R6：整页 PNG 已承载页面内容，文本层缺字不再是"内容丢失"，只是"可复制文本不全"。
            # 文本模式仍走下面的硬阻断——降级只发生在内容确实有据可查的那条分支上。
            report["checks"]["cjk_missing_soft"] = True
            report["warnings"].append(
                f"文本层缺 {missing_count} 个中文字符（示例：{report['checks']['cjk_missing_sample']}），"
                "已由整页图承载：可复制文本不全，需要完整可检索文本请用 --pdf-mode text。"
            )
        elif report.get("mode") == "simple":
            report["warnings"].append(
                f"简单模式跳过了页眉/页脚/脚注/批注等内容，因此有 {missing_count} 个中文字符未出现；需要完整内容请去掉 --simple。"
            )
        else:
            report["warnings"].append(
                f"有 {missing_count} 个中文字符未出现在输出中（示例：{report['checks']['cjk_missing_sample']}）。"
            )
    if report.get("base64_chars", 0) > SIZE_WARN_CHARS:
        report["warnings"].append(
            f"内联图片约 {report['base64_chars'] * 3 / 4 / 1024 / 1024:.1f} MB，Markdown 文件较大；"
            "可用 --assets-dir assets 把图片落盘、md 内改引相对路径（输出不再是单文件），或用 --no-images 丢弃图片。"
        )


def has_blocking_issues(report: dict) -> bool:
    checks = report.get("checks", {})
    return bool(
        not report.get("chars")
        or (checks.get("replacement_chars") and not checks.get("replacement_soft"))
        or checks.get("mojibake_hints")
        or (checks.get("cjk_missing_count") and not checks.get("cjk_missing_soft"))
    )


# ---------------------------------------------------------------- 入口

def default_output(path: Path) -> Path:
    if path.suffix.lower() == ".md":
        return path.with_name(path.stem + ".converted.md")
    return path.with_suffix(".md")


def convert(
    path: Path, kind: str, images: bool, extras: bool, ocr_mode: str, report: dict, pdf_mode: str = "auto"
) -> tuple[str, str]:
    if kind == "docx":
        return convert_docx(path, images, extras, report)
    if kind == "pptx":
        return convert_pptx(path, images, report)
    if kind == "xlsx":
        return convert_xlsx(path, images, extras, report)
    if kind == "pdf":
        return convert_pdf(path, ocr_mode, report, pdf_mode)
    if kind == "image":
        return convert_image(path, ocr_mode, report)
    if kind == "doc":
        return _convert_with_soffice(path, "docx", "docx", images, extras, report)
    if kind == "xls":
        return _convert_with_soffice(path, "xlsx", "xlsx", images, extras, report)
    if kind == "ppt":
        return _convert_with_soffice(path, "pptx", "pptx", images, extras, report)
    if kind == "ole":
        raise ConversionError("检测到旧版 Office 文件但扩展名缺失，请改用 .doc/.xls/.ppt 扩展名后重试。")
    return convert_native(path)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="把文档转换为单文件 Markdown（UTF-8、无乱码校验、图片内联 base64）。"
    )
    parser.add_argument("input", help="输入文件路径")
    parser.add_argument("-o", "--output", help="输出 .md 路径，默认与输入同目录")
    parser.add_argument("--format", default="auto", choices=[
        "auto", "docx", "pptx", "xlsx", "xls", "doc", "ppt", "pdf", "image", "native"
    ], help="强制指定格式，默认按文件魔数/扩展名识别")
    parser.add_argument("--no-images", action="store_true", help="不内联图片")
    parser.add_argument("--no-extras", action="store_true", help="不补充页眉/页脚/脚注/批注/文本框")
    parser.add_argument("--simple", action="store_true", help="等价于 --no-images --no-extras")
    parser.add_argument("--ocr", default="auto", choices=["auto", "off", "force"], help="PDF/图片 OCR 策略，默认 auto")
    parser.add_argument(
        "--pdf-mode",
        default="auto",
        choices=["auto", "text", "visual"],
        help="PDF 版面策略：auto=按页面画像自动判定文本/视觉主导（默认），text=强制只取文本层，"
        "visual=强制按视觉主导处理；判定结果写入报告的 pdf_mode",
    )
    parser.add_argument(
        "--assets-dir",
        metavar="DIR",
        help="把内联 base64 图片落到该目录、md 内改引相对路径（相对输出 md 所在目录解析；"
        "默认单文件交付，加了就不是单文件）",
    )
    parser.add_argument("--stdout", action="store_true", help="输出到标准输出而不是文件")
    parser.add_argument("--json", action="store_true", help="把转换报告以 JSON 打印到标准输出")
    parser.add_argument("--strict", action="store_true", help="校验发现问题时返回非零退出码")
    parser.add_argument("--quiet", action="store_true", help="不打印人类可读摘要")
    return parser


def new_report(path: str = "", kind: str = "", mode: str = "enhanced") -> dict:
    """空报告骨架，字段与 main() 的初始状态一致。"""
    return {
        "input": path,
        "output": None,
        "format": kind,
        "mode": mode,
        "images": 0,
        "base64_chars": 0,
        "table_lines": 0,
        "chars": 0,
        "sections": [],
        "ocr": False,
        "warnings": [],
        "checks": {
            "replacement_chars": 0,
            "mojibake_hints": [],
            "cjk_source_chars": 0,
            "cjk_missing_count": 0,
            "cjk_missing_sample": "",
        },
    }


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.stdout and args.json:
        print("--stdout 与 --json 不能同时使用。", file=sys.stderr)
        return 2
    if args.stdout and args.assets_dir:
        # R7：stdout 没有"输出文件所在目录"可参照，落盘等于偷偷往 cwd 写文件。
        print("--stdout 与 --assets-dir 不能同时使用：管道里没有相对路径可引。", file=sys.stderr)
        return 2

    path = Path(args.input).expanduser()
    if not path.is_file():
        print(f"文件不存在：{path}", file=sys.stderr)
        return 2

    kind = args.format if args.format != "auto" else detect_kind(path)
    images = not (args.no_images or args.simple)
    extras = not (args.no_extras or args.simple)

    report = new_report(str(path), kind, "simple" if args.simple else "enhanced")

    try:
        md, source_text = convert(path, kind, images, extras, args.ocr, report, args.pdf_mode)
    except ConversionError as exc:
        print(f"转换失败：{exc}", file=sys.stderr)
        return 2
    except Exception as exc:
        print(f"转换失败（未预期错误）：{exc}", file=sys.stderr)
        return 2

    md = md.replace("\r\n", "\n").replace("\r", "\n")
    if not md.endswith("\n"):
        md += "\n"

    analyze(md, source_text, report)

    # 落盘排在 analyze 之后：checks.images / base64_chars 要反映"这份文档真的带了 N 张图"，
    # 先外置再统计会让视觉模式的 images >= 页数断言集体变成 0。
    if args.assets_dir:
        out_path = Path(args.output).expanduser() if args.output else default_output(path)
        # 相对"输出 md 所在目录"解析，不是相对 cwd：图片和 md 是一套东西，换个目录打开也得能看到图。
        assets = Path(args.assets_dir).expanduser()
        if not assets.is_absolute():
            assets = out_path.parent / assets
        md, moved = externalize_images(md, assets, out_path)
        report["assets_dir"] = str(assets) if moved else None
        if moved:
            report["chars"] = len(md)   # chars 描述交付的那份文件：图片外置后它确实变小了
        if moved:
            report["warnings"].append(
                f"{moved} 张内联图片已落到 {args.assets_dir}，md 改引相对路径：输出不再是单文件。"
            )

    if args.stdout:
        sys.stdout.buffer.write(md.encode("utf-8"))
        sys.stdout.buffer.flush()
    else:
        out_path = Path(args.output).expanduser() if args.output else default_output(path)
        _write_text(out_path, md)
        report["output"] = str(out_path)

    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    elif not args.quiet:
        try:
            sys.stderr.reconfigure(encoding="utf-8")
        except Exception:
            pass
        location = "stdout" if args.stdout else report["output"]
        mode = "简单模式" if args.simple else "增强模式"
        print(f"已转换：{path} -> {location}", file=sys.stderr)
        print(
            f"格式：{kind}（{mode}） | 字符：{report['chars']} | 图片：{report['images']} | 表格行：{report['table_lines']}",
            file=sys.stderr,
        )
        checks = report["checks"]
        source_chars = checks["cjk_source_chars"]  # -1 = 无文本层可比对，0 = 源文档无中文
        cjk = (
            f"{source_chars - checks['cjk_missing_count']}/{source_chars}"
            if source_chars > 0
            else "未校验"
        )
        print(
            f"校验：U+FFFD={checks['replacement_chars']} | 中文覆盖={cjk} | 乱码标记={len(checks['mojibake_hints'])}",
            file=sys.stderr,
        )
        for warning in report["warnings"]:
            print(f"警告：{warning}", file=sys.stderr)

    if args.strict and has_blocking_issues(report):
        return 3
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
