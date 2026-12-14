#!/usr/bin/env python3
"""仓库级 skill 一致性检查。

对应 docs/adding-a-skill.md 的三态流程：新增/修改/删除 skill 后，注册面是否真的同步完。
判定分两档：

  FAIL  机器能确定这就是错的（注册面不一致、缓存入库、版本号分叉、链接指向不存在的文件）
  WARN  历史遗留或需要人判断（旧插件缺骨架文件、硬编码家目录探测）

默认只有 FAIL 让退出码非零；--strict 时 WARN 也算失败。
"""

from __future__ import annotations

import fnmatch
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SKELETON = ("package.json", "install.sh", "test", "docs")

#: 已知的本机路径残留，按「棘轮」处理：条目只许删不许加。
#: 每条都要写清为什么可以先欠着，清理掉之后把条目删掉即可。
LEGACY_HOME_PATHS = {
    # 2026-12 收录 generate-prd-guide 时已存在。仓库从 work/个人积累 迁到 mazhenxiao 后
    # 文档没跟上，路径已失效；属 share-task 的独立修复，不在本次范围。
    "share-task-skill/references/cross-platform-protocol.md": "文档写死已失效的旧仓库路径",
    # 个人黑板地址被当成默认配置提交，需要改成运行时解析后再摘除
    "share-task-skill/skills/start/config.json": "个人机器状态入库，待改为运行时解析",
    # 测试注释里记录的一次事故，无害
    "share-task-skill/test/isolation.test.sh": "注释中的历史事故记录",
}


class Report:
    def __init__(self) -> None:
        self.fail: list[str] = []
        self.warn: list[str] = []
        self.ok: list[str] = []

    def F(self, msg: str) -> None:
        self.fail.append(msg)

    def W(self, msg: str) -> None:
        self.warn.append(msg)

    def O(self, msg: str) -> None:
        self.ok.append(msg)


def plugin_dirs() -> list[Path]:
    return sorted(p for p in ROOT.iterdir() if p.is_dir() and p.name.endswith("-skill"))


def load_marketplace(rep: Report) -> dict:
    path = ROOT / ".claude-plugin" / "marketplace.json"
    if not path.is_file():
        rep.F(".claude-plugin/marketplace.json 不存在")
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        rep.F(f".claude-plugin/marketplace.json 不是合法 JSON：{exc}")
        return {}
    rep.O("marketplace.json 合法 JSON")
    return data


