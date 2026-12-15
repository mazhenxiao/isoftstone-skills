#!/usr/bin/env python3
"""generate-backend-guide 夹具产出的 7 项静态验收断言。

只用标准库，只读本地文件，不连数据库、不执行 SQL。约定：

- ``--out``：交付目录（含 ``index.md``、``1-api-contract.md``、``2-data-model.md``、
  ``3-backend-device.md``、``3-backend-dict.md``、``4-test-plan.md``、``9-gap-analysis.md``、
  ``0-backend-validation-report.md``）。
- ``--temp``：事实目录（``project-spec.json``、``contract.json``、``data-model.json``）。
- ``--stack``：``ruoyi-mp``（默认）或 ``plain-spring``；只影响数据模型与设备指南两项断言的
  正/反例 token，其余断言对两套 profile 相同。

7 项断言：

1. 8 份最终文件全部存在。
2. ``index.md`` 的前三行固定：第 1 行 ``# `` 标题、第 2 行恰为 ``readiness: ready``、第 3 行以
   ``<!-- generatedAt:`` 开头。
3. 契约恰好 7 个端点且 ``unassigned`` 为空；7 条路径全部出现在 ``1-api-contract.md``。
   ``shared`` 端点只按 ``contract.modules.shared`` 计，不读顶层 ``contract.shared.endpoints``。
4. ``data-model`` 标 ``smart_park_device`` 复用、``smart_park_device_log`` 新建；``device_status``
   在 ``dictionaries`` 中只出现一次；``2-data-model.md`` 有日志表 DDL 与字典种子。``plain-spring``
   另要求 ``mirrors == []``，且文档不出现 ``smartpark-modules/`` / ``docker/mysql-``。
5. ``3-backend-device.md`` 注解与 ``del_flag`` 按 profile 核对：``ruoyi-mp`` 要求
   ``@RequiresLogin`` / ``@DataScope`` / ``del_flag`` 且不含 ``@RequiresPermissions("system:device:``；
   ``plain-spring`` 要求 ``@PreAuthorize`` / ``@DeptScope`` / ``del_flag`` 且不含
   ``@RequiresLogin`` / ``@DataScope`` / ``@RequiresPermissions("system:device:``。
6. 产出目录与事实目录内任何文件都不含本机路径、连接串、命令行与密码字面量；
   且 ``<temp>/machine-findings.json`` 必须已删除（合并进 findings 后不得残留）。
7. 带时间的时间戳只出现在元数据行（含 ``generatedAt`` 或 ``生成时间``），不进入围栏外的表格数据行。

全部通过打印 ``acceptance: 7/7 passed`` 并返回 0；否则逐条打印失败断言并返回 1。
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Iterable, List, Optional, Sequence, Tuple

FINAL_FILES: Tuple[str, ...] = (
    "0-backend-validation-report.md",
    "index.md",
    "1-api-contract.md",
    "2-data-model.md",
    "3-backend-device.md",
    "3-backend-dict.md",
    "4-test-plan.md",
    "9-gap-analysis.md",
)

EXPECTED_ENDPOINTS = 7

#: 支持的 stack profile；默认 ruoyi-mp
STACK_RUOYI = "ruoyi-mp"
STACK_PLAIN = "plain-spring"
STACKS: Tuple[str, ...] = (STACK_RUOYI, STACK_PLAIN)
DEFAULT_STACK = STACK_RUOYI

#: profile:plain-spring 的 mirrorMode=none，文档里不得出现的仓库/容器路径
PLAIN_FORBIDDEN_PATHS: Tuple[str, ...] = ("smartpark-modules/", "docker/mysql-")

#: 断言 6 的禁用字面量（本机路径、连接串、命令行与密钥）
FORBIDDEN_TOKENS: Tuple[str, ...] = ("/Users/", "jdbc:", "mysql -u", ".env", "password=")

#: 断言 7 的时间戳：必须同时含日期与时间，镜像文件名 ``2026-12-11-device.sql`` 不命中
TIMESTAMP = re.compile(
    r"\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?\b"
)

METADATA_HINTS: Tuple[str, ...] = ("generatedAt", "生成时间")


def _is_metadata_line(line: str) -> bool:
    """元数据行 = 含 ``generatedAt`` 的注释行，或含 ``生成时间`` 的 HTML 注释行。

    正文里出现「不是生成时间」这类说明句不算元数据行：它既不是注释行，
    也不携带时间戳。
    """
    stripped = line.strip()
    if "generatedAt" in line:
        return True
    return "生成时间" in line and stripped.startswith("<!--")

_FENCE_OPEN = re.compile(r"^[ \t]{0,3}(?P<fence>`{3,}|~{3,})(?P<info>.*)$")


def _rel(path: Path, base: Path) -> str:
    try:
        return path.resolve().relative_to(base.resolve()).as_posix()
    except ValueError:
        return path.name


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="replace")


def _load_json(path: Path) -> Optional[dict]:
    try:
        data = json.loads(_read(path))
    except (OSError, json.JSONDecodeError):
        return None
    return data if isinstance(data, dict) else None


def _split_fences(text: str) -> Tuple[List[str], List[str]]:
    """返回（围栏外的行, 围栏内各行拼接）；围栏开闭允许 0-3 空格缩进。"""
    lines = text.splitlines()
    outside: List[str] = []
    inside: List[str] = []
    i = 0
    while i < len(lines):
        match = _FENCE_OPEN.match(lines[i])
        if not match:
            outside.append(lines[i])
            i += 1
            continue
        marker = match.group("fence")
        i += 1
        while i < len(lines):
            close = re.match(r"^[ \t]{0,3}(?P<fence>`{3,}|~{3,})[ \t]*$", lines[i])
            if close and close.group("fence")[0] == marker[0] and len(
                close.group("fence")
            ) >= len(marker):
                break
            inside.append(lines[i])
            i += 1
        i += 1
    return outside, inside


# ---------------------------------------------------------------- 断言 1
def check_files_exist(out: Path) -> List[str]:
    return [f"缺少最终文件 {name}" for name in FINAL_FILES if not (out / name).is_file()]


# ---------------------------------------------------------------- 断言 2
def check_index_readiness(out: Path) -> List[str]:
    """``index.md`` 前三行必须是：``# `` 标题、``readiness: ready``、元数据行。"""
    index = out / "index.md"
    if not index.is_file():
        return ["index.md 不存在，无法核对 readiness"]
    lines = _read(index).splitlines()
    errors: List[str] = []
    if not lines or not lines[0].startswith("# "):
        errors.append("index.md 第 1 行不是 '# ' 标题")
    if len(lines) < 2 or lines[1].strip() != "readiness: ready":
        actual = lines[1].strip() if len(lines) > 1 else "<缺失>"
        errors.append(
            "index.md 第 2 行不是 'readiness: ready'（实际 {!r}）".format(actual)
        )
    if len(lines) < 3 or not lines[2].startswith("<!-- generatedAt:"):
        errors.append("index.md 第 3 行不是 '<!-- generatedAt:' 元数据行")
    return errors


