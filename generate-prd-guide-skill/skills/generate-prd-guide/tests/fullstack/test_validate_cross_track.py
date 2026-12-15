"""跨轨校验 X01–X04 的单元测试（Task 9）。

fixtures 与 brief Step 1 保持一致；`TestXxxRobust` 系列是超出 brief 的加固用例，
逐条对应 references/shared/cross-track-rules.md 的判定表。

注意：X01 的 coverage-matrix 复检不在核心 `validate()` 接口内（coverage 不是入参），
由主会话在脚本之外可选执行，见 validate_cross_track.py 模块 docstring。
X01 端点存在性按 `bindings[i].moduleId` 限定为「本模块 + shared」；只有缺 `moduleId`
键 / 值为 `null` 的历史索引才退化为全模块并集。X02 按名查找同样只走「本模块 → shared」。
"""

import contextlib
import io
import json
import os
import tempfile
import unittest
from pathlib import Path

from scripts.fullstack.validate_cross_track import dedupe_sort, main, validate


def project_spec(modules=("device",)):
    return {"modules": [{"moduleId": m} for m in modules]}


def feature_spec(module="device", dict_code="device_status"):
    return {
        "pages": [{
            "pageId": "device-list",
            "modules": [{
                "moduleId": module,
                "fields": [{"label": "状态", "dictCode": dict_code, "apiFieldName": "status", "type": "String", "required": True}],
                "buttons": [],
            }],
        }]
    }


def bound_index(field_name="status", field_type="String", required=True):
    return {
        "bindings": [{"operationId": "devicePage", "contractRef": "contract.modules.device.endpoints[0]"}],
        "pages": [{
            "pageId": "device-list",
            "modules": [{
                "moduleId": "device",
                "fields": [{"label": "状态", "api": {
                    "operationId": "devicePage",
                    "apiFieldName": field_name,
                    "apiType": field_type,
                    "required": required,
                }}],
            }],
        }],
    }


def contract(field_name="status", field_type="String", required=True):
    return {
        "modules": {
            "device": {
                "endpoints": [{"operationId": "devicePage"}],
                "schemas": {"Device": {"fields": [
                    {"name": field_name, "type": field_type, "required": required}
                ]}},
                "enums": {},
            }
        },
        "shared": {},
    }


def data_model(dict_code="device_status"):
    return {"dictionaries": [{"dictCode": dict_code}]}


# ---------------------------------------------------------------------------
# 加固 fixtures：可拼装 bound_index 的 api 七键与 contract 的 schemas 形状
# ---------------------------------------------------------------------------


def api_obj(**overrides):
    api = {
        "operationId": "devicePage",
        "endpoint": "GET /system/device/page",
        "apiFieldName": "status",
        "apiType": "String",
        "required": True,
        "confidence": "high",
        "contractRef": None,
    }
    api.update(overrides)
    return api


def bound_index_api(api, field_label="状态", module_id="device"):
    """单页面单模块单字段；api 为 None 时字段不带 api 键。"""
    field = {"label": field_label, "component": "Select"}
    if api is not None:
        field["api"] = api
    return {
        "bindings": [{"operationId": "devicePage", "contractRef": "contract.modules.device.endpoints[0]"}],
        "pages": [{"pageId": "device-list", "modules": [{"moduleId": module_id, "fields": [field]}]}],
    }


def contract_schemas(fields, shared_fields=None, extra_modules=None):
    modules = {
        "device": {
            "endpoints": [{"operationId": "devicePage"}],
            "schemas": {"Device": {"fields": fields}},
        },
        "shared": {"endpoints": [], "schemas": {}},
    }
    if shared_fields is not None:
        modules["shared"]["schemas"]["Shared"] = {"fields": shared_fields}
    if extra_modules is not None:
        modules.update(extra_modules)
    return {"modules": modules}


def cfield(name="status", type_="String", required=True):
    return {"name": name, "type": type_, "required": required}


