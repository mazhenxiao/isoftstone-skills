#!/usr/bin/env python3
"""校验 convert.py 的 Markdown 产物与 JSON 报告。"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path


def fail(message: str) -> None:
    print(f"FAIL: {message}", file=sys.stderr)
    raise SystemExit(1)


def check_common(report: dict, md_path: Path, allow_missing: bool) -> str:
    checks = report.get("checks", {})
    if checks.get("replacement_chars") != 0:
        fail(f"出现 U+FFFD：{checks.get('replacement_chars')}")
    if checks.get("mojibake_hints"):
        fail(f"出现乱码特征：{checks['mojibake_hints']}")
    if not allow_missing and checks.get("cjk_missing_count") != 0:
        fail(f"中文丢字：{checks.get('cjk_missing_sample')}")
    warnings = "\n".join(report.get("warnings", []))
    for word in ("输出为空", "转换失败"):
        if word in warnings:
            fail(f"报告包含警告：{word}")
    if report.get("chars", 0) <= 0:
        fail("Markdown 为空")

    raw = md_path.read_bytes()
    if raw.startswith(b"\xef\xbb\xbf"):
        fail("输出带 UTF-8 BOM")
    if b"\r\n" in raw:
        fail("输出包含 CRLF")
    return raw.decode("utf-8")


def expect(md: str, needles: list[str]) -> None:
    for needle in needles:
        if needle not in md:
            fail(f"缺少内容：{needle!r}")


def forbid(md: str, needles: list[str]) -> None:
    for needle in needles:
        if needle in md:
            fail(f"不应出现：{needle!r}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--report", required=True, type=Path)
    parser.add_argument("--md", required=True, type=Path)
    parser.add_argument("--format", required=True, choices=["docx", "pptx", "xlsx", "pdf"])
    parser.add_argument("--mode", required=True, choices=["enhanced", "simple", "cjk", "visual", "assets"])
    args = parser.parse_args()

    report = json.loads(args.report.read_text(encoding="utf-8"))
    md = check_common(report, args.md, allow_missing=args.mode == "simple")

    if args.mode == "simple":
        forbid(md, ["data:image", "## 页眉", "## 页脚", "## 脚注", "## 批注", "## 文本框"])
        if report.get("images") != 0:
            fail(f"简单模式仍导出图片：{report.get('images')}")
        return

    if args.format == "docx":
        expect(
            md,
            [
                "复杂文档测试：中文与表格",
                "页眉：内部资料 请勿外传",
                "页脚：第 1 页 / 共 1 页",
                "脚注：这是中文脚注",
                "批注：这是中文批注",
                "文本框中的中文内容",
                "data:image/png;base64,",
                "| 跨列合并表头 |",
            ],
        )
        table_lines = [
            line.strip()
            for line in md.splitlines()
            if line.strip().startswith("|") and line.strip().endswith("|")
        ]
        if not table_lines:
            fail("docx 表格未导出")
        header = table_lines[0].strip("|")
        if not any(cell.strip() for cell in header.split("|")):
            fail(f"docx 表头仍为空：{table_lines[0]!r}")
        if report.get("images", 0) < 1:
            fail("docx 图片未导出")
    elif args.format == "pptx":
        expect(
            md,
            [
                "演示标题：中文",
                "第一点",
                "第二点",
                "演讲者备注：这是中文备注",
                "data:image/png;base64,",
            ],
        )
    elif args.format == "xlsx":
        expect(
            md,
            [
                "## 工作表：数据表",
                r"含\|竖线<br>换行",
                "| 合并单元格内容 | 合并单元格内容 | 合并单元格内容 |",
                "`=1+1`",
                "批注：这是中文批注",
                "data:image/png;base64,",
            ],
        )
        if report.get("images", 0) < 1:
            fail("xlsx 图片未导出")
    elif args.format == "pdf":
        checks = report.get("checks", {})
        if args.mode == "cjk":
            expect(md, ["物流样式与UI规范：中文覆盖校验"])
        elif args.mode == "enhanced":
            expect(md, ["Hello PDF report for doc-to-markdown verification"])
        if checks.get("pdf_text_source") != "pymupdf":
            fail(f"PDF 文本层没读出来：{checks.get('pdf_text_source')!r}")
        if not isinstance(checks.get("ocr_ran"), bool):
            fail(f"checks.ocr_ran 缺失或不是布尔：{checks.get('ocr_ran')!r}")
        if args.mode in ("enhanced", "cjk") and report.get("pdf_mode") != "text":
            fail(f"纯文本夹具被判成视觉主导：pdf_mode={report.get('pdf_mode')!r}")
        for key in ("pdf_cid_tokens", "pdf_radical_chars"):
            if checks.get(key, 0) != 0:
                fail(f"字形污染没清干净：checks.{key}={checks.get(key)}")
        if args.mode == "visual":
            if report.get("pdf_mode") != "visual":
                fail(f"--pdf-mode visual 没生效：pdf_mode={report.get('pdf_mode')!r}")
            pages = checks.get("pdf_pages", -1)
            if pages <= 0:
                fail(f"视觉模式读不出页数：pdf_pages={pages}")
            if report.get("images", 0) < pages:
                fail(f"整页图少于页数：images={report.get('images')} < pdf_pages={pages}")
            expect(md, ["data:image/png;base64,", "<!-- 第 1 页 -->", "<!-- 第 2 页 -->"])
            forbid(md, ["##### ", "(cid:"])
            if report.get("table_lines"):
                fail(f"视觉模式不该再还原表格：table_lines={report['table_lines']}")
        if args.mode == "assets":
            assets = report.get("assets_dir")
            if not assets:
                fail("--assets-dir 传了却没落盘：report.assets_dir 为空")
            links = [
                line.split("](", 1)[1].split(")", 1)[0]
                for line in md.splitlines()
                if line.strip().startswith("![") and "](" in line and not line.startswith("![ ]")
            ]
            if not links:
                fail("md 里没有图片链接")
            forbid(md, ["data:image"])
            for link in links:
                if link.startswith(("http://", "https://", "/")):
                    fail(f"图片链接不是相对路径：{link!r}")
                if not (args.md.parent / link).is_file():
                    fail(f"相对链接指向的文件不存在：{link!r}")
            if report.get("images") != len(links):
                fail(f"图片计数与链接数不一致：images={report.get('images')} links={len(links)}")

    print(f"OK: {args.format}/{args.mode} -> {args.md}")


if __name__ == "__main__":
    main()
