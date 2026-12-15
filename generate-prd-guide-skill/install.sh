#!/usr/bin/env bash
# generate-prd-guide 本地安装脚本（plugin 模式）
# 子命令：install / uninstall / check

set -euo pipefail

PLUGIN_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_NAME="generate-prd-guide"
CLAUDE_PLUGINS_DIR="${CLAUDE_PLUGINS_DIR:-$HOME/.claude/plugins}"
INSTALL_PATH="${CLAUDE_PLUGINS_DIR}/${PLUGIN_NAME}"
INSTALLED_JSON="${CLAUDE_PLUGINS_DIR}/installed_plugins.json"
QODER_SKILLS_DIR="${QODER_SKILLS_DIR:-$HOME/.qoder/skills}"
PY="${PYTHON:-python3}"

usage() {
  cat <<'EOF'
用法: ./install.sh <命令>

命令:
  install    软链本插件到 ~/.claude/plugins/generate-prd-guide 并注册
  uninstall  移除本插件软链与注册项（只处理指向本目录的软链）
  check      检查 Python、pytest、脚本可编译，以及 .docx 输入所需的 doc-to-markdown

环境变量:
  CLAUDE_PLUGINS_DIR  Claude Code 插件目录，默认 ~/.claude/plugins
  PYTHON              Python 解释器，默认 python3

说明:
  脚本纯 stdlib，无 pip 依赖，故无 deps 子命令。
  QoderCLI 侧的 ~/.qoder/skills/ 是实体目录而非软链，需自行同步，见 README「安装」。
EOF
}

register_plugin() {
  if ! command -v node >/dev/null 2>&1; then
    echo "警告: 未找到 node，跳过 installed_plugins.json 注册；插件软链仍可用。" >&2
    return
  fi

  local version
  version="$(
    PLG_PLUGIN_ROOT="$PLUGIN_ROOT" node -e '
      const fs = require("fs");
      try {
        const pkg = JSON.parse(fs.readFileSync(process.env.PLG_PLUGIN_ROOT + "/package.json", "utf8"));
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

  PLG_JSON="$INSTALLED_JSON" \
  PLG_NAME="$PLUGIN_NAME" \
  PLG_PATH="$INSTALL_PATH" \
  PLG_VERSION="$version" \
  node -e '
    const fs = require("fs");
    const file = process.env.PLG_JSON;
    let data;
    try {
      data = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (e) {
      console.error("错误: " + file + " 不是合法 JSON，已取消修改");
      process.exit(1);
    }
    data.plugins = data.plugins || {};
    const now = new Date().toISOString();
    const key = process.env.PLG_NAME + "@local";
    data.plugins[key] = [{
      scope: "user",
      installPath: process.env.PLG_PATH,
      version: process.env.PLG_VERSION,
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
    PLG_JSON="$INSTALLED_JSON" PLG_NAME="$PLUGIN_NAME" node -e '
      const fs = require("fs");
      const file = process.env.PLG_JSON;
      let data;
      try {
        data = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch (e) {
        console.error("错误: " + file + " 不是合法 JSON，已取消修改");
        process.exit(1);
      }
      if (data.plugins && data.plugins[process.env.PLG_NAME + "@local"]) {
        delete data.plugins[process.env.PLG_NAME + "@local"];
        fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
        console.log("已移除注册项");
      }
    '
  fi
  echo "卸载完成。"
}

check_env() {
  local failed=0
  if ! command -v "$PY" >/dev/null 2>&1; then
    echo "错误: 未找到 $PY" >&2
    exit 1
  fi
  echo "python: $("$PY" -V 2>&1)"

  if "$PY" -m pytest --version >/dev/null 2>&1; then
    echo "pytest: $("$PY" -m pytest --version 2>&1 | head -1)"
  else
    echo "pytest: 未安装（跑 test/run.sh 需要）"
  fi

  if "$PY" -m compileall -q "$PLUGIN_ROOT/skills" >/dev/null 2>&1; then
    echo "脚本编译: 通过"
  else
    echo "错误: 脚本编译失败" >&2
    failed=1
  fi
  find "$PLUGIN_ROOT/skills" -name '__pycache__' -type d -prune -exec rm -rf {} + 2>/dev/null || true

  local convert="$QODER_SKILLS_DIR/doc-to-markdown/scripts/convert.py"
  if [[ -f "$convert" ]]; then
    echo "doc-to-markdown: 已安装（${convert}）"
  else
    echo "doc-to-markdown: 未安装 —— .docx PRD 无法转换，请改用 .md 或先装该插件"
  fi

  if [[ "$failed" -ne 0 ]]; then
    exit 1
  fi
}

case "${1:-help}" in
  install) install_plugin ;;
  uninstall) uninstall_plugin ;;
  check) check_env ;;
  help|-h|--help) usage ;;
  *)
    usage
    exit 2
    ;;
esac
