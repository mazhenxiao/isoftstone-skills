#!/usr/bin/env python3
"""generate-backend-guide 技能资产结构校验器。

只做机械检查，不做语义判断：

- ``check_front_matter``：``SKILL.md`` 必须有 ``---`` 包裹的 front matter，且含
  ``name`` / ``description`` / ``arguments`` / ``argument-hint`` 四个键。
- ``check_agent_sections``：每个 ``agents/**/*.md`` 必须有 ``## 输入``、``## 输出``，
  以及 ``## 职责`` 或 ``## 任务`` 之一。
- ``check_links``：扫描 ``SKILL.md``、``agents/**/*.md``、``references/**/*.md``、
  ``fixtures/**/*.md`` 中的 Markdown 链接，忽略围栏代码块里的示例链接，目标不存在即报错。
- ``check_json_blocks``：上述文件中每个 ``json`` 围栏都必须能被 ``json.loads`` 解析。
- ``check_no_absolute_home``：上述文件中不得出现 ``/Users/`` 或 ``C:\\Users\\``。

front matter 只检查 ``SKILL.md``，二级标题只检查 ``agents/**/*.md``；``fixtures/`` 只参与
链接、json 围栏与绝对 home 路径三项检查。每个检查都返回错误字符串列表，空列表表示通过。
``tests/`` 与 ``scripts/`` 不在扫描范围内（测试与脚本本身允许出现绝对路径示例）。

用法::

    python3 scripts/check_skill_assets.py --root <skill 根目录>
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Iterable, List, Sequence, Tuple

#: 参与结构检查的文件（相对技能根目录的 glob）
SCANNED_GLOBS: Tuple[str, ...] = (
    "SKILL.md",
    "agents/**/*.md",
    "references/**/*.md",
    "fixtures/**/*.md",
)

#: front matter 必须出现的顶层键
REQUIRED_FRONT_MATTER_KEYS: Tuple[str, ...] = (
    "name",
    "description",
    "arguments",
    "argument-hint",
)

#: 每个 agent 文件必须出现的二级标题
REQUIRED_AGENT_SECTIONS: Tuple[str, ...] = ("## 输入", "## 输出")

#: 职责标题的二选一写法
AGENT_ROLE_SECTIONS: Tuple[str, ...] = ("## 职责", "## 任务")

#: 围栏起始行：``` 或 ~~~ 后跟可选 info string（CommonMark 允许列表项内 0-3 空格缩进）
_FENCE_OPEN = re.compile(r"^[ \t]{0,3}(?P<fence>`{3,}|~{3,})(?P<info>.*)$")

#: 围栏结束行：与起始标记同字符、长度不短于起始标记，同样允许 0-3 空格缩进
_FENCE_CLOSE = re.compile(r"^[ \t]{0,3}(?P<fence>`{3,}|~{3,})[ \t]*$")

#: Markdown 行内链接（不含图片）
_LINK = re.compile(r"(?<!\!)\[[^\]\n]*\]\(\s*(?P<target><[^>\n]*>|[^)\s]+)(?:\s+\"[^\"]*\")?\s*\)")

#: 行内代码片段（其中的 ``[a](b.md)`` 只是示例，不是链接）
_INLINE_CODE = re.compile(r"`[^`\n]*`")

#: 绝对 home 路径
_ABSOLUTE_HOME = re.compile(r"/Users/|C:\\Users\\", re.IGNORECASE)

#: 不算「本地目标」的链接前缀
_EXTERNAL_PREFIXES = ("http://", "https://", "mailto:", "#", "www.")


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="replace")


def scanned_files(root: Path) -> List[Path]:
    """返回参与检查的文件列表（排序稳定，跳过 ``tests/``、``scripts/``）。"""
    files: List[Path] = []
    for pattern in SCANNED_GLOBS:
        files.extend(p for p in root.glob(pattern) if p.is_file())
    return sorted({p.resolve() for p in files})


def _closes_fence(line: str, marker: str) -> bool:
    """判断 ``line`` 是否是 ``marker`` 对应的围栏结束行。

    结束标记必须与起始标记同字符、长度不短于起始标记，且缩进不超过 3 个空格
    （超过 3 空格按 CommonMark 属于围栏内容，不再视为结束）。
    """
    match = _FENCE_CLOSE.match(line)
    return bool(
        match
        and match.group("fence")[0] == marker[0]
        and len(match.group("fence")) >= len(marker)
    )


def _split_fences(text: str) -> Tuple[List[Tuple[int, str]], List[dict]]:
    """拆成（围栏外的行, 围栏块）。

    围栏外的行保留原始行号，供链接检查使用；围栏块记录起始行、info string、内容。
    开栏与闭栏都容忍 0-3 空格缩进（CommonMark 允许围栏出现在列表项内）。
    """
    lines = text.splitlines()
    outside: List[Tuple[int, str]] = []
    fences: List[dict] = []
    i = 0
    while i < len(lines):
        match = _FENCE_OPEN.match(lines[i])
        if not match:
            outside.append((i + 1, lines[i]))
            i += 1
            continue
        marker = match.group("fence")
        info = match.group("info").strip()
        start = i + 1
        body: List[str] = []
        i += 1
        while i < len(lines):
            if _closes_fence(lines[i], marker):
                break
            body.append(lines[i])
            i += 1
        fences.append({"start": start, "info": info, "body": "\n".join(body)})
        if i < len(lines):
            i += 1
    return outside, fences


def _rel(path: Path, root: Path) -> str:
    """相对技能根的展示路径；``root`` 未 resolve 时也按真实路径比较（如 /var → /private/var）。"""
    resolved = path.resolve()
    for base in (root, root.resolve()):
        try:
            return resolved.relative_to(base).as_posix()
        except ValueError:
            continue
    return resolved.as_posix()


def check_front_matter(root: Path) -> List[str]:
    """``SKILL.md`` 的 front matter 必须完整。"""
    skill = root / "SKILL.md"
    if not skill.is_file():
        return ["SKILL.md: 文件不存在"]
    lines = _read(skill).splitlines()
    if not lines or lines[0].strip() != "---":
        return ["SKILL.md: 第 1 行必须是 front matter 起始的 '---'"]
    end = None
    for index in range(1, len(lines)):
        if lines[index].strip() == "---":
            end = index
            break
    if end is None:
        return ["SKILL.md: front matter 未以 '---' 结束"]
    keys = set()
    for line in lines[1:end]:
        if not line.strip() or line.startswith((" ", "\t")):
            continue
        if ":" not in line:
            continue
        keys.add(line.split(":", 1)[0].strip())
    return [
        f"SKILL.md: front matter 缺少必需键 '{key}'"
        for key in REQUIRED_FRONT_MATTER_KEYS
        if key not in keys
    ]


def check_agent_sections(root: Path) -> List[str]:
    """每个 agent 文件必须有输入/输出/职责（或任务）三个二级标题。"""
    errors: List[str] = []
    agents_dir = root / "agents"
    if not agents_dir.is_dir():
        return errors
    for path in sorted(agents_dir.rglob("*.md")):
        if not path.is_file():
            continue
        outside, _ = _split_fences(_read(path))
        headings = [line.strip() for _, line in outside if line.lstrip().startswith("##")]
        for section in REQUIRED_AGENT_SECTIONS:
            if not any(h.startswith(section) for h in headings):
                errors.append(f"{_rel(path, root)}: 缺少二级标题 '{section}'")
        if not any(h.startswith(tuple(AGENT_ROLE_SECTIONS)) for h in headings):
            errors.append(
                f"{_rel(path, root)}: 缺少二级标题 '## 职责' 或 '## 任务'"
            )
    return errors


def _is_external(target: str) -> bool:
    lowered = target.lower()
    return lowered.startswith(_EXTERNAL_PREFIXES)


def _resolve_link(source: Path, target: str) -> Path:
    """相对链接按所在文件解析；去掉 ``#anchor`` 与 ``?query``。"""
    cleaned = target.strip().strip("<>").split("#", 1)[0].split("?", 1)[0]
    return source.parent / Path(cleaned)


