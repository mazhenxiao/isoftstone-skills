import contextlib
import io
import json
import os
import tempfile
import unittest
from pathlib import Path

from scripts.fullstack.bind_contract import bind_index, main

# frontend-bound-index §2 / §4.1 / §5 / §6 的固定键（顺序即文档顺序）
TOP_LEVEL_KEYS = ["schemaVersion", "source", "pages", "bindings", "unbound"]
API_KEYS = [
    "operationId",
    "endpoint",
    "apiFieldName",
    "apiType",
    "required",
    "confidence",
    "contractRef",
]
BINDING_KEYS = [
    "pageId",
    "moduleId",
    "fieldLabel",
    "actionId",
    "operationId",
    "contractRef",
    "status",
]

PLACEHOLDER_DRAFT = "[待确认: contract-draft]"
PLACEHOLDER_MISSING_ENDPOINT = "[待确认: contract-missing-endpoint]"


def endpoint(op="devicePage", method="GET", path="/system/device/page", confidence="high",
             response_fields=None):
    return {
        "operationId": op,
        "method": method,
        "path": path,
        "confidence": confidence,
        "request": {"query": [], "body": None},
        "response": {"wrapper": "AjaxResult", "fields": list(response_fields or [])},
    }


def dto_field(name="deviceName", type_="string", required=True):
    return {"name": name, "type": type_, "required": required}


def device_contract(confidence="high", fields=None):
    """单模块 device 的契约：一个端点 + 一个 DeviceVO。"""
    return {"modules": {"device": {
        "endpoints": [endpoint(confidence=confidence, response_fields=["DeviceVO"])],
        "schemas": {"DeviceVO": {"fields": list(fields or [dto_field()])}},
    }}}


def base_index():
    return {
        "pages": [{
            "pageId": "device-list",
            "pageName": "设备列表页",
            "modules": [{
                "moduleId": "device",
                "moduleName": "设备管理",
                "fields": [{"label": "设备名称", "component": "Input"}],
                "buttons": [{"name": "查询", "action": "query"}],
            }],
        }]
    }


def index_field(label, api_field_name=None):
    """索引字段；api_field_name 给定时带上候选名（feature-spec 侧）。"""
    field = {"label": label, "component": "Input"}
    if api_field_name is not None:
        field["api"] = {"apiFieldName": api_field_name}
    return field


def index_with(fields):
    index = base_index()
    index["pages"][0]["modules"][0]["fields"] = fields
    return index


def action(action_id, endpoint_id="devicePage", status="covered", module_id="device",
           path="/system/device/page"):
    return {
        "actionId": action_id,
        "actionName": action_id,
        "moduleId": module_id,
        "endpointId": endpoint_id,
        "method": "GET",
        "path": path,
        "status": status,
        "source": "api",
    }


def coverage_with(actions):
    return {
        "schemaVersion": "1.0",
        "pages": [{
            "pageId": "device-list",
            "pageName": "设备列表页",
            "actions": actions,
        }],
        "gaps": [],
    }


def base_coverage(status="covered", endpoint_id="devicePage"):
    return coverage_with([{
        "actionId": "device-list-query",
        "actionName": "查询",
        "moduleId": "device",
        "endpointId": endpoint_id,
        "method": "GET",
        "path": "/system/device/page",
        "status": status,
        "source": "api",
    }])


def field_api(out, position=0):
    return out["pages"][0]["modules"][0]["fields"][position]["api"]


