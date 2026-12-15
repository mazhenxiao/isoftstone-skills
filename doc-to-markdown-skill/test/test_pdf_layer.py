#!/usr/bin/env python3
"""PDF 通道单测（文本层、画像判定、--pdf-mode 分流、表格质量门槛）。

stdlib unittest：`python3 test/test_pdf_layer.py -v` 直接跑。

夹具不预先存在：setUpClass 现场用 make_fixtures 造 PDF，tearDownClass 删除临时目录。
未安装 PyMuPDF 的用例显式 skip（看得见），不静默通过。
"""

from __future__ import annotations

import base64
import contextlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from collections import Counter
from pathlib import Path
from types import SimpleNamespace

TEST_DIR = Path(__file__).resolve().parent
SCRIPTS_DIR = TEST_DIR.parent / "skills" / "doc-to-markdown" / "scripts"
sys.path.insert(0, str(TEST_DIR))
sys.path.insert(0, str(SCRIPTS_DIR))

import convert  # noqa: E402
import make_fixtures  # noqa: E402
import md_post  # noqa: E402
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
    """把 OCR 换成桩：本机 tesseract 缺 chi_sim 且没装 pdftoppm，优先级链只能这样断言（R8）。

    位置参数跟着 `_ocr_pdf(path, langs, total_pages, report)` 走（I-5 加了页数与报告两个入参），
    桩只关心返回文本。
    """
    real_pdf, real_ready = convert._ocr_pdf, convert._ocr_ready
    convert._ocr_pdf = lambda path, langs, *args, **kwargs: text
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


# Task 4 落地后，visual 分支的正文由文本层 span 按字号分层重建 + 每页整页 PNG。
VISUAL_BUILT = "视觉主导：正文按字号分层重建"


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

    def test_locked_document_gives_no_profile(self):
        # 真实文件上的 None（不是桩）：加密文档 open 成功、page_count 读得出，但逐页读取全失败。
        # 过去画像会返回全 0 中位数，在调用方看来等于"测出来是文本主导"。
        with contextlib.closing(pdf_layer.open_pdf(self.locked_pdf)) as doc:
            self.assertIsNotNone(doc)
            self.assertEqual(pdf_layer.page_count(doc), 1)
            self.assertIsNone(pdf_layer.profile(doc))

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

    def test_missing_pymupdf_does_not_replace_the_markitdown_text(self):
        # 没装 PyMuPDF 时 source 恒为空：只看文本层的单边判据会把每份 PDF 都判成扫描件，
        # 再让 OCR 顶掉本来正常的 markitdown 输出。两侧规则下这条天然不成立（页数也不知道）。
        tmp = tempdir()
        self.addCleanup(shutil.rmtree, tmp, True)
        plain = tmp / "plain.pdf"
        make_fixtures.make_pdf(plain)

        report = convert.new_report(kind="pdf")
        with pymupdf_unavailable(), fake_ocr("OCR 顶掉了正常正文"):
            md, _ = convert.convert_pdf(plain, "auto", report)
        self.assertIn("Hello PDF report", md)
        self.assertNotIn("OCR 顶掉了正常正文", md)
        self.assertFalse(report["checks"]["ocr_ran"])
        self.assertEqual(report["pdf_mode"], "text")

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
        # -1 = 没有可比对的文本层 → 摘要要说「不适用」，而不是伪装成跑过校验（终评 M3）。
        tmp = tempdir()
        self.addCleanup(shutil.rmtree, tmp, True)
        blank = tmp / "blank.pdf"
        make_fixtures.make_pdf(blank, text="")
        result = run_cli(blank, tmp)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("中文覆盖=不适用", result.stderr)   # 摘要行不加判断会打印 -1/-1
        self.assertNotIn("中文覆盖=未校验", result.stderr)

    @unittest.skipUnless(pdf_layer.HAVE_PYMUPDF, "未安装 PyMuPDF：读不出文本层，0 与 -1 无从区分")
    def test_summary_separates_no_cjk_from_no_baseline(self):
        # 0 = 校验真跑了、源里本无中文（hello.pdf 全文是英文），与 -1 的「不适用」是两回事：
        # 把两者都说成「未校验」，读者无法判断校验到底有没有执行（终评 M3）。
        tmp = tempdir()
        self.addCleanup(shutil.rmtree, tmp, True)
        plain = tmp / "plain.pdf"
        make_fixtures.make_pdf(plain)                    # "Hello PDF report ..." 无中文
        result = run_cli(plain, tmp)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("中文覆盖=源内无中文", result.stderr)
        report = convert.new_report(kind="pdf")
        md, source = convert.convert_pdf(plain, "off", report)
        convert.analyze(md, source, report)
        self.assertTrue(source)                                     # 文本层确实读到了东西
        self.assertEqual(report["checks"]["cjk_source_chars"], 0)    # 数字口径同步：0 不是 -1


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
        "page_pt": 1440.0,
    }


class FakePage:
    """只实现 profile() 用到的那一小撮 Page 接口，便于钉住采样口径而不依赖 PyMuPDF。

    fails 里列出的方法（"text"/"drawings"/"images"）改成抛异常，用来模拟
    「某一页的某一种读取读不出来」——评审 Important #1 的入口条件。
    """

    def __init__(self, text: str = "", drawings: int = 0, images: int = 0, width: float = 600.0,
                 fails: tuple[str, ...] = ()):
        self.text = text
        self.rect = SimpleNamespace(width=width)
        self.reads = 0
        self._drawings = list(range(drawings))
        self._images = list(range(images))
        self._fails = set(fails)

    def _boom(self, name: str) -> None:
        if name in self._fails:
            raise RuntimeError(f"page.{name} is not available")

    def get_text(self, mode: str = "text") -> str:
        self.reads += 1
        self._boom("text")
        return self.text

    def get_drawings(self) -> list:
        self._boom("drawings")
        return self._drawings

    def get_images(self, full: bool = False) -> list:
        self._boom("images")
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
    """profile 的算术口径：中位数、非空白字符、12 页采样窗口、坏文档不抛、采不到就返回 None。"""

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
            "page_pt": 1000,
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
        self.assertEqual(profile["page_pt"], 600)
        self.assertEqual(sum(page.reads for page in pages), 12)
        self.assertEqual(pages[12].reads, 0)

    def test_drawings_failure_keeps_that_pages_text_count(self):
        # 评审 Important #1：四种读取共用一个 try 时，get_drawings() 抛异常会连带丢掉这一页的
        # 字符数。矢量重的设计稿恰好是最容易让 get_drawings() 失败的那一类：失败一次就少一页
        # 证据，全失败就退化成"全 0 画像"，看着像测出来是文本主导，其实什么都没测到。
        pages = [
            FakePage("x" * 30, drawings=40, images=1, fails=("drawings",)),
            FakePage("x" * 50, drawings=60, images=3, fails=("drawings",)),
            FakePage("x" * 90, drawings=80, images=5),
        ]
        profile = pdf_layer.profile(FakeDoc(pages))
        self.assertIsNotNone(profile)
        self.assertEqual(profile["pages"], 3)
        self.assertEqual(profile["chars_median"], 50)     # 三页的字符数都还在
        self.assertEqual(profile["drawings_median"], 80)  # 失败的两页只是少证据，不伪造 0
        self.assertEqual(profile["images_median"], 3)     # 没失败的那一项照常统计
        self.assertEqual(sum(page.reads for page in pages), 3)

    def test_shape_dimension_never_measured_is_no_profile(self):
        # 采样窗口里 get_drawings() 每页都失败时，drawings_median 是伪造的 0：is_visual 少一个 OR
        # 输入还查不出来。判 unmeasured（None），让调用方出警告走文本模式（R23 同源）。
        self.assertIsNone(pdf_layer.profile(FakeDoc([
            FakePage("x" * 30, drawings=50, images=2, fails=("drawings",)) for _ in range(2)
        ])))

    def test_page_without_text_sample_is_no_profile(self):
        # 文本维度一个都没读到 → chars_median 会是"空的 0"，逃生阀失效，不许当成测量结果。
        self.assertIsNone(pdf_layer.profile(FakeDoc([
            FakePage("x" * 30, drawings=50, fails=("text",)) for _ in range(2)
        ])))

    def test_page_without_shape_sample_is_no_profile(self):
        # 反过来只有字符数时同样不够：视觉判据的两个输入都是空的 0，会把矢量稿判成文本。
        self.assertIsNone(pdf_layer.profile(FakeDoc([
            FakePage("x" * 30, fails=("drawings", "images")) for _ in range(2)
        ])))

    def test_page_count_is_readable_without_profiling(self):
        # R19：扫描件阈值只需要页数，绝不为它付 get_drawings() 的钱。
        self.assertEqual(pdf_layer.page_count(FakeDoc([FakePage(), FakePage(), FakePage()])), 3)
        self.assertEqual(pdf_layer.page_count(None), 0)
        self.assertEqual(pdf_layer.page_count(ExplodingDoc([FakePage()])), 1)  # 迭代坏了也读得出页数

    def test_unreadable_document_has_no_profile(self):
        # 逐页读取全失败 / 文档根本迭代不了（加密、已关闭）→ None，而不是全 0 画像。
        self.assertIsNone(pdf_layer.profile(
            FakeDoc([FakePage("x" * 30, fails=("text", "drawings", "images")) for _ in range(3)])
        ))
        self.assertIsNone(pdf_layer.profile(ExplodingDoc([FakePage() for _ in range(3)])))
        self.assertIsNone(pdf_layer.profile(None))


