#!/usr/bin/env python3
"""把设计图片段（img2yaml 产出）渲染成 ASCII 线框，供人工核对 YAML 用。

纯 stdlib：本仓库 scripts/ 下的确定性脚本一律只吃 JSON/文本，不引 PyYAML
（`install.sh` 与 CI 只装 pytest）。因此这里只实现 img2yaml 实际产出的 YAML 子集，
且**遇到不支持的构造直接报错**而不是猜——线框是 YAML 的派生视图，猜出来的图比没有图
更坏：它会让人对着一段和 YAML 一起错的图签字。

用法::

    python3 scripts/fullstack/render_wireframe.py snippet.yaml
    sed -n '84,95p' design.yaml | python3 scripts/fullstack/render_wireframe.py -
    python3 scripts/fullstack/render_wireframe.py --width 72 snippet.yaml

输出是一个 ```text 围栏块（不含小标题，标题由文档模板给）。同一份输入必定得到同一份输出。
"""

from __future__ import annotations

import re
import sys
import unicodedata
from typing import Any, Optional

__all__ = [
    "UnsupportedConstruct",
    "DEFAULT_WIDTH",
    "MAX_ROWS",
    "display_width",
    "fit",
    "parse_snippet",
    "render",
    "main",
]


class UnsupportedConstruct(ValueError):
    """YAML 子集之外的构造：宁可炸，不要静默画出一张对不上的图。"""


# ---------------------------------------------------------------- YAML 子集解析

_WIDE = frozenset("WF")
_NUM = re.compile(r"^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$")
# 语料实测的文案载体键（按优先级）：B 端卡片多用 text，导轨/表头类用 label，
# 统计块用 value/name —— 少认一个键，线框就退化成一片 role 名。
_TEXT_KEYS = ("text", "label", "title", "value", "name")
_VISUAL_KEYS = frozenset(
    {"id", "role", "bounds", "children", "style", "cells", "columns", *_TEXT_KEYS}
)


def display_width(text: str) -> int:
    """终端列宽：East Asian Wide/Fullwidth 记 2，其余记 1（含 U+2039 这类 ambiguous）。"""
    return sum(2 if unicodedata.east_asian_width(ch) in _WIDE else 1 for ch in text)


def _strip_comment(line: str) -> str:
    """去掉行尾注释。引号内和 flow 值里的 `#` 不算注释（`"#F9FAFB"`、`text: "a # b"`）。"""
    out: list[str] = []
    quote = ""
    for i, ch in enumerate(line):
        if quote:
            out.append(ch)
            if ch == quote:
                quote = ""
            continue
        if ch in "\"'":
            quote = ch
            out.append(ch)
            continue
        if ch == "#" and (i == 0 or line[i - 1] in " \t"):
            break
        out.append(ch)
    return "".join(out).rstrip()


class _Line:
    __slots__ = ("indent", "text", "lineno")

    def __init__(self, indent: int, text: str, lineno: int) -> None:
        self.indent = indent
        self.text = text
        self.lineno = lineno

    def __repr__(self) -> str:  # pragma: no cover - 调试用
        return f"_Line({self.indent}, {self.text!r}, L{self.lineno})"


def _logical_lines(text: str) -> list[_Line]:
    """物理行 → 逻辑行：合并跨行 flow，剥注释，记录起始行号与缩进。"""
    lines: list[_Line] = []
    buf: list[str] = []
    open_at = 0
    open_indent = 0
    for no, raw in enumerate(text.splitlines(), 1):
        if "\t" in raw[: len(raw) - len(raw.lstrip())]:
            raise UnsupportedConstruct(f"L{no}: 用 tab 缩进，本渲染器只接受空格")
        body = _strip_comment(raw)
        if not buf:
            if not body.strip():
                continue
            open_indent = len(body) - len(body.lstrip(" "))
            open_at = no
            buf.append(body.strip())
        else:
            buf.append(body.strip())
        if _flow_balance(" ".join(buf)) == 0:
            lines.append(_Line(open_indent, " ".join(p for p in buf if p), open_at))
            buf = []
        elif _flow_balance(" ".join(buf)) < 0:
            raise UnsupportedConstruct(f"L{open_at}: flow 收尾符多于开头，YAML 不闭合")
    if buf:
        raise UnsupportedConstruct(f"L{open_at}: flow 集合未闭合")
    return lines


def _flow_balance(s: str) -> int:
    depth = 0
    quote = ""
    for ch in s:
        if quote:
            if ch == quote:
                quote = ""
            continue
        if ch in "\"'":
            quote = ch
        elif ch in "{[":
            depth += 1
        elif ch in "}]":
            depth -= 1
    return depth


