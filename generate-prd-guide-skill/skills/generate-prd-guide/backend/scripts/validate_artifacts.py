#!/usr/bin/env python3
"""generate-backend-guide 机械校验规则（B09 / B16 / B17 / B18 / B19 / B20）。

只做机械判断，不做语义裁决：端点/表/字典/权限是否重复、模块依赖是否有环、手写 SQL 是否含
未白名单的 ``${}`` 拼接。语义规则（B01-B08、B10-B15、B21-B25）由 Validator 子代理按
``references/backend-validation-rules.md`` 执行。

B09 的输入有两种：``--sql`` 直接给的 SQL/XML 文件，以及 ``--markdown`` 里 info string 首个
token 为 ``sql`` / ``xml`` 的围栏代码块（大小写不敏感，递归遍历目录）。Markdown 围栏的
``evidence`` 写成 ``<path>#L<start>-L<end>``（围栏正文的 1-based 行号区间），便于回原文定位。
``--markdown`` 的任一目标 stat 失败或目录列举被拒（``PermissionError``）都算用法错误
（exit 2），不做部分成功；目录遍历用显式 ``os.walk(onerror=...)``，避免 ``Path.rglob``
静默吞掉列举错误。

Finding 固定四键 ``{"rule", "level", "message", "evidence"}``，``level`` 由规则表决定
（六条机械规则都是 P0）。``collect_findings`` 汇总后按 ``(rule, evidence, message)`` 排序，
同一输入永远得到同一顺序。

CLI 全部输入可选；缺哪个输入就跳过它对应的规则（不报错、不猜）。输出
``{"findings": [...], "counts": {"P0": n, "P1": n, "P2": n}}``，**有 findings 也 exit 0**：
是否暂停由调用方（Validator）按 readiness 决定。输入不可读或不是合法 JSON 属于用法错误
（exit 2 + stderr 说明），不是 finding。

用法::

    python3 scripts/validate_artifacts.py \
      --project-spec temp/project-spec.json \
      --contract temp/contract.json \
      --data-model temp/data-model.json \
      --sql path/to/SomethingMapper.xml \
      --markdown temp/acceptance/out \
      --out temp/machine-findings.json
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path
from typing import Dict, Iterable, Iterator, List, Optional, Sequence, Tuple

#: 规则 → 级别。六条机械规则全部是 P0（设计 §13）。
LEVEL_BY_RULE: Dict[str, str] = {
    "B09": "P0",
    "B16": "P0",
    "B17": "P0",
    "B18": "P0",
    "B19": "P0",
    "B20": "P0",
}

#: 级别展示顺序
LEVELS: Tuple[str, ...] = ("P0", "P1", "P2")

#: ``${}`` 白名单（B09）：只允许数据权限片段，三种写法等价——``${q.params.dataScope}``、
#: ``${params.dataScope}``、``${<简单标识符>.params.dataScope}``。裸写形式必须允许，
#: 故标识符段整体可选（设计 §13.4 的散文口径，比计划里更窄的正则更宽松）。
DATA_SCOPE_WHITELIST = re.compile(r"^\$\{\s*(?:[A-Za-z_]\w*\.)?params\.dataScope\s*\}$")

#: SQL / XML 中的 ``${...}`` 片段
DOLLAR_PLACEHOLDER = re.compile(r"\$\{[^}]*\}")

#: ``--markdown`` 目录遍历时认的扩展名
MARKDOWN_SUFFIXES: Tuple[str, ...] = (".md", ".markdown")

#: Markdown 围栏中参与 B09 的 info string 首 token（小写比较）
FENCE_LANGUAGES: Tuple[str, ...] = ("sql", "xml")

#: 围栏起始行（允许 0-3 空格缩进）
_FENCE_OPEN = re.compile(r"^[ \t]{0,3}(?P<fence>`{3,}|~{3,})(?P<info>.*)$")

#: 围栏结束行（与起始标记同字符且不短于它）
_FENCE_CLOSE = re.compile(r"^[ \t]{0,3}(?P<fence>`{3,}|~{3,})[ \t]*$")


class UsageError(Exception):
    """输入不可读 / 不是合法 JSON / 顶层类型不符——用法错误，不是 finding。"""


def _finding(rule: str, message: str, evidence: str) -> dict:
    """构造固定四键 finding。"""
    return {
        "rule": rule,
        "level": LEVEL_BY_RULE[rule],
        "message": message,
        "evidence": evidence,
    }


def _sorted(findings: Iterable[dict]) -> List[dict]:
    """按 ``(rule, evidence, message)`` 排序，保证同一输入顺序稳定。"""
    return sorted(
        findings, key=lambda f: (f["rule"], f["evidence"], f["message"])
    )


def _as_dict(value) -> dict:
    return value if isinstance(value, dict) else {}


def _as_list(value) -> list:
    return value if isinstance(value, list) else []


def _clean(value) -> str:
    return value.strip() if isinstance(value, str) else ""


def _iter_endpoints(contract: dict) -> List[Tuple[str, dict]]:
    """按文件顺序产出 ``(点分定位, 端点对象)``，覆盖模块端点与 ``unassigned``。

    定位串是证据路径，如 ``contract.modules.device.endpoints[0]``、
    ``contract.unassigned[1]``。
    """
    entries: List[Tuple[str, dict]] = []
    for module_id, shard in _as_dict(contract.get("modules")).items():
        for index, endpoint in enumerate(_as_list(_as_dict(shard).get("endpoints"))):
            entries.append(
                (f"contract.modules.{module_id}.endpoints[{index}]", _as_dict(endpoint))
            )
    for index, endpoint in enumerate(_as_list(contract.get("unassigned"))):
        entries.append((f"contract.unassigned[{index}]", _as_dict(endpoint)))
    return entries


def check_endpoint_ownership(contract: dict) -> List[dict]:
    """B16：每个端点只归属一个模块，或显式 ``shared``。

    以 ``(method.upper(), path)`` 与 ``operationId`` 双键查重；一个端点只要在任一键上与别的
    端点相同就算重复（两键在同一个重复簇里只报一条 finding）。整簇都是 ``shared: true``
    时放行——共享端点本来就该被多个模块引用。``unassigned`` 与模块端点重复同样报 B16。

    ``evidence`` 取簇内码序最小的那处定位（点分路径）；``message`` 列出该簇命中的全部重复键
    （``route {method} {path}`` / ``operationId {id}``）与全部定位，不只报第一个端点。
    """
    entries = _iter_endpoints(_as_dict(contract))
    if not entries:
        return []

    parent = list(range(len(entries)))

    def find(index: int) -> int:
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    def union(left: int, right: int) -> None:
        a, b = find(left), find(right)
        if a != b:
            parent[max(a, b)] = min(a, b)

    buckets: Dict[Tuple[str, str, str], List[int]] = {}
    for index, (_, endpoint) in enumerate(entries):
        method = _clean(endpoint.get("method")).upper()
        path = _clean(endpoint.get("path"))
        if method or path:
            buckets.setdefault(("route", method, path), []).append(index)
        operation_id = _clean(endpoint.get("operationId"))
        if operation_id:
            buckets.setdefault(("operationId", operation_id, ""), []).append(index)

    for indices in buckets.values():
        for other in indices[1:]:
            union(indices[0], other)

    clusters: Dict[int, List[int]] = {}
    for index in range(len(entries)):
        clusters.setdefault(find(index), []).append(index)

    findings: List[dict] = []
    for indices in clusters.values():
        if len(indices) < 2:
            continue
        if all(bool(entries[index][1].get("shared")) for index in indices):
            continue
        members = set(indices)
        duplicate_keys = sorted(
            {
                f"route {key[1]} {key[2]}"
                if key[0] == "route"
                else f"operationId {key[1]}"
                for key, key_indices in buckets.items()
                if len(key_indices) > 1 and key_indices[0] in members
            }
        )
        locations = sorted(entries[index][0] for index in indices)
        findings.append(
            _finding(
                "B16",
                "端点重复归属：重复键 {keys} 共 {n} 处（{locs}）；"
                "每个端点只能归属一个模块，共享端点必须放 modules.shared 并标 shared: true".format(
                    keys="、".join(duplicate_keys) or "?",
                    n=len(locations),
                    locs=", ".join(locations),
                ),
                locations[0],
            )
        )
    return _sorted(findings)


def check_table_ownership(data_model: dict) -> List[dict]:
    """B17：同一张表只定义一次；共享表只引用不重建。

    同一 ``tableName`` 出现两次及以上报一条 finding（复用表应只有一条 ``reuse: existing``
    记录，其他模块只引用不重建）。
    """
    positions: Dict[str, List[int]] = {}
    for index, table in enumerate(_as_list(_as_dict(data_model).get("tables"))):
        name = _clean(_as_dict(table).get("tableName"))
        if name:
            positions.setdefault(name, []).append(index)

    findings: List[dict] = []
    for name, indexes in positions.items():
        if len(indexes) < 2:
            continue
        owners = [
            _clean(_as_dict(_as_list(_as_dict(data_model).get("tables"))[index]).get("ownerModule"))
            or "?"
            for index in indexes
        ]
        findings.append(
            _finding(
                "B17",
                "表 {name} 被定义了 {n} 次（ownerModule: {owners}）；"
                "同一张表只允许一条定义，复用表只引用不重建".format(
                    name=name, n=len(indexes), owners=", ".join(owners)
                ),
                f"data_model.tables[{indexes[0]}]",
            )
        )
    return _sorted(findings)


def check_dictionary_uniqueness(data_model: dict) -> List[dict]:
    """B18：同一 ``dictCode`` 只定义一次；跨模块共享只保留一条 ``ownerModule: "shared"``。"""
    positions: Dict[str, List[int]] = {}
    dictionaries = _as_list(_as_dict(data_model).get("dictionaries"))
    for index, entry in enumerate(dictionaries):
        code = _clean(_as_dict(entry).get("dictCode"))
        if code:
            positions.setdefault(code, []).append(index)

    findings: List[dict] = []
    for code, indexes in positions.items():
        if len(indexes) < 2:
            continue
        owners = [
            _clean(_as_dict(dictionaries[index]).get("ownerModule")) or "?" for index in indexes
        ]
        findings.append(
            _finding(
                "B18",
                "字典 {code} 被定义了 {n} 次（ownerModule: {owners}）；"
                "跨模块共享的字典只保留一条并标 ownerModule: shared".format(
                    code=code, n=len(indexes), owners=", ".join(owners)
                ),
                f"data_model.dictionaries[{indexes[0]}]",
            )
        )
    return _sorted(findings)


def check_permission_conflicts(data_model: dict) -> List[dict]:
    """B19：权限点无重复、``menuId`` 不复用；命名空间一致性由 Validator 语义检查。

    重复 ``perm`` 报一条 finding；重复的非 ``null`` ``menuId`` 报一条 finding。
    ``menuId: null`` 是正常取值（渲染时按基数 900500 分配新菜单号），重复的 ``null``
    一律忽略。
    """
    permissions = _as_list(_as_dict(data_model).get("permissions"))
    by_perm: Dict[str, List[int]] = {}
    by_menu: Dict[int, List[int]] = {}
    for index, entry in enumerate(permissions):
        entry = _as_dict(entry)
        perm = _clean(entry.get("perm"))
        if perm:
            by_perm.setdefault(perm, []).append(index)
        menu_id = entry.get("menuId")
        if isinstance(menu_id, int) and not isinstance(menu_id, bool):
            by_menu.setdefault(menu_id, []).append(index)

    findings: List[dict] = []
    for perm, indexes in by_perm.items():
        if len(indexes) < 2:
            continue
        owners = [
            _clean(_as_dict(permissions[index]).get("ownerModule")) or "?" for index in indexes
        ]
        findings.append(
            _finding(
                "B19",
                "权限点 {perm} 被定义了 {n} 次（ownerModule: {owners}）；"
                "同一权限点全项目只允许一条，跨模块共用写 ownerModule: shared".format(
                    perm=perm, n=len(indexes), owners=", ".join(owners)
                ),
                f"data_model.permissions[{indexes[0]}]",
            )
        )
    for menu_id, indexes in by_menu.items():
        if len(indexes) < 2:
            continue
        perms = [
            _clean(_as_dict(permissions[index]).get("perm")) or "?" for index in indexes
        ]
        findings.append(
            _finding(
                "B19",
                "menuId {menu} 被 {n} 个权限点复用（perm: {perms}）；"
                "每个 sys_menu 种子行只能承载一个权限点".format(
                    menu=menu_id, n=len(indexes), perms=", ".join(perms)
                ),
                f"data_model.permissions[{indexes[0]}].menuId",
            )
        )
    return _sorted(findings)


def _canonical_cycle(cycle: Sequence[str]) -> Tuple[str, ...]:
    """把环旋转到码序最小的 ``moduleId`` 开头，便于去重。"""
    smallest = min(range(len(cycle)), key=lambda i: cycle[i])
    return tuple(cycle[smallest:]) + tuple(cycle[:smallest])


def check_dependency_cycles(project_spec: dict) -> List[dict]:
    """B20：模块依赖无环。

    DFS 三色标记遍历 ``modules[*].dependsOn``，发现回边时截取环路径；环先旋转到码序最小的
    ``moduleId`` 开头再去重，因此同一环只报一条 finding。指向未知 ``moduleId`` 的依赖忽略
    （归 Host 语义检查）。
    """
    deps: Dict[str, List[str]] = {}
    for entry in _as_list(_as_dict(project_spec).get("modules")):
        module_id = _clean(_as_dict(entry).get("moduleId"))
        if not module_id:
            continue
        targets = deps.setdefault(module_id, [])
        for target in _as_list(_as_dict(entry).get("dependsOn")):
            target = _clean(target)
            if target and target not in targets:
                targets.append(target)

    known = set(deps)
    for module_id in deps:
        deps[module_id] = [target for target in deps[module_id] if target in known]

    WHITE, GREY, BLACK = 0, 1, 2
    color: Dict[str, int] = {module_id: WHITE for module_id in deps}
    path: List[str] = []
    cycles: Dict[Tuple[str, ...], None] = {}

    def visit(node: str) -> None:
        color[node] = GREY
        path.append(node)
        for target in sorted(deps[node]):
            if color[target] == GREY:
                start = path.index(target)
                cycles.setdefault(_canonical_cycle(path[start:]), None)
            elif color[target] == WHITE:
                visit(target)
        path.pop()
        color[node] = BLACK

    for node in sorted(deps):
        if color[node] == WHITE:
            visit(node)

    findings: List[dict] = []
    for cycle in cycles:
        findings.append(
            _finding(
                "B20",
                "模块依赖成环：{path}；dependsOn 必须是有向无环图，先把共享能力下沉到 shared"
                " 或拆出独立模块再重跑 Project Planner".format(
                    path=" → ".join(cycle + (cycle[0],))
                ),
                f"project_spec.modules.{cycle[0]}.dependsOn",
            )
        )
    return _sorted(findings)


def check_dollar_placeholders(sql: str) -> List[dict]:
    """B09：手写 SQL 不得含未白名单的 ``${}`` 拼接。

    只允许数据权限片段：``${q.params.dataScope}``、``${params.dataScope}``、
    ``${<简单标识符>.params.dataScope}``（正则见 ``DATA_SCOPE_WHITELIST``）。
    其余 ``${...}`` 一律 P0；每个**不同**的越权字面量报一条 finding。
    """
    findings: List[dict] = []
    for literal in sorted(set(DOLLAR_PLACEHOLDER.findall(sql or ""))):
        if DATA_SCOPE_WHITELIST.match(literal):
            continue
        findings.append(
            _finding(
                "B09",
                "手写 SQL 含未白名单的 ${{}} 拼接：{literal}；"
                "只允许数据权限片段 ${{q.params.dataScope}} / ${{params.dataScope}} / "
                "${{<ident>.params.dataScope}}，其余拼接必须改成 #{{}} 绑定参数".format(
                    literal=literal
                ),
                f"sql:{literal}",
            )
        )
    return _sorted(findings)


def _fence_language(info: str) -> str:
    """取 info string 的首个 token 并小写化；空 info 返回空串。"""
    tokens = info.strip().split()
    return tokens[0].lower() if tokens else ""


def sql_xml_blocks(text: str) -> Iterator[Tuple[int, int, str]]:
    """产出 Markdown 中 sql/xml 围栏的 ``(起始行, 结束行, 正文)``。

    行号是围栏正文的 1-based 区间（``起始行`` 为开栏下一行，``结束行`` 为闭栏上一行）；
    空正文围栏跳过。只读文本，不执行任何 SQL。
    """
    lines = text.splitlines()
    index = 0
    total = len(lines)
    while index < total:
        open_match = _FENCE_OPEN.match(lines[index])
        if not open_match:
            index += 1
            continue
        marker = open_match.group("fence")
        info = open_match.group("info")
        open_line = index + 1
        body: List[str] = []
        index += 1
        while index < total:
            close_match = _FENCE_CLOSE.match(lines[index])
            if (
                close_match
                and close_match.group("fence")[0] == marker[0]
                and len(close_match.group("fence")) >= len(marker)
            ):
                break
            body.append(lines[index])
            index += 1
        if body and _fence_language(info) in FENCE_LANGUAGES:
            yield open_line + 1, open_line + len(body), "\n".join(body)
        index += 1


def markdown_sql_findings(text: str, source: str) -> List[dict]:
    """B09：扫描 Markdown 的 sql/xml 围栏，``evidence`` 定位到 ``source#L<start>-L<end>``。"""
    findings: List[dict] = []
    for start, end, body in sql_xml_blocks(text):
        evidence = f"{source}#L{start}-L{end}"
        for finding in check_dollar_placeholders(body):
            findings.append({**finding, "evidence": evidence})
    return _sorted(findings)