class ScanTriggerTest(unittest.TestCase):
    """OCR 触发条件 = 文本层**和** markitdown 可见文本都 < max(SCAN_CHARS_MIN, SCAN_CHARS_PER_PAGE * 页数)。

    两侧都稀薄才是扫描件（裁决 R17）：只看文本层是单边判据——pymupdf 逐页读失败而 markitdown
    正常时，单边规则会用 OCR 整体顶掉一份健康输出。页数取 doc.page_count，不依赖画像（R19）。
    """

    TRIGGERS = [
        # pages, layer_chars, md_chars, expect_ocr —— expect_ocr 即"疑似扫描件"
        (33, 3591, 3591, False),   # 手册：每页 80 来字，不是扫描件
        (17, 8494, 8494, False),   # 设计稿：同上
        (1, 44, 44, False),        # hello.pdf 夹具：短但有完整句
        (1, 16, 16, True),         # 一页只有 16 字 → 可疑
        (5, 100, 100, True),       # 每页 20 字的老口径盲区：按页数放大后才判得出来
        (12, 0, 0, True),          # 真扫描件：两侧都是 0
        (1, 0, 900, False),        # 文本层读不出而 markitdown 饱满：该修提取，不该让 OCR 顶掉它
        (3, 12, 4000, False),      # 多页版同理：单边判据会把 4000 字的正常输出整体换成 OCR 文本
        (3, 400, 4, False),        # 反向：文本层饱满、markitdown 没提出来 —— 不是扫描件
        (0, 0, 900, False),        # 没有页数（没装 PyMuPDF）：退回"量 markitdown 输出"的旧口径
        (0, 0, 5, True),           # 同上，但两侧都空 → 仍然判成扫描件
    ]

    def test_trigger_table(self):
        for pages, layer_chars, md_chars, expect in self.TRIGGERS:
            with self.subTest(pages=pages, layer=layer_chars, md=md_chars):
                got = convert._scan_suspected("x" * layer_chars, "y" * md_chars, pages)
                self.assertIs(got, expect)

    def test_thresholds_are_named_constants(self):
        # 与视觉判据同一套纪律（R20）：扫描件阈值具名入库，Task 4/5 调阈值时改的就是这两个数。
        self.assertEqual(convert.SCAN_CHARS_MIN, 20)
        self.assertEqual(convert.SCAN_CHARS_PER_PAGE, 40)

    def test_missing_page_count_does_not_invent_a_scan(self):
        # 没装 PyMuPDF 的机器 source 恒为空：只有 markitdown 自己也空才判扫描件，
        # 否则就是"因为我读不出来所以认定它是图片"，会用 OCR 顶掉正常输出。
        self.assertFalse(convert._scan_suspected("", "y" * 40, 0))
        self.assertTrue(convert._scan_suspected("", "", 0))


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
        self.assertEqual(visual["page_pt"], 800)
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
        self.assertTrue(warnings_with(report, VISUAL_BUILT), report["warnings"])
        # Task 4 起 visual 分支真的产出整页图：判定不再只是报告，图片必须落进 md。
        self.assertEqual(md.count("data:image/png;base64,"), 2)   # 两页夹具 == 两张整页图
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
        self.assertTrue(warnings_with(report, VISUAL_BUILT), report["warnings"])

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

        def spy(path, langs, *args, **kwargs):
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

    def test_thin_text_layer_does_not_replace_a_healthy_markitdown_output(self):
        # 评审 Important #2 的调用方一半：pymupdf 逐页读不出字（文本层损坏/读取失败），
        # markitdown 却提出了一整篇正文。单边判据会判成扫描件，然后把健康输出整体换成 OCR 文本。
        real_layer = pdf_layer.text_layer
        pdf_layer.text_layer = lambda doc: ""
        try:
            report = convert.new_report(kind="pdf")
            with fake_ocr("OCR 顶掉了正常正文"):
                md, source = convert.convert_pdf(self.visual_pdf, "auto", report)
        finally:
            pdf_layer.text_layer = real_layer
        self.assertEqual(source, "")
        self.assertFalse(report["checks"]["ocr_ran"])
        self.assertNotIn("OCR 顶掉了正常正文", md)
        self.assertIn("物流样式规范大标题", md)  # markitdown 的输出一个字节都没被换掉
        self.assertEqual(report["pdf_mode"], "visual")  # 该走画像判定，而不是被 OCR 顶掉

    def test_ocr_ran_mirrors_report_ocr(self):
        # R20：ocr_ran 由 report["ocr"] 派生，不再是各写各的两份事实（Task 5 读报告会撞见矛盾）。
        for ocr_mode, pdf in (("auto", self.scan_pdf), ("off", self.scan_pdf), ("auto", self.cjk_pdf)):
            with self.subTest(ocr_mode=ocr_mode, pdf=pdf.name):
                report = convert.new_report(kind="pdf")
                with fake_ocr("扫描识别出的中文文本内容"):
                    convert.convert_pdf(pdf, ocr_mode, report)
                self.assertIs(report["checks"]["ocr_ran"], bool(report["ocr"]))


@unittest.skipUnless(pdf_layer.HAVE_PYMUPDF, "未安装 PyMuPDF：画像开销用例跳过")
class ProfileCostTest(unittest.TestCase):
    """R19：画像很贵（实测矢量重的设计稿 12 页 get_drawings() 约 7.3s），只给真要用它的人算。"""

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

    @contextlib.contextmanager
    def counting_profile(self):
        """给 pdf_layer.profile 装计数器：断言的是"这次判定到底有没有付画像的钱"。"""
        calls = []
        real = pdf_layer.profile

        def spy(doc):
            calls.append(doc)
            return real(doc)

        pdf_layer.profile = spy
        try:
            yield calls
        finally:
            pdf_layer.profile = real

    def test_auto_mode_pays_for_the_profile(self):
        with self.counting_profile() as calls:
            report = convert.new_report(kind="pdf")
            with ocr_unavailable():
                convert.convert_pdf(self.visual_pdf, "auto", report)
        self.assertEqual(len(calls), 1)
        self.assertEqual(report["pdf_mode"], "visual")

    def test_forced_text_mode_never_profiles(self):
        with self.counting_profile() as calls:
            report = convert.new_report(kind="pdf")
            md, source = convert.convert_pdf(self.visual_pdf, "off", report, "text")
        self.assertEqual(calls, [])
        self.assertEqual(report["pdf_mode"], "text")
        self.assertEqual(warnings_with(report, "视觉主导"), [])
        self.assertIn("物流样式规范大标题", md)
        self.assertIn("物流样式规范大标题", source)

    def test_forced_visual_mode_never_profiles(self):
        # 用户已经替我们做了判定：画像结论会被丢掉，所以那 7 秒也必须省掉。
        with self.counting_profile() as calls:
            report = convert.new_report(kind="pdf")
            convert.convert_pdf(self.cjk_pdf, "off", report, "visual")
        self.assertEqual(calls, [])
        self.assertEqual(report["pdf_mode"], "visual")
        self.assertTrue(warnings_with(report, VISUAL_BUILT), report["warnings"])

    def test_successful_ocr_never_profiles(self):
        # 页数（doc.page_count）是扫描件阈值唯一的输入（R19）：profile() 不在场也照样判出
        # scan.pdf 疑似扫描件、跑完 OCR —— 那几秒画像的钱一分钟都不该花。
        with self.counting_profile() as calls:
            report = convert.new_report(kind="pdf")
            with fake_ocr("扫描识别出的中文文本内容"):
                convert.convert_pdf(self.scan_pdf, "auto", report)
        self.assertEqual(calls, [])
        self.assertTrue(report["ocr"])
        self.assertTrue(report["checks"]["ocr_ran"])
        self.assertEqual(report["pdf_mode"], "text")

    def test_empty_profile_falls_back_to_text_with_a_warning(self):
        # 评审 Important #1 的调用方一半：画像 None ≠ 测出来是文本主导，必须说给使用者听。
        real = pdf_layer.profile
        pdf_layer.profile = lambda doc: None
        try:
            report = convert.new_report(kind="pdf")
            convert.convert_pdf(self.visual_pdf, "auto", report)
        finally:
            pdf_layer.profile = real
        self.assertEqual(report["pdf_mode"], "text")
        self.assertTrue(warnings_with(report, "画像"), report["warnings"])
        self.assertEqual(warnings_with(report, "视觉主导"), [])

    def test_empty_profile_still_honours_forced_visual(self):
        # 用户显式要 visual 时不给画像也不报错，但"没画像"这条要说清楚（不是静默降级）。
        real = pdf_layer.profile
        pdf_layer.profile = lambda doc: None
        try:
            report = convert.new_report(kind="pdf")
            convert.convert_pdf(self.visual_pdf, "off", report, "visual")
        finally:
            pdf_layer.profile = real
        self.assertEqual(report["pdf_mode"], "visual")
        self.assertEqual(len(warnings_with(report, "画像")), 0)


# 计划 Task 3 Step 1 的四例：GOOD 保留，其余三个各由一条判据拦下。
GOOD = "| 状态 | 数量 | 占比 |\n| --- | --- | --- |\n| 已发布 | 12 | 40% |\n| 草稿 | 3 | 10% |\n"
SPLIT = "| 状 | 态 | 数 | 量 |\n| --- | --- | --- | --- |\n| 已 | 发 | 布 | 12 |\n"
HOLES = "| 名称 |  | 说明 |\n| --- | --- | --- |\n| A |  | ok |\n"
SPARSE = "| a | b | c |\n| --- | --- | --- |\n| x |  |  |\n"
RAGGED = ("| 名称 | 来源 | 负责 | 节点 | 备注 |\n| --- | --- | --- | --- | --- |\n"
          "| 网关 | 网关 |\n| 配置 | 配置 |\n")   # 表头 5 列、数据行只 2 列：分母必须按表头宽算
ALIGNED = "| 名 | 称 | 说明 |\n| :--- | ---: | :---: |\n| 甲 | 乙 | 丙 |\n"  # 单字列 + 对齐行

# 每条判据的"孤例"：另一个维度刻意留在放行侧，删掉该判据用例就会变绿。
THIN = "| 名称 | 说明 |\n| --- | --- |\n| 甲 |  |\n| 乙 |  |\n"          # fill 2/4=0.50，无空列、无单字列
DENSE = "| 名称 | 说明 |\n| --- | --- |\n| 甲 | ok |\n| 乙 |  |\n"       # fill 3/4=0.75 → 放行
VOID = "| 名称 |  | 说明 |\n| --- | --- | --- |\n| A |  | ok |\n| B |  | ok |\n"  # 整列空，fill 4/6=0.67
FILLED = "| 名称 | 备注 | 说明 |\n| --- | --- | --- |\n| A | 无 | ok |\n| B | 无 | ok |\n"
HALF = "| 名 | 称 | 说明 | 明细 |\n| --- | --- | --- | --- |\n| 甲 | 乙 | 丙丁 | 戊己 |\n"  # 单字列 2/4=0.50
MOSTLY = "| 名 | 名称 | 说明 | 明细 |\n| --- | --- | --- | --- |\n| 甲 | 乙丙 | 丁戊 | 己庚 |\n"  # 1/4=0.25
NUMBERS = "| 1 | 2 | 3 |\n| --- | --- | --- |\n| 4 | 5 | 6 |\n"          # 纯数字列不算单字列
SHELL = "| 名称 | 说明 |\n| --- | --- |\n"                               # 只有表头 + 分隔行：没有正文


MARKER_PREFIX = "> ⚠"


