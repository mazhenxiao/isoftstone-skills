#!/usr/bin/env python3
"""PDF 文本层单测：stdlib unittest，`python3 test/test_pdf_layer.py -v` 直接跑。

夹具不预先存在：setUpClass 现场用 make_fixtures 造 PDF，tearDownClass 删除临时目录。
未安装 PyMuPDF 的用例显式 skip（看得见），不静默通过。
"""

from __future__ import annotations

import contextlib
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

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
