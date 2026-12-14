#!/usr/bin/env python3
"""Contract Binder：把覆盖矩阵的页面动作绑定到契约端点，补全索引字段的 ``api`` 对象。

唯一产物是 ``temp/frontend-bound-index.json``，形状由
``references/shared/frontend-bound-index.md`` 定义：恰好五个顶层键
（``schemaVersion`` / ``source`` / ``pages`` / ``bindings`` / ``unbound``），
每个字段的 ``api`` 固定七个键。

设计要点：

- 端点真相只在 ``contract.json``：``operationId -> endpoint`` 索引同时收
  ``modules[<moduleId>].endpoints[]`` 与 ``modules.shared.endpoints[]``。
- 页面动作只来自 ``coverage-matrix.json`` 的 ``pages[].actions[]``，按
  ``(pageId, moduleId, actionId)`` 匹配，不重新解析 PRD。
- 字段与动作没有字段级链接：模块内每个字段绑定该模块**全部非 ``uncovered``
  且端点存在的动作**（按覆盖矩阵顺序），字段单个 ``api`` 只取其中第一条（稳定）。
- 契约字段只在所选端点的 ``response.fields`` DTO 里按 ``apiFieldName`` 精确查找；
  没有候选名或查不到 → 写「字段缺失」占位行（``apiType`` 占位，``confidence`` 取端点
  ``draft`` 或 ``unconfirmed``，见 frontend-bound-index §4.2），不做模糊猜测。
- 输出字节确定：``bindings`` / ``unbound`` 按文档键排序，页面/字段顺序原样保留，
  UTF-8、LF、两空格缩进、末尾换行。

CLI::

    python3 scripts/fullstack/bind_contract.py \\
        --index temp/indexer-enhanced.json \\
        --contract temp/contract.json \\
        --coverage temp/coverage-matrix.json \\
        --out temp/frontend-bound-index.json

退出码：``0`` 成功；``2`` 输入非法（文件缺失、JSON 非法、``contract.modules`` 缺失、
``source`` 出现绝对路径）。预期内的输入错误只打印一行中文提示，不抛 traceback。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

#: 产物 schema 版本
SCHEMA_VERSION = "1.0"

#: 标准调用的输入/输出路径（只用于默认值与 ``source`` 缺省值）
DEFAULT_INDEX_PATH = "temp/indexer-enhanced.json"
DEFAULT_CONTRACT_PATH = "temp/contract.json"
DEFAULT_COVERAGE_PATH = "temp/coverage-matrix.json"
DEFAULT_OUT_PATH = "temp/frontend-bound-index.json"

#: 占位串必须逐字一致（见 frontend-bound-index §4.2）
PLACEHOLDER_MISSING_ENDPOINT = "[待确认: contract-missing-endpoint]"
PLACEHOLDER_DRAFT = "[待确认: contract-draft]"

#: ``unbound.reason`` 唯一取值
UNBOUND_REASON = "contract-missing-endpoint"

#: 覆盖矩阵里表示「无端点」的动作状态
UNCOVERED_STATUS = "uncovered"

#: 共享模块保留键
SHARED_MODULE_KEY = "shared"

#: 端点 ``confidence`` 词表；非法值按 ``draft`` 保守降级，绝不提级
VALID_ENDPOINT_CONFIDENCE = ("high", "medium", "draft")
ENDPOINT_CONFIDENCE_FALLBACK = "draft"

#: 端点置信度达到这两档且字段命中契约时才写 ``bound``
BOUND_ENDPOINT_CONFIDENCE = ("high", "medium")

#: Windows 盘符绝对路径前缀（``C:`` / ``c:/``）；POSIX 根与 UNC 前缀另行判定
WINDOWS_ABSOLUTE_RE = re.compile(r"^[A-Za-z]:[\\/]")

#: ``api`` 七个键的固定顺序
API_KEYS = (
    "operationId",
    "endpoint",
    "apiFieldName",
    "apiType",
    "required",
    "confidence",
    "contractRef",
)


class InputError(Exception):
    """预期内的输入错误（缺文件、非法 JSON、结构非法）；CLI 映射为 exit 2。"""


# --------------------------------------------------------------------------
# 小型取值工具：输入一律当「可能不合规的 dict/list/str」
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


def _with_key(mapping: Dict[str, Any], key: str, value: Any) -> Dict[str, Any]:
    """覆盖 ``key`` 的值但保留其原有键位置；原本没有该键则追加到末尾。"""
    result: Dict[str, Any] = {}
    replaced = False
    for existing_key, existing_value in mapping.items():
        if existing_key == key:
            result[key] = value
            replaced = True
        else:
            result[existing_key] = existing_value
    if not replaced:
        result[key] = value
    return result


# --------------------------------------------------------------------------
# 契约侧索引
# --------------------------------------------------------------------------


def _module_keys(modules: Dict[str, Any]) -> List[str]:
    """契约模块键，保持 ``contract.json`` 的键顺序（含保留键 ``shared``）。"""
    return [key for key in modules if isinstance(key, str)]


def _schema_search_order(modules: Dict[str, Any], owner_key: str) -> List[str]:
    """DTO 查找顺序：端点所属模块 → ``shared`` → 其余模块按码点升序。

    先看端点自己的模块，再看共享 DTO，最后才是其他模块；顺序固定，
    同一份 ``contract.json`` 必得同一结果。
    """
    order: List[str] = []
    if owner_key in modules:
        order.append(owner_key)
    if SHARED_MODULE_KEY in modules and SHARED_MODULE_KEY not in order:
        order.append(SHARED_MODULE_KEY)
    order.extend(sorted(key for key in modules if key not in order))
    return order


def _endpoint_index(modules: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    """``operationId -> {endpoint, moduleKey, position}``，含 ``modules.shared``。"""
    index: Dict[str, Dict[str, Any]] = {}
    for module_key in _module_keys(modules):
        endpoints = _as_list(_as_dict(modules.get(module_key)).get("endpoints"))
        for position, endpoint in enumerate(endpoints):
            if not isinstance(endpoint, dict):
                continue
            operation_id = _text(endpoint.get("operationId"))
            if operation_id is None or operation_id in index:
                continue
            index[operation_id] = {
                "endpoint": endpoint,
                "moduleKey": module_key,
                "position": position,
            }
    return index


def _endpoint_ref(entry: Dict[str, Any]) -> str:
    """端点定位：``contract.modules.<moduleId>.endpoints[<i>]``。"""
    return "contract.modules.{module}.endpoints[{position}]".format(
        module=entry["moduleKey"], position=entry["position"]
    )


def _endpoint_label(entry: Dict[str, Any]) -> Optional[str]:
    """``"<METHOD> <path>"``；方法或路径缺失时写 ``None``（不猜）。"""
    endpoint = entry["endpoint"]
    method = _text(endpoint.get("method"))
    path = _text(endpoint.get("path"))
    if method is None or path is None:
        return None
    return f"{method} {path}"


def _endpoint_confidence(entry: Dict[str, Any]) -> str:
    """端点 ``confidence``；缺省或非法值保守降为 ``draft``。"""
    confidence = _text(entry["endpoint"].get("confidence"))
    if confidence in VALID_ENDPOINT_CONFIDENCE:
        return confidence
    return ENDPOINT_CONFIDENCE_FALLBACK


def _lookup_contract_field(
    modules: Dict[str, Any], entry: Dict[str, Any], api_field_name: Optional[str]
) -> Optional[Dict[str, Any]]:
    """在端点 ``response.fields`` 列出的 DTO 中按字段名精确定位契约字段。"""
    if api_field_name is None:
        return None
    dto_names = [
        name for name in _as_list(_as_dict(entry["endpoint"].get("response")).get("fields"))
        if isinstance(name, str) and name
    ]
    if not dto_names:
        return None
    for module_key in _schema_search_order(modules, entry["moduleKey"]):
        schemas = _as_dict(_as_dict(modules.get(module_key)).get("schemas"))
        for dto_name in dto_names:
            fields = _as_list(_as_dict(schemas.get(dto_name)).get("fields"))
            for position, field in enumerate(fields):
                if not isinstance(field, dict):
                    continue
                if _text(field.get("name")) != api_field_name:
                    continue
                return {
                    "moduleKey": module_key,
                    "dto": dto_name,
                    "position": position,
                    "field": field,
                }
    return None


def _field_ref(match: Dict[str, Any]) -> str:
    """字段定位：``contract.modules.<moduleId>.schemas.<DTO>.fields[<j>]``。"""
    return "contract.modules.{module}.schemas.{dto}.fields[{position}]".format(
        module=match["moduleKey"], dto=match["dto"], position=match["position"]
    )


# --------------------------------------------------------------------------
# 字段 api 与绑定记录
# --------------------------------------------------------------------------


def _ordered_api(values: Dict[str, Any]) -> Dict[str, Any]:
    """按 ``API_KEYS`` 固定七键顺序组装 ``api`` 对象。"""
    return {key: values[key] for key in API_KEYS}


def _missing_endpoint_api() -> Dict[str, Any]:
    """占位行：端点缺失 / 动作 ``uncovered``（§4.2 最后一行）。"""
    return _ordered_api({
        "operationId": None,
        "endpoint": None,
        "apiFieldName": None,
        "apiType": PLACEHOLDER_MISSING_ENDPOINT,
        "required": None,
        "confidence": "unconfirmed",
        "contractRef": None,
    })


def _resolve_api(
    modules: Dict[str, Any],
    entry: Dict[str, Any],
    candidate_field_name: Optional[str],
) -> Tuple[Dict[str, Any], bool]:
    """端点存在时的字段 ``api``；第二个返回值表示契约字段是否命中。

    字段缺失时按端点置信度分流（frontend-bound-index §4.2）：端点 ``draft`` 写
    ``confidence: draft``（第 2 行），其余端点写 ``confidence: unconfirmed``（第 3 行）；
    两行都写 ``[待确认: contract-draft]`` 占位与端点定位。
    """
    confidence = _endpoint_confidence(entry)
    operation_id = _text(entry["endpoint"].get("operationId"))
    endpoint_label = _endpoint_label(entry)
    match = _lookup_contract_field(modules, entry, candidate_field_name)
    if match is None:
        api = _ordered_api({
            "operationId": operation_id,
            "endpoint": endpoint_label,
            "apiFieldName": candidate_field_name,
            "apiType": PLACEHOLDER_DRAFT,
            "required": None,
            "confidence": "draft" if confidence == "draft" else "unconfirmed",
            "contractRef": _endpoint_ref(entry),
        })
        return api, False
    field = match["field"]
    api = _ordered_api({
        "operationId": operation_id,
        "endpoint": endpoint_label,
        "apiFieldName": _text(field.get("name")),
        "apiType": _text(field.get("type")) or PLACEHOLDER_DRAFT,
        "required": _bool_or_none(field.get("required")),
        "confidence": confidence,
        "contractRef": _field_ref(match),
    })
    return api, True


def _binding_record(
    page_id: str,
    module_id: str,
    field_label: str,
    action_id: str,
    entry: Dict[str, Any],
    contract_ref: str,
    matched: bool,
) -> Dict[str, Any]:
    """一条 ``bindings`` 记录；七键顺序与 §5 表格一致。"""
    confidence = _endpoint_confidence(entry)
    status = "bound" if matched and confidence in BOUND_ENDPOINT_CONFIDENCE else "draft"
    return {
        "pageId": page_id,
        "moduleId": module_id,
        "fieldLabel": field_label,
        "actionId": action_id,
        "operationId": _text(entry["endpoint"].get("operationId")) or "",
        "contractRef": contract_ref,
        "status": status,
    }


def _unbound_record(page_id: str, module_id: str, action_id: str) -> Dict[str, Any]:
    """一条 ``unbound`` 记录；四键顺序与 §6 表格一致。"""
    return {
        "pageId": page_id,
        "moduleId": module_id,
        "actionId": action_id,
        "reason": UNBOUND_REASON,
    }


# --------------------------------------------------------------------------
# 主流程
# --------------------------------------------------------------------------


def _is_absolute_path_text(value: str) -> bool:
    """字符串是否绝对路径：POSIX 根、Windows 盘符、UNC 前缀、``os.path.isabs`` 任一命中。"""
    if os.path.isabs(value):
        return True
    if value.startswith(("/", "\\", "\\\\")):
        return True
    return bool(WINDOWS_ABSOLUTE_RE.match(value))


def _source_block(source: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """``source`` 固定三键；缺省回落到标准调用的 ``temp/...`` 字面量。

    ``frontend-bound-index.md`` §2/§3 禁止绝对路径，因此任一路径为绝对路径时抛
    ``ValueError``（CLI 打印一行中文并退出 ``2``，不写产物）。
    """
    given = _as_dict(source)
    block = {
        "index": _text(given.get("index")) or DEFAULT_INDEX_PATH,
        "contract": _text(given.get("contract")) or DEFAULT_CONTRACT_PATH,
        "coverageMatrix": _text(given.get("coverageMatrix")) or DEFAULT_COVERAGE_PATH,
    }
    for key, value in block.items():
        if _is_absolute_path_text(value):
            raise ValueError(f"source.{key} 不得为绝对路径：{value}")
    return block


def _group_actions(coverage: Dict[str, Any]) -> Dict[Tuple[str, str], List[Dict[str, Any]]]:
    """按 ``(pageId, moduleId)`` 归组动作，保留覆盖矩阵内的原有顺序。"""
    grouped: Dict[Tuple[str, str], List[Dict[str, Any]]] = {}
    for page in _as_list(coverage.get("pages")):
        page_id = _text(_as_dict(page).get("pageId"))
        if page_id is None:
            continue
        for action in _as_list(_as_dict(page).get("actions")):
            module_id = _text(_as_dict(action).get("moduleId"))
            action_id = _text(_as_dict(action).get("actionId"))
            if module_id is None or action_id is None:
                continue
            grouped.setdefault((page_id, module_id), []).append(_as_dict(action))
    return grouped


def _classify_action(
    action: Dict[str, Any], endpoints: Dict[str, Dict[str, Any]]
) -> Optional[Dict[str, Any]]:
    """动作 → 端点条目；``uncovered`` 或端点查不到时返回 ``None``。"""
    if _text(action.get("status")) == UNCOVERED_STATUS:
        return None
    return endpoints.get(_text(action.get("endpointId")))


def bind_index(
    index: Dict[str, Any],
    contract: Dict[str, Any],
    coverage: Dict[str, Any],
    source: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """把覆盖矩阵的页面动作绑到契约端点，返回完整的 ``frontend-bound-index``。

    ``source`` 可覆盖输出里的三个输入路径（CLI 按原样传入）；缺省为标准
    ``temp/...`` 字面量。``contract`` 缺 ``modules`` 键时抛 ``ValueError``；
    ``source`` 任一路径为绝对路径时同样抛 ``ValueError``（先于任何产物写出）。
    """
    if not isinstance(contract, dict) or not isinstance(contract.get("modules"), dict):
        raise ValueError("contract.modules missing")
    if not isinstance(index, dict):
        raise ValueError("index root must be an object")
    if not isinstance(coverage, dict):
        raise ValueError("coverage root must be an object")

    # 先校验 source：绝对路径在组装页面之前就拒绝，保证不写产物。
    source_block = _source_block(source)

    modules = contract["modules"]
    endpoints = _endpoint_index(modules)
    grouped = _group_actions(coverage)

    out_pages: List[Dict[str, Any]] = []
    bindings: Dict[Tuple[str, str, str, str], Dict[str, Any]] = {}
    unbound: Dict[Tuple[str, str, str], Dict[str, Any]] = {}

    # 先按覆盖矩阵登记所有未绑定动作：动作 status 为 uncovered，或 endpointId
    # 在 contract 中找不到。同一 (pageId, moduleId, actionId) 只写一条。
    for page in _as_list(coverage.get("pages")):
        page_id = _text(_as_dict(page).get("pageId"))
        if page_id is None:
            continue
        for action in _as_list(_as_dict(page).get("actions")):
            action = _as_dict(action)
            module_id = _text(action.get("moduleId"))
            action_id = _text(action.get("actionId"))
            if module_id is None or action_id is None:
                continue
            if _classify_action(action, endpoints) is None:
                unbound.setdefault(
                    (page_id, module_id, action_id),
                    _unbound_record(page_id, module_id, action_id),
                )

    for page in _as_list(index.get("pages")):
        page = _as_dict(page)
        page_id = _text(page.get("pageId")) or ""
        new_modules: List[Dict[str, Any]] = []
        for module in _as_list(page.get("modules")):
            module = _as_dict(module)
            module_id = _text(module.get("moduleId")) or ""
            module_actions = grouped.get((page_id, module_id), [])
            # 模块内的可绑定动作：非 uncovered 且端点存在，保持覆盖矩阵顺序。
            eligible: List[Tuple[Dict[str, Any], Dict[str, Any]]] = []
            for action in module_actions:
                entry = _classify_action(action, endpoints)
                if entry is not None:
                    eligible.append((action, entry))

            new_fields: List[Dict[str, Any]] = []
            for field in _as_list(module.get("fields")):
                field = _as_dict(field)
                candidate = _text(_as_dict(field.get("api")).get("apiFieldName"))
                label = _text(field.get("label")) or ""
                new_field: Dict[str, Any] = dict(field)
                if not eligible:
                    new_field["api"] = _missing_endpoint_api()
                else:
                    # api 取覆盖顺序第一条可绑定动作；字段顺序与绑定记录都不重排。
                    resolved = [
                        (action, entry) + _resolve_api(modules, entry, candidate)
                        for action, entry in eligible
                    ]
                    new_field["api"] = resolved[0][2]
                    for action, _entry, api, matched in resolved:
                        action_id = _text(action.get("actionId")) or ""
                        key = (page_id, module_id, label, action_id)
                        if key in bindings:
                            continue
                        bindings[key] = _binding_record(
                            page_id,
                            module_id,
                            label,
                            action_id,
                            _entry,
                            api["contractRef"] or _endpoint_ref(_entry),
                            matched,
                        )
                new_fields.append(new_field)
            new_modules.append(_with_key(module, "fields", new_fields))
        out_pages.append(_with_key(page, "modules", new_modules))

    return {
        "schemaVersion": SCHEMA_VERSION,
        "source": source_block,
        "pages": out_pages,
        "bindings": sorted(
            bindings.values(),
            key=lambda record: (
                record["pageId"],
                record["moduleId"],
                record["fieldLabel"],
                record["actionId"],
            ),
        ),
        "unbound": sorted(
            unbound.values(),
            key=lambda record: (
                record["pageId"],
                record["moduleId"],
                record["actionId"],
            ),
        ),
    }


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


def _same_path(left: Path, right: Path) -> bool:
    """两个路径是否指向同一文件（尽力 resolve；不存在时退化为绝对路径比较）。"""
    try:
        return left.resolve() == right.resolve()
    except OSError:
        return left.absolute() == right.absolute()


def _write_json(path: Path, data: Dict[str, Any]) -> None:
    """整份组装后一次落盘：UTF-8、LF、两空格缩进、末尾换行。"""
    text = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="把覆盖矩阵的页面动作绑定到契约端点，产出 frontend-bound-index.json"
    )
    parser.add_argument("--index", default=DEFAULT_INDEX_PATH, help="indexer-enhanced.json 路径")
    parser.add_argument("--contract", default=DEFAULT_CONTRACT_PATH, help="contract.json 路径")
    parser.add_argument("--coverage", default=DEFAULT_COVERAGE_PATH, help="coverage-matrix.json 路径")
    parser.add_argument("--out", default=DEFAULT_OUT_PATH, help="frontend-bound-index.json 输出路径")
    args = parser.parse_args(list(argv) if argv is not None else None)

    index_path = Path(args.index)
    contract_path = Path(args.contract)
    coverage_path = Path(args.coverage)
    out_path = Path(args.out)
    try:
        # 输入只读：--out 指向任一输入文件时直接拒绝，避免覆盖契约/索引/矩阵。
        for guarded in (index_path, contract_path, coverage_path):
            if _same_path(out_path, guarded):
                raise InputError(f"--out 不得指向输入文件：{args.out}")
        index = _load_json(index_path, "--index")
        contract = _load_json(contract_path, "--contract")
        coverage = _load_json(coverage_path, "--coverage")
        bound = bind_index(
            index,
            contract,
            coverage,
            source={
                "index": args.index,
                "contract": args.contract,
                "coverageMatrix": args.coverage,
            },
        )
        _write_json(out_path, bound)
    except InputError as exc:
        print(f"输入非法：{exc}", file=sys.stderr)
        return 2
    except ValueError as exc:
        message = str(exc)
        if message == "contract.modules missing":
            message = "--contract 缺少 modules 键，请重跑 Contract Resolver"
        print(f"输入非法：{message}", file=sys.stderr)
        return 2
    except OSError as exc:
        print(f"写出失败：{out_path}（{exc}）", file=sys.stderr)
        return 1

    print(
        f"OK: 写出 {args.out}（bindings {len(bound['bindings'])} / "
        f"unbound {len(bound['unbound'])}）"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