def content_signature(md: str) -> Counter:
    """去掉表格语法后的内容指纹：整行分隔行与所有竖线消失，空格不算内容。

    按结构剔而不是按字符种类一概豁免 —— 后者会让"降级顺手吃掉了 2024-01 里的连字符"这类
    bug 通过（`-` `:` 一旦进了豁免集，内容里的它们就永远无人核对）。
    """
    lines = [line for line in md.splitlines()
             if not line.startswith(MARKER_PREFIX) and not md_post.is_separator_row(line)]
    return Counter("".join("".join(line.split()) for line in lines).replace("|", ""))


def characters_lost(before: str, after: str) -> dict:
    """标记行自己带汉字，比对前按行摘掉，否则"删了个表的字、加了标记的字"能蒙过计数比较。"""
    lost = content_signature(before) - content_signature(after)
    return dict(lost)


def table_lines(md: str) -> list[str]:
    """analyze() 认定"表格行"的口径（convert.py 里那行同义判据），用于证明降级后不再被计数。"""
    return [line for line in md.splitlines()
            if line.strip().startswith("|") and line.strip().endswith("|")]


def glyph_counts(text: str) -> Counter:
    return Counter(ch for ch in text if not ch.isspace())


class GateTablesTest(unittest.TestCase):
    """表格质量门槛：纯字符串进、纯字符串出，不需要 PDF。

    三条判据（填充率 / 整列空 / 单字列）各钉一个边界，降级只动表格语法、不动字符。
    """

    def assert_characters_kept(self, before: str, after: str) -> None:
        lost = characters_lost(before, after)
        self.assertEqual(lost, {}, f"降级丢了字符：{lost}")
        if after != before:  # 改写过就必须是拿掉表格语法，而不是删内容
            self.assertLess(glyph_counts(after)["|"], glyph_counts(before)["|"])

    def test_plan_cases(self):
        for name, md, dropped in (("GOOD", GOOD, 0), ("SPLIT", SPLIT, 1),
                                  ("HOLES", HOLES, 1), ("SPARSE", SPARSE, 1)):
            with self.subTest(case=name):
                after, got, _ = md_post.gate_tables(md)
                self.assertEqual(got, dropped)
                self.assert_characters_kept(md, after)
                if dropped:
                    self.assertEqual(table_lines(after), [])  # 表格语法没了
                else:
                    self.assertEqual(after, md)               # 真表格一字未改

    def test_fill_rate_rejects_on_its_own(self):
        self.assertEqual(md_post.gate_tables(THIN)[1], 1)
        self.assertEqual(md_post.gate_tables(DENSE)[1], 0)
        self.assert_characters_kept(THIN, md_post.gate_tables(THIN)[0])

    def test_empty_column_rejects_on_its_own(self):
        self.assertEqual(md_post.gate_tables(VOID)[1], 1)
        self.assertEqual(md_post.gate_tables(FILLED)[1], 0)
        self.assert_characters_kept(VOID, md_post.gate_tables(VOID)[0])

    def test_single_char_columns_reject_on_its_own(self):
        self.assertEqual(md_post.gate_tables(HALF)[1], 1)    # 恰好 0.5 也算假表格
        self.assertEqual(md_post.gate_tables(MOSTLY)[1], 0)
        self.assert_characters_kept(HALF, md_post.gate_tables(HALF)[0])

    def test_digit_columns_are_not_single_char_columns(self):
        # 「单字列」只数汉字：序号/数量这类 1 位数字列是真表格的常见形态，
        # 设计稿里的 1/2/3 分页码由填充率与空列拦下，不靠这条判据。
        self.assertEqual(md_post.gate_tables(NUMBERS)[1], 0)

    def test_header_only_grid_drops(self):
        # 设计稿 79 个表块里有 47 个只有"表头 + 分隔行"：没有正文的表格一定是网格线误判。
        after, dropped, _ = md_post.gate_tables(SHELL)
        self.assertEqual(dropped, 1)
        self.assert_characters_kept(SHELL, after)
        self.assertIn("名称", after)
        self.assertIn("说明", after)
        self.assertEqual(table_lines(after), [])

    def test_all_delimiter_block_drops_without_a_lone_marker(self):
        # 两行都是分隔行的残骸：块里没有任何内容字符，降级后不能留一条指着空段的标记。
        after, dropped, _ = md_post.gate_tables("| --- | --- |\n| --- | --- |\n")
        self.assertEqual(dropped, 1)
        self.assertNotIn(md_post.TABLE_MARKER, after)
        self.assertEqual(table_lines(after), [])

    def test_degradation_renders_paragraph_lines(self):
        # 降级写法是契约的一部分：标记行 + 空行 + 每行单元格按空格拼接，分隔行删除。
        after, dropped, _ = md_post.gate_tables(SPLIT)
        self.assertEqual(dropped, 1)
        self.assertEqual(after, md_post.TABLE_MARKER + "\n\n状 态 数 量\n已 发 布 12\n")

    def test_marker_line_is_not_counted_as_table_line(self):
        # analyze() 的 table_lines 不改计数逻辑，降级后自然不再入账（> 开头，不是 |…|）。
        after, _, _ = md_post.gate_tables(SPLIT)
        self.assertIn(md_post.TABLE_MARKER, after)
        report = convert.new_report(kind="pdf")
        convert.analyze(after, "", report)
        self.assertEqual(report["table_lines"], 0)

    def test_good_tables_stay_next_to_dropped_ones(self):
        md = GOOD + "\n" + SPLIT + "\n" + HOLES
        after, dropped, _ = md_post.gate_tables(md)
        self.assertEqual(dropped, 2)
        self.assert_characters_kept(md, after)
        self.assertIn(GOOD, after)
        self.assertEqual(table_lines(after), ["| 状态 | 数量 | 占比 |", "| --- | --- | --- |",
                                             "| 已发布 | 12 | 40% |", "| 草稿 | 3 | 10% |"])

    def test_adjacent_dropped_tables_share_one_marker(self):
        after, dropped, _ = md_post.gate_tables(SPLIT + "\n" + HOLES)
        self.assertEqual(dropped, 2)
        self.assert_characters_kept(SPLIT + "\n" + HOLES, after)
        self.assertEqual(after.count(md_post.TABLE_MARKER), 1)

    def test_tables_touching_without_blank_line_are_both_gated(self):
        # 终评 M6：两张表之间没有空行（PDF 文本层常这样挤在一起）时，旧扫描逻辑的 end 停在
        # 第二张的分隔行上，下一轮配不成「表头+分隔行」→ 第二张整块逃过门槛（fail-open）。
        for name, md, count in (("SPLIT+HOLES", SPLIT + HOLES, 2),
                                ("SPLIT+SPLIT+HOLES", SPLIT + SPLIT + HOLES, 3)):
            with self.subTest(case=name):
                after, dropped, _ = md_post.gate_tables(md)
                self.assertEqual(dropped, count)                 # 几张就降几张，一个不漏
                self.assert_characters_kept(md, after)
                self.assertEqual(table_lines(after), [])         # 表格语法全没了，不是只剩一张

    def test_cutting_at_the_next_header_keeps_the_good_table(self):
        # 前一张放行、后一张该拦：截断点必须落在第二张的「表头+分隔行」上，不能把好表也拖下水。
        after, dropped, _ = md_post.gate_tables(GOOD + SPLIT)
        self.assertEqual(dropped, 1)
        self.assert_characters_kept(GOOD + SPLIT, after)
        self.assertIn(GOOD, after)
        self.assertEqual(table_lines(after), ["| 状态 | 数量 | 占比 |", "| --- | --- | --- |",
                                            "| 已发布 | 12 | 40% |", "| 草稿 | 3 | 10% |"])

    def test_tables_inside_code_fence_are_left_alone(self):
        md = "```text\n" + SPLIT + "```\n"
        self.assertEqual(md_post.gate_tables(md), (md, 0, None))

    def test_non_table_text_and_orphan_pipes_pass_through(self):
        for md in ("", "# 标题\n\n正文一段。\n", "| 无分隔行 | 不算表格 |\n普通段落\n"):
            with self.subTest(md=md):
                self.assertEqual(md_post.gate_tables(md), (md, 0, None))

    def test_ragged_rows_cannot_pass_by_their_own_short_width(self):
        # 评审实测的老漏洞：分母按数据行实际单元数算，「表头 5 列 / 数据行 2 列」的网格残骸
        # fill 恒为 1.0。分母必须是表头宽 × 数据行数。
        after, dropped, warning = md_post.gate_tables(RAGGED)
        self.assertIsNone(warning)
        self.assertEqual(dropped, 1)
        self.assert_characters_kept(RAGGED, after)
        self.assertEqual(table_lines(after), [])

    def test_alignment_markers_are_syntax_not_content(self):
        # 分隔行里的 : 与 - 一样是表格语法，降级后消失不算丢字；对齐行也得被认成表格块。
        after, dropped, _ = md_post.gate_tables(ALIGNED)
        self.assertEqual(dropped, 1)
        self.assert_characters_kept(ALIGNED, after)
        self.assertEqual(table_lines(after), [])

    def test_tilde_fences_and_indented_code_are_left_alone(self):
        # ~~~ 围栏与 4 空格缩进代码块同样是代码；只认 ``` 会把里面的竖线当表格改写。
        for md in ("~~~text\n" + SPLIT + "~~~\n", "正文一段。\n\n    " + SPLIT.replace("\n", "\n    ") + "\n"):
            with self.subTest(md=md[:12]):
                self.assertEqual(md_post.gate_tables(md), (md, 0, None))

    def test_unclosed_fence_says_so_instead_of_reporting_zero(self):
        # 未闭合围栏之后全篇被当成代码：门槛整体空转。此时 0 读起来像"全查过且合格"，是假清白。
        md = "```text\n" + SPLIT
        after, dropped, warning = md_post.gate_tables(md)
        self.assertEqual(after, md)
        self.assertEqual(dropped, 0)
        self.assertIn("未闭合", warning)

    def test_thresholds_and_marker_are_pinned(self):
        # 与视觉判据同一套纪律（R20）：阈值与提示语具名入库，改判定只改这里。
        self.assertEqual(md_post.TABLE_FILL_MIN, 0.6)
        self.assertEqual(md_post.TABLE_SINGLE_COL_MAX, 0.5)
        self.assertEqual(
            md_post.TABLE_MARKER,
            "> ⚠ 以下为表格线推断失败的原始文本，未还原为表格结构。",
        )

    def test_table_primitives_live_in_md_post_not_pdf_layer(self):
        # R23 的模块边界：pdf_layer 只碰 PyMuPDF，纯 Markdown 工作在 md_post。
        # 表格原语若被搬回 pdf_layer（或被复制一份），这条用例会先红。
        for name in ("gate_tables", "TABLE_MARKER", "table_cells", "is_separator_row"):
            self.assertFalse(hasattr(pdf_layer, name), f"pdf_layer.{name} 不该存在")
            self.assertTrue(hasattr(md_post, name), f"md_post.{name} 缺失")


