import importlib.util, json, os, subprocess, sys, tempfile, unittest
from pathlib import Path
from unittest import mock

SKILL_ROOT = Path(__file__).resolve().parents[1]
SCRIPT = SKILL_ROOT / "scripts" / "prepare_prd.py"
REAL_CONVERT = Path.home() / ".qoder" / "skills" / "doc-to-markdown" / "scripts" / "convert.py"

sys.path.insert(0, str(SKILL_ROOT / "scripts"))
import prepare_prd as pp  # noqa: E402

HAS_DOCX = importlib.util.find_spec("docx") is not None


def run(*args):
    return subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True)


def real_converter_usable() -> bool:
    """同机 convert.py 存在且可读时才允许跑真实转换器用例。"""
    try:
        return REAL_CONVERT.is_file() and os.access(REAL_CONVERT, os.R_OK)
    except OSError:
        return False


NEEDS_REAL = unittest.skipUnless(
    HAS_DOCX and real_converter_usable(),
    "python-docx or doc-to-markdown convert.py unavailable",
)

#: 自包含的桩转换器：接收 ``<input> -o <output> --json --strict``，写合格 md 并打印报告。
STUB_OK = '''import json, sys
from pathlib import Path


def main(argv):
    out = None
    for index, arg in enumerate(argv):
        if arg == "-o" and index + 1 < len(argv):
            out = Path(argv[index + 1])
    if out is None:
        sys.exit("stub: missing -o")
    out.parent.mkdir(parents=True, exist_ok=True)
    md = (
        "# 设备管理\\n\\n"
        "| 字段 | 说明 |\\n"
        "| --- | --- |\\n"
        "| 设备编码 | 唯一 |\\n\\n"
        "![示意图](data:image/png;base64,"
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=)\\n"
    )
    out.write_text(md, encoding="utf-8")
    print(json.dumps({
        "chars": len(md),
        "images": 1,
        "table_lines": 1,
        "sections": ["设备管理"],
        "checks": {
            "replacement_chars": 0,
            "mojibake_hints": [],
            "cjk_missing_count": 0,
        },
        "warnings": [],
    }, ensure_ascii=False))


main(sys.argv[1:])
'''

#: 只写空白产物的桩转换器：报告里 chars 很小，产物必须被门禁丢弃。
STUB_EMPTY = '''import json, sys
from pathlib import Path


def main(argv):
    out = None
    for index, arg in enumerate(argv):
        if arg == "-o" and index + 1 < len(argv):
            out = Path(argv[index + 1])
    if out is None:
        sys.exit("stub: missing -o")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("\\n   \\n", encoding="utf-8")
    print(json.dumps({
        "chars": 4,
        "images": 0,
        "table_lines": 0,
        "sections": [],
        "checks": {
            "replacement_chars": 0,
            "mojibake_hints": [],
            "cjk_missing_count": 0,
        },
        "warnings": [],
    }, ensure_ascii=False))


main(sys.argv[1:])
'''


