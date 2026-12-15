#!/usr/bin/env python3
"""全栈/单轨输出目录自检（Task 10）。

口径来自 [references/shared/fullstack-output.md](../../references/shared/fullstack-output.md)
§2/§3/§4/§7/§8/§10：文件集合、顶层 `index.md` 前三行、`frontend/index.md` 禁
readiness、相对链接断链、绝对 home 路径、`shared/*.json` 可解析、单轨布局。

公开接口：

- ``check(output_dir: Path, mode: str = "fullstack",
  module_name: str | None = None) -> list[str]``
  返回错误字符串列表（``相对路径: 说明`` 形式），空列表 = 通过；任何输入都不抛异常
  （未知 mode 除外，抛 ``ValueError``，CLI 用 choices 提前拦截）。
- CLI ``--output-dir --mode --module-name``：exit 0 通过；exit 1 检查发现错误
  （错误逐条打到 stdout）；exit 2 非法输入（目录不存在 / 未知 mode / argparse 用法错误）。
  ``--module-name`` 的值是 ``moduleId``，与 ``shared/project-spec.json`` 的 ``modules[].moduleId``
  逐字比较；模块名 ``moduleName`` 需由调用方先映射成 ``moduleId`` 再传入。
- 错误按「路径码点 → 说明」排序（Python 默认 str 比较即 Unicode 码点序）。

代码与链接扫描口径（有意为之，测试固化行为）：

- **所有 `.md` 一律以 ``errors="replace"`` 读取**：非法 UTF-8 字节变成 U+FFFD 后照常
  参与检查，产出稳定错误而不是抛 ``UnicodeDecodeError``；读取失败（权限等）记为错误。
- **断链检查跳过围栏内的链接**：``` / ~~~ 围栏代码块里常放示例（如
  ``[示例](./page-x.md)``），那不是本次交付引用，检查它只会产生误报；
  围栏按**行首（允许前导空白）的标记字符**开合，``` 与 ~~~ 互不闭合
  （CommonMark 口径：另一种标记行只是块内内容），避免示例内容提前关掉围栏而漏检。
- **行内代码片段（`` `...` ``）在匹配链接前剔除**：文档用反引号引用中间产物
  （如 `` `[示例](./missing.md)` ``）时不应被当成真链接断链。
- **绝对 home 路径与 `frontend/index.md` 的 `readiness:` 行不看围栏与行内代码、全文扫描**：
  fullstack-output §3/§4/§7/§9 对此是绝对口径（交付文档任何位置都不该出现机器
  绝对路径 / 前端索引不该出现 readiness 字样），出现即须改写文档本身，
  不存在「合法示例」豁免。
- **` ```mermaid ` 围栏内以 `erDiagram` 起始的块，每条关系行的标签必须整体双引号包裹**：
  mermaid ≤9.x 的 ER 词法只接受 `ALPHANUM`/`ENTITY_NAME`/`WORD` 或引号串，裸中文标签会让整图
  解析失败、前端退化成源码；加引号在 9~11 均可渲染，所以不做版本豁免。非 `erDiagram` 的
  mermaid 块（flowchart / sequenceDiagram 等）与实体属性行不受该规则约束。
- **``### 设计图线框`` 下的 `` ```text `` 块必须逐字等于对紧随其后的 `` ```yaml `` 块重跑
  ``render_wireframe.py`` 的结果**（宽度按线框顶边反推，改宽度不算漂移）。线框只为人服务，
  它唯一的价值是「派生」：手写或改过 YAML 没重跑，图就会和 YAML 一起错，而人恰恰更信图。
  只核对已存在的线框，不要求必须有，历史交付不受影响。

链接规则：检查 Markdown 链接 ``[text](target)``（图片 ``![...]`` 不检查，交付物
不含图片资产）；跳过 ``http(s)://``、``mailto:`` 等带 URI scheme 的目标与纯
``#fragment``；``file:`` 协议按 §7 直接报错；**POSIX 绝对路径 ``/...`` 与 Windows
盘符绝对路径 ``C:\\...`` / ``C:/...`` 同样按 §7 报「必须相对」，不得被当成 scheme 跳过**；
其余按所在文件目录解析相对路径，目标必须存在且不是目录，且不得跳出 outputDir。

目录形态规则（fullstack-output §1/§2.1）：`shared/` 必须恰好是六个共享 JSON，多余文件
与子目录都报错；全栈交付不得出现后端单轨报告 `backend/0-backend-validation-report.md`。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path
from typing import Optional, Sequence

# render_wireframe 与本文件同目录；脚本可能被直接执行（sys.path[0] 已是本目录），
# 也可能被当作 scripts.fullstack 包导入，两种入口都要能拿到同一个实现。
_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))

from render_wireframe import (  # noqa: E402
    DEFAULT_WIDTH,
    UnsupportedConstruct,
    display_width,
)
from render_wireframe import render as render_wireframe  # noqa: E402

MODES = ("fullstack", "frontend", "backend")

# fullstack-output §2.1 静态必需集（不含动态 backend/3-backend-{moduleId}.md）
FULLSTACK_REQUIRED = (
    "index.md",
    "0-validation-report.md",
    "shared/feature-spec.json",
    "shared/project-spec.json",
    "shared/contract.json",
    "shared/coverage-matrix.json",
    "shared/data-model.json",
    "shared/validation-report.json",
    "frontend/index.md",
    "backend/index.md",
    "backend/1-api-contract.md",
    "backend/2-data-model.md",
    "backend/4-test-plan.md",
    "backend/9-gap-analysis.md",
)

# fullstack-output §8 单轨必需集
FRONTEND_REQUIRED = (
    "0-validation-report.md",
    "index.md",
    "feature-spec.json",
    "9-gap-analysis.md",
)
BACKEND_REQUIRED = (
    "0-backend-validation-report.md",
    "index.md",
    "1-api-contract.md",
    "2-data-model.md",
    "4-test-plan.md",
    "9-gap-analysis.md",
)

# fullstack-output §1：shared/ 固定六个 JSON，不增不减、不放子目录
FULLSTACK_SHARED_JSON = tuple(r for r in FULLSTACK_REQUIRED if r.startswith("shared/"))
# fullstack-output §1：全栈统一报告是根目录 0-validation-report.md，不写后端单轨报告
FULLSTACK_FORBIDDEN_PATHS = (
    (
        "backend/0-backend-validation-report.md",
        "全栈交付不写后端单轨校验报告：统一报告是根目录 0-validation-report.md（fullstack-output §1）",
    ),
    (
        "backend/feature-specs",
        "全栈共享事实固定写 shared/feature-spec.json，不写 backend/feature-specs/ 副本（fullstack-output §1）",
    ),
)

TITLE_RE = re.compile(r"^# \S")
READINESS_RE = re.compile(r"^readiness: (?:ready|draft|blocked)$")
GENERATED_RE = re.compile(r"^<!--\s*generatedAt\s*:")
LINK_RE = re.compile(r"(?<!!)\[[^\]]*\]\(([^)]*)\)")
# 捕获围栏标记字符：``` 与 ~~~ 必须同名才能闭合，避免示例里的异种标记提前闭合围栏
FENCE_RE = re.compile(r"^\s*(`{3,}|~{3,})")
INLINE_CODE_RE = re.compile(r"(`+).*?\1")
SCHEME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9+.\-]*:")
FILE_SCHEME_RE = re.compile(r"(?i)^file:")
# POSIX 绝对路径与 Windows 盘符绝对路径（盘符只有一位字母，先于 SCHEME_RE 判定）
ABSOLUTE_LINK_RE = re.compile(r"^(?:/|[A-Za-z]:[\\/])")
FORBIDDEN_HOME_PATHS = ("/Users/", "C:\\Users\\")
# mermaid erDiagram：关系行的标签在 ≤9.x 词法里只接受 ALPHANUM/ENTITY_NAME/WORD 或双引号串，
# 未加引号的中文会解析失败、整图退化为源码；双引号写法在 9~11 通吃，故一律要求加引号。
ER_DIAGRAM_RE = re.compile(r"^\s*erDiagram\s*$")
ER_RELATION_RE = re.compile(
    r"^\s*[A-Za-z_][A-Za-z0-9_-]*"        # 左实体
    r"\s+[|{}o]{2}\s*(?:\.\.|--)\s*[|{}o]{2}\s+"  # 基数 + 连线
    r"[A-Za-z_][A-Za-z0-9_-]*"           # 右实体
    r"\s*:\s*(?P<label>.*?)\s*$"          # 标签
)
ER_QUOTED_LABEL_RE = re.compile(r'^"[^"]*"$')
# 设计图线框小标题（output-templates「设计图线框」小节）：只认这个标题下面的 text 块，
# 避免把文档里其它 ```text 示例（如命令行片段）当成线框去核对。
WIREFRAME_HEADING_RE = re.compile(r"^#{2,6}\s*设计图线框")


def _norm(rel: Path) -> str:
    return rel.as_posix()


def _read_md_lines(path: Path, rel: str, collector: "_Collector") -> Optional[list[str]]:
    """以 ``errors='replace'`` 读取 Markdown 行；不可读时记错误并返回 None，绝不抛异常。"""
    try:
        return path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError as exc:
        collector.add(rel, f"文件读取失败：{exc}")
        return None


class _Collector:
    """错误收集：按 (路径码点, 说明) 排序输出。"""

    def __init__(self) -> None:
        self._items: list[tuple[str, str]] = []

    def add(self, path_key: str, message: str) -> None:
        self._items.append((path_key, message))

    def result(self) -> list[str]:
        self._items.sort(key=lambda item: (item[0], item[1]))
        return [f"{key}: {msg}" if key else msg for key, msg in self._items]


def _required_files(root: Path, mode: str, collector: _Collector) -> None:
    if mode == "fullstack":
        rels = FULLSTACK_REQUIRED
    elif mode == "frontend":
        rels = FRONTEND_REQUIRED
    else:
        rels = BACKEND_REQUIRED
    for rel in rels:
        if not (root / rel).is_file():
            collector.add(rel, "缺失必需文件")


def _parseable_jsons(root: Path, mode: str, collector: _Collector) -> None:
    if mode == "fullstack":
        rels = tuple(r for r in FULLSTACK_REQUIRED if r.endswith(".json"))
    elif mode == "frontend":
        rels = ("feature-spec.json",)
    else:
        rels = ()
    for rel in rels:
        path = root / rel
        if not path.is_file():
            continue  # 缺失已由 _required_files 报告
        try:
            json.loads(path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            collector.add(rel, f"JSON 解析失败：{exc}")
        except OSError as exc:
            collector.add(rel, f"文件读取失败：{exc}")


def _check_top_index(root: Path, collector: _Collector) -> None:
    """fullstack 根 index.md 前三行（fullstack-output §3）。"""
    path = root / "index.md"
    if not path.is_file():
        return
    lines = _read_md_lines(path, "index.md", collector)
    if lines is None:
        return
    if len(lines) < 1 or not TITLE_RE.match(lines[0]):
        collector.add("index.md", "第 1 行必须是以 '# ' 开头的一级标题")
    if len(lines) < 2 or not READINESS_RE.match(lines[1]):
        collector.add(
            "index.md",
            "第 2 行必须逐字匹配 '^readiness: (ready|draft|blocked)$'（readiness 行缺失或取值非法）",
        )
    if len(lines) < 3 or not GENERATED_RE.match(lines[2]):
        collector.add("index.md", "第 3 行必须是含 generatedAt 的元数据注释行（<!-- generatedAt: ... -->）")


def _check_frontend_index(root: Path, mode: str, collector: _Collector) -> None:
    """fullstack 的 frontend/index.md 不得出现 readiness: 前缀行（§4，允许前导空白）。"""
    if mode != "fullstack":
        return
    path = root / "frontend" / "index.md"
    if not path.is_file():
        return
    lines = _read_md_lines(path, "frontend/index.md", collector)
    if lines is None:
        return
    for no, line in enumerate(lines, start=1):
        if line.lstrip().startswith("readiness:"):
            collector.add("frontend/index.md", f"第 {no} 行以 'readiness:' 开头，前端索引禁止 readiness 行")


def _module_ids(root: Path, collector: _Collector) -> Optional[list[str]]:
    """从 shared/project-spec.json 提取 modules[].moduleId。

    返回 None 表示「无法核对」（文件缺失/不可解析/结构非法）；文件缺失与解析失败
    已分别由必需集与 JSON 校验报告，这里只补结构类错误。
    `modules` 为空数组按上游异常报告（否则任何模块指南缺失都会被静默放过）。
    """
    rel = "shared/project-spec.json"
    path = root / rel
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError, OSError):
        return None
    if not isinstance(data, dict) or not isinstance(data.get("modules"), list):
        collector.add(rel, "缺少 modules 数组，无法按 modules[].moduleId 核对 backend/3-backend-*.md")
        return None
    if not data["modules"]:
        collector.add(
            rel,
            "modules 是空数组：上游 project-spec 异常，全栈交付至少应有一个带 moduleId 的模块",
        )
        return []
    ids: list[str] = []
    for index, module in enumerate(data["modules"]):
        module_id = module.get("moduleId") if isinstance(module, dict) else None
        if not isinstance(module_id, str) or not module_id.strip():
            collector.add(rel, f"modules[{index}] 缺少非空 moduleId 字符串，无法核对后端模块指南")
            continue
        ids.append(module_id)
    return ids


def _check_module_guides(
    root: Path, mode: str, module_name: Optional[str], collector: _Collector
) -> None:
    if mode == "fullstack":
        ids = _module_ids(root, collector)
        if module_name:
            guide = f"backend/3-backend-{module_name}.md"
            if ids is not None and module_name not in ids:
                collector.add(
                    guide,
                    "module-name 不在 shared/project-spec.json 的 modules[].moduleId 列表中: "
                    + (", ".join(sorted(ids)) or "（列表为空，见 project-spec 错误）"),
                )
            if not (root / guide).is_file():
                collector.add(guide, "缺失指定模块的后端模块指南")
        elif ids:
            for module_id in ids:
                guide = f"backend/3-backend-{module_id}.md"
                if not (root / guide).is_file():
                    collector.add(guide, "缺失模块指南（project-spec.modules 要求每个模块一份）")
    elif mode == "backend":
        if not list(root.glob("3-backend-*.md")):
            collector.add("backend", "未找到任何 3-backend-*.md 模块指南（至少一份）")
    elif mode == "frontend":
        if not list(root.glob("page-*.md")):
            collector.add("frontend", "未找到任何 page-*.md 页面文档（至少一份）")


def _iter_md_files(root: Path):
    return sorted((p for p in root.rglob("*.md") if p.is_file()), key=lambda p: _norm(p.relative_to(root)))


def _check_shared_layout(root: Path, mode: str, collector: _Collector) -> None:
    """fullstack 的 shared/ 必须恰好是 §2.1 的六个 JSON：多余文件与子目录都报错。"""
    if mode != "fullstack":
        return
    shared = root / "shared"
    if not shared.is_dir():
        return  # 目录/文件缺失已由 _required_files 报告
    try:
        entries = sorted(shared.iterdir(), key=lambda p: _norm(p.relative_to(root)))
    except OSError as exc:
        collector.add("shared", f"shared/ 目录扫描失败：{exc}")
        return
    for entry in entries:
        rel = _norm(entry.relative_to(root))
        if entry.is_dir():
            collector.add(rel, "shared/ 下不允许子目录：fullstack 固定只有六个共享 JSON 文件")
            continue
        if not entry.is_file():
            collector.add(rel, "shared/ 下只允许六个共享 JSON 普通文件")
            continue
        if rel not in FULLSTACK_SHARED_JSON:
            collector.add(rel, "shared/ 存在多余文件：fullstack 固定六个共享 JSON，不增不减")


def _check_forbidden_files(root: Path, mode: str, collector: _Collector) -> None:
    """fullstack-output §1：全栈不产出单轨专属文件或共享事实副本目录。"""
    if mode != "fullstack":
        return
    for rel, message in FULLSTACK_FORBIDDEN_PATHS:
        if (root / rel).exists():
            collector.add(rel, message)


def _check_absolute_paths(root: Path, collector: _Collector) -> None:
    for md in _iter_md_files(root):
        rel = _norm(md.relative_to(root))
        lines = _read_md_lines(md, rel, collector)
        if lines is None:
            continue
        for no, line in enumerate(lines, start=1):
            for needle in FORBIDDEN_HOME_PATHS:
                if needle in line:
                    collector.add(rel, f"第 {no} 行出现禁止的绝对 home 路径 '{needle}'")


def _mermaid_blocks(lines: Sequence[str]) -> list[list[tuple[int, str]]]:
    """````mermaid` 围栏的内容行（行号从 1 计），按 CommonMark 与断链检查同一套开合规则。

    只收 info string 恰为 ``mermaid`` 的块；``` 与 ~~~ 互不闭合，未闭合围栏按已有内容收块。
    """
    blocks: list[list[tuple[int, str]]] = []
    in_fence = False
    fence_marker = ""
    current: Optional[list[tuple[int, str]]] = None
    for no, line in enumerate(lines, start=1):
        fence = FENCE_RE.match(line)
        if fence:
            marker = fence.group(1)[0]
            if not in_fence:
                in_fence = True
                fence_marker = marker
                current = [] if line[fence.end():].strip().lower() == "mermaid" else None
                continue
            if marker == fence_marker:
                in_fence = False
                fence_marker = ""
                if current is not None:
                    blocks.append(current)
                    current = None
            continue  # 异种标记行仍是块内内容（CommonMark），不得闭合围栏
        if in_fence and current is not None:
            current.append((no, line))
    if current is not None:
        blocks.append(current)
    return blocks


def _fenced_blocks(lines: Sequence[str]) -> list[tuple[int, str, list[str]]]:
    """扫出全部围栏块 ``(开围栏行号, info, 内容行)``，开合规则与 ``_mermaid_blocks`` 一致。"""
    out: list[tuple[int, str, list[str]]] = []
    in_fence = False
    marker = ""
    info = ""
    start = 0
    current: list[str] = []
    for no, line in enumerate(lines, start=1):
        fence = FENCE_RE.match(line)
        if fence:
            char = fence.group(1)[0]
            if not in_fence:
                in_fence = True
                marker = char
                info = line[fence.end() :].strip().lower()
                start = no
                current = []
                continue
            if char == marker:
                in_fence = False
                out.append((start, info, current))
            continue  # 异种标记行仍是块内内容（CommonMark），不得闭合围栏
        if in_fence:
            current.append(line)
    if in_fence:
        out.append((start, info, current))
    return out


def _block_width(content: Sequence[str]) -> int:
    """从线框首行（顶边）反推它当初用的宽度，这样改宽度不会触发假告警。"""
    for line in content:
        if line.strip():
            return display_width(line.rstrip())
    return DEFAULT_WIDTH


def _unwrap_fence(block: str) -> list[str]:
    body = block.splitlines()
    if body and body[0].startswith("```"):
        body = body[1:]
    if body and body[-1].startswith("```"):
        body = body[:-1]
    return body


def _check_wireframes(root: Path, collector: _Collector) -> None:
    """``设计图线框`` 块必须等于对紧随其后的 YAML 块重跑渲染器的结果。

    线框的全部价值在于"派生"：一旦允许手写、或 YAML 改过没重跑，图就会和 YAML 一起错，
    而人恰恰更信图。这里只核对已存在线框的一致性，不检查"必须有"，历史交付不受影响。
    """
    for md in _iter_md_files(root):
        rel = _norm(md.relative_to(root))
        lines = _read_md_lines(md, rel, collector)
        if lines is None:
            continue
        fences = _fenced_blocks(lines)
        for idx, (start, info, content) in enumerate(fences):
            if info != "text":
                continue
            if not any(WIREFRAME_HEADING_RE.match(ln) for ln in lines[max(0, start - 3) : start - 1]):
                continue
            nxt = fences[idx + 1] if idx + 1 < len(fences) else None
            if nxt is None or nxt[1] != "yaml":
                collector.add(
                    rel,
                    f"第 {start} 行线框块之后没有紧跟 YAML 块，无从核对派生关系"
                    "（模板顺序须为 设计图线框 → 设计图结构）",
                )
                continue
            yaml_block = nxt[2]
            try:
                rendered = _unwrap_fence(
                    render_wireframe("\n".join(yaml_block), width=_block_width(content))
                )
            except UnsupportedConstruct as exc:
                collector.add(rel, f"第 {start} 行线框对应的 YAML 渲染失败：{exc}")
                continue
            if content != rendered:
                at = next(
                    (
                        i
                        for i in range(max(len(content), len(rendered)))
                        if (content[i] if i < len(content) else None)
                        != (rendered[i] if i < len(rendered) else None)
                    ),
                    0,
                )
                collector.add(
                    rel,
                    f"第 {start} 行线框与 YAML 不一致（块内第 {at + 1} 行起）："
                    "线框须由 render_wireframe.py 生成，禁止手写；改过 YAML 要重跑",
                )


def _check_er_labels(root: Path, collector: _Collector) -> None:
    """erDiagram 的关系标签必须整体被双引号包裹，否则 mermaid ≤9.x 画不出图。"""
    for md in _iter_md_files(root):
        rel = _norm(md.relative_to(root))
        lines = _read_md_lines(md, rel, collector)
        if lines is None:
            continue
        for block in _mermaid_blocks(lines):
            content = [(no, line) for no, line in block if line.strip()]
            if not content or not ER_DIAGRAM_RE.match(content[0][1]):
                continue
            for no, line in content[1:]:
                match = ER_RELATION_RE.match(line)
                if match and not ER_QUOTED_LABEL_RE.match(match.group("label")):
                    collector.add(
                        rel,
                        f"第 {no} 行 erDiagram 关系标签未用双引号包裹"
                        f"（mermaid ≤9.x 不接受未加引号的中文，渲染退化为源码）：{line.strip()}",
                    )


def _strip_inline_code(line: str) -> str:
    """剔除行内代码片段（`` `...` `` / `` ``...`` ``），避免反引号里的示例被当成真链接。"""
    return INLINE_CODE_RE.sub("", line)


def _link_target(raw: str) -> Optional[str]:
    """解析 ](...) 里的目标；None 表示按规则跳过。"""
    target = raw.strip()
    if target.startswith("<") and target.endswith(">"):
        target = target[1:-1].strip()
    else:
        target = target.split()[0] if target.split() else ""
    target = target.split("#", 1)[0].split("?", 1)[0]
    if not target:
        return None  # 纯锚点/空目标
    # 绝对路径（POSIX 与 Windows 盘符）与 file: 必须排在通用 scheme 判定之前，
    # 否则 C:\\Users\\x 会被当成 scheme 静默放过（§7 要求报错）。
    if ABSOLUTE_LINK_RE.match(target) or FILE_SCHEME_RE.match(target):
        return target
    if SCHEME_RE.match(target):
        return None  # http(s)/mailto 等外部链接
    return target


def _check_links(root: Path, collector: _Collector) -> None:
    root_norm = os.path.normpath(str(root))
    root_prefix = root_norm + os.sep
    for md in _iter_md_files(root):
        rel = _norm(md.relative_to(root))
        lines = _read_md_lines(md, rel, collector)
        if lines is None:
            continue
        in_fence = False
        fence_marker = ""
        for line in lines:
            fence = FENCE_RE.match(line)
            if fence:
                marker = fence.group(1)[0]
                if not in_fence:
                    in_fence = True
                    fence_marker = marker
                    continue
                if marker == fence_marker:
                    in_fence = False
                    fence_marker = ""
                continue  # 异种标记行仍是块内内容（CommonMark），不得闭合围栏
            if in_fence:
                continue
            for match in LINK_RE.finditer(_strip_inline_code(line)):
                target = _link_target(match.group(1))
                if target is None:
                    continue
                if FILE_SCHEME_RE.match(target):
                    collector.add(rel, f"链接 '{target}' 使用被禁止的 file: 协议")
                    continue
                if ABSOLUTE_LINK_RE.match(target):
                    collector.add(rel, f"链接 '{target}' 必须是相对路径，不能是绝对路径")
                    continue
                joined = Path(os.path.normpath(str(md.parent / target)))
                inside = str(joined) == root_norm or str(joined).startswith(root_prefix)
                if not inside:
                    collector.add(rel, f"链接 '{target}' 跳出输出目录")
                    continue
                if not joined.exists():
                    collector.add(rel, f"链接目标不存在: {target}")
                elif joined.is_dir():
                    collector.add(rel, f"链接目标必须是文件，不能是目录: {target}")


def check(
    output_dir: Path, mode: str = "fullstack", module_name: Optional[str] = None
) -> list[str]:
    """检查交付目录，返回按路径码点排序的错误列表；空列表 = 通过。

    - ``mode`` ∈ ``fullstack|frontend|backend``，否则抛 ``ValueError``。
    - 目录不存在/不可扫描时返回单条错误而非异常。
    - ``module_name`` 仅在 fullstack 下收窄后端模块指南要求，值是 ``moduleId``（不是 ``moduleName``）。
    """
    if mode not in MODES:
        raise ValueError(f"未知 mode: {mode}（支持 {'|'.join(MODES)}）")
    root = Path(output_dir)
    collector = _Collector()
    if not root.is_dir():
        collector.add("", f"输出目录不存在或不是目录: {root}")
        return collector.result()

    _required_files(root, mode, collector)
    _check_shared_layout(root, mode, collector)
    _check_forbidden_files(root, mode, collector)
    _parseable_jsons(root, mode, collector)
    if mode == "fullstack":
        _check_top_index(root, collector)
    _check_frontend_index(root, mode, collector)
    _check_module_guides(root, mode, module_name, collector)
    _check_wireframes(root, collector)
    _check_er_labels(root, collector)
    _check_absolute_paths(root, collector)
    _check_links(root, collector)
    return collector.result()


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="检查 PRD 生成技能的输出目录布局、索引格式、链接与共享 JSON"
    )
    parser.add_argument("--output-dir", required=True, help="交付根目录")
    parser.add_argument("--mode", default="fullstack", choices=MODES)
    parser.add_argument(
        "--module-name", default=None,
        help="单模块交付的 moduleId（非模块名，moduleName 需先映射）：收窄后端模块指南要求（仅 fullstack）",
    )
    args = parser.parse_args(list(argv) if argv is not None else None)

    root = Path(args.output_dir)
    if not root.is_dir():
        print(f"输入非法：输出目录不存在或不是目录: {root}", file=sys.stderr)
        return 2
    errors = check(root, args.mode, args.module_name)
    if errors:
        for error in errors:
            print(error)
        print(f"输出检查未通过：{len(errors)} 处错误", file=sys.stderr)
        return 1
    print(f"输出检查通过（mode={args.mode}，outputDir={root}）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