# ---------------------------------------------------------------- 断言 3
def check_contract(out: Path, temp: Path, stack: str = DEFAULT_STACK) -> List[str]:
    """端点只从 ``contract.modules``（含 ``shared`` 键）统计，不读顶层 ``shared``。"""
    errors: List[str] = []
    contract = _load_json(temp / "contract.json")
    if contract is None:
        return ["temp/contract.json 缺失或不是合法 JSON 对象"]

    modules = contract.get("modules")
    if not isinstance(modules, dict):
        return ["temp/contract.json.modules 不是对象"]

    endpoints: List[dict] = []
    for module in modules.values():
        if isinstance(module, dict):
            endpoints.extend(e for e in module.get("endpoints") or [] if isinstance(e, dict))

    if len(endpoints) != EXPECTED_ENDPOINTS:
        errors.append(
            "契约端点数为 {}，期望恰好 {}".format(len(endpoints), EXPECTED_ENDPOINTS)
        )
    if contract.get("unassigned") != []:
        errors.append("契约 unassigned 非空：{}".format(contract.get("unassigned")))

    doc = out / "1-api-contract.md"
    if not doc.is_file():
        errors.append("1-api-contract.md 不存在，无法核对路径")
        return errors
    text = _read(doc)
    for endpoint in endpoints:
        path = endpoint.get("path")
        if not isinstance(path, str) or not path:
            errors.append("端点 {} 缺 path".format(endpoint.get("operationId")))
            continue
        if path not in text:
            errors.append("1-api-contract.md 缺路径 {}".format(path))
    return errors


