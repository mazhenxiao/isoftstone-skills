"""`scripts/fullstack/check_output.py` 的单元测试（Task 10）。

前 6 个用例与 brief Step 1 逐字一致（red → green）；其余为超出 brief 的加固用例，
逐条对应 references/shared/fullstack-output.md 的 §2/§3/§4/§7/§8/§10：

- 顶层 `index.md` 第 1 行标题、第 2 行 `^readiness: (ready|draft|blocked)$`、
  第 3 行 `<!-- generatedAt: ...` 元数据行（§3）。
- `frontend/index.md` 任何以 `readiness:` 开头的行都报错（§4，允许前导空白）。
- `shared/project-spec.json` 缺失 / 不可解析 / 缺 `modules[].moduleId` /
  `--module-name` 不在模块列表时给出可读错误、不崩溃（§2.2）。
- 相对 Markdown 链接必须指向实际存在的文件，跳过 `http(s)://`、`mailto:`、纯
  `#fragment`；跳出 outputDir 或指向目录的链接报错（§7）。
- 代码围栏决策：围栏代码块内的**链接**不参与断链检查（示例链接不是交付引用）；
  ``` 与 ~~~ 各自闭合（异种标记行只是块内内容，不会提前结束围栏）；
  行内代码片段 `` `...` `` 里的示例链接同样忽略。
  而「绝对 home 路径」（`/Users/`、`C:\\Users\\`）与 `frontend/index.md` 的
  `readiness:` 行按 §3/§4/§7/§9 的绝对口径**全文**扫描，围栏内也算命中。
  见 check_output.py 模块 docstring「代码与链接扫描口径」。
- 链接目标里的 POSIX 绝对路径（`/tmp/x.md`）、Windows 盘符绝对路径
  （`C:\\work\\doc.md`、`D:/work/doc.md`）与 `file:` 协议都必须报错，
  不得被当成 URI scheme 静默跳过（§7）。
- ` ```mermaid ` / `~~~mermaid` 围栏内以 `erDiagram` 起始的块，关系标签未加双引号即报错
  （mermaid ≤9.x 拒绝裸中文）；实体属性块与其他图类型（flowchart 等）不受该规则影响。
- `shared/` 必须恰好是六个共享 JSON（多余文件、子目录都报错），且 fullstack
  不得出现后端单轨报告 `backend/0-backend-validation-report.md`（§1/§2.1）。
- `project-spec.modules` 为空数组是上游异常，报错而非静默通过（§2.2）。
- 所有 `.md` 扫描以 `errors='replace'` 读取：非法 UTF-8 字节产生稳定错误、两次调用
  结果一致，绝不抛 `UnicodeDecodeError`。
- `frontend` / `backend` 单轨布局（§8）。
- `shared/*.json`（frontend 模式为根 `feature-spec.json`）必须可 `json.load`。
- 错误按路径码点排序；CLI exit code：0 通过、1 有错误、2 非法 CLI（目录不存在 /
  未知 mode）。未知 mode 直接进入 `check()` 时抛 `ValueError`。
"""

import contextlib
import io
import json
import shutil
import tempfile
import unittest
from pathlib import Path

from scripts.fullstack.check_output import check, main
from scripts.fullstack.render_wireframe import render as render_wireframe

SKILL_ROOT = Path(__file__).resolve().parents[2]
ASSEMBLER_DOC = SKILL_ROOT / "agents" / "shared" / "fullstack-assembler.md"


REQUIRED = [
    "index.md", "0-validation-report.md",
    "shared/feature-spec.json", "shared/project-spec.json", "shared/contract.json",
    "shared/coverage-matrix.json", "shared/data-model.json", "shared/validation-report.json",
    "frontend/index.md",
    "backend/index.md", "backend/1-api-contract.md", "backend/2-data-model.md",
    "backend/3-backend-device.md", "backend/3-backend-visitor.md",
    "backend/4-test-plan.md", "backend/9-gap-analysis.md",
]


