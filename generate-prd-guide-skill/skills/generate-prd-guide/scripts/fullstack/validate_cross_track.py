#!/usr/bin/env python3
"""跨轨校验 X01–X04：比较前端承载事实与 L0/L1/L2 输入，产出 finding 数组。

权威规则：``references/shared/cross-track-rules.md``（X01 §2、X02 §3、X03 §4、
X04 §5、形状与排序 §6）。只读输入，不改写任何文件；同一输入必得同一 findings。

核心接口 ``validate()`` 恰好接收五个 dict：``project_spec``、``feature_spec``、
``bound_index``、``contract``、``data_model``。

**X01 的 coverage-matrix 复检不在核心接口内**：coverage 不是 ``validate()`` 的
入参，端点存在性的唯一真相输入是 ``bound_index.bindings[].operationId``；
``coverage-matrix.json`` 中 ``covered`` 动作的 ``endpointId`` 复检是主会话可选的
附加步骤（见 unified-reporter 说明），本脚本不接收该文件，也不为此发明第二套真相。

**X01 按 ``bindings[i].moduleId`` 限定查找范围**（§2）：``moduleId`` 存在且是
``contract.modules`` 的键时，只查该模块 ``endpoints[]`` 与 ``contract.modules.shared.endpoints[]``；
``moduleId`` 存在但契约里没有该模块时**不并入其它模块**，视同端点缺失（P1，message 注明未知模块），
避免跨模块误归属被掩盖。只有 ``moduleId`` 键缺失或为 ``null`` 的历史/畸形索引才退化为全模块并集兜底。

CLI::

    python3 scripts/fullstack/validate_cross_track.py \\
        --project-spec temp/project-spec.json \\
        --feature-spec temp/feature-spec.json \\
        --bound-index temp/frontend-bound-index.json \\
        --contract temp/contract.json \\
        --data-model temp/data-model.json \\
        --out temp/fullstack-cross-track.json

默认值即上面这组**组装前**位置：本脚本在 Unified Reporter ⏸CK3 之前运行，那时 ``shared/``
还不存在（``shared/*.json`` 在阶段 6 由 Fullstack Assembler 复制）。要复核已组装交付时，
显式传 ``--project-spec/--feature-spec/--contract/--data-model`` 指向 ``shared/`` 同名文件。

退出码：``0`` 成功（写出 JSON 数组）；``2`` 输入非法（缺文件、非法 JSON、缺键、
结构非法）；``1`` 写盘失败。五个 ``--*`` 输入文件都是 agent 契约要求的必需入参，
任一**文件缺失或不可读**都是 exit 2；cross-track-rules §4 的「data-model 缺失退化为只查
project-spec」只适用于**已加载但缺 ``dictionaries`` 键的对象**（此时仍按未知字典报 P1），
不适用于缺 ``--data-model`` 文件本身。输出 UTF-8、LF、两空格缩进、末尾换行；不写时间戳与绝对路径。
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

#: 标准调用的输入/输出路径（只用于 CLI 默认值；一律是阶段 6 之前的 ``temp/`` 位置）
DEFAULT_PROJECT_SPEC_PATH = "temp/project-spec.json"
DEFAULT_FEATURE_SPEC_PATH = "temp/feature-spec.json"
DEFAULT_BOUND_INDEX_PATH = "temp/frontend-bound-index.json"
DEFAULT_CONTRACT_PATH = "temp/contract.json"
DEFAULT_DATA_MODEL_PATH = "temp/data-model.json"
DEFAULT_OUT_PATH = "temp/fullstack-cross-track.json"

#: 共享模块保留键（contract.modules.shared / project-spec.shared）
SHARED_MODULE_KEY = "shared"

#: 类型占位标记；含该前缀的 apiType/契约类型一律不参与 X02 类型比较（§3）
PLACEHOLDER_MARKER = "[待确认:"

#: X02 跳过的字段置信度（§3：占位与缺端点由 Binder / readiness 负责）
SKIP_CONFIDENCE = ("draft", "unconfirmed")

#: 字段定位 contractRef：``contract.modules.<moduleId>.schemas.<DTO>.fields[<j>]``
FIELD_REF_RE = re.compile(
    r"^contract\.modules\.([^.]+)\.schemas\.(.+)\.fields\[(\d+)\]$"
)


class InputError(Exception):
    """预期内的输入错误（缺文件、非法 JSON、缺键、结构非法）；CLI 映射为 exit 2。"""


# --------------------------------------------------------------------------
# 小型取值工具：输入一律当「可能不合规的 dict/list/str」处理
# --------------------------------------------------------------------------


def _as_dict(value: Any) -> Dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _as_list(value: Any) -> List[Any]:
    return value if isinstance(value, list) else []


def _text(value: Any) -> Optional[str]:
    """非空字符串原样返回，其余（含 ``None``、空串、数字）返回 ``None``。"""
    if isinstance(value, str) and value:
        return value
    return None


def _bool_or_none(value: Any) -> Optional[bool]:
    return value if isinstance(value, bool) else None


def _finding(rule: str, level: str, message: str, evidence: str) -> Dict[str, str]:
    """finding 恰好四键，键序固定 ``rule/level/message/evidence``。"""
    return {"rule": rule, "level": level, "message": message, "evidence": evidence}


# --------------------------------------------------------------------------
# X01：端点存在性
# --------------------------------------------------------------------------


def _contract_modules(contract: Dict[str, Any]) -> Dict[str, Any]:
    return _as_dict(contract.get("modules"))


def _endpoint_ids_in(contract: Dict[str, Any], module_key: str) -> set:
    """单个 ``contract.modules[<module_key>].endpoints[]`` 的 ``operationId`` 集合。

    ``contract.unassigned`` 永不被读取（§2：unassigned 不是已归属契约）。
    """
    module = _as_dict(_contract_modules(contract).get(module_key))
    known = set()
    for endpoint in _as_list(module.get("endpoints")):
        operation_id = _text(_as_dict(endpoint).get("operationId"))
        if operation_id is not None:
            known.add(operation_id)
    return known


def _all_endpoint_ids(contract: Dict[str, Any]) -> set:
    """全模块端点并集（含 ``shared``），仅供**缺 ``moduleId`` 键**的历史/畸形索引兜底。"""
    known = set()
    for module_key in _contract_modules(contract):
        known |= _endpoint_ids_in(contract, module_key)
    return known


def _binding_module_key(binding: Dict[str, Any]) -> Tuple[bool, str]:
    """返回 ``(是否带 moduleId, 规范化模块键)``。

    ``(False, "")`` 表示 ``moduleId`` 键缺失或为 ``null`` —— 只允许这种历史/畸形索引走并集兜底；
    空串与非字符串值算「存在但未知」，不得并入其它模块。
    """
    if "moduleId" not in binding or binding["moduleId"] is None:
        return False, ""
    value = binding["moduleId"]
    return True, value if isinstance(value, str) else ""


def _check_x01(bound_index: Dict[str, Any], contract: Dict[str, Any]) -> List[Dict[str, str]]:
    modules = _contract_modules(contract)
    shared_ids = _endpoint_ids_in(contract, SHARED_MODULE_KEY)
    union_ids: Optional[set] = None  # 惰性计算：只有缺 moduleId 的绑定才需要
    findings: List[Dict[str, str]] = []
    for position, binding in enumerate(_as_list(bound_index.get("bindings"))):
        binding = _as_dict(binding)
        operation_id = _text(binding.get("operationId"))
        if operation_id is None:
            continue  # 空/缺失 operationId 由 Binder 与 unbound 负责，不参与 X01
        has_module, module_key = _binding_module_key(binding)
        if not has_module:
            if union_ids is None:
                union_ids = _all_endpoint_ids(contract)
            if operation_id in union_ids:
                continue
            findings.append(_finding(
                "X01", "P1",
                f"前端绑定引用的端点 {operation_id} 不存在于 contract.json"
                "（该绑定缺少 moduleId，已按 contract.modules 端点并集兜底）",
                f"frontend-bound-index.bindings[{position}].operationId",
            ))
            continue
        known = set(shared_ids)  # §2：本模块端点 + shared 端点，仅此两处
        known_module = module_key in modules
        if known_module:
            known |= _endpoint_ids_in(contract, module_key)
        if operation_id in known:
            continue
        message = f"前端绑定引用的端点 {operation_id} 不存在于 contract.json"
        if not known_module:
            # 未知模块：不查其它模块，按端点缺失处理，并说明归属本身有问题（§2）
            message += (f"（绑定模块 {module_key} 不存在于 contract.modules）" if module_key
                        else "（绑定 moduleId 无效，不存在于 contract.modules）")
        findings.append(_finding("X01", "P1", message,
                                 f"frontend-bound-index.bindings[{position}].operationId"))
    return findings


# --------------------------------------------------------------------------
# X02：字段名 / 类型 / 必填性一致
# --------------------------------------------------------------------------


def _schema_search_order(modules: Dict[str, Any], module_id: Optional[str]) -> List[str]:
    """契约字段查找顺序（§3 定位第 2 步）：``contract.modules[<moduleId>].schemas`` →
    ``contract.modules.shared.schemas``。

    **绝不扫描其它模块键**：跨模块命中会把归属错误伪装成一致，归属问题由 X01/B 规则负责。
    """
    order: List[str] = []
    if module_id is not None and module_id in modules:
        order.append(module_id)
    if SHARED_MODULE_KEY in modules and SHARED_MODULE_KEY not in order:
        order.append(SHARED_MODULE_KEY)
    return order


def _resolve_field_ref(contract: Dict[str, Any], ref: Optional[str]) -> Optional[Dict[str, Any]]:
    """解析字段定位 contractRef；越界或路径不存在返回 ``None``（回退按名查找）。

    命中的字段即使是空对象 ``{}`` 也算解析成功：调用方必须按定位结果比较，不得因为
    「falsy」再回退到按名查找，否则同一字段会出现两套定位真相。
    """
    if ref is None:
        return None
    match = FIELD_REF_RE.match(ref)
    if match is None:
        return None
    module_key, dto, index = match.group(1), match.group(2), int(match.group(3))
    fields = _as_list(
        _as_dict(
            _as_dict(
                _as_dict(_as_dict(contract.get("modules")).get(module_key)).get("schemas")
            ).get(dto)
        ).get("fields")
    )
    if index < len(fields) and isinstance(fields[index], dict):
        return fields[index]
    return None


def _find_field_by_name(
    modules: Dict[str, Any], module_id: Optional[str], api_field_name: str
) -> Optional[Dict[str, Any]]:
    """按 §3 顺序（本模块 → ``shared``，不含其它模块）查找：DTO 键按码点升序，字段按数组顺序，
    取第一个 ``name`` 等于 ``apiFieldName`` 的字段。"""
    for module_key in _schema_search_order(modules, module_id):
        schemas = _as_dict(_as_dict(modules.get(module_key)).get("schemas"))
        for dto in sorted(key for key in schemas if isinstance(key, str)):
            for field in _as_list(_as_dict(schemas.get(dto)).get("fields")):
                if not isinstance(field, dict):
                    continue
                if _text(field.get("name")) == api_field_name:
                    return field
    return None


def _comparable_type(value: Optional[str]) -> Optional[str]:
    """可比较的类型：非空、不含占位标记；否则 ``None``（跳过该维度）。"""
    if value is None or PLACEHOLDER_MARKER in value:
        return None
    return value


def _mismatch_dimensions(api: Dict[str, Any], field: Dict[str, Any]) -> List[str]:
    """返回该字段全部不一致维度的描述；空列表表示一致。"""
    dims: List[str] = []
    api_field_name = _text(api.get("apiFieldName"))
    contract_name = _text(field.get("name"))
    if contract_name is not None and api_field_name is not None and contract_name != api_field_name:
        dims.append(f"字段名不一致：契约 {contract_name}，前端 {api_field_name}")

    api_type = _comparable_type(_text(api.get("apiType")))
    contract_type = _comparable_type(_text(field.get("type")))
    if (api_type is not None and contract_type is not None
            and api_type.strip().lower() != contract_type.strip().lower()):
        dims.append(f"类型不一致：契约 {_text(field.get('type'))}，前端 {_text(api.get('apiType'))}")

    contract_required = _bool_or_none(field.get("required"))
    api_required = _bool_or_none(api.get("required"))
    if (contract_required is not None and api_required is not None
            and contract_required != api_required):
        dims.append(
            f"必填性不一致：契约 {'必填' if contract_required else '非必填'}，"
            f"前端 {'必填' if api_required else '非必填'}"
        )
    return dims


def _check_x02(bound_index: Dict[str, Any], contract: Dict[str, Any]) -> List[Dict[str, str]]:
    modules = _as_dict(contract.get("modules"))
    findings: List[Dict[str, str]] = []
    for page_index, page in enumerate(_as_list(bound_index.get("pages"))):
        for module_index, module in enumerate(_as_list(_as_dict(page).get("modules"))):
            module = _as_dict(module)
            module_id = _text(module.get("moduleId"))
            for field_index, field in enumerate(_as_list(module.get("fields"))):
                field = _as_dict(field)
                api = field.get("api")
                if not isinstance(api, dict):
                    continue  # 无 api 对象 → 跳过
                api_field_name = _text(api.get("apiFieldName"))
                if api_field_name is None:
                    continue  # apiFieldName 为 null → 跳过
                if _text(api.get("confidence")) in SKIP_CONFIDENCE:
                    continue  # draft / unconfirmed → 跳过
                evidence = (
                    f"frontend-bound-index.pages[{page_index}]"
                    f".modules[{module_index}].fields[{field_index}].api"
                )
                label = _text(field.get("label")) or api_field_name
                # 定位：优先可解析的字段级 contractRef（解析成功即用，含空对象），
                # 只有解析不了/越界才按名查找（§3）。
                resolved = _resolve_field_ref(contract, _text(api.get("contractRef")))
                contract_field = resolved if resolved is not None else _find_field_by_name(
                    modules, module_id, api_field_name)
                if contract_field is None:
                    findings.append(_finding(
                        "X02", "P1",
                        f"字段「{label}」apiFieldName「{api_field_name}」契约中找不到字段",
                        evidence,
                    ))
                    continue
                dims = _mismatch_dimensions(api, contract_field)
                if dims:
                    # 同一字段多维度不一致合并为一条 P0（§3）。
                    findings.append(_finding(
                        "X02", "P0", f"字段「{label}」" + "；".join(dims), evidence
                    ))
    return findings


# --------------------------------------------------------------------------
# X03：字典编码存在性
# --------------------------------------------------------------------------


def _dict_codes_from(entries: List[Any]) -> set:
    """字典清单既可能是字符串，也可能是含 ``dictCode`` 的对象；其余忽略。"""
    codes = set()
    for entry in entries:
        if isinstance(entry, str) and entry:
            codes.add(entry)
        elif isinstance(entry, dict):
            code = _text(entry.get("dictCode"))
            if code is not None:
                codes.add(code)
    return codes


def _known_dict_codes(project_spec: Dict[str, Any], data_model: Dict[str, Any]) -> set:
    """data-model 与 L0（project-spec 模块级 + shared）的 dictCode 全集。

    已加载的 ``data_model`` 对象没有 ``dictionaries`` 键时退化为只查 project-spec；
    仍找不到即报 X03，不得放行（§4）。CLI 层「``--data-model`` 文件不存在」不在此降级范围，
    属必需入参缺失 → exit 2。
    """
    codes = _dict_codes_from(_as_list(data_model.get("dictionaries")))
    for module in _as_list(project_spec.get("modules")):
        codes |= _dict_codes_from(_as_list(_as_dict(module).get("dictionaries")))
    codes |= _dict_codes_from(_as_list(_as_dict(project_spec.get("shared")).get("dictionaries")))
    return codes


def _check_x03(
    project_spec: Dict[str, Any],
    feature_spec: Dict[str, Any],
    data_model: Dict[str, Any],
) -> List[Dict[str, str]]:
    known = _known_dict_codes(project_spec, data_model)
    findings: List[Dict[str, str]] = []
    for page_index, page in enumerate(_as_list(feature_spec.get("pages"))):
        for module_index, module in enumerate(_as_list(_as_dict(page).get("modules"))):
            for field_index, field in enumerate(_as_list(_as_dict(module).get("fields"))):
                field = _as_dict(field)
                dict_code = _text(field.get("dictCode"))
                if dict_code is None:
                    continue  # null / 空字符串跳过
                if dict_code in known:
                    continue
                label = _text(field.get("label")) or dict_code
                findings.append(_finding(
                    "X03", "P1",
                    f"字段「{label}」引用的字典 {dict_code} 不存在于 data-model.json 或 L0 字典表",
                    f"feature-spec.pages[{page_index}].modules[{module_index}]"
                    f".fields[{field_index}].dictCode",
                ))
    return findings


# --------------------------------------------------------------------------
# X04：模块存在性
# --------------------------------------------------------------------------


def _check_x04(project_spec: Dict[str, Any], feature_spec: Dict[str, Any]) -> List[Dict[str, str]]:
    known = {
        module_id
        for module_id in (
            _text(_as_dict(module).get("moduleId")) for module in _as_list(project_spec.get("modules"))
        )
        if module_id is not None
    }
    findings: List[Dict[str, str]] = []
    seen: set = set()
    for page_index, page in enumerate(_as_list(feature_spec.get("pages"))):
        for module_index, module in enumerate(_as_list(_as_dict(page).get("modules"))):
            module_id = _text(_as_dict(module).get("moduleId"))
            if module_id is None or module_id in known:
                continue  # 只校验存在性；缺失 moduleId 属结构问题，不归 X04
            if module_id in seen:
                continue  # 同一模块只产一条 X04（§6）
            seen.add(module_id)
            findings.append(_finding(
                "X04", "P1",
                f"feature-spec 模块 {module_id} 不存在于 project-spec.modules",
                f"feature-spec.pages[{page_index}].modules[{module_index}].moduleId",
            ))
    return findings


# --------------------------------------------------------------------------
# finding 形状、去重与排序（§6）
# --------------------------------------------------------------------------


def dedupe_sort(findings: List[Dict[str, str]]) -> List[Dict[str, str]]:
    """按 ``(rule, evidence, message)`` 去重（保留首条），再按
    ``(level, rule, evidence, message)`` 码点升序稳定排序。"""
    unique: Dict[Tuple[str, str, str], Dict[str, str]] = {}
    for finding in findings:
        key = (finding["rule"], finding["evidence"], finding["message"])
        unique.setdefault(key, finding)
    return sorted(unique.values(), key=lambda f: (f["level"], f["rule"], f["evidence"], f["message"]))


# --------------------------------------------------------------------------
# 主入口
# --------------------------------------------------------------------------


def validate(
    project_spec: dict,
    feature_spec: dict,
    bound_index: dict,
    contract: dict,
    data_model: dict,
) -> List[Dict[str, str]]:
    """跨轨校验 X01–X04，返回四键 finding 列表（去重 + 排序）。

    只读输入；``bound_index.bindings[].operationId`` 是 X01 的唯一端点真相输入，
    coverage-matrix 复检为可选附加步骤，不在本核心接口内（见模块 docstring）。
    """
    project_spec = _as_dict(project_spec)
    feature_spec = _as_dict(feature_spec)
    bound_index = _as_dict(bound_index)
    contract = _as_dict(contract)
    data_model = _as_dict(data_model)

    findings: List[Dict[str, str]] = []
    findings.extend(_check_x01(bound_index, contract))
    findings.extend(_check_x02(bound_index, contract))
    findings.extend(_check_x03(project_spec, feature_spec, data_model))
    findings.extend(_check_x04(project_spec, feature_spec))
    return dedupe_sort(findings)


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------


def _load_json(path: Path, label: str) -> Dict[str, Any]:
    """读 JSON 对象；缺文件/读失败/非法 JSON/顶层非对象 → ``InputError``。"""
    if not path.is_file():
        raise InputError(f"{label} 文件不存在：{path}")
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise InputError(f"{label} 无法读取：{path}（{exc}）") from None
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise InputError(f"{label} 不是合法 JSON：{path}（{exc}）") from None
    if not isinstance(data, dict):
        raise InputError(f"{label} 顶层必须是 JSON 对象：{path}")
    return data


def _require_list(data: Dict[str, Any], key: str, label: str) -> None:
    if key not in data:
        raise InputError(f"{label} 缺少必需键 {key}")
    if not isinstance(data[key], list):
        raise InputError(f"{label}.{key} 必须是数组")


def _check_structure(project_spec: Dict, feature_spec: Dict, bound_index: Dict,
                     contract: Dict, data_model: Dict) -> None:
    """缺键 / 非法结构 → ``InputError``（exit 2）。五个输入文件本身都是必需入参，
    缺任一文件在 ``_load_json`` 阶段就 exit 2；``data_model`` 允许是**已加载但缺
    ``dictionaries`` 键**的对象（X03 退化为只查 project-spec），但键存在时必须是数组。"""
    _require_list(project_spec, "modules", "--project-spec")
    _require_list(feature_spec, "pages", "--feature-spec")
    _require_list(bound_index, "pages", "--bound-index")
    _require_list(bound_index, "bindings", "--bound-index")
    if "modules" not in contract:
        raise InputError("--contract 缺少必需键 modules，请重跑 Contract Resolver")
    if not isinstance(contract["modules"], dict):
        raise InputError("--contract.modules 必须是对象")
    if "dictionaries" in data_model and not isinstance(data_model["dictionaries"], list):
        raise InputError("--data-model.dictionaries 必须是数组")


def _same_path(left: Path, right: Path) -> bool:
    try:
        return left.resolve() == right.resolve()
    except OSError:
        return left.absolute() == right.absolute()


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="跨轨校验 X01–X04，产出 finding 数组 JSON")
    parser.add_argument("--project-spec", default=DEFAULT_PROJECT_SPEC_PATH)
    parser.add_argument("--feature-spec", default=DEFAULT_FEATURE_SPEC_PATH)
    parser.add_argument("--bound-index", default=DEFAULT_BOUND_INDEX_PATH)
    parser.add_argument("--contract", default=DEFAULT_CONTRACT_PATH)
    parser.add_argument("--data-model", default=DEFAULT_DATA_MODEL_PATH)
    parser.add_argument("--out", default=DEFAULT_OUT_PATH, help="findings JSON 输出路径")
    args = parser.parse_args(list(argv) if argv is not None else None)

    input_paths = {
        "--project-spec": Path(args.project_spec),
        "--feature-spec": Path(args.feature_spec),
        "--bound-index": Path(args.bound_index),
        "--contract": Path(args.contract),
        "--data-model": Path(args.data_model),
    }
    out_path = Path(args.out)
    try:
        # 输入只读：--out 指向任一输入文件时直接拒绝。
        for label, guarded in input_paths.items():
            if _same_path(out_path, guarded):
                raise InputError(f"--out 不得指向输入文件：{args.out}（{label}）")
        project_spec = _load_json(input_paths["--project-spec"], "--project-spec")
        feature_spec = _load_json(input_paths["--feature-spec"], "--feature-spec")
        bound_index = _load_json(input_paths["--bound-index"], "--bound-index")
        contract = _load_json(input_paths["--contract"], "--contract")
        data_model = _load_json(input_paths["--data-model"], "--data-model")
        _check_structure(project_spec, feature_spec, bound_index, contract, data_model)
        findings = validate(project_spec, feature_spec, bound_index, contract, data_model)
    except InputError as exc:
        print(f"输入非法：{exc}", file=sys.stderr)
        return 2

    text = json.dumps(findings, ensure_ascii=False, indent=2) + "\n"
    try:
        out_path.parent.mkdir(parents=True, exist_ok=True)
        with out_path.open("w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
    except OSError as exc:
        print(f"写出失败：{args.out}（{exc}）", file=sys.stderr)
        return 1

    print(f"OK: 写出 {args.out}（findings {len(findings)}）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
