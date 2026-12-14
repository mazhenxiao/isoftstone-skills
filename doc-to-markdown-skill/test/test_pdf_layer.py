#!/usr/bin/env python3
"""PDF 通道单测（文本层、画像判定、--pdf-mode 分流）。

stdlib unittest：`python3 test/test_pdf_layer.py -v` 直接跑。

夹具不预先存在：setUpClass 现场用 make_fixtures 造 PDF，tearDownClass 删除临时目录。
未安装 PyMuPDF 的用例显式 skip（看得见），不静默通过。
"""

from __future__ import annotations

import contextlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

TEST_DIR = Path(__file__).resolve().parent
SCRIPTS_DIR = TEST_DIR.parent / "skills" / "doc-to-markdown" / "scripts"
sys.path.insert(0, str(TEST_DIR))
sys.path.insert(0, str(SCRIPTS_DIR))

import convert  # noqa: E402
import make_fixtures  # noqa: E402
import pdf_layer  # noqa: E402


def tempdir() -> Path:
    return Path(tempfile.mkdtemp(prefix="doc2md-pdf-test-"))


def run_cli(pdf: Path, out_dir: Path, *extra: str) -> subprocess.CompletedProcess:
    """以子进程跑 convert.py，摘要行走 stderr，便于断言人类可读的「中文覆盖=」。"""
    return subprocess.run(
        [sys.executable, str(SCRIPTS_DIR / "convert.py"), str(pdf),
         "-o", str(out_dir / (pdf.stem + ".md")), "--ocr", "off", *extra],
        capture_output=True,
        text=True,
    )


@contextlib.contextmanager
def fake_ocr(text: str):
    """把 OCR 换成桩：本机 tesseract 缺 chi_sim 且没装 pdftoppm，优先级链只能这样断言（R8）。"""
    real_pdf, real_ready = convert._ocr_pdf, convert._ocr_ready
    convert._ocr_pdf = lambda path, langs: text
    convert._ocr_ready = lambda langs: True
    try:
        yield
    finally:
        convert._ocr_pdf, convert._ocr_ready = real_pdf, real_ready


@contextlib.contextmanager
def ocr_unavailable():
    """反向桩：即便装了 poppler+tesseract，这条用例也认定 OCR 跑不起来。"""
    real_ready = convert._ocr_ready
    convert._ocr_ready = lambda langs: False
    try:
        yield
    finally:
        convert._ocr_ready = real_ready


def warnings_with(report: dict, needle: str) -> list[str]:
    return [w for w in report["warnings"] if needle in w]


# Task 4 才落地整页图与层级还原，此前 visual 分支只报告判定结果。
VISUAL_PENDING = "视觉主导：整页图与层级还原在 Task 4 落地，当前仍为文本输出"


@contextlib.contextmanager
def pymupdf_unavailable():
    """把 sys.modules['pymupdf'] 置为 None，模拟本机装不上 PyMuPDF 的机器。"""
    saved = sys.modules.get("pymupdf")
    sys.modules["pymupdf"] = None
    try:
        yield
    finally:
        if saved is None:
            del sys.modules["pymupdf"]
        else:
            sys.modules["pymupdf"] = saved


