#!/usr/bin/env python3
"""生成测试用文档：复杂 docx、pptx、xlsx、文本 PDF、中文 PDF、视觉主导 PDF、41 页 PDF、
口令 PDF、假网格/扫描件/损坏件与一张 PNG。

只依赖 skill 的运行时依赖（python-docx / python-pptx / openpyxl / Pillow），
无中文的 PDF 用最小手写文件生成；含中文文本层的 PDF 需要 PyMuPDF，
未安装时对应夹具打印 SKIP 后跳过。
"""

from __future__ import annotations

import argparse
import io
import re
import sys
import zipfile
from pathlib import Path

from PIL import Image

try:
    import pymupdf
except ImportError:
    pymupdf = None

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


def make_png(path: Path) -> None:
    image = Image.new("RGB", (64, 32), (32, 120, 200))
    image.save(path)


def make_docx(path: Path, png: Path) -> None:
    from docx import Document
    from docx.shared import Inches

    doc = Document()
    doc.add_heading("复杂文档测试：中文与表格", level=1)
    doc.add_paragraph("这是一段中文正文，包含标点符号：“引号”、（括号）和英文 word 混排。")
    doc.add_paragraph("第二段：加粗与斜体。")

    table = doc.add_table(rows=4, cols=3)
    table.style = "Table Grid"
    table.cell(1, 0).merge(table.cell(1, 2)).text = "跨列合并表头"
    for col, text in enumerate(["甲", "乙", "丙"]):
        table.cell(2, col).text = text
    for col, text in enumerate(["1", "2", "3"]):
        table.cell(3, col).text = text

    doc.add_paragraph("正文段落：下方应出现图片。")
    doc.add_picture(str(png), width=Inches(1))
    doc.add_paragraph("正文结束。")

    section = doc.sections[0]
    section.header.paragraphs[0].text = "页眉：内部资料 请勿外传"
    section.footer.paragraphs[0].text = "页脚：第 1 页 / 共 1 页"
    doc.save(path)

    _patch_docx(path)


def _patch_docx(path: Path) -> None:
    """补 mammoth 不渲染的脚注、批注、文本框，并挂上关系与内容类型。"""
    with zipfile.ZipFile(path) as zf:
        parts = {name: zf.read(name) for name in zf.namelist()}

    document = parts["word/document.xml"]
    match = re.search(rb"<w:document\b[^>]*>", document)
    if match is None:
        raise RuntimeError("document.xml 缺少 w:document 根节点")
    if b"xmlns:v=" not in match.group(0):
        tag = match.group(0)
        document = document.replace(
            tag, tag[:-1] + b' xmlns:v="urn:schemas-microsoft-com:vml">', 1
        )

    extra = (
        b'<w:p><w:commentRangeStart w:id="1"/><w:r><w:t>\xe6\x89\xb9\xe6\xb3\xa8\xe7\x9b\xae\xe6\xa0\x87\xe6\x96\x87\xe5\xad\x97</w:t></w:r>'
        b'<w:commentRangeEnd w:id="1"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr>'
        b'<w:commentReference w:id="1"/></w:r></w:p>'
        b'<w:p><w:r><w:t>\xe8\x84\x9a\xe6\xb3\xa8\xe5\xbc\x95\xe7\x94\xa8\xe6\x96\x87\xe5\xad\x97</w:t></w:r>'
        b'<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr>'
        b'<w:footnoteReference w:id="1"/></w:r></w:p>'
        b'<w:p><w:r><w:pict><v:shape style="width:200pt;height:50pt"><v:textbox>'
        b'<w:txbxContent><w:p><w:r><w:t>\xe6\x96\x87\xe6\x9c\xac\xe6\xa1\x86\xe4\xb8\xad\xe7\x9a\x84\xe4\xb8\xad\xe6\x96\x87\xe5\x86\x85\xe5\xae\xb9</w:t></w:r></w:p></w:txbxContent>'
        b"</v:textbox></v:shape></w:pict></w:r></w:p>"
    )
    document = document.replace(b"</w:body>", extra + b"</w:body>", 1)
    parts["word/document.xml"] = document

    parts["word/footnotes.xml"] = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<w:footnotes xmlns:w="{W}">'
        '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>'
        '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>'
        '<w:footnote w:id="1"><w:p><w:r><w:t>脚注：这是中文脚注</w:t></w:r></w:p></w:footnote>'
        "</w:footnotes>"
    ).encode("utf-8")

    parts["word/comments.xml"] = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<w:comments xmlns:w="{W}">'
        '<w:comment w:id="1" w:author="测试" w:date="2026-12-10T00:00:00Z">'
        "<w:p><w:r><w:t>批注：这是中文批注</w:t></w:r></w:p>"
        "</w:comment></w:comments>"
    ).encode("utf-8")

    rels = parts["word/_rels/document.xml.rels"].decode("utf-8")
    rels = rels.replace(
        "</Relationships>",
        '<Relationship Id="rIdDoc2mdFootnotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>'
        '<Relationship Id="rIdDoc2mdComments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>'
        "</Relationships>",
        1,
    )
    parts["word/_rels/document.xml.rels"] = rels.encode("utf-8")

    types = parts["[Content_Types].xml"].decode("utf-8")
    types = types.replace(
        "</Types>",
        '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>'
        '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>'
        "</Types>",
        1,
    )
    parts["[Content_Types].xml"] = types.encode("utf-8")

    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in parts.items():
            zf.writestr(name, data)


