import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import check_fixture_output as checker


DOC_TEMPLATE = """# 数据模型

```sql
CREATE TABLE IF NOT EXISTS `smart_park_device_log` (
  `id` bigint NOT NULL
);

INSERT IGNORE INTO `sys_dict_type` (`dict_id`, `dict_name`, `dict_type`)
VALUES (900000, '设备状态', '{code}');

INSERT IGNORE INTO `sys_dict_data` (`dict_id`, `dict_sort`, `dict_label`, `dict_value`, `dict_type`)
VALUES (900100, 1, '正常', '0', '{code}'),
       (900101, 2, '停用', '1', '{code}');
```

| 字典 | 说明 |
| --- | --- |
| `device_status` | 设备状态 0 正常、1 停用 |
"""


class TestSeedAssertion(unittest.TestCase):
    def _run(self, code: str, stack: str = checker.DEFAULT_STACK, mirrors=None):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            out = root / "out"
            temp = root / "temp"
            out.mkdir()
            temp.mkdir()
            payload = {
                "tables": [
                    {"tableName": "smart_park_device", "reuse": "existing"},
                    {"tableName": "smart_park_device_log", "reuse": "new"},
                ],
                "dictionaries": [{"dictCode": "device_status"}],
            }
            if mirrors is not None:
                payload["mirrors"] = mirrors
            (temp / "data-model.json").write_text(
                json.dumps(payload),
                encoding="utf-8",
            )
            (out / "2-data-model.md").write_text(
                DOC_TEMPLATE.format(code=code), encoding="utf-8"
            )
            return checker.check_data_model(out, temp, stack)

    def test_real_seed_passes(self):
        self.assertEqual(self._run("device_status"), [])

    def test_later_table_row_does_not_satisfy_seed(self):
        errors = self._run("other_dict")
        self.assertTrue(
            any("缺 device_status" in error for error in errors), errors
        )

    def test_plain_with_empty_mirrors_and_seed_passes(self):
        self.assertEqual(
            self._run("device_status", checker.STACK_PLAIN, mirrors=[]), []
        )

    def test_plain_with_repo_mirrors_fails(self):
        errors = self._run(
            "device_status",
            checker.STACK_PLAIN,
            mirrors=["smartpark-modules/smartpark-system/src/main/resources/schema.sql"],
        )
        self.assertTrue(any("mirrors 必须是 []" in error for error in errors), errors)

    def test_plain_with_repo_path_in_doc_fails(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            out = root / "out"
            temp = root / "temp"
            out.mkdir()
            temp.mkdir()
            (temp / "data-model.json").write_text(
                json.dumps(
                    {
                        "tables": [
                            {"tableName": "smart_park_device", "reuse": "existing"},
                            {"tableName": "smart_park_device_log", "reuse": "new"},
                        ],
                        "dictionaries": [{"dictCode": "device_status"}],
                        "mirrors": [],
                    }
                ),
                encoding="utf-8",
            )
            doc = DOC_TEMPLATE.format(code="device_status") + (
                "\n| 容器初始化 | docker/mysql-init/02-data.sql | 种子 |\n"
            )
            (out / "2-data-model.md").write_text(doc, encoding="utf-8")
            errors = checker.check_data_model(out, temp, checker.STACK_PLAIN)
            self.assertTrue(any("docker/mysql-" in error for error in errors), errors)

    def test_ruoyi_ignores_mirrors_content(self):
        self.assertEqual(
            self._run(
                "device_status",
                mirrors=["smartpark-modules/smartpark-system/src/main/resources/schema.sql"],
            ),
            [],
        )


class TestContractEndpointCounting(unittest.TestCase):
    def _run(self, module_endpoints: int, top_level_shared: int, modules_shared: int = 0):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            out = root / "out"
            temp = root / "temp"
            out.mkdir()
            temp.mkdir()
            endpoints = [
                {"operationId": "ep{}".format(i), "path": "/p{}".format(i)}
                for i in range(module_endpoints)
            ]
            shared_endpoints = [
                {"operationId": "sh{}".format(i), "path": "/shared{}".format(i)}
                for i in range(modules_shared)
            ]
            contract = {
                "modules": {
                    "device": {"endpoints": endpoints},
                    "shared": {"endpoints": shared_endpoints},
                },
                "unassigned": [],
            }
            lines = ["# 接口契约"] + [
                "`{}`".format(e["path"]) for e in endpoints + shared_endpoints
            ]
            if top_level_shared:
                contract["shared"] = {
                    "endpoints": [{"operationId": "top", "path": "/top-shared"}]
                }
                lines.append("`/top-shared`")
            (temp / "contract.json").write_text(
                json.dumps(contract), encoding="utf-8"
            )
            (out / "1-api-contract.md").write_text("\n".join(lines), encoding="utf-8")
            return checker.check_contract(out, temp)

    def test_seven_module_endpoints_pass(self):
        self.assertEqual(self._run(7, 0), [])

    def test_top_level_shared_endpoints_not_counted(self):
        self.assertEqual(self._run(7, 1), [])

    def test_modules_shared_endpoints_are_counted(self):
        self.assertEqual(self._run(6, 0, modules_shared=1), [])

    def test_six_module_endpoints_fail_even_with_top_level_shared(self):
        errors = self._run(6, 1)
        self.assertTrue(any("端点数为 6" in error for error in errors), errors)


class TestIndexReadinessPositions(unittest.TestCase):
    HEADER = "# 智慧园区 后端开发指南\n"
    META = "<!-- generatedAt: 2026-12-11T00:00:00Z · version: v1.0 -->\n"

    def _run(self, text: str):
        with tempfile.TemporaryDirectory() as work:
            out = Path(work) / "out"
            out.mkdir()
            (out / "index.md").write_text(text, encoding="utf-8")
            return checker.check_index_readiness(out)

    def test_ordered_first_three_lines_pass(self):
        self.assertEqual(
            self._run(self.HEADER + "readiness: ready\n" + self.META), []
        )

    def test_blank_line_before_readiness_fails(self):
        errors = self._run(self.HEADER + "\nreadiness: ready\n" + self.META)
        self.assertTrue(any("第 2 行" in error for error in errors), errors)

    def test_readiness_on_later_line_fails(self):
        text = self.HEADER + "\n\nreadiness: ready\n" + self.META
        errors = self._run(text)
        self.assertTrue(any("第 2 行" in error for error in errors), errors)

    def test_missing_metadata_line_fails(self):
        errors = self._run(self.HEADER + "readiness: ready\n\n## 项目地图\n")
        self.assertTrue(any("第 3 行" in error for error in errors), errors)


class TestDeviceGuideStackTokens(unittest.TestCase):
    RUOYI_DOC = (
        "# 设备管理 后端实现指南\n\n"
        "@RequiresLogin @DataScope(deptAlias = \"d\")\n"
        "手写 SQL 必须自带 `del_flag = '0'` 过滤。\n"
    )
    PLAIN_DOC = (
        "# 设备管理 后端实现指南\n\n"
        "@PreAuthorize(\"isAuthenticated()\") @DeptScope(deptAlias = \"d\")\n"
        "手写 SQL 必须自带 `del_flag = '0'` 过滤。\n"
    )

    def _run(self, text: str, stack: str):
        with tempfile.TemporaryDirectory() as work:
            out = Path(work) / "out"
            out.mkdir()
            (out / "3-backend-device.md").write_text(text, encoding="utf-8")
            return checker.check_device_guide(out, stack)

    def test_ruoyi_tokens_pass(self):
        self.assertEqual(self._run(self.RUOYI_DOC, checker.STACK_RUOYI), [])

    def test_ruoyi_rejects_plain_tokens(self):
        errors = self._run(self.PLAIN_DOC, checker.STACK_RUOYI)
        self.assertTrue(any("缺 @RequiresLogin" in error for error in errors), errors)

    def test_plain_tokens_pass(self):
        self.assertEqual(self._run(self.PLAIN_DOC, checker.STACK_PLAIN), [])

    def test_plain_rejects_ruoyi_tokens(self):
        errors = self._run(self.RUOYI_DOC, checker.STACK_PLAIN)
        self.assertTrue(any("@RequiresLogin" in error for error in errors), errors)
        self.assertTrue(any("@DataScope" in error for error in errors), errors)

    def test_plain_rejects_device_permission_annotation(self):
        doc = self.PLAIN_DOC + '@RequiresPermissions("system:device:list")\n'
        errors = self._run(doc, checker.STACK_PLAIN)
        self.assertTrue(
            any("@RequiresPermissions" in error for error in errors), errors
        )


if __name__ == "__main__":
    unittest.main()