@unittest.skipUnless(pdf_layer.HAVE_PYMUPDF, "未安装 PyMuPDF：PDF 文本层用例跳过")
class TextLayerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempdir()
        cls.cjk_pdf = cls.tmp / "cjk.pdf"
        make_fixtures.make_cjk_pdf(cls.cjk_pdf)
        cls.scan_pdf = cls.tmp / "scan.pdf"
        make_fixtures.make_scan_pdf(cls.scan_pdf)
        cls.locked_pdf = cls.tmp / "locked.pdf"
        make_fixtures.make_locked_pdf(cls.locked_pdf)
        cls.broken_pdf = cls.tmp / "broken.pdf"
        make_fixtures.make_broken_pdf(cls.broken_pdf)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_open_pdf_returns_document(self):
        doc = pdf_layer.open_pdf(self.cjk_pdf)
        self.assertEqual(doc.page_count, 1)

    def test_text_layer_returns_actual_glyphs(self):
        doc = pdf_layer.open_pdf(self.cjk_pdf)
        self.assertIn("物流样式", pdf_layer.text_layer(doc))

    def test_text_layer_without_document_is_empty(self):
        self.assertEqual(pdf_layer.text_layer(None), "")

    def test_text_layer_never_raises_on_unusable_document(self):
        doc = pdf_layer.open_pdf(self.cjk_pdf)
        doc.close()  # 真实坏状态：pymupdf 对已关闭文档抛 ValueError
        self.assertEqual(pdf_layer.text_layer(doc), "")

    def test_convert_pdf_no_longer_returns_empty_source(self):
        report = convert.new_report()
        md, source = convert.convert_pdf(self.cjk_pdf, "off", report)
        self.assertIn("中文覆盖校验", source)  # 修复前恒为 ""
        self.assertIn("中文覆盖校验", md)
        self.assertEqual(report["checks"]["pdf_text_source"], "pymupdf")

    def test_summary_prints_measured_coverage(self):
        # 夹具「物流样式与UI规范：中文覆盖校验」含 13 个中文汉字种类，markitdown 全部保留。
        # 修复前 source 恒为空 → 摘要只能打印「中文覆盖=未校验」，校验是否在空转无人知晓。
        result = run_cli(self.cjk_pdf, self.tmp)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("中文覆盖=13/13", result.stderr)

    def test_text_layer_coerces_pages_that_return_none(self):
        # get_text 返回 None（而不是抛异常）时，拼接必须照做降级，不能抛穿 text_layer 的契约。
        class NonePage:
            def get_text(self, *args, **kwargs):
                return None

        self.assertEqual(pdf_layer.text_layer([NonePage()]), "")

    def test_convert_pdf_closes_the_document(self):
        # Task 2/3 会在同一进程里反复 open_pdf（profile / 整页渲染），句柄要确定性释放。
        # 探针只做记录，真实 open_pdf 照常执行，断言打在真 Document 上。
        opened = []
        real_open_pdf = pdf_layer.open_pdf

        def spy(path):
            doc = real_open_pdf(path)
            opened.append(doc)
            return doc

        pdf_layer.open_pdf = spy
        try:
            convert.convert_pdf(self.cjk_pdf, "off", convert.new_report())
        finally:
            pdf_layer.open_pdf = real_open_pdf

        self.assertEqual(len(opened), 1)
        self.assertTrue(opened[0].is_closed)

    def test_unreadable_file_is_not_reported_as_missing_dependency(self):
        # 本机装着 PyMuPDF，只是这份文件它读不开：让用户去 pip install 是指错方向。
        report = convert.new_report()
        md, source = convert.convert_pdf(self.broken_pdf, "off", report)
        self.assertTrue(md.strip())
        self.assertEqual(source, "")
        self.assertEqual(report["checks"]["pdf_text_source"], "unreadable")
        self.assertFalse([w for w in report["warnings"] if "未安装" in w], report["warnings"])
        self.assertTrue([w for w in report["warnings"] if "PyMuPDF" in w], report["warnings"])

    def test_cli_never_tells_installed_machine_to_install_pymupdf(self):
        result = run_cli(self.broken_pdf, self.tmp)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("未安装 PyMuPDF", result.stderr)
        self.assertIn("PyMuPDF", result.stderr)

    def test_opened_document_with_empty_text_layer_warns(self):
        # 反过来的情形更安静：open 成功、每页都读不出字，过去写成 pymupdf 且一句警告都没有。
        report = convert.new_report()
        _, source = convert.convert_pdf(self.scan_pdf, "off", report)
        self.assertEqual(source, "")
        self.assertEqual(report["checks"]["pdf_text_source"], "unreadable")
        self.assertFalse([w for w in report["warnings"] if "未安装" in w], report["warnings"])
        self.assertTrue([w for w in report["warnings"] if "文本层" in w], report["warnings"])

    def test_locked_document_blames_password_not_install(self):
        with contextlib.closing(pdf_layer.open_pdf(self.locked_pdf)) as doc:
            self.assertIsNotNone(doc)  # 加密文档 open 是成功的，坏在读取这一步
            source = pdf_layer.text_layer(doc)
            label, warning = pdf_layer.text_source(doc, source)
        self.assertEqual(source, "")
        self.assertEqual(label, "unreadable")
        self.assertIn("密码", warning)
        self.assertNotIn("未安装", warning)

    def test_readable_document_asks_for_no_warning(self):
        with contextlib.closing(pdf_layer.open_pdf(self.cjk_pdf)) as doc:
            source = pdf_layer.text_layer(doc)
            label, warning = pdf_layer.text_source(doc, source)
        self.assertEqual(label, "pymupdf")
        self.assertEqual(warning, "")

    def test_missing_pymupdf_is_the_only_none_case(self):
        with pymupdf_unavailable():
            label, warning = pdf_layer.text_source(None, "")
        self.assertEqual(label, "none")
        self.assertIn("未安装 PyMuPDF", warning)


