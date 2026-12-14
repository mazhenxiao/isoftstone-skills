"""`scripts/fullstack/check_frontend_compat.py` 的单元测试（Task 12）。

前 6 个用例与 brief Step 1 逐字一致（red → green）；其余为超出 brief 的加固用例，
固化比较口径：

- 文件集合：递归相对路径一致；缺失报 `missing file`，候选多余报 `extra file`。
  比较的是**物理常规文件树**：符号链接文件不采集、符号链接目录不遍历
  （Ruling 已记录，`test_symlinks_*` 固化）。
- Markdown 标题：**按文档顺序逐条比较标题行序列**——严于 brief 的「集合」口径，
  该收紧已获批准并作为兼容性门槛固化（Ruling：标题重排也是结构性变化）；
  围栏代码块（``` / ~~~，同种标记才闭合，与 check_output.py Task 10 口径一致）
  内的 `#` 行不算标题；正文不参与比较（只豁免 `*.md` 散文改写，
  `test_markdown_body_not_compared`）。
- `feature-spec.json`：顶层键**顺序**、`pages[].pageId` **顺序列表**、
  `gaps[]` 每个对象键的**顺序集合**一致；忽略顶层 `generatedAt`。
- `reconciler-report.json`：`reconciliationResult` 值、`summary` 键序与值、
  `blockers[].rule/file` 与 `warnings[].rule/file` 序列一致。`summary` 四键计数
  是**兼容性事实**而非正文，取值变化必须报差异（`test_reconciler_summary_*`）。
- 逐字相同的差异条目按 (路径, 说明) 去重，只保留一条（Ruling：两侧内容相同的
  坏 JSON 会各记一条；`test_identical_parse_failures_deduplicated`）。
- 差异按「路径码点 → 说明」排序；两次调用结果一致（确定性）。
- CLI：`--baseline --candidate`，一致 exit 0、有差异 exit 1、目录不存在 exit 2。
"""

import json
import os
import tempfile
import unittest
from pathlib import Path

from scripts.fullstack.check_frontend_compat import compare, main


def write(root: Path, name: str, text: str):
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def make_tree(root: Path, generated_at="2026-01-01T00:00:00Z"):
    write(root, "index.md", "# 索引\n\n## 页面\n")
    write(root, "page-a.md", "# 页面 A\n\n## 字段\n")
    write(root, "feature-spec.json", json.dumps({
        "schemaVersion": "1.0", "generatedAt": generated_at,
        "pages": [{"pageId": "a"}], "gaps": [],
    }, ensure_ascii=False))
    write(root, "temp/reconciler-report.json", json.dumps({
        "reconciliationResult": "passed",
        "summary": {"totalChecks": 15, "passed": 15, "warnings": 0, "blockers": 0},
        "blockers": [],
        "warnings": [],
    }, ensure_ascii=False))