def make_pptx(path: Path, png: Path) -> None:
    from pptx import Presentation
    from pptx.util import Inches

    prs = Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[1])
    slide.shapes.title.text = "演示标题：中文"
    body = slide.placeholders[1].text_frame
    body.text = "正文要点："
    body.add_paragraph().text = "第一点"
    body.add_paragraph().text = "第二点"
    slide.notes_slide.notes_text_frame.text = "演讲者备注：这是中文备注"
    slide.shapes.add_picture(str(png), Inches(5), Inches(4), width=Inches(1))

    table = slide.shapes.add_table(2, 2, Inches(1), Inches(5), Inches(4), Inches(1)).table
    table.cell(0, 0).text = "列一"
    table.cell(0, 1).text = "列二"
    table.cell(1, 0).text = "值一"
    table.cell(1, 1).text = "值二"
    prs.save(path)


def make_xlsx(path: Path, png: Path) -> None:
    from openpyxl import Workbook
    from openpyxl.comments import Comment
    from openpyxl.drawing.image import Image as XLImage

    wb = Workbook()
    ws = wb.active
    ws.title = "数据表"
    ws.append(["项目", "金额", "备注"])
    ws.append(["中文测试", 1234.5, "含|竖线\n换行"])
    ws.append(["合并单元格内容", None, None])
    ws.merge_cells("A3:C3")
    ws["E2"] = "=1+1"
    ws["A1"].comment = Comment("批注：这是中文批注", "测试")

    image = XLImage(str(png))
    image.width, image.height = 64, 32
    ws.add_image(image, "E2")
    wb.save(path)


def make_pdf(
    path: Path, text: str = "Hello PDF report for doc-to-markdown verification"
) -> None:
    """手写一个最小文本 PDF（text="" 即无文本层），避免测试依赖 reportlab/LibreOffice。"""
    stream = f"BT /F1 24 Tf 72 720 Td ({text}) Tj ET".encode("utf-8")
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
        b"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Length " + str(len(stream)).encode("ascii") + b" >>\nstream\n" + stream + b"\nendstream",
    ]

    out = io.BytesIO()
    out.write(b"%PDF-1.4\n")
    offsets = [0]
    for index, body in enumerate(objects, 1):
        offsets.append(out.tell())
        out.write(f"{index} 0 obj\n".encode("ascii") + body + b"\nendobj\n")
    xref = out.tell()
    out.write(f"xref\n0 {len(objects) + 1}\n".encode("ascii"))
    out.write(b"0000000000 65535 f \n")
    for offset in offsets[1:]:
        out.write(f"{offset:010d} 00000 n \n".encode("ascii"))
    out.write(
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode(
            "ascii"
        )
    )
    path.write_bytes(out.getvalue())