class DegradationTest(unittest.TestCase):
    """没装 PyMuPDF 的机器：PDF 仍要转换成功，且报告里看得出中文覆盖未校验。"""

    def test_convert_pdf_without_pymupdf_marks_source_none(self):
        tmp = tempdir()
        self.addCleanup(shutil.rmtree, tmp, True)
        plain = tmp / "plain.pdf"
        make_fixtures.make_pdf(plain)

        report = convert.new_report(kind="pdf")
        with pymupdf_unavailable():
            md, source = convert.convert_pdf(plain, "off", report)
            convert.analyze(md, source, report)

        self.assertTrue(md.strip())
        self.assertEqual(source, "")
        self.assertEqual(report["checks"]["pdf_text_source"], "none")
        self.assertEqual(report["checks"]["cjk_source_chars"], -1)
        self.assertFalse(convert.has_blocking_issues(report))
        self.assertTrue(any("未安装 PyMuPDF" in w for w in report["warnings"]))

    def test_broken_file_without_pymupdf_still_reports_none(self):
        # "none" 的语义必须是且仅是「装不上 PyMuPDF」，Task 2 的 --pdf-mode 与 Task 6 的文档都按它分支。
        tmp = tempdir()
        self.addCleanup(shutil.rmtree, tmp, True)
        broken = tmp / "broken.pdf"
        make_fixtures.make_broken_pdf(broken)

        report = convert.new_report()
        with pymupdf_unavailable():
            _, source = convert.convert_pdf(broken, "off", report)

        self.assertEqual(source, "")
        self.assertEqual(report["checks"]["pdf_text_source"], "none")
        self.assertTrue(any("未安装 PyMuPDF" in w for w in report["warnings"]))

    def test_missing_pymupdf_falls_back_to_text_mode(self):
        # 没有画像就没有视觉判定依据；也不能因为"读不出文本层"就把 markitdown 的正常输出换成 OCR。
        tmp = tempdir()
        self.addCleanup(shutil.rmtree, tmp, True)
        plain = tmp / "plain.pdf"
        make_fixtures.make_pdf(plain)

        report = convert.new_report(kind="pdf")
        with pymupdf_unavailable(), fake_ocr("整页 OCR 覆盖了正文"):
            md, _ = convert.convert_pdf(plain, "auto", report, "visual")

        self.assertIn("Hello PDF report", md)
        self.assertFalse(report["checks"]["ocr_ran"])
        self.assertEqual(report["pdf_mode"], "text")
        self.assertEqual(len(warnings_with(report, "--pdf-mode visual")), 1)


class CoverageSentinelTest(unittest.TestCase):
    def test_pdf_without_source_text_is_marked_unverified(self):
        report = convert.new_report(kind="pdf")
        convert.analyze("# 扫描件\n\n正文\n", "", report)
        self.assertEqual(report["checks"]["cjk_source_chars"], -1)
        self.assertEqual(report["checks"]["cjk_missing_count"], 0)
        self.assertFalse(convert.has_blocking_issues(report))

    def test_pdf_with_cjk_loss_still_blocks(self):
        report = convert.new_report(kind="pdf")
        convert.analyze("# 标题\n\n物流样式\n", "物流样式与UI规范：中文覆盖校验", report)
        self.assertGreater(report["checks"]["cjk_source_chars"], 0)
        self.assertGreater(report["checks"]["cjk_missing_count"], 0)
        self.assertTrue(convert.has_blocking_issues(report))

    def test_other_formats_keep_zero(self):
        report = convert.new_report(kind="docx")
        convert.analyze("# 文档\n\n正文\n", "", report)
        self.assertEqual(report["checks"]["cjk_source_chars"], 0)

    def test_summary_prints_unverified_coverage(self):
        tmp = tempdir()
        self.addCleanup(shutil.rmtree, tmp, True)
        blank = tmp / "blank.pdf"
        make_fixtures.make_pdf(blank, text="")
        result = run_cli(blank, tmp)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("中文覆盖=未校验", result.stderr)  # 摘要行不加 >0 判断会打印 -1/-1