@unittest.skipUnless(pdf_layer.HAVE_PYMUPDF, "未安装 PyMuPDF：门槛接线用例跳过")
class GateWiringTest(unittest.TestCase):
    """Step 4：门槛只接在 pdf 的 text 分支上，visual 分支与 docx/xlsx/pptx 一律不经此门。"""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempdir()
        cls.cjk_pdf = cls.tmp / "cjk.pdf"
        make_fixtures.make_cjk_pdf(cls.cjk_pdf)
        cls.visual_pdf = cls.tmp / "visual.pdf"
        make_fixtures.make_visual_pdf(cls.visual_pdf)
        cls.grid_pdf = cls.tmp / "grid.pdf"
        make_fixtures.make_grid_pdf(cls.grid_pdf)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    @contextlib.contextmanager
    def stub_gate(self, dropped: int = 0, replacement: str | None = None, warning: str | None = None):
        """记录 convert_pdf 有没有把 markitdown 的 md 交给门槛，并回填固定的降级数/警告。"""
        calls = []
        real = md_post.gate_tables

        def stub(md):
            calls.append(md)
            return (md if replacement is None else replacement), dropped, warning

        md_post.gate_tables = stub
        try:
            yield calls
        finally:
            md_post.gate_tables = real

    def test_text_mode_runs_the_gate(self):
        with self.stub_gate(dropped=2) as calls:
            report = convert.new_report(kind="pdf")
            md, _ = convert.convert_pdf(self.cjk_pdf, "off", report, "text")
        self.assertEqual(report["pdf_mode"], "text")
        self.assertEqual(len(calls), 1)
        self.assertIn("物流样式", calls[0])            # 交给门槛的是 markitdown 原文
        self.assertEqual(report["checks"]["pdf_tables_dropped"], 2)
        self.assertTrue(warnings_with(report, "表格"), report["warnings"])
        self.assertIn("物流样式", md)

    def test_gated_markdown_replaces_the_original(self):
        with self.stub_gate(dropped=0, replacement="门槛改写后的文本"):
            report = convert.new_report(kind="pdf")
            md, _ = convert.convert_pdf(self.cjk_pdf, "off", report, "text")
        self.assertEqual(md, "门槛改写后的文本")

    def test_nothing_dropped_writes_no_warning(self):
        with self.stub_gate(dropped=0):
            report = convert.new_report(kind="pdf")
            convert.convert_pdf(self.cjk_pdf, "off", report, "text")
        self.assertEqual(report["checks"]["pdf_tables_dropped"], 0)
        self.assertEqual(warnings_with(report, "表格"), [])

    def test_visual_mode_does_not_gate(self):
        with self.stub_gate(dropped=9) as calls:
            report = convert.new_report(kind="pdf")
            convert.convert_pdf(self.visual_pdf, "off", report)
        self.assertEqual(report["pdf_mode"], "visual")
        self.assertEqual(calls, [])                     # 表格随整页图交付，没有要降级成文本的对象
        self.assertEqual(report["checks"]["pdf_tables_dropped"], -1)  # 未过门槛 ≠ 全合格

    def test_unclosed_fence_reports_minus_one_and_warns(self):
        # 门禁① Important 1：`-1` + 警告是 convert_pdf 写进报告的，不是 md_post 的返回值。
        # 不桩住这一半，把 `-1 if gate_warning else dropped` 退回 `= dropped` 全套单测照样绿。
        with self.stub_gate(dropped=1, warning=md_post.WARNING_UNCLOSED_FENCE):
            report = convert.new_report(kind="pdf")
            convert.convert_pdf(self.cjk_pdf, "off", report, "text")
        self.assertEqual(report["checks"]["pdf_tables_dropped"], -1)
        self.assertTrue(warnings_with(report, "未闭合"), report["warnings"])
        # 计数警告不能被围栏警告"顺带"满足：那条文案里也有"表格"两个字，所以按独有片段断言。
        self.assertTrue(warnings_with(report, "已降级为普通文本"), report["warnings"])

    def test_real_gate_on_real_fixture_degrades_and_keeps_characters(self):
        # R26：一次真夹具。grid.pdf 第 1 页是填得满的真表格、第 2 页是把「状态数量」切成
        # 单字的假网格（画线生成，markitdown 只看线框不看语义），门槛必须只降第 2 页那张。
        # 原来自检用 cjk.pdf：那份输出一个竖线都没有，比对的是自己等于自己 —— 空断言。
        real = md_post.gate_tables
        md_post.gate_tables = lambda md: (md, 0, None)
        try:
            raw, _ = convert.convert_pdf(self.grid_pdf, "off", convert.new_report(kind="pdf"), "text")
        finally:
            md_post.gate_tables = real
        report = convert.new_report(kind="pdf")
        gated, _ = convert.convert_pdf(self.grid_pdf, "off", report, "text")
        self.assertNotEqual(gated, raw)                              # 门槛真的动过手
        self.assertEqual(report["checks"]["pdf_tables_dropped"], 1)  # 只降那张假的
        self.assertEqual(characters_lost(raw, gated), {})            # 只吃表格语法，不吃字
        kept = raw.split("\n\n")[0]                                   # 第 1 页那张真表格
        self.assertTrue(gated.startswith(kept), gated)                # 一字未改（含 markitdown 的填充空格）
        self.assertEqual(glyph_counts(gated)["|"], glyph_counts(kept)["|"])  # 少掉的竖线全来自降级那张

    def test_real_text_pdf_reports_an_int(self):
        # 不桩：真实走一遍，checks 里必须有这个整数键（Task 5 的 verify.py 要读它）。
        report = convert.new_report(kind="pdf")
        convert.convert_pdf(self.cjk_pdf, "off", report, "text")
        self.assertIsInstance(report["checks"]["pdf_tables_dropped"], int)


# ---------------------------------------------------------------- Task 4：视觉模式与字形清洗

HEADING_TIERS = (
    (96, 2), (64, 2), (60, 2), (59, 2), (48, 2), (37, 2),   # 37–59 是黑板没覆盖的一档，归 H2
    (36, 3), (28, 3), (22, 3),          # 22–36 → H3
    (21, 0), (19, 0),                   # 19–21 加粗导语：不是标题层
    (18, 0), (15, 0),                   # 15–18 正文
    (14, 0), (12, 0), (8, 0), (0, 0), (-4, 0),   # <=14 折进 <details>
)


class HeadingTierTest(unittest.TestCase):
    """字号阶梯的边界。37 与 22 是两个档位切换点，36/21 必须落在下面一档。"""

    def test_ladder_boundaries(self):
        for size, expected in HEADING_TIERS:
            with self.subTest(size=size):
                self.assertEqual(pdf_layer.heading_level(size), expected)

    def test_heading_level_never_reaches_h1_or_h4(self):
        # 整页图模式下 H1 留给文档标题、H4 以下没有意义；导语与标注靠 LEAD_PT / NOTE_PT 分层，不占标题位。
        self.assertEqual({pdf_layer.heading_level(size) for size, _ in HEADING_TIERS}, {0, 2, 3})

    def test_heading_level_survives_unusable_sizes(self):
        for junk in (None, "", "big", [], float("nan")):
            with self.subTest(junk=repr(junk)):
                self.assertEqual(pdf_layer.heading_level(junk), 0)

    def test_tier_constants_are_pinned(self):
        # 与视觉判据、门槛阈值同一套纪律：分层数字具名入库，改口径只改这里。
        self.assertEqual(
            (pdf_layer.HEADING_H2_PT, pdf_layer.HEADING_H3_PT, pdf_layer.LEAD_PT, pdf_layer.NOTE_PT),
            (37, 22, 19, 14),
        )


class SanitizeTest(unittest.TestCase):
    """三类字形污染：清掉多少、漏下多少、代码块一律不碰。"""

    def test_cid_tokens_are_removed_and_counted(self):
        md, stats = md_post.sanitize("物流 (cid:12) 规范 (cid:7)\n")
        self.assertEqual(md, "物流规范\n")
        self.assertEqual(stats["pdf_cid_tokens"], 2)
        self.assertNotIn("(cid:", md)

    def test_radicals_are_normalized_when_a_mapping_exists(self):
        # U+2F00 KANGXI RADICAL ONE → U+4E00 一（NFKC 可达）；U+2E8F ⻏ 无映射，只能留残留。
        md, stats = md_post.sanitize("⼀ ⼝ 混排\n")
        self.assertIn("一", md)
        self.assertIn("口", md)
        self.assertEqual(stats["pdf_radical_chars"], 0)
        md2, stats2 = md_post.sanitize("⻏\n")
        self.assertIn("⻏", md2)
        self.assertEqual(stats2["pdf_radical_chars"], 1)

    def test_spaced_cjk_is_merged_and_counted_as_fixes(self):
        md, stats = md_post.sanitize("物 流 样 式 与 UI 规范\n")
        self.assertEqual(md, "物流样式与 UI 规范\n")
        self.assertEqual(stats["pdf_spaced_cjk"], 4)   # 修掉的处数，不是阈值告警
        self.assertIn("UI 规范", md)                    # 英文与数字侧的空格是排版，不动

    def test_clean_markdown_is_returned_untouched(self):
        md = "# 标题\n\n一段正常的中文正文。\n| 状态 | 数量 |\n| --- | --- |\n| 已发布 | 12 |\n"
        out, stats = md_post.sanitize(md)
        self.assertEqual(out, md)
        self.assertEqual(stats, {"pdf_cid_tokens": 0, "pdf_radical_chars": 0, "pdf_spaced_cjk": 0})

    def test_code_blocks_are_never_rewritten(self):
        # 围栏里的竖线与中文是原文内容，清洗它们等于改用户的代码。
        src = "```text\n物 流 (cid:1) ⼀\n```\n\n~~~\n样 式\n~~~\n\n    排 版\n"
        out, stats = md_post.sanitize(src)
        self.assertEqual(out, src)
        self.assertEqual(sum(stats.values()), 0)