# ---------------------------------------------------------------- 断言 4
def check_data_model(out: Path, temp: Path, stack: str = DEFAULT_STACK) -> List[str]:
    errors: List[str] = []
    model = _load_json(temp / "data-model.json")
    if model is None:
        return ["temp/data-model.json 缺失或不是合法 JSON 对象"]

    reuse = {}
    for table in model.get("tables") or []:
        if isinstance(table, dict) and table.get("tableName"):
            reuse[table["tableName"]] = table.get("reuse")
    if reuse.get("smart_park_device") != "existing":
        errors.append(
            "data-model 未把 smart_park_device 标为 existing（实际 {}）".format(
                reuse.get("smart_park_device")
            )
        )
    if reuse.get("smart_park_device_log") != "new":
        errors.append(
            "data-model 未把 smart_park_device_log 标为 new（实际 {}）".format(
                reuse.get("smart_park_device_log")
            )
        )

    dictionary_codes = [
        entry.get("dictCode")
        for entry in model.get("dictionaries") or []
        if isinstance(entry, dict)
    ]
    hits = [code for code in dictionary_codes if code == "device_status"]
    if len(hits) != 1:
        errors.append(
            "device_status 在 dictionaries 中出现 {} 次，期望恰好 1 次".format(len(hits))
        )

    doc = out / "2-data-model.md"
    if not doc.is_file():
        errors.append("2-data-model.md 不存在，无法核对 DDL 与种子")
        return errors
    text = _read(doc)
    ddl = re.search(
        r"CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+`?smart_park_device_log`?", text
    )
    if not ddl:
        errors.append("2-data-model.md 缺 smart_park_device_log 的 CREATE TABLE IF NOT EXISTS")
    if not (
        _insert_contains_dict_code(text, "sys_dict_type", "device_status")
        and _insert_contains_dict_code(text, "sys_dict_data", "device_status")
    ):
        errors.append("2-data-model.md 缺 device_status 的 sys_dict_type / sys_dict_data 种子")

    if stack == STACK_PLAIN:
        # plain-spring 是 mirrorMode=none：不要求仓库镜像，也不得把仓库/容器路径写进文档。
        # 字典/权限种子仍按 PRD 断言（PRD 明确复用平台表），不因 profile 删除。
        mirrors = model.get("mirrors")
        if mirrors != []:
            errors.append(
                "plain-spring 的 temp/data-model.json.mirrors 必须是 []（实际 {!r}）".format(
                    mirrors
                )
            )
        for token in PLAIN_FORBIDDEN_PATHS:
            if token in text:
                errors.append(
                    "plain-spring 的 2-data-model.md 不得出现仓库/容器路径 {}".format(token)
                )
    return errors


def _insert_contains_dict_code(text: str, table: str, code: str) -> bool:
    """种子必须落在同一条 INSERT 语句里，不能由文档后文的表格行凑出来。"""
    insert = re.compile(
        r"INSERT\s+(?:IGNORE\s+)?INTO\s+`?" + table + r"`?(?![A-Za-z0-9_])",
        re.IGNORECASE,
    )
    code_pattern = re.compile(r"['\"]" + re.escape(code) + r"['\"]")
    for statement in text.split(";"):
        if insert.search(statement) and code_pattern.search(statement):
            return True
    return False


# ---------------------------------------------------------------- 断言 5
def check_device_guide(out: Path, stack: str = DEFAULT_STACK) -> List[str]:
    """设备指南的注解与 ``del_flag`` 按所选 profile 的正/反例 token 核对。"""
    guide = out / "3-backend-device.md"
    if not guide.is_file():
        return ["3-backend-device.md 不存在，无法核对注解与 del_flag"]
    text = _read(guide)
    if stack == STACK_PLAIN:
        required: Tuple[str, ...] = ("@PreAuthorize", "@DeptScope", "del_flag")
        forbidden: Tuple[str, ...] = (
            "@RequiresLogin",
            "@DataScope",
            '@RequiresPermissions("system:device:',
        )
    else:
        required = ("@RequiresLogin", "@DataScope", "del_flag")
        forbidden = ('@RequiresPermissions("system:device:',)

    errors = [
        "3-backend-device.md（{}）缺 {}".format(stack, token)
        for token in required
        if token not in text
    ]
    errors.extend(
        "3-backend-device.md（{}）出现不应出现的 {}".format(stack, token)
        for token in forbidden
        if token in text
    )
    return errors


# ---------------------------------------------------------------- 断言 6
def _iter_files(root: Path, skip: Optional[Path]) -> Iterable[Path]:
    if not root.is_dir():
        return []
    skip_resolved = skip.resolve() if skip is not None else None
    found = []
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        if skip_resolved is not None:
            try:
                path.resolve().relative_to(skip_resolved)
                continue
            except ValueError:
                pass
        if path.resolve() == skip_resolved:
            continue
        found.append(path)
    return found


