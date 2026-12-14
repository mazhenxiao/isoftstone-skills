#!/usr/bin/env python3
"""PRD 归一化与编码门禁（Spec Loader 的第一步）。

把 ``.md`` / ``.docx`` 归一化成 ``<outdir>/temp/prd.normalized.md``，并把转换报告写到
``<outdir>/temp/prd-conversion-report.json``。

只用标准库：``.md`` 直接读取并做轻量编码检查；``.docx`` 交给同机
``doc-to-markdown`` 技能的 ``scripts/convert.py``。不联网、不读取环境变量与密钥、
不连接数据库、不上传文档。

退出码：

- ``0``：通过门禁，归一化 md 与转换报告都已写入；
- ``1``：P0 门禁失败（替换字符、典型乱码、中文丢字、空文档、解码失败、转换失败、
  报告缺字段等）。**不得带着损坏产物继续生成**：此时删除
  ``temp/prd.normalized.md``（含上一轮残留），只保留转换报告用于诊断；
- ``2``：用法错误或不支持的扩展名。

用法::

    python3 scripts/prepare_prd.py --prd docs/需求规格说明书.docx --outdir output
    python3 scripts/prepare_prd.py --prd prd.md --outdir out --convert-script /path/to/convert.py
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

#: 默认的 doc-to-markdown 转换器（随技能安装，可被 ``--convert-script`` 覆盖）
DEFAULT_CONVERT_SCRIPT = (
    Path.home() / ".qoder" / "skills" / "doc-to-markdown" / "scripts" / "convert.py"
)

#: 典型乱码片段，与 ``doc-to-markdown/scripts/convert.py`` 的元组保持一致
MOJIBAKE_HINTS: Tuple[str, ...] = (
    "锟斤拷",
    "ï¿½",
    "Ã©",
    "Ã¤",
    "Ã»",
    "â€™",
    "â€œ",
    "â€",
    "Â£",
    "銆",
    "鈥",
)

#: Unicode 替换字符
REPLACEMENT = "\ufffd"

#: 内联图片标记
IMAGE_PREFIX = "data:image/"

#: 支持的输入扩展名（v1 不直接处理 .doc/.pdf/.pptx）
SUPPORTED_SUFFIXES: Tuple[str, ...] = (".md", ".docx")

#: 产物文件名（相对 ``<outdir>/temp``）
NORMALIZED_NAME = "prd.normalized.md"
REPORT_NAME = "prd-conversion-report.json"

#: UTF-8 BOM
BOM = "\ufeff"

#: 归一化 md 体积告警阈值（字节）
SIZE_WARN_BYTES = 20 * 1024 * 1024

#: 转换器超时（秒）
CONVERT_TIMEOUT = 600

EXIT_OK = 0
EXIT_GATE = 1
EXIT_USAGE = 2

#: 转换器 JSON 报告的原始键（``checks`` 内的键单独列出）
RAW_REPORT_KEYS: Tuple[str, ...] = (
    "chars",
    "images",
    "table_lines",
    "sections",
    "warnings",
    "checks",
)
RAW_CHECK_KEYS: Tuple[str, ...] = (
    "replacement_chars",
    "mojibake_hints",
    "cjk_missing_count",
)

#: 行内图片（data URI）匹配，用于统计可见文本
_DATA_IMAGE = re.compile(r"data:image/[^;)\s]+;base64,[A-Za-z0-9+/=]+")

#: ATX 标题（允许 0-3 空格缩进；尾随 ``#`` 序列会被去掉）
_HEADING = re.compile(r"^[ \t]{0,3}#{1,6}[ \t]+(?P<text>.+?)[ \t]*$")

#: 围栏起始/结束（用于跳过代码块里的 ``#`` 注释）
_FENCE = re.compile(r"^[ \t]{0,3}(?P<fence>`{3,}|~{3,})")


# ------------------------------------------------------------------ 通用工具


def _empty_metrics() -> Dict[str, object]:
    """门禁失败时占位的指标（保持报告结构稳定）。"""
    return {
        "chars": 0,
        "images": 0,
        "tableRows": 0,
        "sections": [],
        "checks": {
            "replacementChars": 0,
            "mojibakeHints": [],
            "cjkMissingCount": 0,
        },
    }


def normalize_text(text: str) -> Tuple[str, bool]:
    """去掉 BOM、CRLF/CR 归一为 LF、末尾补换行。返回 ``(text, bom_removed)``。"""
    bom_removed = text.startswith(BOM)
    if bom_removed:
        text = text[1:]
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    if not text.endswith("\n"):
        text += "\n"
    return text, bom_removed


def strip_inline_images(md: str) -> str:
    """把内联 base64 图片替换为空，便于统计“可见文本”。"""
    return _DATA_IMAGE.sub("", md)


def collect_headings(text: str) -> List[str]:
    """收集 ATX 标题文本（跳过围栏代码块），用于报告的 ``sections``。"""
    headings: List[str] = []
    fence: Optional[str] = None
    for line in text.splitlines():
        match = _FENCE.match(line)
        if match:
            marker = match.group("fence")
            if fence is None:
                fence = marker
            elif marker[0] == fence[0] and len(marker) >= len(fence):
                fence = None
            continue
        if fence is not None:
            continue
        heading = _HEADING.match(line)
        if not heading:
            continue
        title = re.sub(r"[ \t]+#+[ \t]*$", "", heading.group("text")).strip()
        if title:
            headings.append(title)
    return headings


def analyze_markdown(md: str) -> Dict[str, object]:
    """对归一化 md 做机械统计与编码检查（``.md`` 直接路径）。"""
    visible = strip_inline_images(md)
    table_rows = sum(
        1
        for line in visible.splitlines()
        if line.strip().startswith("|") and line.strip().endswith("|")
    )
    return {
        "chars": len(md),
        "images": md.count(IMAGE_PREFIX),
        "tableRows": table_rows,
        "sections": collect_headings(visible),
        "checks": {
            "replacementChars": md.count(REPLACEMENT),
            "mojibakeHints": [hint for hint in MOJIBAKE_HINTS if hint in visible],
            "cjkMissingCount": 0,
        },
    }


def display_source(prd: Path) -> str:
    """``source``：能相对 cwd 就用相对路径，否则退回文件名，绝不写绝对 home 路径。"""
    try:
        return prd.resolve().relative_to(Path.cwd().resolve()).as_posix()
    except ValueError:
        return prd.name


def relative_output(target: Path, outdir: Path) -> str:
    """``output``：相对 ``outdir`` 的 posix 路径（不写绝对机器路径）。"""
    try:
        return target.resolve().relative_to(outdir.resolve()).as_posix()
    except ValueError:
        return Path(target).relative_to(outdir).as_posix()


def build_report(
    prd: Path,
    outdir: Path,
    output: Path,
    tool: str,
    metrics: Dict[str, object],
    warnings: Sequence[str],
) -> Dict[str, object]:
    """按固定键序组装转换报告。"""
    return {
        "source": display_source(prd),
        "tool": tool,
        "output": relative_output(output, outdir),
        "chars": metrics["chars"],
        "images": metrics["images"],
        "tableRows": metrics["tableRows"],
        "sections": metrics["sections"],
        "checks": metrics["checks"],
        "warnings": list(warnings),
    }


def write_report(path: Path, report: Dict[str, object]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


def write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", newline="\n")


def discard_output(path: Path) -> None:
    """P0 失败时删除归一化 md，避免下游读到损坏或上一轮的残留产物。"""
    try:
        path.unlink()
    except FileNotFoundError:
        return


def gate_failures(
    empty: bool, metrics: Dict[str, object], extra: Iterable[str] = ()
) -> List[str]:
    """汇总 P0 门禁失败原因；空列表表示通过。"""
    checks = metrics["checks"]  # type: ignore[index]
    failures: List[str] = list(extra)
    if checks["replacementChars"]:
        failures.append(
            f"输出含 {checks['replacementChars']} 个 U+FFFD 替换字符，原文可能编码异常。"
        )
    if checks["mojibakeHints"]:
        failures.append(
            "检测到疑似乱码片段：" + "、".join(checks["mojibakeHints"]) + "。"
        )
    if checks["cjkMissingCount"]:
        failures.append(
            f"有 {checks['cjkMissingCount']} 个中文字符未出现在输出中（见 warnings 的 cjk_missing_sample）。"
        )
    if empty or not metrics["chars"]:
        failures.append("归一化输出为空或缺少正文。")
    return failures


def report_failure(failures: Sequence[str], prefix: str = "P0") -> None:
    """把门禁失败原因打到 stderr，并给出修复顺序建议。"""
    for failure in failures:
        print(f"{prefix}: {failure}", file=sys.stderr)
    print(
        "建议按顺序处理：LibreOffice 重存原文档 → PDF/扫描件走 OCR → 查看 cjk_missing_sample。"
        "门禁未通过时不要继续生成下游文档。",
        file=sys.stderr,
    )


# ------------------------------------------------------------------ .md 路径


def run_markdown(
    prd: Path, outdir: Path, output: Path, report_path: Path
) -> int:
    """``.md``：直接读取 + 轻量编码检查。"""
    try:
        raw = prd.read_bytes().decode("utf-8")
    except UnicodeDecodeError as exc:
        report = build_report(
            prd,
            outdir,
            output,
            "direct",
            _empty_metrics(),
            [f"文件不是合法 UTF-8：{exc.reason}（字节偏移 {exc.start}）。"],
        )
        write_report(report_path, report)
        discard_output(output)
        report_failure([f"{prd.name} 不是合法 UTF-8，无法可靠归一化。"])
        return EXIT_GATE

    md, bom_removed = normalize_text(raw)
    metrics = analyze_markdown(md)
    warnings: List[str] = []
    if bom_removed:
        warnings.append("源文件带 UTF-8 BOM，已在归一化时去除。")
    if len(md.encode("utf-8")) > SIZE_WARN_BYTES:
        warnings.append(
            "归一化 md 超过 20MB，后续阶段请按章节分块读取，避免一次性载入。"
        )

    failures = gate_failures(not md.strip(), metrics)
    report = build_report(prd, outdir, output, "direct", metrics, warnings)
    if failures:
        report["warnings"] = warnings + failures  # type: ignore[index]
        write_report(report_path, report)
        discard_output(output)
        report_failure(failures)
        return EXIT_GATE

    write_text(output, md)
    write_report(report_path, report)
    print_summary(report)
    return EXIT_OK


# ------------------------------------------------------------------ .docx 路径


def parse_converter_stdout(stdout: str) -> Dict[str, object]:
    """解析 ``convert.py --json`` 的 stdout；失败抛 ``ValueError``。"""
    text = stdout.strip()
    if not text:
        raise ValueError("转换器没有输出 JSON 报告")
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        start, end = text.find("{"), text.rfind("}")
        if start < 0 or end <= start:
            raise ValueError("转换器 stdout 不含 JSON 对象")
        try:
            parsed = json.loads(text[start : end + 1])
        except json.JSONDecodeError as exc:
            raise ValueError(f"转换器 JSON 报告解析失败：{exc}") from exc
    if not isinstance(parsed, dict):
        raise ValueError("转换器 JSON 报告不是对象")
    return parsed


def map_converter_report(
    raw: Dict[str, object], warnings: List[str]
) -> Tuple[Dict[str, object], List[str]]:
    """把转换器的 snake_case 报告映射成本脚本的 camelCase 指标。

    返回 ``(metrics, problems)``；``problems`` 非空即视为报告缺字段（P0）。
    """
    problems: List[str] = [
        f"转换器报告缺少字段 '{key}'。"
        for key in RAW_REPORT_KEYS
        if key not in raw
    ]
    checks_raw = raw.get("checks")
    if not isinstance(checks_raw, dict):
        problems.append("转换器报告缺少 'checks' 对象。")
        checks_raw = {}
    problems.extend(
        f"转换器报告缺少检查项 'checks.{key}'。"
        for key in RAW_CHECK_KEYS
        if key not in checks_raw
    )

    def as_int(container: Dict[str, object], key: str) -> int:
        value = container.get(key, 0)
        try:
            return int(value)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            problems.append(f"转换器报告字段 '{key}' 不是整数。")
            return 0

    hints = checks_raw.get("mojibake_hints", [])
    if not isinstance(hints, list):
        problems.append("转换器报告 'checks.mojibake_hints' 不是列表。")
        hints = []
    sections = raw.get("sections", [])
    if not isinstance(sections, list):
        problems.append("转换器报告 'sections' 不是列表。")
        sections = []
    conv_warnings = raw.get("warnings", [])
    if not isinstance(conv_warnings, list):
        problems.append("转换器报告 'warnings' 不是列表。")
        conv_warnings = []
    warnings.extend(str(item) for item in conv_warnings)

    sample = checks_raw.get("cjk_missing_sample")
    if sample:
        warnings.append(f"cjk_missing_sample: {sample}")

    metrics: Dict[str, object] = {
        "chars": as_int(raw, "chars"),
        "images": as_int(raw, "images"),
        "tableRows": as_int(raw, "table_lines"),
        "sections": [str(item) for item in sections],
        "checks": {
            "replacementChars": as_int(checks_raw, "replacement_chars"),
            "mojibakeHints": [str(hint) for hint in hints],
            "cjkMissingCount": as_int(checks_raw, "cjk_missing_count"),
        },
    }
    return metrics, problems


def probe_converter(convert_script: Path) -> Tuple[bool, Optional[str]]:
    """探测转换器是否可读；返回 ``(是否可读, stat 失败原因)``。

    ``Path.is_file()`` 在受限沙箱里可能对跨技能目录抛 ``PermissionError``（``OSError``
    子类）。这里统一吞掉，让调用方走同一条「缺少转换器」失败路径，而不是抛出 traceback。
    """
    try:
        return convert_script.is_file(), None
    except OSError as exc:
        return False, f"{type(exc).__name__}: {exc.strerror or exc}"


def run_docx(
    prd: Path, outdir: Path, output: Path, report_path: Path, convert_script: Path
) -> int:
    """``.docx``：调用 ``convert.py --json --strict`` 并做门禁。"""
    available, stat_error = probe_converter(convert_script)
    if stat_error is not None:
        message = f"无法访问 doc-to-markdown 转换器：{convert_script}（{stat_error}）"
        report = build_report(
            prd,
            outdir,
            output,
            "doc-to-markdown",
            _empty_metrics(),
            [message],
        )
        write_report(report_path, report)
        discard_output(output)
        report_failure(
            [
                message + "，无法转换 .docx。",
                "请检查该路径的读取权限，或用 --convert-script 指定可读的 convert.py 路径。",
            ]
        )
        return EXIT_GATE

    if not available:
        report = build_report(
            prd,
            outdir,
            output,
            "doc-to-markdown",
            _empty_metrics(),
            [f"找不到 doc-to-markdown 转换器：{convert_script}"],
        )
        write_report(report_path, report)
        discard_output(output)
        report_failure(
            [
                "缺少 doc-to-markdown 转换器，无法转换 .docx。",
                "请先安装 doc-to-markdown 技能，或用 --convert-script 指定 convert.py 路径。",
            ]
        )
        return EXIT_GATE

    cmd = [
        sys.executable,
        str(convert_script),
        str(prd),
        "-o",
        str(output),
        "--json",
        "--strict",
    ]
    try:
        proc = subprocess.run(
            cmd, capture_output=True, timeout=CONVERT_TIMEOUT, check=False
        )
    except OSError as exc:
        report = build_report(
            prd,
            outdir,
            output,
            "doc-to-markdown",
            _empty_metrics(),
            [f"无法执行转换器：{exc}"],
        )
        write_report(report_path, report)
        discard_output(output)
        report_failure([f"无法执行转换器：{exc}"])
        return EXIT_GATE
    except subprocess.TimeoutExpired:
        report = build_report(
            prd,
            outdir,
            output,
            "doc-to-markdown",
            _empty_metrics(),
            [f"转换超时（>{CONVERT_TIMEOUT}s）。"],
        )
        write_report(report_path, report)
        discard_output(output)
        report_failure([f"转换超时（>{CONVERT_TIMEOUT}s），文档可能过大或转换器卡住。"])
        return EXIT_GATE

    stdout = proc.stdout.decode("utf-8", "replace")
    stderr = proc.stderr.decode("utf-8", "replace").strip()
    warnings: List[str] = []

    try:
        raw = parse_converter_stdout(stdout)
    except ValueError as exc:
        report = build_report(
            prd,
            outdir,
            output,
            "doc-to-markdown",
            _empty_metrics(),
            [f"{exc}；转换器退出码 {proc.returncode}。"]
            + ([f"转换器 stderr: {stderr}"] if stderr else []),
        )
        write_report(report_path, report)
        discard_output(output)
        report_failure(
            [
                f"转换器没有给出可解析的报告（退出码 {proc.returncode}）。",
                *([f"转换器 stderr: {stderr}"] if stderr else []),
            ]
        )
        return EXIT_GATE

    metrics, problems = map_converter_report(raw, warnings)
    extra: List[str] = list(problems)
    if proc.returncode != 0:
        extra.append(f"转换器以退出码 {proc.returncode} 结束（--strict 判定不合格）。")
        if stderr:
            warnings.append(f"converter_stderr: {stderr}")
    # 转换器会在测量前补一个结尾换行，空文档因此给出 chars == 1；
    # 必须回读归一化产物并用 ``strip()`` 判空，否则空白产物会蒙混过门禁。
    content = ""
    if not output.is_file() or output.stat().st_size == 0:
        extra.append(f"转换器未写出归一化 md：{relative_output(output, outdir)}")
    else:
        try:
            content = output.read_text(encoding="utf-8")
        except UnicodeDecodeError as exc:
            extra.append(
                f"归一化 md 不是合法 UTF-8：{exc.reason}（字节偏移 {exc.start}）。"
            )

    failures = gate_failures(not content.strip(), metrics, extra)
    report = build_report(prd, outdir, output, "doc-to-markdown", metrics, warnings)
    if failures:
        report["warnings"] = warnings + failures  # type: ignore[index]
        write_report(report_path, report)
        discard_output(output)
        report_failure(failures)
        return EXIT_GATE

    write_report(report_path, report)
    print_summary(report)
    return EXIT_OK


# ------------------------------------------------------------------ 入口


def print_summary(report: Dict[str, object]) -> None:
    checks = report["checks"]  # type: ignore[index]
    print(
        f"归一化完成：{report['source']} -> {report['output']}"
        f" | 工具 {report['tool']}"
        f" | 字符 {report['chars']}"
        f" | 图片 {report['images']}"
        f" | 表格行 {report['tableRows']}"
        f" | U+FFFD {checks['replacementChars']}"
        f" | 乱码标记 {len(checks['mojibakeHints'])}"
        f" | 中文丢字 {checks['cjkMissingCount']}",
        file=sys.stderr,
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="把 PRD（.md/.docx）归一化成 temp/prd.normalized.md 并做编码门禁。",
    )
    parser.add_argument("--prd", required=True, help="PRD 路径（.md 或 .docx）")
    parser.add_argument("--outdir", required=True, help="输出目录（产物写入其下的 temp/）")
    parser.add_argument(
        "--convert-script",
        default=None,
        help="doc-to-markdown 的 convert.py 路径，默认取同机技能安装位置",
    )
    return parser


def main(argv: Optional[Iterable[str]] = None) -> int:
    args = build_parser().parse_args(list(argv) if argv is not None else None)

    prd = Path(args.prd).expanduser()
    outdir = Path(args.outdir).expanduser()
    suffix = prd.suffix.lower()

    if suffix not in SUPPORTED_SUFFIXES:
        print(
            f"不支持的扩展名：{suffix or '(无扩展名)'}。"
            "本脚本只接受 .md 与 .docx；.doc/.pdf/.pptx 请先用 doc-to-markdown 转换后再传入。",
            file=sys.stderr,
        )
        return EXIT_USAGE
    if not prd.is_file():
        print(f"PRD 文件不存在：{args.prd}", file=sys.stderr)
        return EXIT_USAGE
    if outdir.exists() and not outdir.is_dir():
        print(f"--outdir 不是目录：{args.outdir}", file=sys.stderr)
        return EXIT_USAGE

    temp_dir = outdir / "temp"
    output = temp_dir / NORMALIZED_NAME
    report_path = temp_dir / REPORT_NAME

    if suffix == ".md":
        return run_markdown(prd, outdir, output, report_path)

    convert_script = (
        Path(args.convert_script).expanduser()
        if args.convert_script
        else DEFAULT_CONVERT_SCRIPT
    )
    return run_docx(prd, outdir, output, report_path, convert_script)


if __name__ == "__main__":
    raise SystemExit(main())
