#!/usr/bin/env bash
# share-task-skill 安装脚本（plugin 模式）
# 将 skill 注册为本地 plugin，支持 Claude Code 的 plugin-name:skill-name 格式
# 子命令：install / uninstall / hooks（向 ~/.claude/settings.json 注册自动消费 hooks）

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PLUGIN_NAME="share-task"
CLAUDE_PLUGINS_DIR="$HOME/.claude/plugins"
INSTALLED_JSON="${CLAUDE_PLUGINS_DIR}/installed_plugins.json"
INSTALL_PATH="${CLAUDE_PLUGINS_DIR}/${PLUGIN_NAME}"

# hooks 子命令的插件根目录 = install.sh 自身所在目录（任意 clone 位置均可正确注册）。
# 建议在稳定的源码仓路径下执行（避免使用 cache 版本目录：插件升级后版本号变化会导致 hook 指向失效）。
# hook command 模板已用单引号包裹，路径含中文/空格均可；含单引号的路径一律拒绝注册（见 install_hooks）。
PLUGIN_ROOT="$SCRIPT_DIR"

# 检测目标安装方式
detect_install_mode() {
  # 如果 isoftstone-skills 目录下，用软链接
  local canonical_src
  canonical_src="$(cd "$SCRIPT_DIR" && pwd)"

  if [[ "$canonical_src" != "$INSTALL_PATH" ]]; then
    echo "symlink"
  else
    echo "direct"
  fi
}

# 安装到 ~/.claude/plugins/
install_plugin() {
  local mode
  mode="$(detect_install_mode)"

  mkdir -p "$CLAUDE_PLUGINS_DIR"

  # 创建指向源目录的软链接（或直接拷贝）
  if [[ "$mode" == "symlink" ]]; then
    if [[ -L "$INSTALL_PATH" ]]; then
      echo "软链接已存在: $INSTALL_PATH -> $(readlink "$INSTALL_PATH")"
    elif [[ -d "$INSTALL_PATH" ]]; then
      echo "目标目录已存在: ${INSTALL_PATH}（非软链接），将覆盖"
      rm -rf "$INSTALL_PATH"
      ln -s "$SCRIPT_DIR" "$INSTALL_PATH"
      echo "已替换为软链接: $INSTALL_PATH -> $SCRIPT_DIR"
    else
      ln -s "$SCRIPT_DIR" "$INSTALL_PATH"
      echo "已创建软链接: $INSTALL_PATH -> $SCRIPT_DIR"
    fi
  else
    echo "源目录即安装目录，无需操作"
  fi

  # 注册到 installed_plugins.json
  register_plugin
}

# 注册到 installed_plugins.json
register_plugin() {
  local now
  now="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"

  if [[ ! -f "$INSTALLED_JSON" ]]; then
    echo '{"version":2,"plugins":{}}' > "$INSTALLED_JSON"
  fi

  # 版本号从 package.json 读，避免这里的常量和包版本各写各的而漂移
  # P0-2：路径经 env 进 node，脚本体用单引号包死（原写法把 '$PLUGIN_ROOT' 拼进 node -p 表达式 = JS 代码位）
  local plugin_version
  plugin_version="$(
    ST_PLUGIN_ROOT="$PLUGIN_ROOT" node -e '
      const fs = require("fs");
      try {
        const pkg = JSON.parse(fs.readFileSync(process.env.ST_PLUGIN_ROOT + "/package.json", "utf8"));
        if (typeof pkg.version === "string") process.stdout.write(pkg.version);
      } catch (e) {
        // 读不到或解析失败：输出保持为空，由下面的非空校验报错退出
      }
    ' 2>/dev/null || true
  )"
  if [[ -z "$plugin_version" ]]; then
    echo "错误：读不到 $PLUGIN_ROOT/package.json 的 version，无法注册插件版本" >&2
    exit 1
  fi

  # 用 node 来安全地操作 JSON
  # P0-2：与 install_hooks 同一形状——脚本体单引号包死，数据一律走 env，
  # 不做任何字符串拼接（version / 路径 / 时间戳都可能是外部可控数据，拼进双引号即落进 JS 代码位）
  ST_INSTALLED_JSON="$INSTALLED_JSON" \
  ST_PLUGIN_NAME="$PLUGIN_NAME" \
  ST_INSTALL_PATH="$INSTALL_PATH" \
  ST_PLUGIN_VERSION="$plugin_version" \
  ST_NOW="$now" \
  node -e '
    const fs = require("fs");
    const path = process.env.ST_INSTALLED_JSON;
    const data = JSON.parse(fs.readFileSync(path, "utf8"));

    const key = process.env.ST_PLUGIN_NAME + "@local";
    data.plugins[key] = [{
      scope: "user",
      installPath: process.env.ST_INSTALL_PATH,
      version: process.env.ST_PLUGIN_VERSION,
      installedAt: process.env.ST_NOW,
      lastUpdated: process.env.ST_NOW,
      gitCommitSha: "local"
    }];

    fs.writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
    console.log("已注册到 installed_plugins.json: " + key);
  '

  # 确保旧 skills 目录不存在（避免冲突）
  local old_skill="$HOME/.claude/skills/${PLUGIN_NAME}"
  if [[ -d "$old_skill" ]]; then
    rm -rf "$old_skill"
    echo "已清理旧 skill 目录: $old_skill"
  fi
}