def bindings_index(*bindings):
    """只含 ``bindings`` 的 bound_index（``pages`` 为空 → X02 不产 finding），隔离 X01。"""
    return {"bindings": list(bindings), "pages": []}


def contract_endpoints(**module_endpoints):
    """``contract.modules.<key>.endpoints`` 由 ``module_endpoints`` 的名单给出。"""
    return {"modules": {
        key: {"endpoints": [{"operationId": operation_id} for operation_id in operation_ids]}
        for key, operation_ids in module_endpoints.items()
    }}


def x_findings(findings, rule):
    return [f for f in findings if f["rule"] == rule]


class TestBriefCases(unittest.TestCase):
    """brief Step 1 的 5 项基线测试，逐字保留断言口径。"""

    def test_x01_missing_endpoint(self):
        findings = validate(project_spec(), feature_spec(), bound_index(), {"modules": {}}, data_model())
        self.assertIn("X01", [f["rule"] for f in findings])

    def test_x02_field_type_mismatch_is_p0(self):
        findings = validate(project_spec(), feature_spec(), bound_index(field_type="Integer"),
                            contract(), data_model())
        x02 = [f for f in findings if f["rule"] == "X02"]
        self.assertEqual(x02[0]["level"], "P0")

    def test_x03_missing_dict_is_p1(self):
        findings = validate(project_spec(), feature_spec(dict_code="unknown"),
                            bound_index(), contract(), data_model())
        self.assertEqual([f["level"] for f in findings if f["rule"] == "X03"], ["P1"])

    def test_x04_unknown_module_is_p1(self):
        findings = validate(project_spec(modules=()), feature_spec(module="ghost"),
                            bound_index(), contract(), data_model())
        self.assertEqual([f["level"] for f in findings if f["rule"] == "X04"], ["P1"])

    def test_findings_sorted(self):
        findings = validate(project_spec(), feature_spec(dict_code="unknown"),
                            bound_index(field_type="Integer"), contract(), data_model())
        keys = [(f["level"], f["rule"], f["evidence"], f["message"]) for f in findings]
        self.assertEqual(keys, sorted(keys))


class TestFindingShape(unittest.TestCase):
    def test_every_finding_has_exactly_four_keys(self):
        findings = validate(project_spec(modules=()), feature_spec(dict_code="unknown"),
                            bound_index(field_type="Integer"), {"modules": {}}, {"dictionaries": []})
        self.assertTrue(findings)
        for finding in findings:
            self.assertEqual(list(finding), ["rule", "level", "message", "evidence"])
            self.assertIn(finding["level"], ("P0", "P1", "P2"))
            self.assertTrue(finding["message"])
            # evidence 是 ASCII 定位串（cross-track-rules §6）
            self.assertTrue(finding["evidence"].isascii())
            # 定位串不写绝对路径也不写接口路径
            self.assertNotIn("/", finding["evidence"])

    def test_deterministic_repeat(self):
        args = (project_spec(), feature_spec(dict_code="unknown"),
                bound_index(field_type="Integer"), contract(), data_model())
        self.assertEqual(validate(*args), validate(*args))

    def test_dedupe_sort_collapses_identical_keys(self):
        dup = {"rule": "X03", "level": "P1", "message": "重复项", "evidence": "feature-spec.pages[0].modules[0].fields[0].dictCode"}
        p0 = {"rule": "X02", "level": "P0", "message": "类型不一致", "evidence": "frontend-bound-index.pages[0].modules[0].fields[0].api"}
        out = dedupe_sort([dict(dup), dict(dup), dict(p0)])
        self.assertEqual(out, [p0, dup])  # P0 在前，重复键只留一条