def _split_top(s: str, sep: str = ",") -> list[str]:
    """按顶层分隔符切分（引号内与嵌套 flow 内的分隔符不算）。"""
    parts: list[str] = []
    cur: list[str] = []
    depth = 0
    quote = ""
    for ch in s:
        if quote:
            cur.append(ch)
            if ch == quote:
                quote = ""
            continue
        if ch in "\"'":
            quote = ch
            cur.append(ch)
            continue
        if ch in "{[":
            depth += 1
        elif ch in "}]":
            depth -= 1
        if ch == sep and depth == 0:
            parts.append("".join(cur).strip())
            cur = []
            continue
        cur.append(ch)
    if cur or parts:
        parts.append("".join(cur).strip())
    return [p for p in parts if p]


def _scalar(raw: str, lineno: int) -> Any:
    s = raw.strip()
    if not s:
        return ""
    quoted = len(s) > 1 and s[0] == s[-1] and s[0] in "\"'"
    if not quoted and s[0] in "|>&*!":
        raise UnsupportedConstruct(f"L{lineno}: 不支持的 YAML 构造 {s[:12]!r}（块标量/锚点/别名/标签）")
    if not quoted and re.match(r"^\S+\s+[&*]\S", s):
        raise UnsupportedConstruct(f"L{lineno}: 不支持的 YAML 构造（锚点/别名）{s[:12]!r}")
    if quoted:
        return s[1:-1]
    if s.startswith("[") or s.startswith("{"):
        return _flow(s, lineno)
    if _NUM.match(s):
        return float(s) if "." in s else int(s)
    return s


def _flow(s: str, lineno: int) -> Any:
    if s[0] == "{":
        if not s.endswith("}"):
            raise UnsupportedConstruct(f"L{lineno}: flow map 不闭合 {s[:24]!r}")
        obj: dict[str, Any] = {}
        for part in _split_top(s[1:-1]):
            key, found, val = _split_key(part)
            if not found:
                obj[_scalar(key, lineno)] = True
                continue
            obj[str(_scalar(key, lineno))] = _scalar(val, lineno)
        return obj
    if s[0] == "[":
        if not s.endswith("]"):
            raise UnsupportedConstruct(f"L{lineno}: flow seq 不闭合 {s[:24]!r}")
        return [_scalar(p, lineno) for p in _split_top(s[1:-1])]
    return _scalar(s, lineno)


def _split_key(s: str) -> tuple[str, bool, str]:
    depth = 0
    quote = ""
    for i, ch in enumerate(s):
        if quote:
            if ch == quote:
                quote = ""
            continue
        if ch in "\"'":
            quote = ch
            continue
        if ch in "{[":
            depth += 1
        elif ch in "}]":
            depth -= 1
        elif ch == ":" and depth == 0:
            if i + 1 == len(s) or s[i + 1] == " ":
                return s[:i].strip(), True, s[i + 1 :].strip()
    return s, False, ""


def _parse_block(lines: list[_Line], pos: int, indent: int) -> tuple[Any, int]:
    """解析 indent 层的块（序列或映射），返回 (值, 下一个未消费位置)。"""
    if pos >= len(lines):
        return None, pos
    if lines[pos].text.startswith("- ") or lines[pos].text == "-":
        return _parse_seq(lines, pos, indent)
    return _parse_map(lines, pos, indent)


def _parse_seq(lines: list[_Line], pos: int, indent: int) -> tuple[list[Any], int]:
    out: list[Any] = []
    while pos < len(lines) and lines[pos].indent == indent and (
        lines[pos].text.startswith("- ") or lines[pos].text == "-"
    ):
        head = lines[pos]
        rest = head.text[1:].strip()
        pos += 1
        if not rest:
            if pos < len(lines) and lines[pos].indent > indent:
                value, pos = _parse_block(lines, pos, lines[pos].indent)
            else:
                value = None
            out.append(value)
            continue
        key, found, inline = _split_key(rest)
        if found:
            # `- k: v` 起一个映射：把 `- ` 之后的内容当作该缩进上的首行，连同后续属于
            # 本项的行（缩进 >= 该项内容列）一起交给映射解析器，子块由它按缩进自行递归。
            item_indent = head.indent + (len(head.text) - len(rest))
            end = pos
            while end < len(lines) and lines[end].indent >= item_indent:
                end += 1
            holder = [_Line(item_indent, rest, head.lineno), *lines[pos:end]]
            value, _ = _parse_map(holder, 0, item_indent)
            pos = end
        else:
            value = _scalar(rest, head.lineno)
        out.append(value)
    return out, pos