def check_forbidden_tokens(out: Path, temp: Path) -> List[str]:
    errors: List[str] = []
    # ``machine-findings.json`` 只是合并前的中间态；findings 并入 temp/findings.json 后
    # 必须删除，否则旧 findings 会随产物一起交付。
    stale = temp / "machine-findings.json"
    if stale.is_file():
        errors.append(
            "{} 仍然存在：findings 合并进 temp/findings.json 后必须删除该中间文件".format(
                _rel(stale, temp)
            )
        )
    roots: List[Tuple[Path, str]] = [(out, "--out")]
    if temp.resolve() != out.resolve():
        roots.append((temp, "--temp"))
    for root, label in roots:
        if not root.is_dir():
            continue
        for path in _iter_files(root, None):
            text = _read(path)
            for token in FORBIDDEN_TOKENS:
                if token in text:
                    errors.append(
                        "{} 内 {} 出现禁用字面量 {!r}".format(
                            label, _rel(path, root), token
                        )
                    )
    return errors


# ---------------------------------------------------------------- 断言 7
def check_timestamps(out: Path, temp: Path) -> List[str]:
    errors: List[str] = []
    temp_resolved = temp.resolve()
    markdown_files = []
    for path in _iter_files(out, None):
        if path.suffix.lower() not in (".md", ".markdown"):
            continue
        try:
            path.resolve().relative_to(temp_resolved)
            continue
        except ValueError:
            pass
        markdown_files.append(path)

    for path in markdown_files:
        text = _read(path)
        outside, _ = _split_fences(text)
        metadata_lines = [line for line in outside if _is_metadata_line(line)]
        if len(metadata_lines) != 1:
            errors.append(
                "{} 元数据行 {} 条，期望恰好 1 条".format(_rel(path, out), len(metadata_lines))
            )
        for lineno, line in enumerate(outside, start=1):
            if not TIMESTAMP.search(line):
                continue
            rel = _rel(path, out)
            if line.lstrip().startswith("|"):
                errors.append(
                    "{}:{} 表格数据行出现时间戳".format(rel, lineno)
                )
                continue
            if _is_metadata_line(line):
                continue
            errors.append("{}:{} 元数据行之外出现时间戳".format(rel, lineno))
    return errors


CHECKS: Sequence[Tuple[str, callable]] = (
    ("1/7 最终文件齐全", lambda out, temp, stack: check_files_exist(out)),
    ("2/7 index readiness", lambda out, temp, stack: check_index_readiness(out)),
    ("3/7 契约端点与路径", check_contract),
    ("4/7 数据模型与 DDL/种子", check_data_model),
    ("5/7 设备指南注解与 del_flag", lambda out, temp, stack: check_device_guide(out, stack)),
    ("6/7 禁用字面量", lambda out, temp, stack: check_forbidden_tokens(out, temp)),
    ("7/7 时间戳只进元数据行", lambda out, temp, stack: check_timestamps(out, temp)),
)


def run_all(out: Path, temp: Path, stack: str = DEFAULT_STACK) -> List[str]:
    failures: List[str] = []
    for label, check in CHECKS:
        errors = check(out, temp, stack)
        failures.extend("[{}] {}".format(label, error) for error in errors)
    return failures


def main(argv: Iterable[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="校验 generate-backend-guide 夹具产出（7 项静态断言）"
    )
    parser.add_argument("--out", required=True, help="交付目录（含 index.md 等最终文件）")
    parser.add_argument("--temp", required=True, help="事实目录（含 project-spec/contract/data-model）")
    parser.add_argument(
        "--stack",
        choices=STACKS,
        default=DEFAULT_STACK,
        help="技术栈 profile（默认 {}）；只影响数据模型与设备指南的正/反例 token".format(
            DEFAULT_STACK
        ),
    )
    args = parser.parse_args(list(argv) if argv is not None else None)

    out = Path(args.out)
    temp = Path(args.temp)
    if not out.is_dir():
        print("--out 不是目录: {}".format(out), file=sys.stderr)
        return 1
    if not temp.is_dir():
        print("--temp 不是目录: {}".format(temp), file=sys.stderr)
        return 1

    failures = run_all(out, temp, args.stack)
    for failure in failures:
        print(failure)
    passed = len(CHECKS) - len({failure.split("]", 1)[0] for failure in failures})
    if failures:
        print("acceptance: {}/{} passed".format(passed, len(CHECKS)))
        return 1
    print("acceptance: {}/{} passed".format(len(CHECKS), len(CHECKS)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