@unittest.skipUnless(pdf_layer.HAVE_PYMUPDF, "未安装 PyMuPDF：整页渲染用例跳过")
class RenderPngTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempdir()
        cls.visual_pdf = cls.tmp / "visual.pdf"
        make_fixtures.make_visual_pdf(cls.visual_pdf)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_png_magic_bytes_and_scale_changes_size(self):
        doc = pdf_layer.open_pdf(self.visual_pdf)
        try:
            one = pdf_layer.render_page_png(doc, 0)
            two = pdf_layer.render_page_png(doc, 0, scale=2.0)
        finally:
            doc.close()
        self.assertEqual(one[:8], b"\x89PNG\r\n\x1a\n")
        self.assertGreater(len(two), len(one))

    def test_unusable_input_returns_empty_instead_of_raising(self):
        self.assertEqual(pdf_layer.render_page_png(None, 0), b"")
        doc = pdf_layer.open_pdf(self.visual_pdf)
        try:
            self.assertEqual(pdf_layer.render_page_png(doc, 999), b"")   # 越界页号
        finally:
            doc.close()


@unittest.skipUnless(pdf_layer.HAVE_PYMUPDF, "未安装 PyMuPDF：visual_md 用例跳过")
class VisualMdTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempdir()
        self.addCleanup(shutil.rmtree, self.tmp, True)

    def test_pages_get_one_image_each_in_page_order(self):
        make_fixtures.make_visual_pdf(self.tmp / "visual.pdf")
        doc = pdf_layer.open_pdf(self.tmp / "visual.pdf")
        try:
            md = pdf_layer.visual_md(doc)
        finally:
            doc.close()
        self.assertEqual(md.count("data:image/png;base64,"), 2)   # 页数 == 图数
        self.assertLess(md.index("第 1 页"), md.index("第 2 页"))          # 页序稳定
        self.assertIn("## ", md)
        self.assertNotIn("##### ", md)
        self.assertIn("<details>", md)                                    # 12pt 的标注折起来
        self.assertEqual(md.count("<details>"), md.count("</details>"))   # 配平

    def test_text_and_image_coexist(self):
        # 只导图 = 不可检索的 base64 堆；只导文本 = 丢掉矢量画板信息。两者必须在同一页里并存。
        make_fixtures.make_visual_pdf(self.tmp / "visual.pdf")
        doc = pdf_layer.open_pdf(self.tmp / "visual.pdf")
        try:
            md = pdf_layer.visual_md(doc)
        finally:
            doc.close()
        self.assertIn("## 物流样式规范大标题", md)
        self.assertIn("### 小节标题文字", md)
        self.assertIn("data:image/png;base64,", md)

    def test_no_pdfplumber_table_survives_visual_mode(self):
        # R21：视觉模式的正文来自文本层 span，不是 markitdown 的表格推断 —— 设计稿那 237 行假网格
        # 在这里必须一张都不剩（Task 3 的门槛在 visual 分支不跑，靠的就是这一点）。
        make_fixtures.make_grid_pdf(self.tmp / "grid.pdf")
        doc = pdf_layer.open_pdf(self.tmp / "grid.pdf")
        try:
            md = pdf_layer.visual_md(doc)
        finally:
            doc.close()
        self.assertEqual(table_lines(md), [])
        self.assertIn("状态", md)                                         # 内容还在，只是不再是表格

    def test_failed_page_render_says_so_instead_of_lying(self):
        # 整页渲染失败时必须留痕：读者看到"只有文本层"才知道图不在了，而不是以为本来就两张图。
        real = pdf_layer.render_page_png
        pdf_layer.render_page_png = lambda doc, index, scale=1.0: b""
        try:
            make_fixtures.make_visual_pdf(self.tmp / "visual.pdf")
            doc = pdf_layer.open_pdf(self.tmp / "visual.pdf")
            try:
                md = pdf_layer.visual_md(doc)
            finally:
                doc.close()
        finally:
            pdf_layer.render_page_png = real
        self.assertNotIn("data:image", md)
        self.assertEqual(md.count("整页渲染失败，仅保留文本层"), 2)

    def test_no_document_yields_no_markdown(self):
        self.assertEqual(pdf_layer.visual_md(None), "")


@unittest.skipUnless(pdf_layer.HAVE_PYMUPDF, "未安装 PyMuPDF：视觉接线用例跳过")
class VisualWiringTest(unittest.TestCase):
    """--pdf-mode visual 走完 convert_pdf：图片计数、假表格消失、污染清洗、退出码口径。"""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempdir()
        cls.visual_pdf = cls.tmp / "visual.pdf"
        make_fixtures.make_visual_pdf(cls.visual_pdf)
        cls.grid_pdf = cls.tmp / "grid.pdf"
        make_fixtures.make_grid_pdf(cls.grid_pdf)
        cls.dirty_pdf = cls.tmp / "dirty.pdf"
        if not make_fixtures.make_dirty_pdf(cls.dirty_pdf):
            raise unittest.SkipTest("未安装 PyMuPDF：字形污染夹具造不出来")

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_visual_mode_delivers_page_images(self):
        report = convert.new_report(kind="pdf")
        md, source = convert.convert_pdf(self.visual_pdf, "off", report, "visual")
        convert.analyze(md, source, report)
        self.assertEqual(report["pdf_mode"], "visual")
        self.assertEqual(report["images"], 2)                    # analyze 的顶层计数 == 页数
        self.assertEqual(report["checks"]["pdf_tables_dropped"], -1)
        self.assertGreater(report["base64_chars"], 0)
        self.assertTrue(warnings_with(report, "视觉主导"), report["warnings"])
        self.assertTrue(source, "文本层仍要作为中文覆盖的比对基线")

    def test_visual_mode_has_no_fake_tables(self):
        report = convert.new_report(kind="pdf")
        md, source = convert.convert_pdf(self.grid_pdf, "off", report, "visual")
        convert.analyze(md, source, report)
        self.assertEqual(table_lines(md), [])
        self.assertEqual(report["table_lines"], 0)               # 假网格不再计入读者看到的表格行数

    def test_both_modes_clean_glyph_pollution(self):
        for mode in ("visual", "text"):
            with self.subTest(mode=mode):
                report = convert.new_report(kind="pdf")
                md, source = convert.convert_pdf(self.dirty_pdf, "off", report, mode)
                convert.analyze(md, source, report)
                self.assertNotIn("(cid:", md)
                self.assertGreater(report["checks"]["pdf_cid_tokens"], 0)
                self.assertGreater(report["checks"]["pdf_spaced_cjk"], 0)
                self.assertTrue(warnings_with(report, "cid"), report["warnings"])

    def test_unrenderable_visual_document_falls_back_to_text(self):
        # 整页渲染拿不出内容时不能交一份只有页号的空壳：回退文本模式，门槛照常跑，报告说实话。
        real = pdf_layer.visual_md
        pdf_layer.visual_md = lambda doc, images=True: ""
        try:
            report = convert.new_report(kind="pdf")
            md, source = convert.convert_pdf(self.grid_pdf, "off", report, "visual")
        finally:
            pdf_layer.visual_md = real
        convert.analyze(md, source, report)
        self.assertEqual(report["pdf_mode"], "text")
        self.assertTrue(warnings_with(report, "已回退文本模式输出"), report["warnings"])
        self.assertEqual(report["checks"]["pdf_tables_dropped"], 1)
        self.assertIn(md_post.TABLE_MARKER, md)

    def test_text_mode_still_gates_tables_before_sanitize(self):
        # 顺序是契约：门槛先降级（把竖线拿走），清洗后合并中文空格。反过来做会把假表格当正文合并。
        report = convert.new_report(kind="pdf")
        md, source = convert.convert_pdf(self.grid_pdf, "off", report, "text")
        convert.analyze(md, source, report)
        self.assertEqual(report["checks"]["pdf_tables_dropped"], 1)
        self.assertIn(md_post.TABLE_MARKER, md)


class MissingGlyphSeverityTest(unittest.TestCase):
    """R6：丢字在文本模式硬阻断、在视觉模式降为警告。不靠夹具造丢字，直接喂 analyze()。"""

    def analyze(self, pdf_mode: str) -> dict:
        report = convert.new_report(kind="pdf")
        report["pdf_mode"] = pdf_mode
        convert.analyze("# 标题\n\n物流样式\n", "物流样式规范", report)
        return report

    def test_text_mode_missing_glyphs_blocks(self):
        report = self.analyze("text")
        self.assertEqual(report["checks"]["cjk_missing_count"], 2)     # 源文本有、md 里没有的「规」「范」
        self.assertFalse(report["checks"].get("cjk_missing_soft"))
        self.assertTrue(convert.has_blocking_issues(report))

    def test_visual_mode_missing_glyphs_warns_but_passes(self):
        report = self.analyze("visual")
        self.assertEqual(report["checks"]["cjk_missing_count"], 2)     # 数字照实记，不藏
        self.assertTrue(report["checks"]["cjk_missing_soft"])
        self.assertFalse(convert.has_blocking_issues(report))           # 整页图已承载内容
        self.assertTrue(warnings_with(report, "整页图"), report["warnings"])

    def test_visual_softening_does_not_touch_other_blockers(self):
        # 阻断条件只增不减（Global Constraint 4）：软化仅限「文本层缺陷」这一类。乱码片段是编码
        # 层面判错的证据，整页图救不回来，视觉模式下也必须阻断。
        report = convert.new_report(kind="pdf")
        report["pdf_mode"] = "visual"
        convert.analyze("正文 锟斤拷 中文\n", "正文中文", report)
        self.assertTrue(report["checks"]["mojibake_hints"])
        self.assertTrue(convert.has_blocking_issues(report))

    def test_visual_mode_unmapped_glyph_warns_but_passes(self):
        # R28：手册实测 2 个 U+FFFD 来自被裁字形，整页图里有这个字，不该阻断交付。
        report = convert.new_report(kind="pdf")
        report["pdf_mode"] = "visual"
        convert.analyze("### 常见问题\n\nIDAAS认证\ufffd\n\n本地认证\ufffd\n", "常见问题 IDAAS认证 本地认证", report)
        self.assertEqual(report["checks"]["replacement_chars"], 2)   # 数字照实记，不藏
        self.assertTrue(report["checks"]["replacement_soft"])
        self.assertFalse(convert.has_blocking_issues(report))
        self.assertTrue(warnings_with(report, "整页图"), report["warnings"])

    def test_text_mode_unmapped_glyph_still_blocks(self):
        report = convert.new_report(kind="pdf")
        report["pdf_mode"] = "text"
        convert.analyze("IDAAS认证\ufffd\n", "IDAAS认证", report)
        self.assertFalse(report["checks"].get("replacement_soft"))
        self.assertTrue(convert.has_blocking_issues(report))

    def test_other_formats_keep_blocking_on_replacement_chars(self):
        report = convert.new_report(kind="docx")
        convert.analyze("表格\ufffd 内容\n", "表格内容", report)
        self.assertFalse(report["checks"].get("replacement_soft"))
        self.assertTrue(convert.has_blocking_issues(report))

    def test_non_pdf_formats_are_unaffected(self):
        report = convert.new_report(kind="docx")
        convert.analyze("# 标题\n\n物流样式\n", "物流样式规范", report)
        self.assertFalse(report["checks"].get("cjk_missing_soft"))
        self.assertTrue(convert.has_blocking_issues(report))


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
        self.assertTrue(warnings_with(report, VISUAL_BUILT), report["warnings"])