class TestX01Robust(unittest.TestCase):
    """§2：端点存在性按 ``bindings[i].moduleId`` 限定为「本模块 + shared」。"""

    def test_unassigned_endpoints_do_not_count(self):
        """§2：只出现在 contract.unassigned 的端点不算存在（moduleId 已知 → 只查本模块 + shared）。"""
        contract_data = {
            "modules": {"device": {"endpoints": []}, "shared": {"endpoints": []}},
            "unassigned": [{"operationId": "devicePage"}],
        }
        bound = bindings_index({"moduleId": "device", "operationId": "devicePage"})
        findings = validate(project_spec(), feature_spec(), bound, contract_data, data_model())
        x01 = x_findings(findings, "X01")
        self.assertEqual(len(x01), 1)
        self.assertEqual(x01[0]["level"], "P1")
        self.assertEqual(x01[0]["evidence"], "frontend-bound-index.bindings[0].operationId")
        self.assertIn("devicePage", x01[0]["message"])

    def test_null_operation_id_skipped(self):
        bound = {"bindings": [{"operationId": None}], "pages": []}
        findings = validate(project_spec(), feature_spec(), bound, contract(), data_model())
        self.assertEqual(x_findings(findings, "X01"), [])

    def test_shared_module_endpoints_exist(self):
        """历史/畸形索引缺 ``moduleId`` 键：并集兜底，shared 命中即通过。"""
        contract_data = {"modules": {
            "device": {"endpoints": []},
            "shared": {"endpoints": [{"operationId": "devicePage"}]},
        }}
        findings = validate(project_spec(), feature_spec(), bound_index(), contract_data, data_model())
        self.assertEqual(x_findings(findings, "X01"), [])

    def test_known_module_accepts_own_and_shared_endpoints(self):
        contract_data = contract_endpoints(device=["deviceExport"], shared=["commonExport"])
        for operation_id in ("devicePage", "deviceExport", "commonExport"):
            bound = bindings_index({"moduleId": "device", "operationId": operation_id})
            findings = validate(project_spec(), feature_spec(), bound, contract_data, data_model())
            if operation_id == "devicePage":
                self.assertEqual([f["rule"] for f in findings], ["X01"], operation_id)
            else:
                self.assertEqual(x_findings(findings, "X01"), [], operation_id)

    def test_cross_module_endpoint_is_not_misattributed(self):
        """§2 归属修正：device 绑定不得因为 alarm 模块有同名端点而通过。"""
        contract_data = contract_endpoints(device=["devicePage"], alarm=["alarmPage"], shared=[])
        findings = validate(project_spec(), feature_spec(),
                            bindings_index({"moduleId": "device", "operationId": "alarmPage"}),
                            contract_data, data_model())
        x01 = x_findings(findings, "X01")
        self.assertEqual(len(x01), 1)
        self.assertEqual(x01[0]["level"], "P1")
        self.assertIn("alarmPage", x01[0]["message"])

    def test_unknown_binding_module_is_p1_not_union(self):
        """moduleId 存在但契约里没有该模块 → 视同端点缺失（P1），不并入其它模块。"""
        contract_data = contract_endpoints(device=["devicePage"], shared=[])
        findings = validate(project_spec(), feature_spec(),
                            bindings_index({"moduleId": "ghost", "operationId": "devicePage"}),
                            contract_data, data_model())
        x01 = x_findings(findings, "X01")
        self.assertEqual(len(x01), 1)
        self.assertEqual(x01[0]["level"], "P1")
        self.assertIn("devicePage", x01[0]["message"])
        self.assertIn("ghost", x01[0]["message"])

    def test_unknown_binding_module_still_accepts_shared_endpoint(self):
        """未知模块仍允许 §2 列出的第二个位置（shared），避免谎报端点不存在。"""
        contract_data = contract_endpoints(device=["devicePage"], shared=["commonExport"])
        findings = validate(project_spec(), feature_spec(),
                            bindings_index({"moduleId": "ghost", "operationId": "commonExport"}),
                            contract_data, data_model())
        self.assertEqual(x_findings(findings, "X01"), [])

    def test_empty_module_id_is_unknown_module(self):
        """空串 ``moduleId`` 属「存在但未知」，不得走并集兜底。"""
        contract_data = contract_endpoints(device=["devicePage"], shared=[])
        findings = validate(project_spec(), feature_spec(),
                            bindings_index({"moduleId": "", "operationId": "devicePage"}),
                            contract_data, data_model())
        x01 = x_findings(findings, "X01")
        self.assertEqual(len(x01), 1)
        self.assertIn("moduleId", x01[0]["message"])

    def test_missing_module_id_key_falls_back_to_union(self):
        """只有缺 ``moduleId`` 键 / 值为 ``null`` 才允许并集兜底（历史畸形索引）。"""
        contract_data = contract_endpoints(device=[], alarm=["devicePage"], shared=[])
        self.assertEqual(x_findings(validate(project_spec(), feature_spec(),
                                             bindings_index({"operationId": "devicePage"}),
                                             contract_data, data_model()), "X01"), [])
        self.assertEqual(x_findings(validate(project_spec(), feature_spec(),
                                             bindings_index({"moduleId": None, "operationId": "devicePage"}),
                                             contract_data, data_model()), "X01"), [])

    def test_union_fallback_failure_reports_missing_module_id(self):
        """兜底路径失败时 message 说明是缺 ``moduleId`` 的历史索引。"""
        contract_data = contract_endpoints(device=["devicePage"], shared=[])
        findings = validate(project_spec(), feature_spec(),
                            bindings_index({"operationId": "ghostPage"}), contract_data, data_model())
        x01 = x_findings(findings, "X01")
        self.assertEqual(len(x01), 1)
        self.assertIn("ghostPage", x01[0]["message"])
        self.assertIn("moduleId", x01[0]["message"])