def make_fullstack(root: Path):
    for rel in REQUIRED:
        path = root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        if rel.endswith(".json"):
            path.write_text("{}", encoding="utf-8")
        elif rel == "index.md":
            path.write_text("# 项目\nreadiness: draft\n<!-- generatedAt: x -->\n", encoding="utf-8")
        else:
            path.write_text("# 文档\n", encoding="utf-8")
    (root / "shared/project-spec.json").write_text(
        '{"modules": [{"moduleId": "device"}, {"moduleId": "visitor"}]}',
        encoding="utf-8",
    )


def write(root: Path, rel: str, text: str):
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


class TestCheckOutput(unittest.TestCase):
    # ---- brief Step 1 的 6 个用例 ----

    def test_complete_fullstack_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            self.assertEqual(check(root, "fullstack"), [])

    def test_missing_shared_contract_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            (root / "shared/contract.json").unlink()
            self.assertTrue(any("shared/contract.json" in e for e in check(root, "fullstack")))

    def test_top_index_requires_readiness_line(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            (root / "index.md").write_text("# 项目\n", encoding="utf-8")
            self.assertTrue(any("readiness" in e for e in check(root, "fullstack")))

    def test_frontend_index_must_not_write_readiness(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            (root / "frontend/index.md").write_text("# 前端\nreadiness: ready\n", encoding="utf-8")
            self.assertTrue(any("frontend/index.md" in e for e in check(root, "fullstack")))

    def test_fullstack_single_module_allows_missing_other_guides(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            (root / "backend/3-backend-visitor.md").unlink()
            self.assertEqual(check(root, "fullstack", module_name="device"), [])

    def test_fullstack_without_module_name_requires_all_project_modules(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            (root / "backend/3-backend-visitor.md").unlink()
            self.assertTrue(any("3-backend-visitor.md" in e for e in check(root, "fullstack")))

    # ---- 顶层 index.md 第 1/3 行（fullstack-output §3）----

    def test_top_index_requires_title_first_line(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "index.md", "<!-- c -->\nreadiness: draft\n<!-- generatedAt: x -->\n")
            errors = check(root, "fullstack")
            self.assertTrue(any("index.md" in e and "标题" in e for e in errors), errors)

    def test_top_index_requires_generatedat_third_line(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "index.md", "# 项目\nreadiness: draft\n正文没有元数据\n")
            errors = check(root, "fullstack")
            self.assertTrue(any("index.md" in e and "generatedAt" in e for e in errors), errors)

    def test_readiness_line_must_be_exact_value(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "index.md", "# 项目\nreadiness: READY\n<!-- generatedAt: x -->\n")
            self.assertTrue(any("readiness" in e for e in check(root, "fullstack")))

    # ---- frontend/index.md readiness 允许前导空白 ----

    def test_frontend_index_readiness_with_indent_still_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "frontend/index.md", "# 前端\n   readiness: ready\n")
            self.assertTrue(
                any("frontend/index.md" in e and "readiness" in e for e in check(root, "fullstack"))
            )

    # ---- project-spec 动态模块（fullstack-output §2.2）----

    def test_missing_project_spec_reports_clear_error_without_crash(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            (root / "shared/project-spec.json").unlink()
            errors = check(root, "fullstack")
            self.assertTrue(any("shared/project-spec.json" in e for e in errors), errors)

    def test_project_spec_without_module_ids_is_clear_error(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "shared/project-spec.json", "{}")
            errors = check(root, "fullstack")
            self.assertTrue(
                any("shared/project-spec.json" in e and "moduleId" in e for e in errors), errors
            )

    def test_unknown_module_name_fails_clearly(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            (root / "backend/3-backend-parking.md").write_text("# 文档\n", encoding="utf-8")
            errors = check(root, "fullstack", module_name="parking")
            self.assertTrue(any("3-backend-parking.md" in e and "project-spec" in e for e in errors), errors)

    def test_empty_project_spec_modules_is_error(self):
        """modules: [] 是上游异常：不能静默通过（否则任何模块指南缺失都不会报）。"""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "shared/project-spec.json", '{"modules": []}')
            errors = check(root, "fullstack")
            self.assertTrue(
                any("shared/project-spec.json" in e and "空数组" in e for e in errors), errors
            )

    def test_empty_project_spec_modules_error_survives_module_name(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "shared/project-spec.json", '{"modules": []}')
            errors = check(root, "fullstack", module_name="device")
            self.assertTrue(
                any("shared/project-spec.json" in e and "空数组" in e for e in errors), errors
            )

    # ---- 链接（fullstack-output §7）----

    def test_broken_relative_link_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "backend/index.md", "# 后端\n\n见 [契约](./1-api-contract-x.md)。\n")
            errors = check(root, "fullstack")
            self.assertTrue(
                any("backend/index.md" in e and "1-api-contract-x.md" in e for e in errors), errors
            )

    def test_valid_relative_link_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(
                root,
                "backend/index.md",
                "# 后端\n\n[数据模型](./2-data-model.md) · [共享事实](../shared/data-model.json)"
                " · [总索引](../index.md)\n",
            )
            self.assertEqual(check(root, "fullstack"), [])

    def test_external_mailto_and_fragment_links_are_skipped(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(
                root,
                "backend/index.md",
                "# 后端\n\n[官网](https://example.com/nope) [邮件](mailto:a@b.c) "
                "[锚点](#section) ![图片不检查](./missing.png)\n",
            )
            self.assertEqual(check(root, "fullstack"), [])

    def test_links_inside_code_fences_are_ignored(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(
                root,
                "backend/index.md",
                "# 后端\n\n```md\n[示例断链](./does-not-exist.md)\n```\n\n[真链接](./2-data-model.md)\n",
            )
            self.assertEqual(check(root, "fullstack"), [])

    def test_escaping_link_out_of_output_dir_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "index.md", "# 项目\nreadiness: draft\n<!-- generatedAt: x -->\n\n[..](../secret.md)\n")
            errors = check(root, "fullstack")
            self.assertTrue(any("index.md" in e and "跳出" in e for e in errors), errors)

    def test_directory_as_link_target_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "backend/index.md", "# 后端\n\n[目录](./)\n")
            errors = check(root, "fullstack")
            self.assertTrue(any("backend/index.md" in e for e in errors), errors)

    # ---- 绝对路径 / file: 链接必须报错，不能被当成 scheme 放过（§7）----

    def test_posix_absolute_link_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "backend/index.md", "# 后端\n\n[绝对](/tmp/secret.md)\n")
            errors = check(root, "fullstack")
            self.assertTrue(
                any("backend/index.md" in e and "/tmp/secret.md" in e and "绝对路径" in e for e in errors),
                errors,
            )

    def test_windows_drive_letter_absolute_link_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(
                root,
                "backend/index.md",
                "# 后端\n\n[盘符反斜杠](C:\\work\\doc.md) [盘符正斜杠](D:/work/doc.md)\n",
            )
            errors = check(root, "fullstack")
            self.assertTrue(any("C:\\work\\doc.md" in e and "绝对路径" in e for e in errors), errors)
            self.assertTrue(any("D:/work/doc.md" in e and "绝对路径" in e for e in errors), errors)

    def test_file_scheme_link_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "index.md", "# 项目\nreadiness: draft\n<!-- generatedAt: x -->\n\n[本地](file:///tmp/a.md)\n")
            errors = check(root, "fullstack")
            self.assertTrue(any("index.md" in e and "file:" in e for e in errors), errors)

    # ---- 行内代码片段里的示例链接不算交付链接（§7）----

    def test_link_inside_inline_code_span_is_ignored(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(
                root,
                "backend/index.md",
                "# 后端\n\n引用中间产物写作 `` `[示例](./missing.md)` ``，"
                "双反引号 ` [另一例](./missing2.md) ` 也应忽略。\n\n"
                "[真链接](./2-data-model.md)\n",
            )
            self.assertEqual(check(root, "fullstack"), [])

    def test_link_outside_inline_code_span_still_checked(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(
                root,
                "backend/index.md",
                "# 后端\n\n`[示例](./missing.md)` 与 [断链](./nope.md) 同处一行。\n",
            )
            errors = check(root, "fullstack")
            self.assertTrue(any("nope.md" in e for e in errors), errors)
            self.assertFalse(any("missing.md" in e for e in errors), errors)

    # ---- ``` 与 ~~~ 必须各自闭合，异种标记行只是块内内容 ----

    def test_backtick_fence_is_not_closed_by_tilde_line(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(
                root,
                "backend/index.md",
                "# 后端\n\n```md\n~~~\n块内 [示例](./missing.md)\n```\n\n[真断链](./nope.md)\n",
            )
            errors = check(root, "fullstack")
            self.assertTrue(any("nope.md" in e for e in errors), errors)
            self.assertFalse(any("missing.md" in e for e in errors), errors)

    def test_tilde_fence_ignores_backtick_line_inside(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(
                root,
                "backend/index.md",
                "# 后端\n\n~~~md\n```\n块内 [示例](./missing.md)\n~~~\n\n[真链接](./2-data-model.md)\n",
            )
            self.assertEqual(check(root, "fullstack"), [])

    # ---- 绝对 home 路径（fullstack-output §7/§9）----

    def test_absolute_home_path_forbidden_in_md(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "backend/4-test-plan.md", "# 测试\n\n在 `/Users/dev/x` 运行。\n")
            errors = check(root, "fullstack")
            self.assertTrue(any("backend/4-test-plan.md" in e and "/Users/" in e for e in errors), errors)

    def test_windows_home_path_forbidden_in_md(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "frontend/index.md", "# 前端\n\nC:\\Users\\dev\\x\n")
            errors = check(root, "fullstack")
            self.assertTrue(any("frontend/index.md" in e and "C:\\Users\\" in e for e in errors), errors)

    # ---- erDiagram 关系标签引号（mermaid ≤9.x ER 词法）----

    def test_er_unquoted_chinese_label_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "backend/2-data-model.md",
                  "# 数据模型\n\n```mermaid\nerDiagram\n  sp_site ||--o{ sp_device : 网点ID\n```\n")
            errors = check(root, "fullstack")
            self.assertTrue(any("backend/2-data-model.md" in e and "第 5 行" in e for e in errors), errors)

    def test_er_quoted_chinese_label_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "backend/2-data-model.md",
                  "# 数据模型\n\n```mermaid\nerDiagram\n  sp_site ||--o{ sp_device : \"网点ID\"\n```\n")
            self.assertEqual(check(root, "fullstack"), [])

    def test_er_attribute_block_and_tilde_fence_not_flagged(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "backend/2-data-model.md",
                  "# 数据模型\n\n~~~mermaid\nerDiagram\n"
                  "  sp_site {\n    bigint id PK\n    string site_name \"名称\"\n  }\n"
                  "  sp_site ||--o{ sp_device : \"挂载\"\n~~~\n")
            self.assertEqual(check(root, "fullstack"), [])

    def test_non_er_mermaid_block_not_checked(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "backend/2-data-model.md",
                  "# 数据模型\n\n```mermaid\nflowchart LR\n  A[设备] -->|含中文| B[大屏]\n```\n")
            self.assertEqual(check(root, "fullstack"), [])

    # ---- JSON 解析 ----

    def test_malformed_shared_json_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "shared/data-model.json", "{ not json")
            errors = check(root, "fullstack")
            self.assertTrue(any("shared/data-model.json" in e for e in errors), errors)

    # ---- shared/ 目录形态与单轨产物（fullstack-output §1/§2.1）----

    def test_extra_file_in_shared_dir_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "shared/feature-spec copy.json", "{}")
            write(root, "shared/notes.md", "# 备忘\n")
            errors = check(root, "fullstack")
            self.assertTrue(any("shared/" in e and "多余文件" in e for e in errors), errors)
            self.assertEqual(
                sum(1 for e in errors if "多余文件" in e), 2, errors
            )

    def test_subdirectory_in_shared_dir_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "shared/sub/contract.json", "{}")
            errors = check(root, "fullstack")
            self.assertTrue(
                any("shared/sub" == e.split(": ", 1)[0] and "子目录" in e for e in errors), errors
            )

    def test_backend_single_track_report_forbidden_in_fullstack(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "backend/0-backend-validation-report.md", "# 后端校验\n")
            errors = check(root, "fullstack")
            self.assertTrue(
                any("backend/0-backend-validation-report.md" in e and "0-validation-report.md" in e for e in errors),
                errors,
            )

    def test_backend_feature_specs_copy_forbidden_in_fullstack(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            (root / "backend" / "feature-specs").mkdir()
            errors = check(root, "fullstack")
            self.assertTrue(
                any("backend/feature-specs" in e and "shared/feature-spec.json" in e for e in errors),
                errors,
            )

    def test_shared_layout_rules_apply_only_to_fullstack(self):
        """shared/ 精确集合与单轨报告禁令只约束 fullstack，不得误伤 backend 旧布局。"""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for rel in [
                "0-backend-validation-report.md", "index.md", "1-api-contract.md",
                "2-data-model.md", "4-test-plan.md", "9-gap-analysis.md", "3-backend-device.md",
                "0-backend-validation-report-extra.md",
            ]:
                write(root, rel, "# 文档\n")
            self.assertEqual(check(root, "backend"), [])

    def test_missing_shared_dir_reports_missing_files_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            shutil.rmtree(root / "shared")
            errors = check(root, "fullstack")
            self.assertTrue(any("缺失必需文件" in e for e in errors), errors)
            self.assertFalse(any("多余文件" in e or "子目录" in e for e in errors), errors)

    # ---- 单轨模式（fullstack-output §8）----

    def test_frontend_mode_complete_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for rel in ["0-validation-report.md", "index.md", "9-gap-analysis.md", "page-device-list.md"]:
                write(root, rel, "# 文档\n")
            write(root, "feature-spec.json", "{}")
            self.assertEqual(check(root, "frontend"), [])

    def test_frontend_mode_requires_at_least_one_page(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for rel in ["0-validation-report.md", "index.md", "9-gap-analysis.md"]:
                write(root, rel, "# 文档\n")
            write(root, "feature-spec.json", "{}")
            errors = check(root, "frontend")
            self.assertTrue(any("page-" in e for e in errors), errors)

    def test_frontend_mode_missing_required_file_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for rel in ["index.md", "9-gap-analysis.md", "page-a.md"]:
                write(root, rel, "# 文档\n")
            write(root, "feature-spec.json", "{}")
            errors = check(root, "frontend")
            self.assertTrue(any("0-validation-report.md" in e for e in errors), errors)

    def test_backend_mode_complete_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for rel in [
                "0-backend-validation-report.md", "index.md", "1-api-contract.md",
                "2-data-model.md", "4-test-plan.md", "9-gap-analysis.md", "3-backend-device.md",
            ]:
                write(root, rel, "# 文档\n")
            self.assertEqual(check(root, "backend"), [])

    def test_backend_mode_requires_module_guide(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for rel in [
                "0-backend-validation-report.md", "index.md", "1-api-contract.md",
                "2-data-model.md", "4-test-plan.md", "9-gap-analysis.md",
            ]:
                write(root, rel, "# 文档\n")
            errors = check(root, "backend")
            self.assertTrue(any("3-backend-" in e for e in errors), errors)

    # ---- 健壮性 / 排序 ----

    def test_invalid_utf8_bytes_yield_deterministic_errors_not_crash(self):
        """所有 .md 文本/链接扫描都以 errors='replace' 读取：非法字节产出稳定错误，不抛异常。"""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            (root / "index.md").write_bytes(
                b"# \xe9\xa1\xb9\xe7\x9b\xae\nreadiness: \xff\xfe\n<!-- generatedAt: x -->\n"
            )
            (root / "frontend/index.md").write_bytes(b"# \xe5\x89\x8d\xe7\xab\xaf\n   readiness: ready\xff\xfe\n")
            (root / "backend/index.md").write_bytes(b"# \xe4\xb8\xad\xff\xfe\n\n[\xe6\x96\xad](./missing.md)\n\xff\xfe\n")
            errors = check(root, "fullstack")
            self.assertEqual(errors, check(root, "fullstack"))
            self.assertTrue(any(e.startswith("index.md: ") and "readiness" in e for e in errors), errors)
            self.assertTrue(
                any("frontend/index.md" in e and "readiness" in e for e in errors), errors
            )
            self.assertTrue(any("backend/index.md" in e and "missing.md" in e for e in errors), errors)

    def test_invalid_utf8_bytes_in_absolute_path_scan(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            (root / "backend/4-test-plan.md").write_bytes(b"# \xff\xfe\n/usr/local/bin \xe4\xb8\xad\xff\n")
            errors = check(root, "fullstack")
            self.assertEqual(errors, check(root, "fullstack"))
            self.assertFalse(any("backend/4-test-plan.md" in e for e in errors), errors)

    def test_missing_output_dir_returns_error_not_crash(self):
        with tempfile.TemporaryDirectory() as tmp:
            errors = check(Path(tmp) / "nope", "fullstack")
            self.assertEqual(len(errors), 1)
            self.assertIn("不存在", errors[0])

    def test_unknown_mode_raises_value_error(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                check(Path(tmp), "mobile")

    def test_errors_sorted_by_path_codepoint(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            (root / "shared/contract.json").unlink()
            (root / "backend/9-gap-analysis.md").unlink()
            write(root, "frontend/index.md", "# 前端\nreadiness: ready\n")
            write(root, "index.md", "无标题无readiness\n")
            errors = check(root, "fullstack")
            paths = [e.split(": ", 1)[0] for e in errors]
            self.assertEqual(paths, sorted(paths))
            self.assertGreater(len(errors), 1)

    # ---- CLI ----

    def test_cli_exit_codes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                self.assertEqual(main(["--output-dir", str(root), "--mode", "fullstack"]), 0)
            self.assertIn("通过", out.getvalue())
            (root / "shared/contract.json").unlink()
            err = io.StringIO()
            out = io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                self.assertEqual(main(["--output-dir", str(root)]), 1)
            self.assertIn("shared/contract.json", out.getvalue())

    def test_cli_missing_dir_exits_2(self):
        with tempfile.TemporaryDirectory() as tmp:
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                self.assertEqual(main(["--output-dir", str(Path(tmp) / "nope")]), 2)
            self.assertIn("不存在", err.getvalue())

    def test_cli_invalid_mode_exits_2(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(SystemExit) as ctx:
                with contextlib.redirect_stderr(io.StringIO()):
                    main(["--output-dir", tmp, "--mode", "mobile"])
            self.assertEqual(ctx.exception.code, 2)

    def test_cli_module_name_narrows(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            (root / "backend/3-backend-visitor.md").unlink()
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                self.assertEqual(
                    main(["--output-dir", str(root), "--mode", "fullstack", "--module-name", "device"]), 0
                )

    # ---- fullstack-assembler.md 接入（brief Step 5）----

    def test_assembler_doc_mandates_post_assembly_check(self):
        text = ASSEMBLER_DOC.read_text(encoding="utf-8")
        self.assertIn("python3 scripts/fullstack/check_output.py --output-dir", text)
        self.assertIn("--mode fullstack", text)
        self.assertIn("--module-name", text)
        self.assertIn("停止交付", text)

    def test_assembler_doc_accepts_optional_unclassified_section(self):
        text = ASSEMBLER_DOC.read_text(encoding="utf-8")
        self.assertIn("## 未归类", text)
        self.assertIn("可选第 4 段", text)
        self.assertIn("不得以「只允许三段」拒收", text)


class TestWireframeGate(unittest.TestCase):
    """设计图线框必须是紧随其后 YAML 块的派生结果（手写或改 YAML 没重跑都要报错）。"""

    YAML = (
        "  - id: basic-card\n"
        "    role: card\n"
        "    bounds: { x: 16, y: 372, w: 1200, h: 200 }\n"
        "    children:\n"
        '      - { id: f1, role: text, text: "项目名称", bounds: { x: 30, y: 390, w: 90, h: 20 } }\n'
        '      - { id: f2, role: text, text: "装机容量", bounds: { x: 430, y: 390, w: 90, h: 20 } }\n'
    )

    @staticmethod
    def wire(yaml: str, width: int = 60) -> str:
        body = render_wireframe(yaml, width=width).splitlines()
        return "\n".join(body[1:-1])  # 去掉外层 ```text 围栏，交给文档模板重新包

    def doc(self, wire: str, yaml: str = None) -> str:
        yaml = self.YAML if yaml is None else yaml
        return (
            "# 页面\n\n"
            "## 模块M1：基本信息卡\n\n"
            "### 设计图线框（自动生成，勿手写）\n\n"
            f"```text\n{wire}\n```\n\n"
            "### 设计图结构（完整内容）\n\n"
            f"```yaml\n{yaml}```\n"
        )

    def pages(self, root: Path, text: str):
        make_fullstack(root)
        write(root, "frontend/page-x.md", text)

    def test_derived_wireframe_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.pages(root, self.doc(self.wire(self.YAML)))
            self.assertEqual(check(root, "fullstack"), [])

    def test_hand_tweaked_wireframe_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            tampered = self.wire(self.YAML).replace("项目名称", "项目名")
            self.pages(root, self.doc(tampered))
            errors = check(root, "fullstack")
            self.assertTrue(any("不一致" in e and "禁止手写" in e for e in errors), errors)
            self.assertTrue(any("frontend/page-x.md" in e for e in errors), errors)

    def test_yaml_edited_without_rerender_fails(self):
        # 人工确认阶段往 YAML 里补了一个节点，线框没重跑 —— 图会骗人，正是这道闸门要拦的
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            grown = self.YAML + '      - { id: f3, role: text, text: "业主单位", bounds: { x: 830, y: 390, w: 90, h: 20 } }\n'
            self.pages(root, self.doc(self.wire(self.YAML), grown))
            self.assertTrue(any("不一致" in e for e in check(root, "fullstack")), check(root, "fullstack"))

    def test_wireframe_not_followed_by_yaml_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            text = (
                "# 页面\n\n### 设计图线框\n\n"
                f"```text\n{self.wire(self.YAML)}\n```\n\n正文里没有任何 YAML 块。\n"
            )
            self.pages(root, text)
            self.assertTrue(
                any("没有紧跟 YAML 块" in e for e in check(root, "fullstack")),
                check(root, "fullstack"),
            )

    def test_other_text_fences_are_left_alone(self):
        # 文档里常见的 ```text 命令示例没有「设计图线框」标题，不得被当成线框核对
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fullstack(root)
            write(root, "frontend/page-x.md",
                  "# 页面\n\n```text\n随便一行和 YAML 无关的示例\n```\n")
            self.assertEqual(check(root, "fullstack"), [])

    def test_width_difference_is_not_drift(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.pages(root, self.doc(self.wire(self.YAML, width=48)))
            self.assertEqual(check(root, "fullstack"), [])

    def test_unparsable_yaml_is_reported_not_swallowed(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            blocky = self.YAML + "      - id: f9\n        role: text\n        text: |\n          多行\n"
            self.pages(root, self.doc(self.wire(self.YAML), blocky))
            self.assertTrue(
                any("渲染失败" in e for e in check(root, "fullstack")),
                check(root, "fullstack"),
            )


if __name__ == "__main__":
    unittest.main()