def collect_findings(
    project_spec: Optional[dict] = None,
    contract: Optional[dict] = None,
    data_model: Optional[dict] = None,
    sql: Optional[str] = None,
    sql_findings: Optional[Sequence[dict]] = None,
) -> List[dict]:
    """汇总六条机械规则的 findings，按 ``(rule, evidence, message)`` 排序并去重。

    传入 ``None`` 表示该输入缺席：只跳过它对应的规则，不报错、不补猜。
    ``sql_findings`` 是调用方预算好的 B09 findings（如 Markdown 围栏的定位结果），
    与 ``sql`` 参数互不排斥。
    """
    findings: List[dict] = []
    if project_spec is not None:
        findings.extend(check_dependency_cycles(project_spec))
    if contract is not None:
        findings.extend(check_endpoint_ownership(contract))
    if data_model is not None:
        findings.extend(check_table_ownership(data_model))
        findings.extend(check_dictionary_uniqueness(data_model))
        findings.extend(check_permission_conflicts(data_model))
    if sql is not None:
        findings.extend(check_dollar_placeholders(sql))
    if sql_findings:
        findings.extend(sql_findings)

    unique: Dict[Tuple[str, str, str], dict] = {}
    for finding in findings:
        unique.setdefault(
            (finding["rule"], finding["evidence"], finding["message"]), finding
        )
    return [unique[key] for key in sorted(unique)]