# 判定表：pages / chars_median / drawings_median / images_median → 是否视觉主导。
# 四行数字直接钉计划基线（前 12 页采样的中位数）：本机设计稿、本机手册、CI 夹具与报告类文档。
CASES = [
    (17, 243, 101, 0, True),    # MasterGo 设计稿：矢量线为主
    (33, 86, 1, 5, True),       # 截图手册：正文稀薄 + 每页多图
    (1, 55, 0, 0, False),       # hello.pdf 纯文本夹具
    (10, 1800, 40, 2, False),   # 图多但正文充分的报告 —— 整页截图是体积负优化
]


def profile_of(pages: int, chars_median: int, drawings_median: int, images_median: int) -> dict:
    return {
        "pages": pages,
        "chars_median": chars_median,
        "drawings_median": drawings_median,
        "images_median": images_median,
        "page_px": 1440.0,
    }


class FakePage:
    """只实现 profile() 用到的那一小撮 Page 接口，便于钉住采样口径而不依赖 PyMuPDF。"""

    def __init__(self, text: str = "", drawings: int = 0, images: int = 0, width: float = 600.0):
        self.text = text
        self.rect = SimpleNamespace(width=width)
        self.reads = 0
        self._drawings = list(range(drawings))
        self._images = list(range(images))

    def get_text(self, mode: str = "text") -> str:
        self.reads += 1
        return self.text

    def get_drawings(self) -> list:
        return self._drawings

    def get_images(self, full: bool = False) -> list:
        return self._images


class FakeDoc:
    def __init__(self, pages: list) -> None:
        self.page_count = len(pages)
        self._pages = pages

    def __iter__(self):
        return iter(self._pages)


class ExplodingDoc(FakeDoc):
    def __iter__(self):
        raise ValueError("document is closed")


class VisualRuleTest(unittest.TestCase):
    """is_visual 判定表：chars_median 是逃生阀，不是判据。"""

    def test_baseline_cases(self):
        for pages, chars, drawings, images, expect_visual in CASES:
            with self.subTest(pages=pages, chars=chars, drawings=drawings, images=images):
                self.assertIs(pdf_layer.is_visual(profile_of(pages, chars, drawings, images)), expect_visual)

    def test_rich_text_pages_are_never_visual(self):
        # 逃生阀独立于矢量/位图阈值：正文够多时，图形再多也不整页截图。
        self.assertFalse(pdf_layer.is_visual(profile_of(10, 600, 999, 999)))
        self.assertTrue(pdf_layer.is_visual(profile_of(10, 599, 999, 999)))

    def test_quiet_page_without_shapes_stays_text(self):
        self.assertFalse(pdf_layer.is_visual(profile_of(6, 0, 0, 0)))

    def test_shape_thresholds_are_pinned_at_their_values(self):
        # 两个阈值数字本身是契约：19 根矢量线 / 0 张图不足以撑版面，20 根 / 1 张才够。
        # 缺这一条时把 VISUAL_DRAWINGS_MIN 改成 1（任何有边框的页都算视觉主导）也能全绿。
        self.assertFalse(pdf_layer.is_visual(profile_of(8, 120, 19, 0)))
        self.assertTrue(pdf_layer.is_visual(profile_of(8, 120, 20, 0)))
        self.assertFalse(pdf_layer.is_visual(profile_of(8, 120, 0, 0)))
        self.assertTrue(pdf_layer.is_visual(profile_of(8, 120, 0, 1)))


