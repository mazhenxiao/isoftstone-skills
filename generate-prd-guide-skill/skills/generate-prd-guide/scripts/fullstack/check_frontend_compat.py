#!/usr/bin/env python3
"""前端兼容性比较脚本（Task 12）。

对比「基线产出」与「候选产出」两棵目录树，判断前端轨道的**结构**是否兼容：
文件集合、Markdown 标题序列、`feature-spec.json` 键序骨架、
`temp/reconciler-report.json` 核对结论。**不比较 Markdown 正文**——正文的散文
改写不影响判定（仅指 `*.md` 文字；`reconciler-report.json` 的 `summary` 四键计数
是逐规则核对结论，属兼容性事实而非正文，参与比较）；`feature-spec.json` 顶层
`generatedAt` 被忽略（时间戳天然每次不同）。

公开接口：

- ``compare(baseline: Path, candidate: Path) -> list[str]``
  返回差异字符串列表（``相对路径: 说明`` 形式），空列表 = 结构一致；
  任何输入（目录不存在、JSON 坏、编码异常）都不抛异常，只产出稳定差异。
- CLI ``--baseline --candidate``：exit 0 结构一致；exit 1 有差异（逐条打到 stdout）；
  exit 2 非法输入（任一目录不存在 / argparse 用法错误）。

比较口径（有意为之，测试固化行为）：

- **文件集合**：递归收集普通文件的 POSIX 相对路径；基线有而候选没有报
  ``missing file``，候选多出报 ``extra file``。空目录不算文件。
  **符号链接（文件或目录）一律不跟随、不采集、不遍历**——比较的是两棵
  **物理常规文件树**（Ruling：产出目录内不应出现软链；软链指向树外内容时
  两侧采集结果必然漂移，纳入比较只会制造噪音）。
- **差异去重**：同一 ``(路径, 说明)`` 只保留一条（Ruling：两侧文件内容相同
  且解析失败等场景会产生逐字相等的条目，重复条目没有额外信息量）。
- **Markdown 标题**：取每行**行首为 ``#``** 的行（strip 行尾空白），按文档顺序
  组成序列整体比较——严于 brief 的「集合」口径，**该收紧已获批准并作为兼容性
  门槛固化**（Ruling：标题重排也是结构性变化，因为下游消费者可能按锚点顺序
  取章节）。围栏代码块内的 ``#`` 行不算标题；围栏开合
  沿用 Task 10（``check_output.py``）口径：行首（允许前导空白）的 ``` 或 ~~~
  开栏，只有**同种标记字符**的行才能闭合，异种标记行只是块内内容。
- **feature-spec.json**（按文件名匹配任意层级的 ``feature-spec.json``）：
  顶层键的**有序元组**（剔除 ``generatedAt``）、``pages[].pageId`` 的**有序列表**
  （缺键记 None）、``gaps[]`` 每个对象的**有序键元组列表**（条数与非对象项类型
  一并参与比较）必须一致；字段值（页面内容、gap 描述文本）不比较。
- **reconciler-report.json**（按文件名匹配）：``reconciliationResult`` 值、
  ``summary`` 的有序键值对（四键的键序与取值）、``blockers``/``warnings`` 的
  ``[{"rule","file"}]`` **序列**（逐项 (rule, file) 二元组，含条数）必须一致。
  **Ruling**：``summary`` 的 ``totalChecks``/``passed``/``warnings``/``blockers``
  四个计数值属于**兼容性事实**（逐规则核对结论的量化），不是 Markdown 正文，
  因此取值参与比较；「不比较正文」只豁免 ``*.md`` 的散文改写。
- **确定性**：所有差异按「路径码点 → 说明」排序（Python str 比较即 Unicode
  码点序），同一对目录重复调用返回同一列表。
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Optional, Sequence

FEATURE_SPEC_NAME = "feature-spec.json"
RECONCILER_REPORT_NAME = "reconciler-report.json"


def _collect_files(root: Path) -> set[str]:
    """递归采集**物理常规文件**的 POSIX 相对路径；扫描失败时返回已得到的部分（不抛异常）。

    基于 ``os.walk``（``followlinks`` 默认 False）：不遍历符号链接目录；
    符号链接文件与非常规文件（fifo/socket 等）一律不采集。
    """
    files: set[str] = set()
    try:
        for dirpath, _dirnames, filenames in os.walk(root):
            for name in filenames:
                full = os.path.join(dirpath, name)
                if os.path.islink(full) or not os.path.isfile(full):
                    continue
                files.add(Path(os.path.relpath(full, root)).as_posix())
    except OSError:
        pass
    return files


class _Collector:
    """差异收集：按 (路径码点, 说明) 排序输出；逐字相同的条目只保留一条。

    去重动机（Ruling）：两侧内容相同的坏 JSON 等场景会让每侧各记一条完全相同的
    差异，重复条目没有额外信息量，还会干扰「差异条数」的稳定读取。
    """

    def __init__(self) -> None:
        self._items: list[tuple[str, str]] = []
        self._seen: set[tuple[str, str]] = set()

    def add(self, path_key: str, message: str) -> None:
        item = (path_key, message)
        if item in self._seen:
            return
        self._seen.add(item)
        self._items.append(item)

    def result(self) -> list[str]:
        self._items.sort(key=lambda item: (item[0], item[1]))
        return [f"{key}: {msg}" for key, msg in self._items]


def _read_text(path: Path, rel: str, collector: _Collector) -> Optional[str]:
    try:
        return path.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        collector.add(rel, f"文件读取失败：{exc}")
        return None


def _headings(text: str) -> list[str]:
    """按文档顺序提取标题行：行首 ``#``，跳过 ``` / ~~~ 围栏代码块。"""
    headings: list[str] = []
    in_fence = False
    fence_marker = ""
    for raw_line in text.splitlines():
        line = raw_line.rstrip()
        stripped = line.lstrip()
        fence_char = None
        if stripped.startswith("```"):
            fence_char = "`"
        elif stripped.startswith("~~~"):
            fence_char = "~"
        if fence_char is not None:
            if not in_fence:
                in_fence = True
                fence_marker = fence_char
            elif fence_char == fence_marker:
                in_fence = False
                fence_marker = ""
            continue  # 标记行本身不是标题
        if in_fence:
            continue
        if line.startswith("#"):
            # brief 口径「以 # 开头的行」：要求严格行首，缩进行视为正文
            headings.append(line)
    return headings