class TestX02Robust(unittest.TestCase):
    def _validate(self, api, contract_data):
        return validate(project_spec(), feature_spec(), bound_index_api(api),
                        contract_data, data_model())

    def test_placeholder_type_excluded_from_compare(self):
        """§3：类型占位串（含 [待确认: ）不得参与比较。"""
        findings = self._validate(api_obj(apiType="[待确认: contract-draft]"),
                                 contract_schemas([cfield(type_="String")]))
        self.assertEqual(x_findings(findings, "X02"), [])

    def test_draft_confidence_skipped(self):
        findings = self._validate(api_obj(apiType="Integer", confidence="draft"),
                                 contract_schemas([cfield(type_="String")]))
        self.assertEqual(x_findings(findings, "X02"), [])

    def test_unconfirmed_confidence_skipped(self):
        findings = self._validate(api_obj(apiType="Integer", confidence="unconfirmed"),
                                 contract_schemas([cfield(type_="String")]))
        self.assertEqual(x_findings(findings, "X02"), [])

    def test_null_api_field_name_skipped(self):
        findings = self._validate(api_obj(apiFieldName=None, apiType="Integer"),
                                 contract_schemas([cfield(type_="String")]))
        self.assertEqual(x_findings(findings, "X02"), [])

    def test_field_without_api_skipped(self):
        findings = validate(project_spec(), feature_spec(), bound_index_api(None),
                            contract_schemas([cfield(type_="String")]), data_model())
        self.assertEqual(x_findings(findings, "X02"), [])

    def test_field_level_contract_ref_resolves_and_name_mismatch_is_p0(self):
        """§3 定位第 1 步：可解析的字段定位 contractRef 直接取该字段；name 不等 → 字段名不一致 P0。"""
        api = api_obj(contractRef="contract.modules.device.schemas.Device.fields[0]")
        findings = self._validate(api, contract_schemas([cfield(name="deviceStatus")]))
        x02 = x_findings(findings, "X02")
        self.assertEqual(len(x02), 1)
        self.assertEqual(x02[0]["level"], "P0")
        self.assertIn("字段名不一致", x02[0]["message"])
        self.assertEqual(x02[0]["evidence"], "frontend-bound-index.pages[0].modules[0].fields[0].api")

    def test_unparseable_contract_ref_falls_back_to_name_search(self):
        """§3 定位第 2 步：contractRef 越界 → 按名字查找；此时不比对字段名维度。"""
        api = api_obj(contractRef="contract.modules.device.schemas.Device.fields[7]",
                     apiType="Integer")
        findings = self._validate(api, contract_schemas([cfield(name="status", type_="String")]))
        x02 = x_findings(findings, "X02")
        self.assertEqual(len(x02), 1)
        self.assertIn("类型不一致", x02[0]["message"])
        self.assertNotIn("字段名不一致", x02[0]["message"])

    def test_required_null_on_either_side_skips_compare(self):
        """§3：任一侧 required 为 null 跳过必填性比较，不因此报 P0。"""
        base = contract_schemas([cfield(required=True)])
        self.assertEqual(x_findings(self._validate(api_obj(required=None), base), "X02"), [])
        findings = self._validate(api_obj(required=True), contract_schemas([cfield(required=None)]))
        self.assertEqual(x_findings(findings, "X02"), [])

    def test_multi_dimension_mismatch_emits_single_p0(self):
        api = api_obj(contractRef="contract.modules.device.schemas.Device.fields[0]",
                     apiType="Integer", required=False)
        findings = self._validate(api, contract_schemas([cfield(name="deviceStatus", type_="String",
                                                                required=True)]))
        x02 = x_findings(findings, "X02")
        self.assertEqual(len(x02), 1)
        self.assertEqual(x02[0]["level"], "P0")
        for token in ("字段名不一致", "类型不一致", "必填性不一致"):
            self.assertIn(token, x02[0]["message"])

    def test_field_not_found_is_p1_with_required_phrase(self):
        findings = self._validate(api_obj(apiFieldName="ghost"),
                                 contract_schemas([cfield(name="status")]))
        x02 = x_findings(findings, "X02")
        self.assertEqual(len(x02), 1)
        self.assertEqual(x02[0]["level"], "P1")
        self.assertIn("契约中找不到字段", x02[0]["message"])

    def test_name_lookup_covers_module_then_shared_only(self):
        """§3 定位第 2 步：只查 ``modules[<moduleId>].schemas`` → ``modules.shared.schemas``。"""
        api = api_obj(apiFieldName="remark")
        module_hit = self._validate(api, contract_schemas([cfield(name="remark")]))
        self.assertEqual(x_findings(module_hit, "X02"), [])
        shared_hit = self._validate(api, contract_schemas(
            [cfield()], shared_fields=[cfield(name="remark")]))
        self.assertEqual(x_findings(shared_hit, "X02"), [])

    def test_name_lookup_never_scans_other_modules(self):
        """其它模块的同名字段不得救场：跨模块命中会把归属错误伪装成一致 → P1 契约中找不到字段。"""
        api = api_obj(apiFieldName="remark")
        findings = self._validate(api, contract_schemas(
            [cfield()],
            extra_modules={"alarm": {"endpoints": [], "schemas": {"Alarm": {"fields": [cfield(name="remark")]}}}},
        ))
        x02 = x_findings(findings, "X02")
        self.assertEqual(len(x02), 1)
        self.assertEqual(x02[0]["level"], "P1")
        self.assertIn("契约中找不到字段", x02[0]["message"])
        self.assertEqual(x02[0]["evidence"], "frontend-bound-index.pages[0].modules[0].fields[0].api")

    def test_resolved_empty_field_is_compared_not_re_searched(self):
        """字段级 contractRef 命中空对象时按定位结果比较，不得回退按名查找（避免第二套定位真相）。"""
        api = api_obj(contractRef="contract.modules.device.schemas.Device.fields[0]", apiType="Integer")
        findings = self._validate(api, contract_schemas([{}], shared_fields=[cfield(name="status")]))
        self.assertEqual(x_findings(findings, "X02"), [])

    def test_type_compare_trims_and_lowercases(self):
        api = api_obj(apiType="  string ")
        findings = self._validate(api, contract_schemas([cfield(type_="String")]))
        self.assertEqual(x_findings(findings, "X02"), [])