class ProfileTest(unittest.TestCase):
    """profile 的算术口径：中位数、非空白字符、12 页采样窗口、坏文档不抛。"""

    def test_medians_and_total_pages(self):
        doc = FakeDoc([
            FakePage("x" * 10, drawings=0, images=0, width=600),
            FakePage("x" * 20, drawings=1, images=0, width=800),
            FakePage("x" * 30, drawings=2, images=1, width=1000),
            FakePage("x" * 40, drawings=3, images=1, width=1200),
            FakePage("x" * 50, drawings=4, images=5, width=1400),
        ])
        self.assertEqual(pdf_layer.profile(doc), {
            "pages": 5,
            "chars_median": 30,
            "drawings_median": 2,
            "images_median": 1,
            "page_px": 1000,
        })

    def test_chars_median_ignores_whitespace(self):
        doc = FakeDoc([FakePage("   \n　\x0b  ")])
        self.assertEqual(pdf_layer.profile(doc)["chars_median"], 0)

    def test_sampling_window_is_first_twelve_pages(self):
        pages = [FakePage("x" * 100, drawings=1) for _ in range(12)]
        pages += [FakePage("x" * 9, drawings=999, images=9, width=1) for _ in range(3)]
        profile = pdf_layer.profile(FakeDoc(pages))
        self.assertEqual(profile["pages"], 15)          # 总页数按整份文档算，OCR 触发阈值要用它
        self.assertEqual(profile["drawings_median"], 1)  # 后 3 页的巨量矢量线没进样本
        self.assertEqual(profile["page_px"], 600)
        self.assertEqual(sum(page.reads for page in pages), 12)
        self.assertEqual(pages[12].reads, 0)

    def test_unusable_document_profiles_as_empty_without_raising(self):
        profile = pdf_layer.profile(ExplodingDoc([FakePage() for _ in range(3)]))
        self.assertEqual(profile["pages"], 3)
        self.assertEqual(profile["chars_median"], 0)
        self.assertFalse(pdf_layer.is_visual(profile))


class ScanTriggerTest(unittest.TestCase):
    """OCR 触发条件 = 文本层总字符 < max(20, 40 * 页数)，量的是 PDF 自己的文本层。"""

    TRIGGERS = [
        # pages, layer_chars, md_chars, expect_ocr —— expect_ocr 即"疑似扫描件"
        (33, 3591, 3591, False),   # 手册：每页 80 来字，不是扫描件
        (17, 8494, 8494, False),   # 设计稿：同上
        (1, 44, 44, False),        # hello.pdf 夹具：短但有完整句
        (1, 16, 16, True),         # 一页只有 16 字 → 可疑
        (5, 100, 100, True),       # 每页 20 字的老口径盲区：按页数放大后才判得出来
        (1, 0, 900, True),         # 真扫描件：markitdown 输出的长度不该替文本层说话
        (12, 0, 0, True),          # 全空
    ]

    def test_trigger_table(self):
        for pages, layer_chars, md_chars, expect in self.TRIGGERS:
            with self.subTest(pages=pages, layer=layer_chars, md=md_chars):
                profile = profile_of(pages, layer_chars, 0, 0) if pages else None
                got = convert._scan_suspected("x" * layer_chars, "y" * md_chars, profile)
                self.assertIs(got, expect)

    def test_no_profile_falls_back_to_markitdown_output(self):
        # 没装 PyMuPDF 的机器：source 恒为空，不能据此把正常文本 PDF 判成扫描件再让 OCR 顶掉输出。
        self.assertFalse(convert._scan_suspected("", "y" * 40, None))
        self.assertTrue(convert._scan_suspected("", "", None))


