#!/usr/bin/env bash
# sync-index.sh — 原子写入 index.json，防止写入中断导致文件损坏
# 用法：sync-index.sh <blackboard-path> <json-content>
# 示例：sync-index.sh /path/to/blackboard '{"blackboard":"/path","tasks":{}}'

set -euo pipefail

BLACKBOARD="$1"
JSON_CONTENT="$2"
INDEX_FILE="${BLACKBOARD}/index.json"

# 确保黑板目录存在
mkdir -p "$BLACKBOARD"

# 写入临时文件（mktemp 独占创建 + 随机后缀：原来的 .index.tmp.$$ 只有 pid 空间，
# 可被同目录写权限方抢先占位/换符号链接 → index.json 内容写进任意文件，injection-audit B-P2-1）
TMP_FILE="$(mktemp "${BLACKBOARD}/.index.XXXXXX")"
printf '%s' "$JSON_CONTENT" > "$TMP_FILE"

# 原子替换；失败必须清理临时文件并报错。
# 原来写成 `mv` 后判断 `$?`：文件头是 set -euo pipefail，mv 非 0 时脚本已在这一行终止，
# 那段清理分支永远进不去（死代码，实测 mv 失败只留一堆 .index.tmp.* 垃圾）→ 改成 if ! cmd。
if ! mv -f "$TMP_FILE" "$INDEX_FILE"; then
    rm -f "$TMP_FILE"
    echo "ERROR: Failed to write index.json" >&2
    exit 1
fi
