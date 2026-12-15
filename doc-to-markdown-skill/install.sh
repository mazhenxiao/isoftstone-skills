#!/usr/bin/env bash
# doc-to-markdown 本地安装脚本（plugin 模式）
# 子命令：install / uninstall / check / deps

set -euo pipefail

PLUGIN_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_NAME="doc-to-markdown"
CLAUDE_PLUGINS_DIR="${CLAUDE_PLUGINS_DIR:-$HOME/.claude/plugins}"
INSTALL_PATH="${CLAUDE_PLUGINS_DIR}/${PLUGIN_NAME}"
INSTALLED_JSON="${CLAUDE_PLUGINS_DIR}/installed_plugins.json"
PY="${PYTHON:-python3}"

usage() {
  cat <<'EOF'
用法: ./install.sh <命令>

命令:
  install    软链本插件到 ~/.claude/plugins/doc-to-markdown 并注册
  uninstall  移除本插件软链与注册项（只处理指向本目录的软链）
  check      检查 Python 依赖与可选工具（OCR / LibreOffice）
  deps       安装 Python 依赖（pip install -r requirements.txt）

环境变量:
  CLAUDE_PLUGINS_DIR  Claude Code 插件目录，默认 ~/.claude/plugins
  PYTHON              Python 解释器，默认 python3
EOF
}

register_plugin() {
  if ! command -v node >/dev/null 2>&1; then
    echo "警告: 未找到 node，跳过 installed_plugins.json 注册；插件软链仍可用。" >&2
    return
  fi

  local version
  version="$(
    DM_PLUGIN_ROOT="$PLUGIN_ROOT" node -e '
      const fs = require("fs");
      try {
        const pkg = JSON.parse(fs.readFileSync(process.env.DM_PLUGIN_ROOT + "/package.json", "utf8"));
        if (typeof pkg.version === "string") process.stdout.write(pkg.version);
      } catch (e) {}
    ' 2>/dev/null || true
  )"
  if [[ -z "$version" ]]; then
    echo "错误: 读不到 $PLUGIN_ROOT/package.json 的 version，无法注册" >&2
    exit 1
  fi

  mkdir -p "$CLAUDE_PLUGINS_DIR"
  if [[ ! -f "$INSTALLED_JSON" ]]; then
    echo '{"version":2,"plugins":{}}' > "$INSTALLED_JSON"
  fi

  DM_JSON="$INSTALLED_JSON" \
  DM_NAME="$PLUGIN_NAME" \
  DM_PATH="$INSTALL_PATH" \
  DM_VERSION="$version" \
  node -e '
    const fs = require("fs");
    const file = process.env.DM_JSON;
    let data;
    try {
      data = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (e) {
      console.error("错误: " + file + " 不是合法 JSON，已取消修改");
      process.exit(1);
    }
    data.plugins = data.plugins || {};
    const now = new Date().toISOString();
    const key = process.env.DM_NAME + "@local";
    data.plugins[key] = [{
      scope: "user",
      installPath: process.env.DM_PATH,
      version: process.env.DM_VERSION,
      installedAt: now,
      lastUpdated: now,
      gitCommitSha: "local"
    }];
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
    console.log("已注册: " + key);
  '
}

install_plugin() {
  mkdir -p "$CLAUDE_PLUGINS_DIR"
  if [[ -L "$INSTALL_PATH" ]]; then
    local current
    current="$(readlink "$INSTALL_PATH")"
    if [[ "$current" == "$PLUGIN_ROOT" ]]; then
      echo "已安装: $INSTALL_PATH -> $PLUGIN_ROOT"
      register_plugin
      return
    fi
    echo "错误: $INSTALL_PATH 已是指向 $current 的软链；为避免覆盖，已停止。" >&2
    exit 1
  fi
  if [[ -e "$INSTALL_PATH" ]]; then
    echo "错误: $INSTALL_PATH 已存在且不是软链；为避免覆盖，已停止。" >&2
    echo "请先手动移走或删除后再执行 install。" >&2
    exit 1
  fi
  ln -s "$PLUGIN_ROOT" "$INSTALL_PATH"
  echo "已创建软链: $INSTALL_PATH -> $PLUGIN_ROOT"
  register_plugin
  echo "安装完成。Claude Code 重启后可调用 /${PLUGIN_NAME}:${PLUGIN_NAME}。"
}

