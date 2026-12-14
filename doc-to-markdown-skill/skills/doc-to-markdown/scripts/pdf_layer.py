#!/usr/bin/env python3
"""PyMuPDF 侧的原语：PDF 打开、文本层读取与降级归因、文档画像与视觉判定。

convert.py 只做编排，所有 PyMuPDF 调用集中在本模块。`import pymupdf` 只出现在函数内，
依赖缺失或损坏时原语安静降级（open_pdf 返回 None、text_layer 返回 ""），
由 convert_pdf 如实写入 checks.pdf_text_source。

`pdf_text_source` 的三个取值（Task 2 的 --pdf-mode 与 Task 6 的文档都按它分支）：
  - "none"       只表示「装不上 PyMuPDF」，用户能做的是去安装。
  - "pymupdf"    文本层读到了内容，中文覆盖校验有比对依据。
  - "unreadable" PyMuPDF 在场，但这份 PDF 给不出可比对的文本层
                 （打不开、设了打开密码、每页读取失败或本来就是扫描件）。
"""

from __future__ import annotations

import importlib.util
import re
import statistics
from pathlib import Path

TEXT_SOURCE_NONE = "none"
TEXT_SOURCE_PYMUPDF = "pymupdf"
TEXT_SOURCE_UNREADABLE = "unreadable"

# 画像采样窗口：设计稿这类文件全量 get_drawings() 明显变慢，前 12 页足够定出中位数。
PROFILE_SAMPLE_PAGES = 12
# 视觉主导判据：版面由矢量线或位图撑起，且文本层稀薄到不足以承载信息。
VISUAL_DRAWINGS_MIN = 20
VISUAL_IMAGES_MIN = 1
# 逃生阀：正文够多时不再叠整页图（基线设计稿 243、手册 86，报告类通常 >1000）。
VISUAL_CHARS_MAX = 600

WARNING_NO_PYMUPDF = "未安装 PyMuPDF：PDF 中文覆盖校验与视觉模式已跳过，当前仅 markitdown 文本。"
WARNING_CANNOT_OPEN = "PyMuPDF 打不开这份 PDF（可能已损坏或使用了不支持的编码）：中文覆盖校验未执行。"
WARNING_LOCKED = "这份 PDF 设了打开密码，PyMuPDF 读不出文本层：中文覆盖校验未执行。"
WARNING_NO_TEXT = "PyMuPDF 打开了这份 PDF，但文本层为空（扫描件或文本层损坏）：中文覆盖校验未执行。"

_WHITESPACE_RE = re.compile(r"\s")


def _probe_pymupdf() -> bool:
    try:
        return importlib.util.find_spec("pymupdf") is not None
    except Exception:
        return False


HAVE_PYMUPDF = _probe_pymupdf()


def import_pymupdf():
    """惰性导入 PyMuPDF；不可用返回 None，绝不抛异常。"""
    try:
        import pymupdf
    except Exception:
        return None
    return pymupdf


def pymupdf_available() -> bool:
    """运行时真相：这一刻能不能用 PyMuPDF（HAVE_PYMUPDF 只是导入期探测）。"""
    return import_pymupdf() is not None


def open_pdf(path: Path):
    """打开 PDF，返回 pymupdf.Document；依赖不可用或文件读不开时返回 None。"""
    pymupdf = import_pymupdf()
    if pymupdf is None:
        return None
    try:
        return pymupdf.open(str(path))
    except Exception:
        return None


def text_layer(doc) -> str:
    """按页序拼接文本层，页间用空行分隔（与 report.sections 口径一致）。

    读不出来就返回空串/已读到的部分，绝不抛异常：文本层只是校验依据，
    不能把 markitdown 本可成功的转换变成退出码 2 的硬失败。
    """
    if doc is None:
        return ""
    pages = []
    try:
        for page in doc:
            try:
                pages.append(page.get_text("text") or "")
            except Exception:
                pages.append("")
    except Exception:
        pass
    return "\n\n".join(pages)


def text_source(doc, text: str) -> tuple[str, str]:
    """归因「为什么没有中文覆盖」，返回 (checks.pdf_text_source, 警告句；无需警告时为 "")。

    doc 必须是 open_pdf 的返回值，且在**还开着**的时候传入（密码判定要读文档状态）。
    """
    if doc is None:
        if pymupdf_available():
            return TEXT_SOURCE_UNREADABLE, WARNING_CANNOT_OPEN
        return TEXT_SOURCE_NONE, WARNING_NO_PYMUPDF
    if text.strip():
        return TEXT_SOURCE_PYMUPDF, ""
    try:
        # 只认 needs_pass：仅有权限口令（is_encrypted 为真但能直接读字）的文档不该被说成加密打不开
        locked = bool(getattr(doc, "needs_pass", 0))
    except Exception:
        locked = False
    if locked:
        return TEXT_SOURCE_UNREADABLE, WARNING_LOCKED
    return TEXT_SOURCE_UNREADABLE, WARNING_NO_TEXT


def _median(values: list) -> int | float:
    return statistics.median(values) if values else 0


def page_count(doc) -> int:
    """总页数（读不到就 0）。扫描件阈值只需要它，不必为它付画像的 get_drawings() 成本（R19）。"""
    try:
        return int(doc.page_count)
    except Exception:
        return 0


def profile(doc) -> dict[str, int | float] | None:
    """文档画像：总页数 + 前 PROFILE_SAMPLE_PAGES 页的非空白字符/矢量路径/位图中位数与页宽。

    doc 必须是 open_pdf 的返回值且**还开着**（和 text_source 同一个约束）。
    返回 None 表示「没有画像」：一页都没读到，或判定要用的两个维度（文本层 / 图形位图）
    有一个完全没测到。**绝不返回全 0 中位数充当测量结果** —— 那在调用方看来等于
    "测出来是文本主导"，而实际是什么都不知道（裁决 R18）。

    四种读取各自加守卫：get_drawings() 在矢量重的文档上最容易失败，它失败时这一页的
    字符数仍要计入，否则一份设计稿会被静默降级成"画像全 0"。
    任何情况下都不抛异常。page_pt 是页面宽度，单位是 PostScript **点**（1pt = 1/72 英寸），
    不是像素：Task 4 换算 DPI 时要自己乘缩放。
    """
    pages = page_count(doc)
    chars, drawings, images, widths = [], [], [], []
    try:
        for index, page in enumerate(doc):
            if index >= PROFILE_SAMPLE_PAGES:
                break
            try:
                text = page.get_text("text") or ""
                chars.append(len(_WHITESPACE_RE.sub("", text)))
            except Exception:
                pass
            try:
                drawings.append(len(page.get_drawings()))
            except Exception:
                pass
            try:
                images.append(len(page.get_images(full=True)))
            except Exception:
                pass
            try:
                widths.append(page.rect.width)
            except Exception:
                pass
    except Exception:
        pass
    if not chars or not (drawings or images):
        return None
    return {
        "pages": pages,
        "chars_median": _median(chars),
        "drawings_median": _median(drawings),
        "images_median": _median(images),
        "page_pt": _median(widths),
    }


def is_visual(p: dict[str, int | float]) -> bool:
    """视觉主导：矢量线或多位图撑版面，且文本层稀薄（chars_median 是逃生阀）。"""
    if p["chars_median"] >= VISUAL_CHARS_MAX:
        return False
    return p["drawings_median"] >= VISUAL_DRAWINGS_MIN or p["images_median"] >= VISUAL_IMAGES_MIN