def _skip_without_pymupdf() -> bool:
    """未装 PyMuPDF 的机器：打印 SKIP 后跳过该夹具（不 sys.exit，见计划 R5）。"""
    print("SKIP: pymupdf 未安装", file=sys.stderr)
    return False


def make_cjk_pdf(path: Path) -> bool:
    """写一个含中文文本层的 PDF（china-s 内置字体，离线可用）。

    返回是否真的产出，未装 PyMuPDF 时打印 SKIP 并返回 False。
    """
    if pymupdf is None:
        return _skip_without_pymupdf()
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 120), "物流样式与UI规范：中文覆盖校验", fontname="china-s", fontsize=24)
    doc.save(str(path))
    doc.close()
    return True


def make_grid_pdf(path: Path) -> bool:
    """两页矢量表格 PDF：第 1 页是真表格（门槛放行），第 2 页是把「状态数量」切成单字的假网格（门槛降级）。

    markitdown 走 pdfplumber 时看的是线框，不看内容语义，所以画线 + 单字单元就能稳定复现
    "设计稿里的假表格"。两页分开画：同一页上两张网格会被合并成一张宽表，判据就被稀释了。
    """
    if pymupdf is None:
        return _skip_without_pymupdf()
    doc = pymupdf.open()

    def grid(page, xs, ys, cells):
        for y in ys:
            page.draw_line((xs[0], y), (xs[-1], y), width=0.7)
        for x in xs:
            page.draw_line((x, ys[0]), (x, ys[-1]), width=0.7)
        for row_index, row in enumerate(cells):
            for col_index, cell in enumerate(row):
                if cell:
                    page.insert_text((xs[col_index] + 8, ys[row_index] + 26), cell,
                                     fontname="china-s", fontsize=12)

    page = doc.new_page(width=600, height=300)
    grid(page, [60, 200, 340, 480], [40, 80, 120, 160],
         [["状态", "数量", "占比"], ["已发布", "12", "40%"], ["草稿", "3", "10%"]])
    page = doc.new_page(width=600, height=300)
    # 单元格里带 - 和 : ：守恒口径若按字符种类一概豁免 "|-"，日期时间被降级吃掉就看不见。
    grid(page, [60, 140, 220, 300, 380], [40, 80, 120, 160],
         [["状", "态", "数", "量"], ["已", "发", "2024-01", "12:30"], ["草", "稿", "3:1", "10"]])
    doc.save(str(path))
    doc.close()
    return True


def make_scan_pdf(path: Path) -> bool:
    """一页位图、零文本层的 PDF（真实扫描件形态）：pymupdf 打得开，但文本层为空。"""
    if pymupdf is None:
        return _skip_without_pymupdf()
    doc = pymupdf.open()
    page = doc.new_page(width=600, height=200)
    pixmap = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 60, 20))
    pixmap.set_rect(pixmap.irect, (200, 10, 10))
    page.insert_image(page.rect, pixmap=pixmap)
    doc.save(str(path))
    doc.close()
    return True


def make_locked_pdf(path: Path) -> bool:
    """带打开密码的 PDF：pymupdf.open 照样成功，逐页 get_text 才抛异常。"""
    if pymupdf is None:
        return _skip_without_pymupdf()
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 120), "机密：中文覆盖校验", fontname="china-s", fontsize=24)
    doc.save(
        str(path),
        encryption=pymupdf.PDF_ENCRYPT_AES_256,
        owner_pw="owner-pass",
        user_pw="user-pass",
    )
    doc.close()
    return True


def make_many_page_pdf(path: Path, pages: int = 41) -> bool:
    """N 页的小页面 PDF，每页一行可区分的中文：给整页图页数上限（I-4）当夹具。

    页面只有 60×40pt，41 页的整页 PNG 也就几十 KB，用例能把「第 41 页有文本没图」跑成真接口。
    """
    if pymupdf is None:
        return _skip_without_pymupdf()
    doc = pymupdf.open()
    for index in range(pages):
        page = doc.new_page(width=60, height=40)
        page.insert_text((4, 20), f"第{index + 1}页正文", fontname="china-s", fontsize=8)
    doc.save(str(path))
    doc.close()
    return True