uninstall_plugin() {
  if [[ -L "$INSTALL_PATH" ]]; then
    local current
    current="$(readlink "$INSTALL_PATH")"
    if [[ "$current" != "$PLUGIN_ROOT" ]]; then
      echo "错误: $INSTALL_PATH 指向 ${current}，不是本插件；已停止。" >&2
      exit 1
    fi
    rm "$INSTALL_PATH"
    echo "已移除软链: $INSTALL_PATH"
  elif [[ -e "$INSTALL_PATH" ]]; then
    echo "错误: $INSTALL_PATH 不是软链；为避免误删，已停止。" >&2
    exit 1
  else
    echo "未安装: $INSTALL_PATH 不存在"
  fi

  if command -v node >/dev/null 2>&1 && [[ -f "$INSTALLED_JSON" ]]; then
    DM_JSON="$INSTALLED_JSON" DM_NAME="$PLUGIN_NAME" node -e '
      const fs = require("fs");
      const file = process.env.DM_JSON;
      let data;
      try {
        data = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch (e) {
        console.error("错误: " + file + " 不是合法 JSON，已取消修改");
        process.exit(1);
      }
      if (data.plugins && data.plugins[process.env.DM_NAME + "@local"]) {
        delete data.plugins[process.env.DM_NAME + "@local"];
        fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
        console.log("已移除注册项");
      }
    '
  fi
  echo "卸载完成。"
}

check_deps() {
  local failed=0
  if ! "$PY" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)'; then
    echo "错误: 需要 Python 3.10+，当前 $("$PY" -V 2>&1)" >&2
    exit 1
  fi
  "$PY" - <<'PY' || failed=1
import importlib.metadata as meta
import sys

mods = {
    "markitdown": "markitdown",
    "python-docx": "docx",
    "python-pptx": "pptx",
    "openpyxl": "openpyxl",
    "lxml": "lxml",
    "Pillow": "PIL",
}
# PyMuPDF 是"软依赖"：缺了仍能转 PDF（走 markitdown 文本），只是中文覆盖校验与视觉模式跳过。
# 所以它不进 mods 的硬失败名单，单独探测给提示（Global Constraint 3）。
SOFT = {"PyMuPDF": "pymupdf"}
missing = []
for dist, mod in mods.items():
    try:
        __import__(mod)
    except ImportError:
        missing.append(dist)
if missing:
    print("缺少:", ", ".join(missing))
    sys.exit(1)
for dist in mods:
    print(dist, meta.version(dist))
for dist, mod in SOFT.items():
    try:
        __import__(mod)
        print(f"{dist} (可选): 已安装", meta.version(dist))
    except ImportError:
        print(f"{dist} (可选): 未安装 → PDF 只走 markitdown 文本，中文覆盖校验与视觉模式跳过")
    except meta.PackageNotFoundError:
        print(f"{dist} (可选): 已安装（版本元数据读不到）")
PY

  for tool in soffice tesseract pdftoppm; do
    if command -v "$tool" >/dev/null 2>&1; then
      echo "可选工具 $tool: $(command -v "$tool")"
    else
      echo "可选工具 $tool: 未安装"
    fi
  done
  if command -v tesseract >/dev/null 2>&1; then
    if tesseract --list-langs 2>/dev/null | grep -q '^chi_sim$'; then
      echo "tesseract chi_sim: 已安装"
    else
      echo "tesseract chi_sim: 未安装（扫描版中文 PDF 需要）"
    fi
  fi

  if [[ "$failed" -ne 0 ]]; then
    echo "依赖检查未通过；可执行: $0 deps" >&2
    exit 1
  fi
}

install_deps() {
  "$PY" -m pip install -r "$PLUGIN_ROOT/skills/doc-to-markdown/requirements.txt"
  echo "Python 依赖安装完成。"
}

case "${1:-help}" in
  install) install_plugin ;;
  uninstall) uninstall_plugin ;;
  check) check_deps ;;
  deps) install_deps ;;
  help|-h|--help) usage ;;
  *)
    usage
    exit 2
    ;;
esac