def _parse_map(lines: list[_Line], pos: int, indent: int) -> tuple[dict[str, Any], int]:
    out: dict[str, Any] = {}
    while pos < len(lines) and lines[pos].indent == indent and not lines[pos].text.startswith("- "):
        head = lines[pos]
        key, found, inline = _split_key(head.text)
        if not found:
            raise UnsupportedConstruct(f"L{head.lineno}: 既不是 key: value 也不是序列项：{head.text[:32]!r}")
        name = str(_scalar(key, head.lineno))
        pos += 1
        if inline:
            out[name] = _scalar(inline, head.lineno)
        elif pos < len(lines) and lines[pos].indent > indent:
            out[name], pos = _parse_block(lines, pos, lines[pos].indent)
        else:
            out[name] = None
    return out, pos


def parse_snippet(text: str) -> list[dict[str, Any]]:
    """把设计图片段解析成模块节点列表。

    真实片段既可能是纯序列（源文件 modules: 的切片），也可能在序列后面跟着 `overflow_audit:`
    这类根级元信息映射 —— 那是给人读的注记，不是模块，跳过但不报错。
    """
    lines = _logical_lines(text)
    nodes: list[dict[str, Any]] = []
    pos = 0
    while pos < len(lines):
        indent = lines[pos].indent
        if lines[pos].text.startswith("- ") or lines[pos].text == "-":
            seq, pos = _parse_seq(lines, pos, indent)
            nodes.extend(n for n in seq if isinstance(n, dict))
        else:
            mapping, pos = _parse_map(lines, pos, indent)
            nodes.append(mapping)
    return [n for n in nodes if n and _VISUAL_KEYS & n.keys()]


# --------------------------------------------------------------------- 线框渲染

_L = "┌"
_R = "┐"
_V = "│"
_H = "─"
_CORNER_L = "└"
_CORNER_R = "┘"
# 指南是喂给编码 agent 的，线框只为人服务，所以默认限行，超了要说明而不是悄悄截断
MAX_ROWS = 12
# 一格少于此列数就只剩省略号，不如折行
MIN_ROOM = 5
DEFAULT_WIDTH = 60


def fit(text: str, width: int) -> str:
    """截断到不超过 width 列；中文按双宽计，不会截出半个字。"""
    if width <= 0:
        return ""
    if display_width(text) <= width:
        return text
    if width == 1:
        return "…"
    used = 0
    out: list[str] = []
    for ch in text:
        w = display_width(ch)
        if used + w > width - 1:
            break
        out.append(ch)
        used += w
    return "".join(out) + "…"


def _pad(text: str, width: int) -> str:
    return text + " " * max(0, width - display_width(text))


def _bounds(node: dict[str, Any]) -> Optional[dict[str, float]]:
    b = node.get("bounds")
    if isinstance(b, dict) and all(k in b for k in ("x", "y", "w", "h")):
        try:
            box = {k: float(b[k]) for k in ("x", "y", "w", "h")}
        except (TypeError, ValueError):
            return None
        return box if box["w"] > 0 and box["h"] > 0 else None
    return None


def _union(nodes: list[dict[str, Any]]) -> Optional[dict[str, float]]:
    boxes = [b for b in (_walk_bounds(n) for n in nodes) if b]
    if not boxes:
        return None
    x0 = min(b["x"] for b in boxes)
    y0 = min(b["y"] for b in boxes)
    x1 = max(b["x"] + b["w"] for b in boxes)
    y1 = max(b["y"] + b["h"] for b in boxes)
    return {"x": x0, "y": y0, "w": max(x1 - x0, 1.0), "h": max(y1 - y0, 1.0)}


def _walk_bounds(node: dict[str, Any]) -> Optional[dict[str, float]]:
    own = _bounds(node)
    if own:
        return own
    return _union(_children(node))


def _children(node: dict[str, Any]) -> list[dict[str, Any]]:
    kids = node.get("children")
    return [k for k in kids if isinstance(k, dict)] if isinstance(kids, list) else []


def _text_of(node: dict[str, Any]) -> str:
    for key in _TEXT_KEYS:
        value = node.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip().replace("\n", " ")
    cells = node.get("cells")
    if isinstance(cells, list):
        vals = [str(c.get("t") or c.get("label") or "").strip() for c in cells if isinstance(c, dict)]
        vals = [v for v in vals if v]
        if vals:
            return " ".join(vals)
    columns = node.get("columns")
    if isinstance(columns, list):
        heads = [str((c.get("label") or c.get("t") or c.get("name") or "")).strip() for c in columns if isinstance(c, dict)]
        heads = [h for h in heads if h]
        if heads:
            return " ".join(heads)
    return ""