class AssetsTest(unittest.TestCase):
    """Task 5：--assets-dir 把内联 base64 换成落盘文件 + 相对路径引用。"""

    def setUp(self):
        self.tmp = tempdir()
        self.addCleanup(shutil.rmtree, self.tmp, True)
        png = self.tmp / "pic.png"
        make_fixtures.make_png(png)
        self.png_bytes = png.read_bytes()
        self.b64 = base64.b64encode(self.png_bytes).decode("ascii")

    def md_with(self, *payloads: str) -> str:
        body = "\n\n".join(f"![图 {i}](data:image/png;base64,{p})" for i, p in enumerate(payloads, 1))
        return "# 文档\n\n" + body + "\n"

    def test_two_images_land_on_disk_with_relative_links(self):
        other = base64.b64encode(b"another-png-body").decode("ascii")
        md = self.md_with(self.b64, other)
        out, moved = convert.externalize_images(md, self.tmp / "assets", self.tmp / "doc.md")
        self.assertEqual(moved, 2)
        self.assertNotIn("data:image", out)
        self.assertIn("(assets/", out)
        files = sorted((self.tmp / "assets").iterdir())
        self.assertEqual(len(files), 2)
        self.assertTrue(all(p.suffix == ".png" for p in files))
        self.assertIn(self.png_bytes, [p.read_bytes() for p in files])   # 落盘字节可解码回原图

    def test_relative_path_follows_the_markdown_location(self):
        # md 在子目录时，链接要相对 md 而不是相对 cwd，否则渲染器找不到图。
        nested = self.tmp / "out" / "doc.md"
        nested.parent.mkdir()
        out, _ = convert.externalize_images(
            self.md_with(self.b64), nested.parent / "img", nested
        )
        self.assertIn("(img/", out)
        target = nested.parent / out.split("(")[1].split(")")[0]
        self.assertTrue(target.is_file(), f"相对链接解析不到文件：{out}")

    def test_identical_images_are_deduped_by_content(self):
        out, moved = convert.externalize_images(
            self.md_with(self.b64, self.b64), self.tmp / "assets", self.tmp / "doc.md"
        )
        self.assertEqual(moved, 2)                                       # 两处引用都改写
        self.assertEqual(len(list((self.tmp / "assets").iterdir())), 1)   # 同名内容只落一份

    def test_undecodable_payload_stays_inline(self):
        # 坏 base64 不能变成半个文件躺在盘上：原文留在 md，调用方拿到没改写的计数。
        # "!!!!" 长度是 4 的倍数，不校验字符集的话会被解成空字节并落出一个 0 字节的"图"。
        for junk in ("!!!!not base64!!!!", "!!!!"):
            with self.subTest(junk=junk):
                out, moved = convert.externalize_images(
                    self.md_with(junk), self.tmp / "assets", self.tmp / "doc.md"
                )
                self.assertEqual(moved, 0)
                self.assertIn(f"data:image/png;base64,{junk}", out)
                self.assertFalse((self.tmp / "assets").exists())

    def test_unwritable_assets_dir_keeps_images_inline(self):
        # 目录建不出来（同名文件占位/只读盘）是文件系统事实，不是转换失败：md 照常交付，图片留内联。
        blocked = self.tmp / "assets"
        blocked.write_text("我不是目录", encoding="utf-8")
        out, moved = convert.externalize_images(
            self.md_with(self.b64), blocked, self.tmp / "doc.md"
        )
        self.assertEqual(moved, 0)
        self.assertIn("data:image/png;base64,", out)
        self.assertEqual(blocked.read_text(encoding="utf-8"), "我不是目录")

    def test_wrapped_base64_payload_still_externalizes(self):
        # 转换器把 base64 折了行是排版问题，不是坏数据：解得动就得照常落盘，别让 --assets-dir 静默失效。
        wrapped = "\n".join(self.b64[i:i + 76] for i in range(0, len(self.b64), 76))
        out, moved = convert.externalize_images(
            self.md_with(wrapped), self.tmp / "assets", self.tmp / "doc.md"
        )
        self.assertEqual(moved, 1)
        self.assertNotIn("data:image", out)

    def test_no_images_means_no_directory(self):
        out, moved = convert.externalize_images("# 只有文字\n", self.tmp / "assets", self.tmp / "doc.md")
        self.assertEqual((out, moved), ("# 只有文字\n", 0))
        self.assertFalse((self.tmp / "assets").exists())

    def test_default_output_stays_single_file(self):
        # Global Constraint 2：--assets-dir 是显式 opt-in，不给参数时 md 一字不变。
        pdf = self.tmp / "visual.pdf"
        make_fixtures.make_visual_pdf(pdf)
        report = convert.new_report(kind="pdf")
        md, _ = convert.convert_pdf(pdf, "off", report, "visual")
        self.assertEqual(md.count("data:image/png;base64,"), 2)
        self.assertEqual(md.count("assets/"), 0)

    def test_cli_end_to_end(self):
        pdf = self.tmp / "visual.pdf"
        make_fixtures.make_visual_pdf(pdf)
        out_md = self.tmp / "visual.md"
        with contextlib.redirect_stdout(io.StringIO()) as self.captured:
            code = convert.main([str(pdf), "-o", str(out_md), "--ocr", "off", "--pdf-mode", "visual",
                                 "--assets-dir", "整页图", "--json", "--quiet"])
        self.assertEqual(code, 0)
        md = out_md.read_text(encoding="utf-8")
        self.assertNotIn("data:image", md)
        self.assertIn("(整页图/", md)
        self.assertEqual(md.count("(整页图/"), 2)                            # 两页都有链接
        self.assertEqual(len(list((self.tmp / "整页图").iterdir())), 1)      # 两页渲染字节相同 → 内容寻址自然去重
        report = json.loads(self.captured.getvalue())
        self.assertEqual(report["images"], 2)              # 落盘不改图片计数口径
        self.assertEqual(report["chars"], len(md))         # chars 描述交付的那份文件
        self.assertEqual(report["base64_chars"], 0)        # 同理：内联量按交付文件算（终评 I-2）

    def test_symlink_target_is_never_followed(self):
        # 终评 M7：内容寻址的文件名挡不住有人预先放一个符号链接；write_bytes 会跟从它，
        # 把图片字节写进链接指向的任意文件。O_NOFOLLOW 之后：那张图留内联，别人家的文件一字不动。
        assets = self.tmp / "assets"
        convert.externalize_images(self.md_with(self.b64), assets, self.tmp / "doc.md")
        name = next(assets.iterdir()).name            # 用真名，不在测试里重抄 sha1 规则
        victim = self.tmp / "victim.bin"
        keeps = "别人家的内容".encode("utf-8")
        victim.write_bytes(keeps)
        shutil.rmtree(assets)
        assets.mkdir()
        (assets / name).symlink_to(victim)

        out, moved = convert.externalize_images(self.md_with(self.b64), assets, self.tmp / "doc.md")
        self.assertEqual(moved, 0)
        self.assertIn("data:image/png;base64,", out)                      # 写不出去就保持原样
        self.assertEqual(victim.read_bytes(), keeps)
        self.assertTrue((assets / name).is_symlink())

    def test_write_once_refuses_a_symlink_even_where_excl_reports_eexists(self):
        # 上一条用例的根因在 macOS/BSD 上不会由 O_NOFOLLOW 触发：O_CREAT|O_EXCL 对已存在的符号链接
        # 先报 EEXIST，`_write_once` 会把「别人的链接」误当成「我们写过同一份内容」而复用。
        # 这条钉住那一步 lstat 预检：异常交回调用方，链接本身一个字都不动。
        link = self.tmp / "ghost.png"
        link.symlink_to(self.tmp / "nowhere.png")
        with self.assertRaises(OSError):
            convert._write_once(link, b"bytes")
        self.assertTrue(link.is_symlink())
        self.assertFalse(link.exists())

    def test_existing_asset_is_reused_not_rewritten(self):
        # 同一份字节第二次遇到：直接复用既有文件（去重靠这个），且不得截断重写它。
        assets = self.tmp / "assets"
        convert.externalize_images(self.md_with(self.b64), assets, self.tmp / "doc.md")
        target = next(assets.iterdir())
        stamp = target.stat().st_mtime_ns

        out, moved = convert.externalize_images(
            self.md_with(self.b64, self.b64), assets, self.tmp / "doc.md"
        )
        self.assertEqual(moved, 2)
        self.assertEqual(out.count("(assets/"), 2)
        self.assertEqual(len(list(assets.iterdir())), 1)
        self.assertEqual(target.stat().st_mtime_ns, stamp)                # 一次 write 都没发生
        self.assertEqual(target.read_bytes(), self.png_bytes)

    def test_stdout_and_assets_dir_conflict(self):
        # R7：管道里没有"相对谁的路径"，图片落盘等于偷偷往 cwd 写文件，直接拒。
        pdf = self.tmp / "visual.pdf"
        make_fixtures.make_visual_pdf(pdf)
        self.assertEqual(
            convert.main([str(pdf), "--stdout", "--assets-dir", "assets", "--ocr", "off"]), 2
        )

    def test_size_warning_falls_to_four_mb_and_offers_a_way_out(self):
        # 基线设计稿 base64 ≈8.5MB，正好落在旧阈值 15MB 的静默区里。
        self.assertEqual(convert.SIZE_WARN_CHARS, 4_000_000)
        md = "![](data:image/png;base64," + "A" * (convert.SIZE_WARN_CHARS + 10) + ")\n"
        report = convert.new_report(kind="pdf")
        convert.analyze(md, "", report)
        self.assertTrue(warnings_with(report, "--assets-dir"), report["warnings"])
        self.assertTrue(warnings_with(report, "--no-images"), report["warnings"])