def check_links(root: Path) -> List[str]:
    """相对链接必须指向存在的文件（跳过外链、锚点、围栏与行内代码中的示例）。"""
    errors: List[str] = []
    for path in scanned_files(root):
        outside, _ = _split_fences(_read(path))
        for lineno, line in outside:
            for match in _LINK.finditer(_INLINE_CODE.sub("", line)):
                target = match.group("target").strip()
                if not target or _is_external(target):
                    continue
                if not _resolve_link(path, target).exists():
                    errors.append(
                        f"{_rel(path, root)}:{lineno}: 链接目标不存在 -> {target}"
                    )
    return errors


def check_json_blocks(root: Path) -> List[str]:
    """``json`` 围栏必须能被 json.loads 解析。"""
    errors: List[str] = []
    for path in scanned_files(root):
        _, fences = _split_fences(_read(path))
        for fence in fences:
            language = fence["info"].split()[0].lower() if fence["info"].split() else ""
            if language != "json":
                continue
            try:
                json.loads(fence["body"])
            except json.JSONDecodeError as exc:
                errors.append(
                    f"{_rel(path, root)}:{fence['start']}: json 围栏解析失败: {exc}"
                )
    return errors


def check_no_absolute_home(root: Path) -> List[str]:
    """SKILL.md / agents / references / fixtures 中不得出现绝对 home 路径。"""
    errors: List[str] = []
    for path in scanned_files(root):
        for lineno, line in enumerate(_read(path).splitlines(), start=1):
            if _ABSOLUTE_HOME.search(line):
                errors.append(
                    f"{_rel(path, root)}:{lineno}: 出现绝对 home 路径（应改用 ~ 或相对路径）"
                )
    return errors


CHECKS: Sequence = (
    check_front_matter,
    check_agent_sections,
    check_links,
    check_json_blocks,
    check_no_absolute_home,
)


def run_all(root: Path) -> List[str]:
    """依次执行全部检查并汇总错误。"""
    errors: List[str] = []
    for check in CHECKS:
        errors.extend(check(root))
    return errors


def main(argv: Iterable[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="校验 generate-backend-guide 技能资产结构"
    )
    parser.add_argument("--root", default=".", help="技能根目录，默认当前目录")
    args = parser.parse_args(list(argv) if argv is not None else None)
    root = Path(args.root).resolve()
    if not root.is_dir():
        print(f"{root}: 根目录不存在", file=sys.stderr)
        return 1
    errors = run_all(root)
    for error in errors:
        print(error)
    if errors:
        return 1
    print(f"OK: {root} 通过全部资产检查")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