def _load_json(path: str, label: str) -> dict:
    """读入 JSON 对象；不可读、非法 JSON、顶层不是对象都算用法错误。"""
    target = Path(path)
    try:
        text = target.read_text(encoding="utf-8")
    except OSError as exc:
        raise UsageError(f"{label} 不可读：{path}（{exc.strerror or exc}）") from exc
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        raise UsageError(
            f"{label} 不是合法 JSON：{path}（第 {exc.lineno} 行第 {exc.colno} 列：{exc.msg}）"
        ) from exc
    if not isinstance(payload, dict):
        raise UsageError(f"{label} 顶层必须是 JSON 对象：{path}")
    return payload


def _load_text(path: str, label: str) -> str:
    """读入文本（SQL / XML / 指南片段）；不可读算用法错误。"""
    target = Path(path)
    try:
        return target.read_text(encoding="utf-8")
    except OSError as exc:
        raise UsageError(f"{label} 不可读：{path}（{exc.strerror or exc}）") from exc


def _walk_markdown(root: Path) -> List[Path]:
    """递归收集 ``root`` 下的 Markdown 文件；列举失败一律映射为 ``UsageError``。

    用 ``os.walk(onerror=...)`` 而不是 ``Path.rglob``：后者会静默吞掉目录列举错误，
    被拒目录只会产出零 finding；这里让 ``onerror`` 立刻抛出用法错误。
    """

    def fail(exc: OSError) -> None:
        where = exc.filename or str(root)
        raise UsageError(
            f"--markdown 目录不可读：{where}（{exc.strerror or exc}）"
        ) from exc

    files: List[Path] = []
    for dirpath, dirnames, filenames in os.walk(str(root), onerror=fail):
        # temp/ 是事实文件目录（含 PRD 归一化副本），其中的 SQL 示例不是交付指南
        dirnames[:] = sorted(name for name in dirnames if name != "temp")
        for name in sorted(filenames):
            if Path(name).suffix.lower() in MARKDOWN_SUFFIXES:
                files.append(Path(dirpath) / name)
    return files