@contextlib.contextmanager
def stubbed_ocr_tools(run):
    """把 OCR 的外部命令换成桩：本机不保证装了 poppler + tesseract（同 R8 的理由）。

    `shutil.which` 决定「跑不跑得起来」，`subprocess.run` 决定「跑起来看到什么」；
    两个都换掉之后，栅格化页数上限与时间预算这两条闸就能在毫秒级断言。
    """
    real_which, real_run = shutil.which, subprocess.run
    shutil.which = lambda name: f"/usr/bin/{name}"
    subprocess.run = run
    try:
        yield
    finally:
        shutil.which, subprocess.run = real_which, real_run


OCR_STDOUT = "识别文本".encode("utf-8")


def fake_run(captures: list, pages: int = 1, text: bytes = OCR_STDOUT):
    """记录 argv，并按 pdftoppm / tesseract 两种调用分别应答。"""

    def run(cmd, *args, **kwargs):
        captures.append(list(cmd))
        if str(cmd[0]).endswith("pdftoppm"):
            for index in range(1, pages + 1):
                Path(f"{cmd[-1]}-{index:02d}.png").write_bytes(b"png")
        return SimpleNamespace(returncode=0, stdout=text, stderr=b"")

    return run


@unittest.skipUnless(pdf_layer.HAVE_PYMUPDF, "未安装 PyMuPDF：--no-images 的 PDF 用例跳过")
class NoImagesTest(unittest.TestCase):
    """终评 I-1：--no-images / --simple 过去对 PDF 完全无效，而文档把它写成体积出路。"""

    def setUp(self):
        self.tmp = tempdir()
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.visual = self.tmp / "visual.pdf"
        make_fixtures.make_visual_pdf(self.visual)

    def assert_no_images(self, *extra: str) -> dict:
        result = run_cli(self.visual, self.tmp, "--json", *extra)
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        md = (self.tmp / "visual.md").read_text(encoding="utf-8")
        self.assertEqual(md.count("data:image"), 0, f"{' '.join(extra)} 没剥掉内联图")
        self.assertEqual(report["images"], 0, report["warnings"])
        self.assertEqual(report["pdf_mode"], "visual", report["warnings"])   # 剥图不等于改道
        self.assertTrue(md.strip(), "只剩图片没剥掉文本？文本分层要留着")
        return report

    def test_no_images_removes_every_page_render(self):
        report = self.assert_no_images("--no-images", "--pdf-mode", "visual")
        self.assertTrue(warnings_with(report, "--no-images 已生效"), report["warnings"])
        self.assertFalse(warnings_with(report, "并为每页追加整页 PNG"), report["warnings"])

    def test_simple_is_the_same_switch(self):
        report = self.assert_no_images("--simple", "--pdf-mode", "visual")
        self.assertEqual(report["mode"], "simple")
        self.assertTrue(warnings_with(report, "--no-images 已生效"), report["warnings"])

    def test_text_mode_strips_what_markitdown_carried(self):
        # 文本模式的图不是我们渲染的，是 markitdown 带出来的（keep_data_uris=True 写死在 convert_pdf）：
        # 拿一份假输出钉住「images=False 必过 _strip_images」这条接线，顺带证明剥图不改 pdf_mode。
        class FakeResult:
            markdown = "# 标题\n\n![内联](data:image/png;base64,QUJDRA==)\n\n正文一段。\n"

        class FakeMarkItDown:
            def __init__(self, **kwargs):
                pass

            def convert(self, path, **kwargs):
                return FakeResult()

        real = convert._load_markitdown
        convert._load_markitdown = lambda: (FakeMarkItDown, None, None, None)
        try:
            kept_report = convert.new_report(kind="pdf")
            kept, _ = convert.convert_pdf(self.visual, "off", kept_report, "text", images=True)
            stripped_report = convert.new_report(kind="pdf")
            stripped, _ = convert.convert_pdf(self.visual, "off", stripped_report, "text", images=False)
        finally:
            convert._load_markitdown = real

        self.assertIn("data:image/png;base64,", kept)          # 前提：这条路本来会带出图
        self.assertNotIn("data:image", stripped)
        self.assertIn("正文一段", stripped)                     # 只剥图，不剥文
        self.assertEqual(kept_report["pdf_mode"], stripped_report["pdf_mode"])


class SizeWarningTest(unittest.TestCase):
    """终评 I-1/I-2/M5：报告里描述体积的字段与告警，都必须对准**交付的那份文件**。"""

    def test_visual_mode_names_only_ways_that_exist(self):
        # 过去告警写死"出路：--assets-dir"，可视觉模式的整页图 --assets-dir 也能落、
        # --pdf-mode text 才是根子上的出路；文本主导的文档则不该看到 --pdf-mode text 这种话。
        visual = convert.size_warning(9_000_000, pdf_visual=True)
        self.assertIn("--no-images", visual)
        self.assertIn("--pdf-mode text", visual)
        self.assertIn("MB", visual)
        text = convert.size_warning(9_000_000)
        self.assertNotIn("--pdf-mode text", text)
        self.assertIn("--assets-dir", text)                    # 还没用过 → 仍然推荐

    def test_settle_recomputes_for_the_delivered_file(self):
        report = convert.new_report(kind="pdf")
        report["images"] = 3                                   # 见过的内联图总数：口径不许被落盘改掉
        report["base64_chars"] = 9_000_000
        report["warnings"].append(convert.size_warning(9_000_000))
        delivered = "# 只有文字\n"
        convert.settle_externalized(report, delivered, 3, "assets")
        self.assertEqual(report["base64_chars"], 0)
        self.assertEqual(report["chars"], len(delivered))
        self.assertEqual(report["images"], 3)
        self.assertFalse(warnings_with(report, convert.SIZE_WARNING_PREFIX), report["warnings"])
        moved = warnings_with(report, "输出不再是单文件")
        self.assertEqual(len(moved), 1, report["warnings"])
        self.assertIn("3 张", moved[0])
        self.assertIn("assets", moved[0])

    def test_settle_keeps_one_warning_when_still_oversized(self):
        # 解不动/写盘失败的图留在文中：旧的、按未交付文件算的那条必须撤掉，换一条按交付文件重算的。
        big = "![](data:image/png;base64," + "A" * (convert.SIZE_WARN_CHARS + 10) + ")\n"
        report = convert.new_report(kind="pdf")
        report["base64_chars"] = 9_000_000
        report["warnings"].append(convert.size_warning(9_000_000))
        convert.settle_externalized(report, big, 1, "assets")
        kept = warnings_with(report, convert.SIZE_WARNING_PREFIX)
        self.assertEqual(len(kept), 1, report["warnings"])
        self.assertIn("--assets-dir 已跑过", kept[0])
        self.assertNotIn("把图片落盘", kept[0])                 # 不推荐已经用过的那条路
        self.assertEqual(report["base64_chars"], convert._base64_chars(big))
        self.assertGreater(report["base64_chars"], convert.SIZE_WARN_CHARS)


@unittest.skipUnless(pdf_layer.HAVE_PYMUPDF, "未安装 PyMuPDF：加密 PDF 夹具造不出来")
class EmptyOutputGateTest(unittest.TestCase):
    """复评 residual：`chars == 0` 这道门结构性不可达——main() 在 analyze 之前就把 md 补成至少一个
    换行，空输出永远是 `chars=1`，`--strict` 因此对「什么都没转出来」一路绿灯。判据换成
    `checks.empty_output`，它必须是真会红的断言。"""

    def test_whitespace_only_output_blocks(self):
        report = convert.new_report(kind="docx")
        convert.analyze("\n\n  \n", "", report)
        self.assertTrue(report["checks"]["empty_output"], report)
        self.assertEqual(report["chars"], 5)                    # chars 不是空判据
        self.assertTrue(convert.has_blocking_issues(report))

    def test_real_output_does_not_block(self):
        report = convert.new_report(kind="docx")
        convert.analyze("# 标题\n\n正文内容。\n", "", report)
        self.assertFalse(report["checks"]["empty_output"], report)
        self.assertFalse(convert.has_blocking_issues(report))

    def test_non_pdf_reports_carry_no_pdf_keys(self):
        # R34/M2：非 PDF 报告里一个 PDF 专有键都不该出现（既不是 0 也不是 -1）。
        report = convert.new_report(kind="docx")
        convert.analyze("正文\n", "", report)
        leaked = [k for k in report["checks"]
                  if k.startswith("pdf_") or k in ("ocr_ran", "cjk_missing_soft", "replacement_soft")]
        self.assertEqual(leaked, [], report["checks"])
        self.assertFalse(report["checks"]["empty_output"])
        self.assertNotIn("assets_dir", report)


class LockedPdfTest(unittest.TestCase):
    """终评 I-3：加密 PDF 先被 markitdown 裸抛，SKILL.md 承诺的归因分支是死代码。"""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempdir()
        cls.locked = cls.tmp / "locked.pdf"
        make_fixtures.make_locked_pdf(cls.locked)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_cli_delivers_a_report_for_a_locked_pdf(self):
        # 修复前实测：exit 2、stdout 空、stderr 是上游 PdfConverter threw PDFPasswordIncorrect。
        result = run_cli(self.locked, self.tmp, "--json", "--strict")
        # 复评 I-3「修了但修错」：修复前 exit 2（上游裸抛），修完变成 exit 0 —— 空输出被
        # `chars == 1` 放过，strict 的"响亮失败"反而对这份输入退化了。现在走 checks.empty_output
        # 阻断：交付合法报告（有归因、有 qpdf 出路）的同时，退出码必须仍然响。
        self.assertEqual(result.returncode, 3, result.stderr)
        report = json.loads(result.stdout)                     # 有合法 JSON 报告才算交付
        self.assertEqual(report["checks"]["pdf_text_source"], "unreadable")
        self.assertTrue(warnings_with(report, "密码"), report["warnings"])
        self.assertFalse([w for w in report["warnings"] if "PDFPasswordIncorrect" in w],
                         report["warnings"])                  # 上游异常原文不当用户提示
        self.assertIn("qpdf", " ".join(report["warnings"]))     # 用户下一步能做什么：先解密

    def test_locked_pdf_without_strict_still_exits_zero(self):
        # 阻断只属于 --strict：默认模式仍然交付产物并返回 0，否则"给一份带警告的空 md"变成硬失败。
        result = run_cli(self.locked, self.tmp, "--json")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(json.loads(result.stdout)["checks"]["empty_output"])

    def test_locked_document_is_not_blamed_on_scanning(self):
        # 「可能是扫描件，去装 tesseract」对一份设了口令的文件是指错方向（blamed 守卫）；
        # 接管归因的是 pdf_layer 三值：unreadable + 密码，而不是"未安装 PyMuPDF"。
        report = convert.new_report(kind="pdf")
        convert.convert_pdf(self.locked, "auto", report, "auto")
        self.assertFalse([w for w in report["warnings"] if "扫描件" in w], report["warnings"])
        self.assertFalse([w for w in report["warnings"] if "未安装" in w], report["warnings"])
        self.assertFalse(report["ocr"])
        self.assertEqual(report["checks"]["pdf_text_source"], "unreadable")
        self.assertTrue(warnings_with(report, "密码"), report["warnings"])