class TestX03Robust(unittest.TestCase):
    def test_missing_data_model_dictionaries_degrades_to_l0_only(self):
        """§4：data-model 无 dictionaries 时退化只查 project-spec，不得放行全部。"""
        spec = {"modules": [{"moduleId": "device", "dictionaries": ["device_status"]}]}
        findings = validate(spec, feature_spec(), bound_index(), contract(), {})
        self.assertEqual(x_findings(findings, "X03"), [])

    def test_missing_data_model_and_l0_still_fires(self):
        findings = validate(project_spec(), feature_spec(dict_code="unknown"),
                            bound_index(), contract(), {"dictionaries": []})
        x03 = x_findings(findings, "X03")
        self.assertEqual([f["level"] for f in x03], ["P1"])
        self.assertIn("unknown", x03[0]["message"])
        self.assertEqual(x03[0]["evidence"], "feature-spec.pages[0].modules[0].fields[0].dictCode")

    def test_project_spec_dict_entry_objects_and_shared_projection(self):
        spec = {
            "modules": [{"moduleId": "device", "dictionaries": [{"dictCode": "device_status"}]}],
            "shared": {"dictionaries": ["role_status"]},
        }
        findings = validate(spec, feature_spec(), bound_index(), contract(), {})
        self.assertEqual(x_findings(findings, "X03"), [])

    def test_empty_dict_code_skipped(self):
        spec = project_spec()
        findings = validate(spec, feature_spec(dict_code=""), bound_index(), contract(),
                            {"dictionaries": []})
        self.assertEqual(x_findings(findings, "X03"), [])