def make_visual_pdf(path: Path) -> bool:
    """视觉主导夹具（设计稿形态）：两页，每页 24 个矢量矩形 + 三档字号（64/28/12）的中文。

    矩形数要压过 VISUAL_DRAWINGS_MIN(20) 才会被判为视觉主导；正文字数刻意超过扫描件阈值
    （40/页），否则装了 tesseract+pdftoppm 的机器会先跑 OCR 并把整页文本换掉，visual 分支就测不到了。
    Task 4 的字号分层复用同一份。
    """
    if pymupdf is None:
        return _skip_without_pymupdf()
    doc = pymupdf.open()
    for _ in range(2):
        page = doc.new_page(width=800, height=600)
        page.insert_text((40, 90), "物流样式规范大标题", fontname="china-s", fontsize=64)
        page.insert_text((40, 170), "小节标题文字", fontname="china-s", fontsize=28)
        page.insert_text((40, 210), "正文说明文字：本页用于验证整页图与字号分层的还原效果。",
                         fontname="china-s", fontsize=12)
        page.insert_text((40, 235), "标注：间距 8 的倍数，色板取自设计规范色卡。", fontname="china-s", fontsize=12)
        for index in range(24):
            top = 260 + 13 * (index % 12)
            page.draw_rect(
                pymupdf.Rect(40 + 30 * (index // 12), top, 64 + 30 * (index // 12), top + 10),
                color=(0.1, 0.2, 0.6),
                width=1,
            )
    doc.save(str(path))
    doc.close()
    return True


def make_dirty_pdf(path: Path) -> bool:
    """字形污染夹具：文本层里带 (cid:N) 令牌、部首补充区码位与被空格切开的中文。

    `(cid:12)` 是 pdfplumber 在字体缺 ToUnicode 映射时吐出的内部字符 id，本机造不出真实缺映射的
    字体，于是把令牌原样画进文本层 —— sanitize 处理的是字符串形态，污染从哪来不影响它该做的改写。
    """
    if pymupdf is None:
        return _skip_without_pymupdf()
    doc = pymupdf.open()
    page = doc.new_page(width=800, height=600)
    page.insert_text((40, 90), "物 流 样 式 与 UI 规范", fontname="china-s", fontsize=48)
    page.insert_text((40, 160), "⼀ 级 方 案 ⻏ 侧 (cid:12) 残留", fontname="china-s", fontsize=16)
    doc.save(str(path))
    doc.close()
    return True


def make_broken_pdf(path: Path) -> None:
    """%PDF 头 + 垃圾字节：markitdown 容忍并产出文本，PyMuPDF 直接拒开。"""
    path.write_bytes(b"%PDF-1.4\n" + b"\x00 broken \xff body" * 8)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)

    png = args.out / "pic.png"
    make_png(png)
    make_docx(args.out / "complex.docx", png)
    make_pptx(args.out / "demo.pptx", png)
    make_xlsx(args.out / "demo.xlsx", png)
    make_pdf(args.out / "hello.pdf")
    names = ["complex.docx", "demo.pptx", "demo.xlsx", "hello.pdf", "pic.png"]
    if make_cjk_pdf(args.out / "cjk.pdf"):
        names.append("cjk.pdf")
    if make_visual_pdf(args.out / "visual.pdf"):
        names.append("visual.pdf")
    # 口令件与 41 页件：终评 I-3（加密归因）/ I-4（整页图上限）的真夹具，也能拿来手工复验。
    if make_locked_pdf(args.out / "locked.pdf"):
        names.append("locked.pdf")
    if make_many_page_pdf(args.out / "many.pdf"):
        names.append("many.pdf")
    for name in names:
        print(args.out / name)


if __name__ == "__main__":
    main()
