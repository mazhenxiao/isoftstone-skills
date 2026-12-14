#!/usr/bin/env python3
"""PyMuPDF 侧的原语：PDF 打开与文本层读取。

convert.py 只做编排，所有 PyMuPDF 调用集中在本模块。`import pymupdf` 只出现在函数内，
依赖缺失或损坏时原语安静降级（open_pdf 返回 None、text_layer 返回 ""），
由 convert_pdf 如实写入 checks.pdf_text_source。
"""

from __future__ import annotations

import importlib.util
from pathlib import Path


def _probe_pymupdf() -> bool:
    try:
        return importlib.util.find_spec("pymupdf") is not None
    except Exception:
        return False


HAVE_PYMUPDF = _probe_pymupdf()


def open_pdf(path: Path):
    """打开 PDF，返回 pymupdf.Document；依赖不可用或文件读不开时返回 None。"""
    if not HAVE_PYMUPDF:
        return None
    try:
        import pymupdf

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
                pages.append(page.get_text("text"))
            except Exception:
                pages.append("")
    except Exception:
        pass
    return "\n\n".join(pages)