def _markdown_files(targets: Sequence[str]) -> List[Path]:
    """展开 ``--markdown`` 的输入：目录递归收集 ``*.md`` / ``*.markdown``，文件原样保留。

    目标类型检查（stat）和目录遍历（list）的 ``OSError``（含 ``PermissionError``）都算
    用法错误，由 ``main`` 转成 exit 2；不允许部分成功——任一目标不可读即整体失败。
    缺失路径由后续 ``_load_text`` 按不可读处理（同样 exit 2）。
    """
    files: List[Path] = []
    for raw in targets:
        target = Path(raw)
        try:
            is_dir = target.is_dir()
        except OSError as exc:
            raise UsageError(
                f"--markdown 路径不可读：{raw}（{exc.strerror or exc}）"
            ) from exc
        if is_dir:
            files.extend(_walk_markdown(target))
        else:
            files.append(target)
    return files


def main(argv: Optional[Iterable[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="机械校验 B09/B16/B17/B18/B19/B20（generate-backend-guide）"
    )
    parser.add_argument("--project-spec", dest="project_spec", help="temp/project-spec.json")
    parser.add_argument("--contract", help="temp/contract.json")
    parser.add_argument("--data-model", dest="data_model", help="temp/data-model.json")
    parser.add_argument("--sql", help="含手写 SQL/XML 的本地文本文件（只读文本，不执行）")
    parser.add_argument(
        "--markdown",
        nargs="+",
        metavar="PATH",
        help="一个或多个 Markdown 文件/目录；扫描 sql/xml 围栏里的 ${} 拼接（只读文本，不执行 SQL）",
    )
    parser.add_argument("--out", help="findings JSON 输出路径；省略时写 stdout")
    args = parser.parse_args(list(argv) if argv is not None else None)

    try:
        project_spec = _load_json(args.project_spec, "--project-spec") if args.project_spec else None
        contract = _load_json(args.contract, "--contract") if args.contract else None
        data_model = _load_json(args.data_model, "--data-model") if args.data_model else None
        sql = _load_text(args.sql, "--sql") if args.sql else None
        markdown_findings: List[dict] = []
        for path in _markdown_files(args.markdown or []):
            text = _load_text(str(path), "--markdown")
            markdown_findings.extend(markdown_sql_findings(text, str(path)))
    except UsageError as exc:
        print(f"validate_artifacts: {exc}", file=sys.stderr)
        return 2

    findings = collect_findings(
        project_spec, contract, data_model, sql, markdown_findings
    )
    counts = {level: 0 for level in LEVELS}
    for finding in findings:
        counts[finding["level"]] = counts.get(finding["level"], 0) + 1
    payload = json.dumps(
        {"findings": findings, "counts": counts}, ensure_ascii=False, indent=2
    ) + "\n"

    if args.out:
        target = Path(args.out)
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(payload, encoding="utf-8")
        except OSError as exc:
            print(f"validate_artifacts: --out 写入失败：{args.out}（{exc.strerror or exc}）", file=sys.stderr)
            return 2
        destination = args.out
    else:
        sys.stdout.write(payload)
        destination = "stdout"

    print(
        "validate_artifacts: {n} finding(s) P0={P0} P1={P1} P2={P2} -> {out}".format(
            n=len(findings), out=destination, **counts
        ),
        file=sys.stderr,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