class TestPreparePrd(unittest.TestCase):
    def test_clean_markdown_passes(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            prd = root / "prd.md"
            prd.write_text("# 设备管理\n\n| 字段 | 说明 |\n|---|---|\n| 设备编码 | 唯一 |\n", encoding="utf-8")
            r = run("--prd", str(prd), "--outdir", str(root))
            self.assertEqual(r.returncode, 0, r.stderr)
            report = json.loads((root / "temp" / "prd-conversion-report.json").read_text(encoding="utf-8"))
            self.assertEqual(report["tool"], "direct")
            self.assertEqual(report["checks"], {"replacementChars": 0, "mojibakeHints": [], "cjkMissingCount": 0})
            self.assertTrue((root / "temp" / "prd.normalized.md").exists())

    def test_replacement_char_blocks(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            prd = root / "prd.md"
            prd.write_text("# 设备\ufffd管理\n", encoding="utf-8")
            self.assertEqual(run("--prd", str(prd), "--outdir", str(root)).returncode, 1)

    def test_mojibake_blocks(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            prd = root / "prd.md"
            prd.write_text("# 设备管理 锟斤拷\n", encoding="utf-8")
            self.assertEqual(run("--prd", str(prd), "--outdir", str(root)).returncode, 1)

    def test_unsupported_extension_exits_2(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            prd = root / "prd.pdf"
            prd.write_bytes(b"%PDF-1.4")
            self.assertEqual(run("--prd", str(prd), "--outdir", str(root)).returncode, 2)


class TestDocxConversionStubs(unittest.TestCase):
    """自包含用例：用临时目录里的桩转换器，不依赖同机 doc-to-markdown。"""

    def _write_docx(self, root: Path) -> Path:
        from docx import Document

        prd = root / "prd.docx"
        Document().save(prd)
        return prd

    @unittest.skipUnless(HAS_DOCX, "python-docx missing")
    def test_stub_converter_normalizes_docx(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            prd = self._write_docx(root)
            stub = root / "stub_convert.py"
            stub.write_text(STUB_OK, encoding="utf-8")
            out = root / "out"
            r = run("--prd", str(prd), "--outdir", str(out), "--convert-script", str(stub))
            self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
            md = (out / "temp" / "prd.normalized.md").read_text(encoding="utf-8")
            self.assertIn("# 设备管理", md)
            self.assertIn("data:image/png;base64,", md)
            report = json.loads((out / "temp" / "prd-conversion-report.json").read_text(encoding="utf-8"))
            self.assertEqual(report["tool"], "doc-to-markdown")
            self.assertEqual(report["checks"]["replacementChars"], 0)
            self.assertEqual(report["checks"]["mojibakeHints"], [])
            self.assertEqual(report["checks"]["cjkMissingCount"], 0)

    @unittest.skipUnless(HAS_DOCX, "python-docx missing")
    def test_empty_stub_product_blocks_and_writes_report(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            prd = self._write_docx(root)
            stub = root / "stub_convert.py"
            stub.write_text(STUB_EMPTY, encoding="utf-8")
            out = root / "out"
            r = run("--prd", str(prd), "--outdir", str(out), "--convert-script", str(stub))
            self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
            self.assertFalse((out / "temp" / "prd.normalized.md").exists())
            self.assertTrue((out / "temp" / "prd-conversion-report.json").is_file())

    def test_directory_as_converter_exits_1_with_report(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            prd = root / "prd.docx"
            prd.write_bytes(b"PK\x03\x04")
            out = root / "out"
            converter_dir = root / "convert-dir"
            converter_dir.mkdir()
            r = run(
                "--prd", str(prd), "--outdir", str(out), "--convert-script", str(converter_dir)
            )
            self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
            self.assertFalse((out / "temp" / "prd.normalized.md").exists())
            report = json.loads((out / "temp" / "prd-conversion-report.json").read_text(encoding="utf-8"))
            self.assertTrue(
                any(str(converter_dir) in warning for warning in report["warnings"]),
                report["warnings"],
            )

    def test_permission_error_on_converter_stat_exits_1_with_report(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            prd = root / "prd.docx"
            prd.write_bytes(b"PK\x03\x04")
            out = root / "out"
            denied = root / "denied" / "convert.py"
            real_is_file = Path.is_file

            def guarded_is_file(self):
                if self.name == "convert.py":
                    raise PermissionError(13, "Permission denied", str(self))
                return real_is_file(self)

            with mock.patch.object(Path, "is_file", guarded_is_file):
                code = pp.run_docx(
                    prd,
                    out,
                    out / "temp" / pp.NORMALIZED_NAME,
                    out / "temp" / pp.REPORT_NAME,
                    denied,
                )
            self.assertEqual(code, pp.EXIT_GATE)
            self.assertFalse((out / "temp" / pp.NORMALIZED_NAME).exists())
            report = json.loads(
                (out / "temp" / pp.REPORT_NAME).read_text(encoding="utf-8")
            )
            joined = " ".join(report["warnings"])
            self.assertIn(str(denied), joined)
            self.assertIn("PermissionError", joined)


@unittest.skipUnless(HAS_DOCX, "python-docx missing")
class TestRealConverter(unittest.TestCase):
    @NEEDS_REAL
    def test_docx_merges_and_inlines_images(self):
        import base64
        from io import BytesIO

        from docx import Document
        from docx.shared import Inches

        png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=")
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            prd = root / "prd.docx"
            doc = Document()
            doc.add_heading("设备管理", level=1)
            doc.add_paragraph("设备状态按部门隔离。")
            table = doc.add_table(rows=2, cols=2)
            table.cell(0, 0).merge(table.cell(0, 1)).text = "合并表头"
            table.cell(1, 0).text = "设备编码"
            table.cell(1, 1).text = "唯一"
            doc.add_picture(BytesIO(png), width=Inches(0.2))
            doc.sections[0].header.add_paragraph("页眉密级")
            doc.sections[0].footer.add_paragraph("页脚页码")
            doc.save(prd)
            r = run("--prd", str(prd), "--outdir", str(root))
            self.assertEqual(r.returncode, 0, r.stderr)
            md = (root / "temp" / "prd.normalized.md").read_text(encoding="utf-8")
            report = json.loads((root / "temp" / "prd-conversion-report.json").read_text(encoding="utf-8"))
            self.assertIn("设备管理", md)
            self.assertIn("data:image/png;base64,", md)
            self.assertEqual(report["tool"], "doc-to-markdown")
            self.assertEqual(report["checks"]["replacementChars"], 0)
            self.assertEqual(report["checks"]["mojibakeHints"], [])
            self.assertEqual(report["checks"]["cjkMissingCount"], 0)

    @NEEDS_REAL
    def test_empty_docx_blocks(self):
        from docx import Document

        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            prd = root / "prd.docx"
            doc = Document()
            doc.add_paragraph("")
            doc.save(prd)
            r = run("--prd", str(prd), "--outdir", str(root))
            self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
            self.assertFalse((root / "temp" / "prd.normalized.md").exists())
            self.assertTrue((root / "temp" / "prd-conversion-report.json").is_file())