class PromoteHeaderCodeTest(unittest.TestCase):
    """终评 I-6：`_promote_empty_headers` 自带只认 ``` 的围栏开关，代码里的示例表会被改写。"""

    EMPTY = "|  |  |\n| --- | --- |\n| 已发布 | 12 |\n"

    def test_promotion_still_happens_outside_code(self):
        # 正对照：下面几条不是靠"提升整体失灵"混过去的。
        self.assertEqual(convert._promote_empty_headers(self.EMPTY), "| 已发布 | 12 |\n| --- | --- |\n")

    def test_tilde_fence_and_indented_block_are_left_alone(self):
        cases = {
            "~~~": "~~~markdown\n" + self.EMPTY + "~~~\n",
            "```": "```markdown\n" + self.EMPTY + "```\n",
            "缩进": "示例：\n\n    |  |  |\n    | --- | --- |\n    | 已发布 | 12 |\n",
        }
        for name, md in cases.items():
            with self.subTest(fence=name):
                self.assertEqual(convert._promote_empty_headers(md), md)

    def test_code_awareness_does_not_switch_off_the_rest(self):
        md = self.EMPTY + "\n```markdown\n" + self.EMPTY + "```\n"
        after = convert._promote_empty_headers(md)
        self.assertTrue(after.startswith("| 已发布 | 12 |\n| --- | --- |\n"), after)
        self.assertIn("```markdown\n" + self.EMPTY + "```", after)

    def test_it_shares_the_gfm_ruling_with_the_table_gate(self):
        # 注释说「共用一份 GFM 口径」，那就得真共用：同一份输入，门槛与提升的代码判定要一致。
        md = "~~~text\n" + self.EMPTY + "~~~\n"
        self.assertEqual(md_post.gate_tables(md)[1], 0)
        self.assertEqual(convert._promote_empty_headers(md), md)


@unittest.skipUnless(pdf_layer.HAVE_PYMUPDF, "未安装 PyMuPDF：整页图上限用例跳过")
class VisualPageCapTest(unittest.TestCase):
    """终评 I-4：visual_md 原本无页数上限（profile 有 12 页），整页 PNG 全进内存再拼一个字符串。"""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempdir()
        cls.many = cls.tmp / "many.pdf"
        if not make_fixtures.make_many_page_pdf(cls.many):
            raise unittest.SkipTest("make_many_page_pdf 需要 PyMuPDF")
        cls.visual = cls.tmp / "visual.pdf"
        make_fixtures.make_visual_pdf(cls.visual)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_cap_value_is_pinned(self):
        # 裁决值：本机基线设计稿 17 页、手册 33 页都在上限内，40 页把最坏内存压在几十 MB 量级。
        self.assertEqual(pdf_layer.VISUAL_MAX_PAGES, 40)

    def test_pages_over_the_cap_keep_text_and_drop_only_images(self):
        report = convert.new_report(kind="pdf")
        md, _ = convert.convert_pdf(self.many, "off", report, "visual")
        self.assertEqual(report["pdf_mode"], "visual")
        self.assertEqual(md.count("data:image/png;base64,"), pdf_layer.VISUAL_MAX_PAGES)
        self.assertIn("超出整页图上限（40 页）", md)
        self.assertIn("41", md)                    # 第 41 页的文本层照常输出
        self.assertEqual(len(warnings_with(report, "整页图只渲染了前 40 页")), 1)
        cap = warnings_with(report, "整页图只渲染了前 40 页")[0]
        self.assertIn("--pdf-mode text", cap)
        self.assertIn("--no-images", cap)

    def test_json_report_counts_only_the_rendered_pages(self):
        result = run_cli(self.many, self.tmp, "--json", "--pdf-mode", "visual")
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["pdf_mode"], "visual")
        self.assertEqual(report["images"], pdf_layer.VISUAL_MAX_PAGES)
        self.assertEqual(len(warnings_with(report, "整页图只渲染了前")), 1)

    def test_documents_inside_the_cap_get_no_extra_noise(self):
        report = convert.new_report(kind="pdf")
        md, _ = convert.convert_pdf(self.visual, "off", report, "visual")
        self.assertEqual(md.count("data:image/png;base64,"), 2)
        self.assertFalse(warnings_with(report, "整页图只渲染了前"), report["warnings"])
        self.assertNotIn("超出整页图上限", md)

    def test_visual_md_without_images_has_no_cap_comment(self):
        # 上限管的是「渲染几张图」：images=False 时一张都没有，逐页注释也不该出现。
        with contextlib.closing(pdf_layer.open_pdf(self.many)) as doc:
            plain = pdf_layer.visual_md(doc, images=False)
            drawn = pdf_layer.visual_md(doc, images=True)
        self.assertNotIn("data:image", plain)
        self.assertNotIn("超出整页图上限", plain)
        self.assertEqual(drawn.count("data:image/png;base64,"), pdf_layer.VISUAL_MAX_PAGES)


class OcrLimitsTest(unittest.TestCase):
    """终评 I-5：扫描件判据按页数缩放后，这条链第一次真会被几十页文档触发，而它原本无上限。"""

    def setUp(self):
        self.tmp = tempdir()
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.report = convert.new_report(kind="pdf")

    def test_both_limits_are_pinned(self):
        # 控制器裁决的数值（40 页整页图 / 120 页 OCR / 600 秒预算），改它需要理由。
        self.assertEqual(convert.OCR_MAX_PAGES, 120)
        self.assertEqual(convert.OCR_TIME_BUDGET_S, 600)

    def test_pdftoppm_is_told_to_stop_at_the_cap(self):
        # 上限必须落在 pdftoppm 的 -l 上：500 页扫描件不该先把整份栅格化完再丢弃。
        argvs: list = []
        with stubbed_ocr_tools(fake_run(argvs, pages=1)):
            text = convert._ocr_pdf(self.tmp / "fake.pdf", ["eng"], 500, self.report)
        self.assertEqual(text.strip(), "识别文本")
        grid = [a for a in argvs if str(a[0]).endswith("pdftoppm")]
        self.assertEqual(len(grid), 1, argvs)
        self.assertEqual(grid[0][grid[0].index("-l") + 1], str(convert.OCR_MAX_PAGES))

    def test_rasterized_shortfall_warns_about_pages(self):
        real = convert._ocr_image_file
        convert._ocr_image_file = lambda path, langs: "文字"
        try:
            pages = [self.tmp / f"page-{index:03d}.png" for index in range(1, convert.OCR_MAX_PAGES + 1)]
            texts = convert._ocr_pages(pages, ["eng"], 300, self.report)
        finally:
            convert._ocr_image_file = real
        self.assertEqual(len(texts), len(pages))
        warning = warnings_with(self.report, "只处理前")
        self.assertEqual(len(warning), 1, self.report["warnings"])
        self.assertIn("共 300 页", warning[0])
        self.assertIn(str(convert.OCR_MAX_PAGES), warning[0])
        self.assertIn("--ocr off", warning[0])

    def test_shortfall_below_the_cap_does_not_blame_the_cap(self):
        # 栅格化因故只出 40 页（远低于上限）时，警告不能把账算到"上限"头上——用户会去翻一个不存在的开关。
        real = convert._ocr_image_file
        convert._ocr_image_file = lambda path, langs: "文字"
        try:
            pages = [self.tmp / f"page-{index:03d}.png" for index in range(1, 41)]
            convert._ocr_pages(pages, ["eng"], 300, self.report)
        finally:
            convert._ocr_image_file = real
        warning = warnings_with(self.report, "栅格化")
        self.assertEqual(len(warning), 1, self.report["warnings"])
        self.assertIn("共 300 页", warning[0])
        self.assertNotIn(str(convert.OCR_MAX_PAGES), warning[0])

    def test_time_budget_stops_the_remaining_pages(self):
        # 600 秒不可能真跑：注入一个每页 70 秒的钟 → 第 9 页越预算，剩 3 页不跑。
        state = {"t": 0.0}

        def clock():
            state["t"] += 70.0
            return state["t"]

        real = convert._ocr_image_file
        convert._ocr_image_file = lambda path, langs: "文字"
        try:
            pages = [self.tmp / f"page-{index:03d}.png" for index in range(1, 13)]
            texts = convert._ocr_pages(pages, ["eng"], 300, self.report, clock=clock)
        finally:
            convert._ocr_image_file = real

        self.assertEqual(len(texts), 9)
        warning = warnings_with(self.report, "只 OCR 了前")
        self.assertEqual(len(warning), 1, self.report["warnings"])
        self.assertIn("600 秒", warning[0])
        self.assertIn("还有 3 页没跑", warning[0])
        # 两种截断互斥：时间预算停了就不再叠一条页数上限的告警（elif）。
        self.assertFalse(warnings_with(self.report, "只处理前"), self.report["warnings"])

    def test_fast_document_is_never_cut(self):
        real = convert._ocr_image_file
        convert._ocr_image_file = lambda path, langs: "文字"
        try:
            pages = [self.tmp / f"page-{index:03d}.png" for index in range(1, 4)]
            texts = convert._ocr_pages(pages, ["eng"], 3, self.report)
        finally:
            convert._ocr_image_file = real
        self.assertEqual(len(texts), 3)
        self.assertEqual(self.report["warnings"], [])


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

        # Task 4 在这份真实设计稿上要看到的效果：修复前 --strict 全绿而 images 恒为 0。
        self.assertEqual(report["pdf_mode"], "visual")
        self.assertEqual(report["images"], report["checks"]["pdf_pages"])
        self.assertGreaterEqual(report["images"], 17)
        self.assertEqual(report["table_lines"], 0)   # 237 行假网格不再冒充表格结构


if __name__ == "__main__":
    unittest.main(verbosity=2)