def _load_json(path: Path, rel: str, collector: _Collector, label: str):
    text = _read_text(path, rel, collector)
    if text is None:
        return None
    try:
        return json.loads(text)
    except json.JSONDecodeError as exc:
        collector.add(rel, f"{label} JSON 解析失败：{exc}")
        return None


def _compare_feature_spec(baseline: Path, candidate: Path, rel: str, collector: _Collector) -> None:
    base = _load_json(baseline / rel, rel, collector, "feature-spec")
    cand = _load_json(candidate / rel, rel, collector, "feature-spec")
    if base is None or cand is None:
        return  # 解析失败已各自记差异（单侧失败时另一侧已能比对出差异）

    def top_keys(data) -> tuple:
        if not isinstance(data, dict):
            return ("<!non-object>", type(data).__name__)
        return tuple(k for k in data.keys() if k != "generatedAt")

    base_keys, cand_keys = top_keys(base), top_keys(cand)
    if base_keys != cand_keys:
        collector.add(
            rel,
            "feature-spec 顶层键（顺序）不一致：基线 "
            f"{list(base_keys)} vs 候选 {list(cand_keys)}",
        )

    def page_ids(data) -> tuple:
        pages = data.get("pages") if isinstance(data, dict) else None
        if not isinstance(pages, list):
            return ("<!non-list>",)
        return tuple(
            page.get("pageId") if isinstance(page, dict) else f"<!non-object:{type(page).__name__}>"
            for page in pages
        )

    if page_ids(base) != page_ids(cand):
        collector.add(
            rel,
            "feature-spec pages[].pageId（顺序列表）不一致：基线 "
            f"{list(page_ids(base))} vs 候选 {list(page_ids(cand))}",
        )

    def gap_keys(data) -> list:
        gaps = data.get("gaps") if isinstance(data, dict) else None
        if not isinstance(gaps, list):
            return ["<!non-list>"]
        return [
            list(gap.keys()) if isinstance(gap, dict) else f"<!non-object:{type(gap).__name__}>"
            for gap in gaps
        ]

    if gap_keys(base) != gap_keys(cand):
        collector.add(
            rel,
            "feature-spec gaps[] 键集/顺序（含条数）不一致：基线 "
            f"{gap_keys(base)} vs 候选 {gap_keys(cand)}",
        )