@unittest.skipUnless(pdf_layer.HAVE_PYMUPDF, "未安装 PyMuPDF：画像分流用例跳过")
class PdfModeRoutingTest(unittest.TestCase):
    """convert_pdf 的 --pdf-mode 分流，以及 OCR 先、visual 后的优先级链。"""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempdir()
        cls.cjk_pdf = cls.tmp / "cjk.pdf"
        make_fixtures.make_cjk_pdf(cls.cjk_pdf)
        cls.scan_pdf = cls.tmp / "scan.pdf"
        make_fixtures.make_scan_pdf(cls.scan_pdf)
        cls.visual_pdf = cls.tmp / "visual.pdf"
        make_fixtures.make_visual_pdf(cls.visual_pdf)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def profile_of_fixture(self, path: Path) -> dict:
        with contextlib.closing(pdf_layer.open_pdf(path)) as doc:
            return pdf_layer.profile(doc)

    def test_real_documents_profile_as_the_baseline_says(self):
        visual = self.profile_of_fixture(self.visual_pdf)
        self.assertEqual(visual["pages"], 2)
        self.assertEqual(visual["images_median"], 0)
        self.assertEqual(visual["drawings_median"], 24)  # 每页 24 个矩形，get_drawings 一比一
        self.assertEqual(visual["page_px"], 800)
        self.assertGreater(visual["chars_median"], 0)
        self.assertTrue(pdf_layer.is_visual(visual))

        scan = self.profile_of_fixture(self.scan_pdf)
        self.assertEqual(scan["chars_median"], 0)
        self.assertEqual(scan["images_median"], 1)

        text = self.profile_of_fixture(self.cjk_pdf)
        self.assertEqual(text["drawings_median"], 0)
        self.assertEqual(text["images_median"], 0)
        self.assertFalse(pdf_layer.is_visual(text))

    def test_auto_keeps_text_document_in_text_mode(self):
        report = convert.new_report(kind="pdf")
        with ocr_unavailable():
            convert.convert_pdf(self.cjk_pdf, "auto", report)
        self.assertEqual(report["pdf_mode"], "text")
        self.assertFalse(report["checks"]["ocr_ran"])
        self.assertEqual(warnings_with(report, "视觉主导"), [])

    def test_auto_sends_vector_heavy_document_to_visual(self):
        report = convert.new_report(kind="pdf")
        md, _ = convert.convert_pdf(self.visual_pdf, "off", report)
        self.assertEqual(report["pdf_mode"], "visual")
        self.assertIn(VISUAL_PENDING, report["warnings"])
        # 本任务只判定不产出：visual 分支仍是文本输出，没有整页 PNG
        self.assertNotIn("data:image", md)
        self.assertIn("物流样式规范大标题", md)

    def test_forced_text_overrides_visual_profile(self):
        report = convert.new_report(kind="pdf")
        convert.convert_pdf(self.visual_pdf, "off", report, "text")
        self.assertEqual(report["pdf_mode"], "text")
        self.assertEqual(warnings_with(report, "视觉主导"), [])

    def test_forced_visual_overrides_text_profile(self):
        report = convert.new_report(kind="pdf")
        convert.convert_pdf(self.cjk_pdf, "off", report, "visual")
        self.assertEqual(report["pdf_mode"], "visual")
        self.assertIn(VISUAL_PENDING, report["warnings"])

    def test_ocr_success_preempts_visual_for_scan(self):
        # 扫描件：文本层为空 → 先 OCR；OCR 出了文本就不再整页截图（同一页不交两遍）。
        report = convert.new_report(kind="pdf")
        with fake_ocr("扫描识别出的中文文本内容"):
            md, _ = convert.convert_pdf(self.scan_pdf, "auto", report)
        self.assertTrue(report["checks"]["ocr_ran"])
        self.assertTrue(report["ocr"])
        self.assertEqual(report["pdf_mode"], "text")
        self.assertEqual(warnings_with(report, "视觉主导"), [])
        self.assertIn("扫描识别出的中文文本内容", md)

    def test_ocr_success_still_preempts_forced_visual(self):
        report = convert.new_report(kind="pdf")
        with fake_ocr("扫描识别出的中文文本内容"):
            convert.convert_pdf(self.scan_pdf, "auto", report, "visual")
        self.assertTrue(report["checks"]["ocr_ran"])
        self.assertEqual(report["pdf_mode"], "text")
        self.assertEqual(len(warnings_with(report, "--pdf-mode visual")), 1)
        self.assertEqual(warnings_with(report, "视觉主导"), [])

    def test_empty_ocr_result_leaves_visual_to_the_profile(self):
        report = convert.new_report(kind="pdf")
        with fake_ocr(""):
            convert.convert_pdf(self.scan_pdf, "auto", report)
        self.assertFalse(report["checks"]["ocr_ran"])
        self.assertEqual(report["pdf_mode"], "visual")

    def test_ocr_off_never_claims_ocr_ran(self):
        report = convert.new_report(kind="pdf")
        with fake_ocr("扫描识别出的中文文本内容"):
            convert.convert_pdf(self.scan_pdf, "off", report)
        self.assertFalse(report["checks"]["ocr_ran"])
        self.assertEqual(report["pdf_mode"], "visual")

    def test_never_both_ocr_ran_and_visual(self):
        for pdf in (self.scan_pdf, self.visual_pdf, self.cjk_pdf):
            for mode in ("auto", "text", "visual"):
                with self.subTest(pdf=pdf.name, mode=mode):
                    report = convert.new_report(kind="pdf")
                    with fake_ocr("扫描识别出的中文文本内容"):
                        convert.convert_pdf(pdf, "force", report, mode)
                    self.assertTrue(report["checks"]["ocr_ran"])
                    self.assertEqual(report["pdf_mode"], "text")

    def test_text_layer_volume_decides_the_scan_trigger(self):
        # 触发条件改看文本层：visual.pdf 文本层 2 页共 ~120 字符 > 40/页，不该被当成扫描件。
        called = []
        real_pdf, real_ready = convert._ocr_pdf, convert._ocr_ready

        def spy(path, langs):
            called.append(path)
            return ""

        convert._ocr_pdf = spy
        convert._ocr_ready = lambda langs: True
        try:
            report = convert.new_report(kind="pdf")
            convert.convert_pdf(self.visual_pdf, "auto", report)
        finally:
            convert._ocr_pdf, convert._ocr_ready = real_pdf, real_ready
        self.assertEqual(called, [])
        self.assertFalse(report["checks"]["ocr_ran"])