# 卸载
uninstall() {
  # 移除软链接或目录
  if [[ -L "$INSTALL_PATH" || -d "$INSTALL_PATH" ]]; then
    rm -rf "$INSTALL_PATH"
    echo "已移除: $INSTALL_PATH"
  fi

  # 从 installed_plugins.json 移除（同 register_plugin：脚本体单引号、数据走 env）
  # 注：原来靠顶层 `return` 兜"文件不存在就跳过"，但 node 24 的 -e 按 script 编译，
  # 顶层 return 直接 SyntaxError（本机实测，uninstall 整段失效）→ 改成正向 if 块，语义不变。
  ST_INSTALLED_JSON="$INSTALLED_JSON" ST_PLUGIN_NAME="$PLUGIN_NAME" node -e '
    const fs = require("fs");
    const path = process.env.ST_INSTALLED_JSON;
    if (fs.existsSync(path)) {
      const data = JSON.parse(fs.readFileSync(path, "utf8"));
      delete data.plugins[process.env.ST_PLUGIN_NAME + "@local"];
      fs.writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
      console.log("已从 installed_plugins.json 移除");
    }
  '

  echo "卸载完成"
}

# 注册 claude 侧自动消费 hooks（幂等，可重复执行）
install_hooks() {
  local settings_json="$HOME/.claude/settings.json"

  # P0-3：hook_command 里的路径不是"跑一次"的数据，而是被写进 ~/.claude/settings.json、
  # 之后每个会话由宿主 shell 重新解析执行的命令。外层用单引号包裹，路径里只要出现一个 '
  # 就会闭合引号并把后半段变成命令位（转义不可行：宿主再解析时仍会被拆）。因此拒绝式校验，
  # 并在任何写动作（含 mkdir）之前退出。
  case "$PLUGIN_ROOT" in
    *"'"*)
      echo "错误：插件路径含单引号（${PLUGIN_ROOT}），无法安全注册 session hook。" >&2
      echo "请把插件目录放在不含单引号的路径下再重试（其余字符包括空格/中文均可）。" >&2
      exit 2
      ;;
  esac

  local hook_command="bash '${PLUGIN_ROOT}/scripts/consume.sh' --auto --platform claude"

  if [[ ! -f "${PLUGIN_ROOT}/scripts/consume.sh" ]]; then
    echo "警告: 未找到 ${PLUGIN_ROOT}/scripts/consume.sh（hooks 将在脚本就位后自动生效）"
  fi

  mkdir -p "$HOME/.claude"

  # 用 node 幂等合并 settings.json（与 register_plugin 的 node 先例一致，不依赖 jq）
  ST_FILE="${settings_json}" ST_CMD="${hook_command}" node -e '
    // [share-task-hooks-merge:start]
    const fs = require("fs");
    const file = process.env.ST_FILE;
    const cmd = process.env.ST_CMD;
    let data;
    if (fs.existsSync(file)) {
      try {
        data = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch (e) {
        console.error("ERROR: " + file + " 不是合法 JSON，已取消修改（请先修复后重试）");
        process.exit(1);
      }
    } else {
      data = {}; // settings.json 不存在则从空对象创建
    }
    data.hooks = data.hooks || {};
    let changed = false;
    for (const evt of ["SessionStart", "UserPromptSubmit"]) {
      const list = Array.isArray(data.hooks[evt]) ? data.hooks[evt] : [];
      const exists = list.some(
        (entry) =>
          entry &&
          Array.isArray(entry.hooks) &&
          entry.hooks.some((h) => h && h.type === "command" && h.command === cmd)
      );
      if (exists) {
        console.log("已存在 " + evt + " hook，跳过");
      } else {
        list.push({ hooks: [{ type: "command", command: cmd }] });
        changed = true;
        console.log("已注册 " + evt + " hook");
      }
      data.hooks[evt] = list;
    }
    if (changed) {
      fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
      console.log("已写入: " + file);
    } else {
      console.log("无需修改: " + file);
    }
    // [share-task-hooks-merge:end]
  '
}

# 主逻辑
case "${1:-install}" in
  install)
    install_plugin
    echo ""
    echo "安装完成！重启 Claude Code 后生效。"
    echo "可用命令："
    echo "  /share-task:start {口令} {平台名}"
    echo "  /share-task:set"
    echo "  /share-task:get {口令} {平台名}"
    echo "  /share-task:clear"
    ;;
  uninstall)
    uninstall
    ;;
  hooks)
    install_hooks
    echo ""
    echo "hooks 注册完成！重启 Claude Code 后生效。"
    echo "SessionStart + UserPromptSubmit 将自动消费共享黑板消息并注入上下文。"
    ;;
  *)
    echo "用法: $0 [install|uninstall|hooks]"
    echo ""
    echo "子命令:"
    echo "  install    安装 plugin（软链接 + 注册到 installed_plugins.json）"
    echo "  uninstall  卸载 plugin"
    echo "  hooks      注册 claude 侧自动消费 hooks 到 ~/.claude/settings.json（幂等，可重复执行）"
    ;;
esac