def _compare_reconciler_report(
    baseline: Path, candidate: Path, rel: str, collector: _Collector
) -> None:
    base = _load_json(baseline / rel, rel, collector, "reconciler-report")
    cand = _load_json(candidate / rel, rel, collector, "reconciler-report")
    if base is None or cand is None:
        return

    def result(data):
        value = data.get("reconciliationResult") if isinstance(data, dict) else "<!non-object>"
        return value if isinstance(value, (str, int, float, bool, type(None))) else repr(value)

    if result(base) != result(cand):
        collector.add(
            rel,
            f"reconciler-report reconciliationResult 不一致：基线 {result(base)!r} vs 候选 {result(cand)!r}",
        )

    def summary(data):
        # Ruling：summary 四键计数（totalChecks/passed/warnings/blockers）是
        # 逐规则核对结论的量化，属兼容性事实而非 Markdown 正文，取值必须一致。
        value = data.get("summary") if isinstance(data, dict) else None
        if not isinstance(value, dict):
            return [("<!non-object>", None)]
        return list(value.items())

    if summary(base) != summary(cand):
        collector.add(
            rel,
            "reconciler-report summary 键序/取值不一致：基线 "
            f"{summary(base)} vs 候选 {summary(cand)}",
        )

    def rules(data, field: str):
        value = data.get(field) if isinstance(data, dict) else None
        if not isinstance(value, list):
            return ["<!non-list>"]
        return [
            (rule.get("rule"), rule.get("file"))
            if isinstance(rule, dict)
            else f"<!non-object:{type(rule).__name__}>"
            for rule in value
        ]

    for field in ("blockers", "warnings"):
        if rules(base, field) != rules(cand, field):
            collector.add(
                rel,
                f"reconciler-report {field}[].rule/file 序列不一致：基线 "
                f"{rules(base, field)} vs 候选 {rules(cand, field)}",
            )


def compare(baseline: Path, candidate: Path) -> list[str]:
    """比较两棵产出树的兼容结构，返回按路径码点排序的差异列表；空列表 = 一致。

    目录不存在或不是目录时返回单条差异而不抛异常（CLI 负责 exit 2）。
    """
    collector = _Collector()
    baseline = Path(baseline)
    candidate = Path(candidate)

    roots_ok = True
    for label, root in (("baseline", baseline), ("candidate", candidate)):
        if not root.is_dir():
            collector.add("", f"{label} 目录不存在或不是目录: {root}")
            roots_ok = False
    if not roots_ok:
        return collector.result()

    base_files = _collect_files(baseline)
    cand_files = _collect_files(candidate)
    for rel in sorted(base_files - cand_files):
        collector.add(rel, "missing file：基线存在而候选缺失")
    for rel in sorted(cand_files - base_files):
        collector.add(rel, "extra file：候选存在而基线没有")

    for rel in sorted(base_files & cand_files):
        if rel.endswith(".md"):
            base_text = _read_text(baseline / rel, rel, collector)
            cand_text = _read_text(candidate / rel, rel, collector)
            if base_text is None or cand_text is None:
                continue
            base_headings = _headings(base_text)
            cand_headings = _headings(cand_text)
            if base_headings != cand_headings:
                collector.add(
                    rel,
                    "heading 序列不一致：基线 "
                    f"{json.dumps(base_headings, ensure_ascii=False)} vs 候选 "
                    f"{json.dumps(cand_headings, ensure_ascii=False)}",
                )
        name = Path(rel).name
        if name == FEATURE_SPEC_NAME:
            _compare_feature_spec(baseline, candidate, rel, collector)
        elif name == RECONCILER_REPORT_NAME:
            _compare_reconciler_report(baseline, candidate, rel, collector)

    return collector.result()


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="比较基线与候选前端产出的结构兼容性（文件集合/标题/feature-spec/reconciler-report）"
    )
    parser.add_argument("--baseline", required=True, help="基线产出根目录")
    parser.add_argument("--candidate", required=True, help="候选产出根目录")
    args = parser.parse_args(list(argv) if argv is not None else None)

    for label, raw in (("baseline", args.baseline), ("candidate", args.candidate)):
        root = Path(raw)
        if not root.is_dir():
            print(f"输入非法：{label} 目录不存在或不是目录: {root}", file=sys.stderr)
            return 2

    differences = compare(Path(args.baseline), Path(args.candidate))
    if differences:
        for diff in differences:
            print(diff)
        print(f"前端兼容性比较未通过：{len(differences)} 处差异", file=sys.stderr)
        return 1
    print(f"前端兼容性比较通过（baseline={args.baseline}，candidate={args.candidate}）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