def check_registry(rep: Report, data: dict, dirs: list[Path]) -> dict[str, dict]:
    entries = {e.get("name"): e for e in data.get("plugins", []) if e.get("name")}
    dir_names = {d.name for d in dirs}

    declared = {Path(str(e.get("source", {}).get("path", ""))).name for e in entries.values()}
    for missing in sorted(declared - dir_names):
        rep.F(f"marketplace 声明了 {missing}，但仓库里没有这个目录")
    for orphan in sorted(dir_names - declared):
        rep.F(f"{orphan}/ 存在，但 marketplace.json 没有对应条目（删除/新增未同步）")

    for name, entry in sorted(entries.items()):
        rel = str(entry.get("source", {}).get("path", ""))
        if not (ROOT / rel).is_dir():
            rep.F(f"插件 {name}: marketplace path={rel} 不存在")
            continue
        entry["_dir"] = ROOT / rel
        plugin_json = ROOT / rel / ".claude-plugin" / "plugin.json"
        if not plugin_json.is_file():
            rep.F(f"插件 {name}: 缺 {rel}/.claude-plugin/plugin.json")
            continue
        try:
            manifest = json.loads(plugin_json.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            rep.F(f"插件 {name}: plugin.json 不是合法 JSON：{exc}")
            continue
        if manifest.get("name") != name:
            rep.F(f"插件 {name}: plugin.json 的 name={manifest.get('name')!r} 与 marketplace 不一致")
        if not manifest.get("description"):
            rep.F(f"插件 {name}: plugin.json 缺 description")
        rep.O(f"插件 {name}: 目录与注册条目对应")
        entry["_dir"] = ROOT / rel
    return entries


def check_readme(rep: Report, entries: dict[str, dict]) -> None:
    readme = ROOT / "README.md"
    if not readme.is_file():
        rep.F("README.md 不存在")
        return
    text = readme.read_text(encoding="utf-8")
    for name, entry in sorted(entries.items()):
        rel = str(entry.get("source", {}).get("path", ""))
        for needle, why in (
            (f"/plugin install {name}@isoftstone-skills", "安装段缺 /plugin install 行"),
            (f"### {name}\n", "插件列表缺 ### 小节"),
            (f"]({rel}/README.md)", f"缺「完整说明」链接或指向不到 {rel}/README.md"),
        ):
            if needle not in text:
                rep.F(f"README.md：{why}")
        if not (ROOT / rel / "README.md").is_file():
            rep.F(f"README.md：小节链接的 target {rel}/README.md 不存在")
        deps = text.split("## 依赖", 1)
        if len(deps) == 2 and name not in deps[1]:
            rep.W(f"README.md 依赖章节未提及 {name}")
        else:
            rep.O(f"README.md：{name} 三处注册面齐全")


def check_tracked_noise(rep: Report) -> None:
    tracked = tracked_files()
    noise = [f for f in tracked if re.search(r"__pycache__|\.py[cod]$|\.pytest_cache|\.DS_Store|^temp/|/temp/", f)]
    if noise:
        rep.F("已入库的缓存/产物文件（净化未做）：" + ", ".join(noise[:8]) + (" …" if len(noise) > 8 else ""))
    else:
        rep.O(f"{len(tracked)} 个未忽略文件，无缓存/运行产物入库")

    home = str(Path.home())
    hits = [f for f in tracked if home in read_file(f)]
    fresh = [f for f in hits if f not in LEGACY_HOME_PATHS]
    exempt = [f for f in hits if f in LEGACY_HOME_PATHS]
    if fresh:
        rep.F(
            f"文件里出现本机绝对路径 {home}："
            + ", ".join(fresh[:8])
            + "（新增内容不得带本机路径，既有债见 LEGACY_HOME_PATHS）"
        )
    else:
        rep.O(f"无新增本机绝对路径（历史豁免 {len(exempt)}/{len(LEGACY_HOME_PATHS)} 处）")
    for stale in sorted(set(LEGACY_HOME_PATHS) - set(hits)):
        rep.W(f"LEGACY_HOME_PATHS 的 {stale} 已不再命中，豁免条目该删了")


def check_versions(rep: Report, entries: dict[str, dict]) -> None:
    for name, entry in sorted(entries.items()):
        pkg = entry["_dir"] / "package.json"
        declared = entry.get("version")
        if not pkg.is_file():
            rep.W(f"{name}: 无 package.json，版本真相源缺失（marketplace 写的是 {declared}）")
            continue
        try:
            actual = json.loads(pkg.read_text(encoding="utf-8")).get("version")
        except json.JSONDecodeError as exc:
            rep.F(f"{name}: package.json 不是合法 JSON：{exc}")
            continue
        if actual != declared:
            rep.F(f"{name}: marketplace.json version={declared} 落后于 package.json version={actual}")
        else:
            rep.O(f"{name}: 版本号一致（{actual}）")


def check_skeleton(rep: Report, entries: dict[str, dict]) -> None:
    for name, entry in sorted(entries.items()):
        missing = [s for s in SKELETON if not (entry["_dir"] / s).exists()]
        if missing:
            rep.W(f"{name}: 骨架缺 {', '.join(missing)}")
        else:
            rep.O(f"{name}: 骨架齐全")


def check_workflows(rep: Report) -> None:
    for wf in sorted((ROOT / ".github" / "workflows").glob("*.yml")):
        text = wf.read_text(encoding="utf-8")
        for rel in re.findall(r'^\s*-\s+"([^"*]+/\*\*[^"]*)"', text, re.M):
            stem = rel.split("/**")[0]
            if not (ROOT / stem).exists():
                rep.F(f"{wf.name}: paths 指向不存在的 {stem}（删除插件时忘了删 workflow）")
        for rel in re.findall(r"cache-dependency-path:\s*(\S+)", text):
            if not (ROOT / rel).exists():
                rep.F(f"{wf.name}: cache-dependency-path 指向不存在的 {rel}")
        for rel in re.findall(r"bash\s+([^\s$;]+\.sh)", text):
            if not (ROOT / rel).exists():
                rep.F(f"{wf.name}: run 里 bash {rel} 不存在")
    rep.O("workflow 引用的路径全部存在")


def check_home_probing(rep: Report) -> None:
    hits = []
    files = git_lines("ls-files", "--cached", "--others", "--exclude-standard", "--", "*.py", "*.sh")
    for f in files:
        if Path(f) == Path(__file__).resolve().relative_to(ROOT):
            continue  # 本文件自带 Path.home() 与 ~/.{qoder,claude} 的字面量，跳过自检
        for i, line in enumerate(read_file(f).splitlines(), 1):
            if re.search(r"Path\.home\(\)|~/\.(qoder|claude)", line):
                hits.append(f"{f}:{i}")
    if hits:
        rep.W(f"依赖同机安装路径的探测（需确认有覆盖开关与 skip 闸）：{', '.join(hits[:6])}")


#: `$VAR` 紧跟全角标点时，bash 会把高位字节并进变量名，运行到该行即
#: "unbound variable" 崩掉（本仓库实测命中三次）。花括号定界可解。
DOLLAR_BEFORE_NONASCII = re.compile(r"\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7F]")


def check_shell_mangling(rep: Report) -> None:
    hits = []
    for f in git_lines("ls-files", "--cached", "--others", "--exclude-standard", "--", "*.sh"):
        for i, line in enumerate(read_file(f).splitlines(), 1):
            if DOLLAR_BEFORE_NONASCII.search(line):
                hits.append(f"{f}:{i}")
    if hits:
        rep.F(
            "shell 里 $VAR 紧跟全角标点（会 unbound variable，改 ${VAR}）："
            + ", ".join(hits[:6])
        )
    else:
        rep.O("shell 无 $VAR+全角标点 的定界隐患")


def git_lines(*args: str) -> list[str]:
    out = git_run(*args)
    return out.splitlines() if out else []


def tracked_files() -> list[str]:
    """已跟踪 + 未跟踪但未 ignored 的文件：提交前跑也能扫到本次新增的文件。"""
    return git_lines("ls-files", "--cached", "--others", "--exclude-standard")


def read_file(path: str) -> str:
    cache = read_file.__dict__.setdefault("cache", {})
    if path not in cache:
        try:
            cache[path] = (ROOT / path).read_text(encoding="utf-8", errors="replace")
        except OSError:
            cache[path] = ""
    return cache[path]


def git_run(*args: str) -> str | None:
    import subprocess

    proc = subprocess.run(
        ["git", *args], cwd=str(ROOT), capture_output=True, text=True
    )
    return proc.stdout if proc.returncode == 0 else None


def main(argv: list[str]) -> int:
    strict = "--strict" in argv
    rep = Report()

    dirs = plugin_dirs()
    data = load_marketplace(rep)
    entries = check_registry(rep, data, dirs)
    check_readme(rep, entries)
    check_tracked_noise(rep)
    check_versions(rep, entries)
    check_skeleton(rep, entries)
    check_workflows(rep)
    check_home_probing(rep)
    check_shell_mangling(rep)

    for line in rep.ok:
        print(f"  ok   {line}")
    for line in rep.warn:
        print(f"  WARN {line}")
    for line in rep.fail:
        print(f"  FAIL {line}")
    print(
        f"\nskill-lint: {len(rep.fail)} FAIL, {len(rep.warn)} WARN, "
        f"{len(rep.ok)} ok（插件 {len(dirs)} 个）"
    )
    if rep.fail:
        print("→ 对照 docs/adding-a-skill.md 把注册面补齐", file=sys.stderr)
        return 1
    if strict and rep.warn:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