class TestBindContract(unittest.TestCase):
    def test_covered_action_binds_endpoint(self):
        out = bind_index(
            index_with([index_field("设备名称", "deviceName")]),
            device_contract(),
            base_coverage(),
        )
        self.assertEqual(out["bindings"][0]["operationId"], "devicePage")
        self.assertEqual(out["bindings"][0]["status"], "bound")
        self.assertEqual(out["unbound"], [])

    def test_missing_endpoint_does_not_raise(self):
        contract = {"modules": {"device": {"endpoints": []}}}
        out = bind_index(base_index(), contract, base_coverage(status="uncovered", endpoint_id=None))
        self.assertEqual(out["unbound"][0]["reason"], "contract-missing-endpoint")
        self.assertEqual(out["pages"][0]["modules"][0]["fields"][0]["api"]["apiType"],
                         "[待确认: contract-missing-endpoint]")

    def test_invalid_contract_raises(self):
        with self.assertRaises(ValueError):
            bind_index(base_index(), {}, base_coverage())

    def test_output_is_deterministic(self):
        contract = {"modules": {"device": {"endpoints": [endpoint()]}}}
        a = json.dumps(bind_index(base_index(), contract, base_coverage()), sort_keys=True)
        b = json.dumps(bind_index(base_index(), contract, base_coverage()), sort_keys=True)
        self.assertEqual(a, b)

    def test_absolute_source_path_raises(self):
        contract = {"modules": {"device": {"endpoints": [endpoint()]}}}
        with self.assertRaises(ValueError):
            bind_index(
                base_index(),
                contract,
                base_coverage(),
                source={
                    "index": "/abs/index.json",
                    "contract": "temp/contract.json",
                    "coverageMatrix": "temp/coverage-matrix.json",
                },
            )

    # --- §4.2 逐行取值 ------------------------------------------------

    def test_endpoint_field_missing_writes_unconfirmed_placeholder(self):
        """§4.2 第 3 行：非 draft 端点 + 字段缺失 → unconfirmed + 端点定位。"""
        out = bind_index(
            index_with([index_field("设备名称", "remark")]),
            device_contract(),
            base_coverage(),
        )
        api = field_api(out)
        self.assertEqual(list(api), API_KEYS)
        self.assertEqual(api, {
            "operationId": "devicePage",
            "endpoint": "GET /system/device/page",
            "apiFieldName": "remark",
            "apiType": PLACEHOLDER_DRAFT,
            "required": None,
            "confidence": "unconfirmed",
            "contractRef": "contract.modules.device.endpoints[0]",
        })
        self.assertIsNone(api["required"])
        self.assertEqual(len(out["bindings"]), 1)
        self.assertEqual(out["bindings"][0]["status"], "draft")
        self.assertEqual(out["bindings"][0]["contractRef"],
                         "contract.modules.device.endpoints[0]")
        self.assertEqual(out["unbound"], [])

    def test_draft_endpoint_field_miss_keeps_draft_confidence(self):
        """§4.2 第 2 行：端点 draft 时字段缺失仍写 confidence= draft。"""
        out = bind_index(
            index_with([
                index_field("设备名称", "deviceName"),  # 命中契约
                index_field("设备编码", "remark"),      # 契约中缺失
            ]),
            device_contract(confidence="draft"),
            base_coverage(),
        )
        hit = field_api(out, 0)
        miss = field_api(out, 1)
        self.assertEqual(hit["confidence"], "draft")
        self.assertEqual(hit["apiType"], "string")
        self.assertEqual(hit["required"], True)
        self.assertEqual(hit["contractRef"],
                         "contract.modules.device.schemas.DeviceVO.fields[0]")
        self.assertEqual(miss["apiType"], PLACEHOLDER_DRAFT)
        self.assertEqual(miss["confidence"], "draft")
        self.assertIsNone(miss["required"])
        self.assertEqual(miss["contractRef"], "contract.modules.device.endpoints[0]")
        self.assertEqual([binding["status"] for binding in out["bindings"]],
                         ["draft", "draft"])

    def test_shared_endpoint_and_shared_schema_bind(self):
        contract = {"modules": {
            "device": {"endpoints": [], "schemas": {}},
            "shared": {
                "endpoints": [endpoint(op="dictDataList", path="/system/dict/data/list",
                                       response_fields=["DictDataVO"])],
                "schemas": {"DictDataVO": {"fields": [dto_field("dictLabel")]}},
            },
        }}
        out = bind_index(
            index_with([index_field("字典标签", "dictLabel")]),
            contract,
            coverage_with([action("device-list-query", endpoint_id="dictDataList",
                                  path="/system/dict/data/list")]),
        )
        api = field_api(out)
        self.assertEqual(api["operationId"], "dictDataList")
        self.assertEqual(api["endpoint"], "GET /system/dict/data/list")
        self.assertEqual(api["confidence"], "high")
        self.assertEqual(api["contractRef"],
                         "contract.modules.shared.schemas.DictDataVO.fields[0]")
        self.assertEqual(len(out["bindings"]), 1)
        self.assertEqual(out["bindings"][0]["contractRef"],
                         "contract.modules.shared.schemas.DictDataVO.fields[0]")
        self.assertEqual(out["bindings"][0]["status"], "bound")
        self.assertEqual(out["unbound"], [])

    # --- §5 / §6 形状、去重与排序 -------------------------------------

    def test_successful_field_match_emits_exact_shapes(self):
        """§4.2 第 1 行 / §5：高置信命中 → 七键 api + 七键 binding，status=bound。"""
        out = bind_index(
            index_with([index_field("设备名称", "deviceName")]),
            device_contract(),
            base_coverage(),
        )
        self.assertEqual(list(out), TOP_LEVEL_KEYS)
        self.assertEqual(out["schemaVersion"], "1.0")

        api = field_api(out)
        self.assertEqual(list(api), API_KEYS)
        self.assertEqual(api, {
            "operationId": "devicePage",
            "endpoint": "GET /system/device/page",
            "apiFieldName": "deviceName",
            "apiType": "string",
            "required": True,
            "confidence": "high",
            "contractRef": "contract.modules.device.schemas.DeviceVO.fields[0]",
        })

        self.assertEqual(len(out["bindings"]), 1)
        binding = out["bindings"][0]
        self.assertEqual(list(binding), BINDING_KEYS)
        self.assertEqual(binding, {
            "pageId": "device-list",
            "moduleId": "device",
            "fieldLabel": "设备名称",
            "actionId": "device-list-query",
            "operationId": "devicePage",
            "contractRef": "contract.modules.device.schemas.DeviceVO.fields[0]",
            "status": "bound",
        })
        self.assertEqual(out["unbound"], [])

    def test_duplicate_actions_deduped_and_bindings_sorted(self):
        """§5：同一 (pageId,moduleId,actionId) 只留一条；按四元组码点升序。"""
        contract = device_contract(fields=[dto_field("deviceName"), dto_field("deviceCode")])
        coverage = coverage_with([
            action("b-query"),
            action("b-query"),  # 覆盖矩阵重复行
            action("a-export"),
        ])
        out = bind_index(
            index_with([
                index_field("设备名称", "deviceName"),
                index_field("设备编码", "deviceCode"),
            ]),
            contract,
            coverage,
        )
        self.assertEqual(list(out), TOP_LEVEL_KEYS)
        self.assertEqual(
            [(binding["fieldLabel"], binding["actionId"]) for binding in out["bindings"]],
            [
                ("设备名称", "a-export"),
                ("设备名称", "b-query"),
                ("设备编码", "a-export"),
                ("设备编码", "b-query"),
            ],
        )
        self.assertEqual({binding["status"] for binding in out["bindings"]}, {"bound"})
        self.assertEqual(out["unbound"], [])

    # --- CLI 失败分级 ---------------------------------------------------

    def test_cli_invalid_input_exits_2_without_output(self):
        cases = {
            "missing-file": (None, json.dumps({"modules": {}}), json.dumps({"pages": []})),
            "invalid-json": (json.dumps({"pages": []}), "{not json",
                             json.dumps({"pages": []})),
        }
        argv = [
            "--index", "temp/indexer-enhanced.json",
            "--contract", "temp/contract.json",
            "--coverage", "temp/coverage-matrix.json",
            "--out", "temp/frontend-bound-index.json",
        ]
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "temp").mkdir()
            self.addCleanup(os.chdir, os.getcwd())
            os.chdir(root)
            for case, texts in cases.items():
                with self.subTest(case):
                    for name, text in zip(
                        ("indexer-enhanced.json", "contract.json", "coverage-matrix.json"),
                        texts,
                    ):
                        path = root / "temp" / name
                        if text is None:
                            if path.exists():
                                path.unlink()
                        else:
                            path.write_text(text, encoding="utf-8")
                    out_path = root / "temp" / "frontend-bound-index.json"
                    if out_path.exists():
                        out_path.unlink()
                    stderr = io.StringIO()
                    with contextlib.redirect_stderr(stderr):
                        code = main(argv)
                    self.assertEqual(code, 2)
                    self.assertFalse(out_path.exists())
                    self.assertIn("输入非法", stderr.getvalue())


if __name__ == "__main__":
    unittest.main()