def _label(node: dict[str, Any]) -> str:
    text = _text_of(node)
    if text:
        return text
    chart = node.get("chart")
    if isinstance(chart, dict) and chart.get("type"):
        return f"chart:{chart['type']}"
    role = str(node.get("role", "node"))
    note = node.get("role_note")
    return f"{role}:{note}" if note else role


def _bands(
    nodes: list[dict[str, Any]], parent: dict[str, float]
) -> tuple[list[list[tuple[dict[str, Any], dict[str, float]]]], bool]:
    """按 y 带分组：垂直重叠过半的节点算同一行，带间按 y 排序，带内按 x 排序。

    真实语料里存在"容器有 bounds、内部 cells 类叶子只有 layout 没有 bounds"的写法。
    这类节点不能丢（丢了就是线框少画一格，正是最容易骗过眼睛的错），按文档顺序接到
    前一个兄弟右边界之后，并回一个 partial 标记让上层声明位置是补的。
    """
    placed: list[tuple[dict[str, Any], dict[str, float]]] = []
    partial = False
    prev: Optional[dict[str, float]] = None
    for node in nodes:
        box = _bounds(node) or _walk_bounds(node)
        if box is None:
            partial = True
            box = {
                "x": (prev["x"] + prev["w"]) if prev else parent["x"],
                "y": prev["y"] if prev else parent["y"],
                "w": 72.0,
                "h": prev["h"] if prev else max(8.0, parent["h"] / 3),
            }
        placed.append((node, box))
        prev = box
    rows: list[list[tuple[dict[str, Any], dict[str, float]]]] = []
    for node, b in sorted(placed, key=lambda p: (p[1]["y"], p[1]["x"])):
        for row in rows:
            ry0 = min(p[1]["y"] for p in row)
            ry1 = max(p[1]["y"] + p[1]["h"] for p in row)
            band_h = max(1.0, ry1 - ry0)
            overlap = min(ry1, b["y"] + b["h"]) - max(ry0, b["y"])
            # 与 img2yaml 的空间邻近判定同口径：纵向重叠过半才算同一水平带。
            # 用"中点落在带内"会把一个跨两行的高盒子整列并成一行，那是假的比例。
            if overlap >= 0.5 * min(b["h"], band_h):
                row.append((node, b))
                break
        else:
            rows.append([(node, b)])
    for row in rows:
        row.sort(key=lambda p: p[1]["x"])
    return rows, partial


def _role_tag(node: dict[str, Any]) -> str:
    role = str(node.get("role", "node"))
    level = node.get("level")
    if role == "heading" and isinstance(level, int):
        role = f"h{level}"
    return role


def _title(node: dict[str, Any]) -> str:
    ident = str(node.get("id") or "").strip()
    tag = _role_tag(node)
    return f"{tag} {ident}".strip()


def _clip(text: str, n: int) -> str:
    """截断或补白，结果宽度恰好为 n。线框能不能对齐全押在这个函数上。"""
    n = max(0, n)
    return _pad(fit(text, n), n)


def _labeled(node: dict[str, Any]) -> bool:
    return bool(_text_of(node))


def _drawable(nodes: list[dict[str, Any]], depth: int = 0) -> list[tuple[int, dict[str, Any]]]:
    """展平到带文字的节点或叶子，保留原始嵌套深度。

    无文字的纯容器画出来只是几个 `container` 空框 —— 真实语料是 卡片 → grid → field-pair
    → label/value 四层嵌套，有用信号全在孙辈上，所以按容器递归下去。
    """
    out: list[tuple[int, dict[str, Any]]] = []
    for node in nodes:
        kids = _children(node)
        if kids and not _labeled(node):
            out.extend(_drawable(kids, depth + 1))
        else:
            out.append((depth, node))
    return out


def _render_box(node: dict[str, Any], width: int, max_rows: int = MAX_ROWS) -> str:
    inner = width - 2
    title = _title(node)
    box = _bounds(node) or _walk_bounds(node)
    leaves = _drawable(_children(node))

    if box is None:
        # 没有几何信息：退化成"文档顺序大纲"，并明确标注它不是布局
        body = [f"{_V}{_clip(' ⚠ 无 bounds：按文档顺序，非布局比例', inner)}{_V}"]
        body += [
            f"{_V}{_clip('  ' * depth + _label(sub), inner)}{_V}"
            for depth, sub in leaves[:max_rows]
        ]
        return _framed(body, width, title)

    if not leaves:
        return _framed([f"{_V}{_clip(_label(node), inner)}{_V}"], width, title)

    scale = box["w"] / inner if box["w"] else 1.0
    rows, partial = _bands([n for _, n in leaves], box)
    body: list[str] = []
    for row in rows[:max_rows]:
        body.extend(_render_band(row, inner, scale))
    if len(rows) > max_rows:
        body.append(f"{_V}{_clip(f' ⚠ 共 {len(rows)} 带，余 {len(rows) - max_rows} 带未画', inner)}{_V}")
    if partial:
        body.append(f"{_V}{_clip(' ⚠ 部分子节点无 bounds，位置按文档顺序补齐', inner)}{_V}")
    return _framed(body, width, title)