class TestFrontendCompat(unittest.TestCase):
    def test_identical_structure_passes(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            make_tree(Path(a)); make_tree(Path(b))
            self.assertEqual(compare(Path(a), Path(b)), [])

    def test_generated_at_is_ignored(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            make_tree(Path(a), "2026-01-01T00:00:00Z")
            make_tree(Path(b), "2026-02-02T00:00:00Z")
            self.assertEqual(compare(Path(a), Path(b)), [])

    def test_missing_file_fails(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            make_tree(Path(a)); make_tree(Path(b))
            (Path(b) / "page-a.md").unlink()
            self.assertTrue(any("page-a.md" in e for e in compare(Path(a), Path(b))))

    def test_heading_change_fails(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            make_tree(Path(a)); make_tree(Path(b))
            write(Path(b), "page-a.md", "# 页面 A\n\n## 字段清单\n")
            self.assertTrue(any("heading" in e for e in compare(Path(a), Path(b))))

    def test_feature_spec_key_change_fails(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            make_tree(Path(a)); make_tree(Path(b))
            write(Path(b), "feature-spec.json", json.dumps({
                "schemaVersion": "1.0", "generatedAt": "x", "pages": [{"pageId": "b"}], "gaps": [],
            }, ensure_ascii=False))
            self.assertTrue(any("feature-spec" in e for e in compare(Path(a), Path(b))))

    def test_reconciler_rule_change_fails(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            make_tree(Path(a)); make_tree(Path(b))
            report = json.loads((Path(b) / "temp/reconciler-report.json").read_text(encoding="utf-8"))
            report["warnings"] = [{"rule": "R09", "file": "page-a.md"}]
            (Path(b) / "temp/reconciler-report.json").write_text(
                json.dumps(report, ensure_ascii=False), encoding="utf-8")
            self.assertTrue(any("reconciler-report" in e for e in compare(Path(a), Path(b))))

    # ---- 加固用例（超出 brief 六项） ----

    def test_extra_file_fails(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            make_tree(Path(a)); make_tree(Path(b))
            write(Path(b), "temp/scratch.json", "{}")
            errors = compare(Path(a), Path(b))
            self.assertTrue(any("temp/scratch.json" in e and "extra file" in e for e in errors))

    def test_heading_fenced_lines_ignored(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            make_tree(Path(a)); make_tree(Path(b))
            write(
                Path(b),
                "page-a.md",
                "# 页面 A\n\n## 字段\n\n```python\n# 这不是标题\n```\n\n~~~\n# 也不是标题\n~~~\n",
            )
            self.assertEqual(compare(Path(a), Path(b)), [])

    def test_markdown_body_not_compared(self):
        # Ruling 1：正文豁免只针对 *.md 散文改写；reconciler-report.json 的
        # summary 四键计数是兼容性事实，不参与豁免（见 test_reconciler_summary_*）。
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            make_tree(Path(a)); make_tree(Path(b))
            write(Path(b), "page-a.md", "# 页面 A\n\n正文完全改写，只要标题序列一致就通过。\n\n## 字段\n")
            self.assertEqual(compare(Path(a), Path(b)), [])

    def test_heading_reorder_fails(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            make_tree(Path(a)); make_tree(Path(b))
            write(Path(b), "page-a.md", "## 字段\n\n# 页面 A\n")
            self.assertTrue(any("heading" in e for e in compare(Path(a), Path(b))))

    def test_feature_spec_key_order_fails(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            make_tree(Path(a)); make_tree(Path(b))
            write(Path(b), "feature-spec.json", json.dumps({
                "pages": [{"pageId": "a"}], "schemaVersion": "1.0",
                "generatedAt": "2026-01-01T00:00:00Z", "gaps": [],
            }, ensure_ascii=False))
            self.assertTrue(any("feature-spec" in e for e in compare(Path(a), Path(b))))

    def test_feature_spec_pages_order_fails(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            make_tree(Path(a)); make_tree(Path(b))
            write(Path(a), "feature-spec.json", json.dumps({
                "schemaVersion": "1.0", "generatedAt": "x",
                "pages": [{"pageId": "a"}, {"pageId": "b"}], "gaps": [],
            }, ensure_ascii=False))
            write(Path(b), "feature-spec.json", json.dumps({
                "schemaVersion": "1.0", "generatedAt": "x",
                "pages": [{"pageId": "b"}, {"pageId": "a"}], "gaps": [],
            }, ensure_ascii=False))
            self.assertTrue(any("feature-spec" in e for e in compare(Path(a), Path(b))))

    def test_gaps_key_order_fails(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            make_tree(Path(a)); make_tree(Path(b))
            for root, gap in ((Path(a), {"type": "api-missing", "severity": "high"}),
                              (Path(b), {"severity": "high", "type": "api-missing"})):
                write(root, "feature-spec.json", json.dumps({
                    "schemaVersion": "1.0", "generatedAt": "x",
                    "pages": [{"pageId": "a"}], "gaps": [gap],
                }, ensure_ascii=False))
            self.assertTrue(any("feature-spec" in e for e in compare(Path(a), Path(b))))

    def test_reconciler_summary_key_order_fails(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            make_tree(Path(a)); make_tree(Path(b))
            report = json.loads((Path(b) / "temp/reconciler-report.json").read_text(encoding="utf-8"))
            report["summary"] = {
                "passed": 15, "totalChecks": 15, "warnings": 0, "blockers": 0,
            }
            (Path(b) / "temp/reconciler-report.json").write_text(
                json.dumps(report, ensure_ascii=False), encoding="utf-8")
            self.assertTrue(any("reconciler-report" in e for e in compare(Path(a), Path(b))))

    def test_reconciler_summary_count_value_fails(self):
        # Ruling 1：summary 计数（totalChecks/passed/warnings/blockers）是兼容性
        # 事实，不是 Markdown 正文；键序不变、仅取值变化也必须报差异。
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            make_tree(Path(a)); make_tree(Path(b))
            report = json.loads((Path(b) / "temp/reconciler-report.json").read_text(encoding="utf-8"))
            report["summary"] = {
                "totalChecks": 16, "passed": 15, "warnings": 1, "blockers": 0,
            }
            (Path(b) / "temp/reconciler-report.json").write_text(
                json.dumps(report, ensure_ascii=False), encoding="utf-8")
            errors = compare(Path(a), Path(b))
            self.assertTrue(any("reconciler-report" in e and "summary" in e for e in errors))

    # ---- Ruling 3：物理常规文件树（符号链接不跟随、不采集） ----

    def test_symlinks_not_collected_or_traversed(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            with tempfile.TemporaryDirectory() as outside:
                make_tree(Path(a)); make_tree(Path(b))
                # 指向树外文件的符号链接：不采集
                write(Path(outside), "extra.md", "# 树外\n")
                os.symlink(str(Path(outside) / "extra.md"), str(Path(b) / "link.md"))
                # 指向树外目录的符号链接：不遍历
                os.symlink(outside, str(Path(b) / "linkdir"))
                self.assertEqual(compare(Path(a), Path(b)), [])

    def test_regular_file_replaced_by_symlink_reports_missing(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            make_tree(Path(a)); make_tree(Path(b))
            content = (Path(b) / "page-a.md").read_text(encoding="utf-8")
            target = Path(b) / "stored-page-a.md"
            target.write_text(content, encoding="utf-8")
            (Path(b) / "page-a.md").unlink()
            os.symlink(str(target), str(Path(b) / "page-a.md"))
            # 候选侧 page-a.md 变为符号链接 → 物理树里不存在；
            # 存储文件成为树内常规文件 → extra file。
            errors = compare(Path(a), Path(b))
            self.assertTrue(any("page-a.md" in e and "missing file" in e for e in errors))
            self.assertTrue(any("stored-page-a.md" in e and "extra file" in e for e in errors))

    # ---- Ruling 4：逐字相同的差异条目去重 ----

    def test_identical_parse_failures_deduplicated(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            make_tree(Path(a)); make_tree(Path(b))
            broken = "{not json"
            write(Path(a), "feature-spec.json", broken)
            write(Path(b), "feature-spec.json", broken)
            errors = compare(Path(a), Path(b))
            parse = [e for e in errors if "解析失败" in e]
            self.assertEqual(len(parse), 1)
            self.assertEqual(len(errors), len(set(errors)))

    def test_errors_sorted_by_path_codepoint(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            make_tree(Path(a)); make_tree(Path(b))
            (Path(b) / "page-a.md").unlink()
            write(Path(b), "index.md", "# 索引\n")
            write(Path(a), "aaa.md", "# A\n")
            errors = compare(Path(a), Path(b))
            paths = [e.split(":", 1)[0] for e in errors]
            self.assertEqual(paths, sorted(paths))
            self.assertEqual(paths, ["aaa.md", "index.md", "page-a.md"])

    def test_compare_is_deterministic(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            make_tree(Path(a)); make_tree(Path(b))
            write(Path(b), "page-a.md", "# 页面 A\n\n## 字段清单\n")
            (Path(b) / "index.md").unlink()
            first = compare(Path(a), Path(b))
            second = compare(Path(a), Path(b))
            self.assertTrue(first)
            self.assertEqual(first, second)

    def test_invalid_json_reports_diff_without_crashing(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            make_tree(Path(a)); make_tree(Path(b))
            write(Path(b), "feature-spec.json", "{not json")
            errors = compare(Path(a), Path(b))
            self.assertTrue(any("feature-spec" in e and "解析失败" in e for e in errors))

    def test_cli_exit_codes(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            make_tree(Path(a)); make_tree(Path(b))
            self.assertEqual(main(["--baseline", str(a), "--candidate", str(b)]), 0)
            write(Path(b), "page-a.md", "# 页面 A\n\n## 字段清单\n")
            self.assertEqual(main(["--baseline", str(a), "--candidate", str(b)]), 1)
            self.assertEqual(
                main(["--baseline", str(Path(a) / "nope"), "--candidate", str(b)]), 2
            )
            self.assertEqual(
                main(["--baseline", str(a), "--candidate", str(Path(b) / "nope")]), 2
            )


if __name__ == "__main__":
    unittest.main()