class TestX04Robust(unittest.TestCase):
    def test_known_module_no_finding(self):
        findings = validate(project_spec(), feature_spec(), bound_index(), contract(), data_model())
        self.assertEqual(x_findings(findings, "X04"), [])

    def test_case_sensitive_membership(self):
        findings = validate(project_spec(modules=("Device",)), feature_spec(module="device"),
                            bound_index(), contract(), data_model())
        x04 = x_findings(findings, "X04")
        self.assertEqual(len(x04), 1)
        self.assertIn("device", x04[0]["message"])
        self.assertEqual(x04[0]["evidence"], "feature-spec.pages[0].modules[0].moduleId")


class TestCli(unittest.TestCase):
    ARG_NAMES = ("project-spec", "feature-spec", "bound-index", "contract", "data-model", "out")

    def _write_inputs(self, root, texts):
        (root / "temp").mkdir(exist_ok=True)
        paths = {}
        for name in ("project-spec", "feature-spec", "bound-index", "contract", "data-model"):
            paths[name] = root / f"{name}.json"
            text = texts.get(name)
            if text is not None:
                paths[name].write_text(text, encoding="utf-8")
        paths["out"] = root / "temp" / "fullstack-cross-track.json"
        return paths

    def _argv(self, paths):
        argv = []
        for name in self.ARG_NAMES:
            argv += [f"--{name}", str(paths[name])]
        return argv

    def _run(self, root, texts):
        paths = self._write_inputs(root, texts)
        stderr = io.StringIO()
        stdout = io.StringIO()
        with contextlib.redirect_stderr(stderr), contextlib.redirect_stdout(stdout):
            code = main(self._argv(paths))
        return code, paths, stderr.getvalue()

    def test_success_writes_json_list_with_exit_0(self):
        texts = {
            "project-spec": json.dumps({"modules": [{"moduleId": "device"}]}),
            "feature-spec": json.dumps(feature_spec(dict_code="unknown")),
            "bound-index": json.dumps(bound_index()),
            "contract": json.dumps(contract()),
            "data-model": json.dumps({"dictionaries": []}),
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            code, paths, _ = self._run(root, texts)
            self.assertEqual(code, 0)
            raw = paths["out"].read_bytes()
            self.assertFalse(raw.startswith(b"\xef\xbb\xbf"))
            self.assertNotIn(b"\r", raw)
            self.assertTrue(raw.endswith(b"\n"))
            data = json.loads(raw.decode("utf-8"))
            self.assertIsInstance(data, list)
            self.assertEqual([f["rule"] for f in data], ["X03"])
            # 两空格缩进
            self.assertIn('\n  {\n    "rule"', raw.decode("utf-8"))

    def test_clean_inputs_write_empty_list(self):
        texts = {
            "project-spec": json.dumps({"modules": [{"moduleId": "device"}]}),
            "feature-spec": json.dumps(feature_spec()),
            "bound-index": json.dumps(bound_index()),
            "contract": json.dumps(contract()),
            "data-model": json.dumps({"dictionaries": [{"dictCode": "device_status"}]}),
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            code, paths, _ = self._run(root, texts)
            self.assertEqual(code, 0)
            self.assertEqual(paths["out"].read_text(encoding="utf-8"), "[]\n")

    def test_invalid_json_exits_2_without_output(self):
        texts = {
            "project-spec": json.dumps({"modules": []}),
            "feature-spec": "{not json",
            "bound-index": json.dumps({"pages": [], "bindings": []}),
            "contract": json.dumps({"modules": {}}),
            "data-model": json.dumps({"dictionaries": []}),
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            code, paths, stderr = self._run(root, texts)
            self.assertEqual(code, 2)
            self.assertFalse(paths["out"].exists())
            self.assertIn("输入非法", stderr)

    def test_missing_required_key_exits_2(self):
        texts = {
            "project-spec": json.dumps({"modules": []}),
            "feature-spec": json.dumps({"pages": []}),
            "bound-index": json.dumps({"pages": []}),  # 缺 bindings
            "contract": json.dumps({"modules": {}}),
            "data-model": json.dumps({}),
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            code, paths, stderr = self._run(root, texts)
            self.assertEqual(code, 2)
            self.assertFalse(paths["out"].exists())
            self.assertIn("输入非法", stderr)

    def test_illegal_structure_exits_2(self):
        texts = {
            "project-spec": json.dumps({"modules": []}),
            "feature-spec": json.dumps({"pages": []}),
            "bound-index": json.dumps({"pages": [], "bindings": []}),
            "contract": json.dumps({"modules": ["不是对象"]}),  # modules 必须是对象
            "data-model": json.dumps({"dictionaries": []}),
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            code, paths, stderr = self._run(root, texts)
            self.assertEqual(code, 2)
            self.assertFalse(paths["out"].exists())
            self.assertIn("输入非法", stderr)

    def test_missing_input_file_exits_2(self):
        texts = {
            "project-spec": json.dumps({"modules": []}),
            "feature-spec": json.dumps({"pages": []}),
            "bound-index": json.dumps({"pages": [], "bindings": []}),
            "data-model": json.dumps({"dictionaries": []}),
            # 缺 contract 文件
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            code, paths, stderr = self._run(root, texts)
            self.assertEqual(code, 2)
            self.assertFalse(paths["out"].exists())
            self.assertIn("输入非法", stderr)

    def test_missing_data_model_file_exits_2(self):
        """§4 的降级只针对「已加载但缺 ``dictionaries`` 键的对象」（见
        `TestX03Robust.test_missing_data_model_dictionaries_degrades_to_l0_only`）；
        ``--data-model`` **文件**本身是 agent 契约要求的必需入参，缺失仍按输入非法 exit 2。"""
        texts = {
            "project-spec": json.dumps({"modules": []}),
            "feature-spec": json.dumps({"pages": []}),
            "bound-index": json.dumps({"pages": [], "bindings": []}),
            "contract": json.dumps({"modules": {}}),
            # 缺 data-model 文件
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            code, paths, stderr = self._run(root, texts)
            self.assertEqual(code, 2)
            self.assertFalse(paths["out"].exists())
            self.assertIn("--data-model", stderr)
            self.assertIn("输入非法", stderr)

    def test_unreadable_data_model_degrades_without_dictionary_pass(self):
        """已加载的 data-model 对象缺 ``dictionaries`` 键 → 正常跑完 X03 降级路径（exit 0）。"""
        texts = {
            "project-spec": json.dumps({"modules": [{"moduleId": "device"}]}),
            "feature-spec": json.dumps(feature_spec(dict_code="unknown")),
            "bound-index": json.dumps(bound_index()),
            "contract": json.dumps(contract()),
            "data-model": json.dumps({"tables": []}),  # 无 dictionaries 键
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            code, paths, _ = self._run(root, texts)
            self.assertEqual(code, 0)
            self.assertEqual([f["rule"] for f in json.loads(paths["out"].read_text(encoding="utf-8"))],
                             ["X03"])

    def test_write_failure_exits_1(self):
        """写盘 OSError（``--out`` 被目录占用）→ exit 1，与输入非法（exit 2）区分。"""
        texts = {
            "project-spec": json.dumps({"modules": [{"moduleId": "device"}]}),
            "feature-spec": json.dumps(feature_spec()),
            "bound-index": json.dumps(bound_index()),
            "contract": json.dumps(contract()),
            "data-model": json.dumps({"dictionaries": [{"dictCode": "device_status"}]}),
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            paths = self._write_inputs(root, texts)
            paths["out"].mkdir(parents=True)  # 目录占位 → open('w') 抛 IsADirectoryError
            stderr, stdout = io.StringIO(), io.StringIO()
            with contextlib.redirect_stderr(stderr), contextlib.redirect_stdout(stdout):
                code = main(self._argv(paths))
            self.assertEqual(code, 1)
            self.assertIn("写出失败", stderr.getvalue())
            self.assertNotIn("输入非法", stderr.getvalue())
            self.assertEqual(stdout.getvalue(), "")


class TestCliDefaults(unittest.TestCase):
    """CLI 默认路径必须是组装前位置：CK3 早于阶段 6，`shared/` 那时还不存在。"""

    def test_defaults_point_at_temp_not_shared(self):
        from scripts.fullstack import validate_cross_track as script

        for name, value in (
            ("DEFAULT_PROJECT_SPEC_PATH", "temp/project-spec.json"),
            ("DEFAULT_FEATURE_SPEC_PATH", "temp/feature-spec.json"),
            ("DEFAULT_BOUND_INDEX_PATH", "temp/frontend-bound-index.json"),
            ("DEFAULT_CONTRACT_PATH", "temp/contract.json"),
            ("DEFAULT_DATA_MODEL_PATH", "temp/data-model.json"),
            ("DEFAULT_OUT_PATH", "temp/fullstack-cross-track.json"),
        ):
            self.assertEqual(getattr(script, name), value, name)
        self.assertNotIn("shared/", " ".join(
            getattr(script, name) for name in dir(script) if name.startswith("DEFAULT_")
        ))

    def test_docstring_example_uses_temp_paths(self):
        doc = (Path(__file__).resolve().parents[2] / "scripts" / "fullstack" /
               "validate_cross_track.py").read_text(encoding="utf-8")
        self.assertIn("--project-spec temp/project-spec.json", doc)
        self.assertIn("--contract temp/contract.json", doc)


class TestUnifiedReporterDoc(unittest.TestCase):
    """Task 5 agent 必须声明 temp/fullstack-cross-track.json 输入与 X 原样并入。"""

    def test_agent_doc_mentions_cross_track_input(self):
        doc = Path(__file__).resolve().parents[2] / "agents" / "shared" / "unified-reporter.md"
        text = doc.read_text(encoding="utf-8")
        self.assertIn("temp/fullstack-cross-track.json", text)
        self.assertIn("validate_cross_track.py", text)
        self.assertIn("原样并入", text)
        # 调用说明要能用默认值跑通（默认路径全部在 temp/）
        self.assertIn("默认读 `temp/` 下的组装前位置", text)


if __name__ == "__main__":
    unittest.main()