def _render_band(
    row: list[tuple[dict[str, Any], dict[str, float]]],
    inner: int,
    scale: float,
) -> list[str]:
    """一个 y 带 → 若干行。

    格子多到每格分不到 MIN_ROOM 列时，标签只会剩一个省略号（等于没画），此时按宽度折行，
    并显式声明"原为一行"——否则读图的人会以为那是一个多行网格。
    """
    pairs = [(_label(node), max(1.0, b["w"] * scale)) for node, b in row]
    per_line = max(1, (inner - 2 + 3) // (MIN_ROOM + 3))
    out = [
        _render_cells(pairs[start : start + per_line], inner)
        for start in range(0, len(pairs), per_line)
    ]
    if len(pairs) > per_line:
        out.append(f"{_V}{_clip(f' ⚠ 同一水平带 {len(pairs)} 格，按宽度折行显示', inner)}{_V}")
    return out


def _render_cells(pairs: list[tuple[str, float]], inner: int) -> str:
    """一行：列宽按 bounds.w 等比分配，但每格至少留出看得清标签的宽度，放不下才截断。"""
    n = len(pairs)
    pool = max(n, inner - 2 - 3 * (n - 1))
    total = sum(w for _, w in pairs) or 1.0
    rooms = [max(1, int(round(pool * w / total))) for _, w in pairs]
    # 比例位太窄时按标签实际宽度兜底（上限 12 列），否则一格只剩一个省略号等于没画
    for i, (label, _) in enumerate(pairs):
        rooms[i] = max(rooms[i], min(display_width(label), 12, pool - n + 1))
    lo = [max(1, min(display_width(label), 12, pool // n)) for label, _ in pairs]
    while sum(rooms) > pool:
        movable = [j for j in range(n) if rooms[j] > lo[j]]
        if not movable:
            break
        rooms[max(movable, key=lambda j: rooms[j])] -= 1
    while sum(rooms) < pool:
        rooms[max(range(n), key=lambda j: rooms[j])] += 1
    line = " │ ".join(_clip(label, room) for (label, _), room in zip(pairs, rooms))
    return f"{_V} {_clip(line, inner - 2)} {_V}"


def _framed(body: list[str], width: int, title: str) -> str:
    label = fit(f" {title}", max(1, width - 4)) if title else ""
    head = f"{_L}{_H}{label}{_H * max(1, width - 3 - display_width(label))}{_R}"
    bottom = f"{_CORNER_L}{_H * max(1, width - 2)}{_CORNER_R}"
    return "\n".join([head, *body, bottom])


def render(text: str, width: int = DEFAULT_WIDTH, max_rows: int = MAX_ROWS) -> str:
    """设计图片段 → ```text 围栏线框块。空片段或无节点时给出可辨识的占位说明。"""
    blocks = [_render_box(node, max(12, width), max_rows) for node in parse_snippet(text)]
    if not blocks:
        blocks.append("（片段里无可定位节点的模块内容，未渲染线框）")
    return "```text\n" + "\n\n".join(blocks) + "\n```"


_INT_FLAGS = {"--width": DEFAULT_WIDTH, "--max-rows": MAX_ROWS}


def main(argv: Optional[list[str]] = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    values = dict(_INT_FLAGS)
    for flag in _INT_FLAGS:
        while flag in args:
            at = args.index(flag)
            try:
                values[flag] = int(args[at + 1])
            except (IndexError, ValueError):
                print(f"{flag} 需要一个整数", file=sys.stderr)
                return 2
            del args[at : at + 2]
    path = args[0] if args else "-"
    try:
        if path == "-":
            text = sys.stdin.read()
        else:
            with open(path, encoding="utf-8") as fh:
                text = fh.read()
    except OSError as exc:
        print(f"读取失败：{exc}", file=sys.stderr)
        return 2
    try:
        sys.stdout.write(render(text, width=values["--width"], max_rows=values["--max-rows"]) + "\n")
    except UnsupportedConstruct as exc:
        print(f"无法渲染线框（{exc}）；请人工核对 YAML，不要手写线框", file=sys.stderr)
        return 3
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