class PdfModeCliTest(unittest.TestCase):
    """--pdf-mode 是 CLI 契约的一部分：能解析、能拒绝、能透传到报告。"""

    def setUp(self):
        self.tmp = tempdir()
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.plain = self.tmp / "plain.pdf"
        make_fixtures.make_pdf(self.plain)

    def test_help_lists_pdf_mode(self):
        result = subprocess.run(
            [sys.executable, str(SCRIPTS_DIR / "convert.py"), "--help"],
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("--pdf-mode", result.stdout)

    def test_unknown_pdf_mode_is_rejected_with_exit_2(self):
        result = run_cli(self.plain, self.tmp, "--pdf-mode", "sideways")
        self.assertEqual(result.returncode, 2)
        self.assertIn("invalid choice", result.stderr)  # 只认 auto|text|visual，而不是碰巧不认识参数

    @unittest.skipUnless(pdf_layer.HAVE_PYMUPDF, "未安装 PyMuPDF：没有画像，visual 判定跳过")
    def test_json_report_carries_pdf_mode(self):
        result = run_cli(self.plain, self.tmp, "--json", "--pdf-mode", "visual")
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["pdf_mode"], "visual")
        self.assertIn(VISUAL_PENDING, report["warnings"])


class DesignSampleTest(unittest.TestCase):
    @unittest.skipUnless(os.environ.get("DOC2MD_SAMPLE_PDF"), "需要本机设计稿样例")
    def test_design_pdf_coverage_is_measured_not_assumed(self):
        path = Path(os.environ["DOC2MD_SAMPLE_PDF"]).expanduser()
        report = convert.new_report(kind="pdf")
        md, source = convert.convert_pdf(path, "off", report)
        convert.analyze(md, source, report)

        visible = convert.DATA_IMAGE_RE.sub("", md)
        source_cjk = {c for c in source if convert._is_cjk(c)}
        expected_missing = source_cjk - {c for c in visible if convert._is_cjk(c)}
        # 修复前：source 恒为空，checks 全 0，17 页设计稿 546 个汉字种类一个都没比对过
        self.assertEqual(report["checks"]["pdf_text_source"], "pymupdf")
        self.assertGreater(len(source_cjk), 0)
        self.assertGreater(
            report["checks"]["cjk_source_chars"], 0
        )  # 校验真的跑起来了，而不是没得比对
        self.assertEqual(report["checks"]["cjk_source_chars"], len(source_cjk))
        self.assertEqual(report["checks"]["cjk_missing_count"], len(expected_missing))
        self.assertEqual(convert.has_blocking_issues(report), bool(expected_missing))
        # 实测本机设计稿样例：源 546 种、输出 546 种、missing=0。计划基线里的「输出 359 种」
        # 未能复现（359 恰好是手册样例的源种类数，疑为誊写串行），故此处断言"覆盖被真实测量"
        # 而非"必然丢字"——后者会随 markitdown 版本波动而假红。


if __name__ == "__main__":
    unittest.main(verbosity=2)
