#!/usr/bin/env bash
# sync-index.sh — 原子写入 index.json，防止写入中断导致文件损坏
# 用法：sync-index.sh <blackboard-path> <json-content>
# 示例：sync-index.sh /path/to/blackboard '{"blackboard":"/path","tasks":{}}'
# 入参闸门：空内容 / 非法 JSON / 缺对象形态的 tasks 一律拒绝写入（exit 1，原文件不动），
#          覆盖已存在的 index.json 前留一份 .index.bak。用例见 test/index-guard.test.sh。

set -euo pipefail

if [ "$#" -ne 2 ]; then
    echo "用法: sync-index.sh <blackboard-path> <json-content>" >&2
    exit 1
fi

BLACKBOARD="$1"
JSON_CONTENT="$2"
INDEX_FILE="${BLACKBOARD}/index.json"

# 没有 node 就没有校验能力。宁可不写也不盲写：本脚本是整文件覆盖，放行一次坏内容 = 注册表报废
# （produce/consume 早已硬依赖 node，此处不是新增依赖，只是把失败点提前到写入之前）。
command -v node >/dev/null 2>&1 || {
    echo "ERROR: 未找到 node，无法校验 index.json 内容，拒绝写入: ${INDEX_FILE}" >&2
    exit 1
}

# 内容闸门：调用方的 JSON 全部由上游拼接而来（SKILL.md 里的 node 片段、AI 生成的整份覆盖），
# 拼参出错就会送进空串或半截文档；index.tasks 是 produce.sh 推导收件人与 get/clear 的读取根，
# 缺它的文档合法但无用，落盘后表现为"板子还在，所有条目凭空消失"。
# 路径经 env 传入：node -e 的 process.argv[1] 是脚本位而非业务参数，按位置取会取错（本次事故的形状）。
printf '%s' "$JSON_CONTENT" | IDX_PATH="$INDEX_FILE" node -e '
    let raw = "";
    process.stdin.on("data", (c) => { raw += c; });
    process.stdin.on("end", () => {
        const where = process.env.IDX_PATH;
        const die = (m) => { console.error("ERROR: " + m + ": " + where); process.exit(1); };
        if (!raw.trim()) die("index.json 内容为空（疑似上游拼参失败），拒绝写入");
        let doc;
        try {
            doc = JSON.parse(raw);
        } catch (e) {
            die("index.json 内容不是合法 JSON，拒绝写入（" + e.message + "）");
        }
        if (doc === null || typeof doc !== "object" || Array.isArray(doc)) {
            die("index.json 顶层必须是对象，拒绝写入");
        }
        if (!Object.prototype.hasOwnProperty.call(doc, "tasks") || doc.tasks === null ||
            typeof doc.tasks !== "object" || Array.isArray(doc.tasks)) {
            die("index.json 缺对象形态的 tasks 键，拒绝写入");
        }
    });
'

# 确保黑板目录存在
mkdir -p "$BLACKBOARD"

# 落盘模式对齐（控制器 600 回归裁定，wave4-review-1.md N-1）：mktemp 以 0600 建文件，而 mv 是替换
# inode，直接 mv 会把 index.json 压成 600 —— 多用户共读黑板时别人的 produce.sh（node 读 index.json
# 推收件人）当场 EACCES，运维自设的 640 也会被下一次写入抹掉。改前 shell `>` 重定向落盘是
# 0666 & ~umask（默认 644），所以 mv 前把临时文件模式恢复成"应有模式"：有既有目标就沿用它的模式，
# 没有目标就按 umask 推。**不许硬编码 644**（那等于覆盖运维自设权限）。stat 双兜底口径同 _md5。
_target_mode() {
    local mode
    mode="$(stat -f '%Lp' "$1" 2>/dev/null || stat -c '%a' "$1" 2>/dev/null || true)"
    case "$mode" in
        '' | *[!0-7]*) printf '%o' "$(( 0666 & ~(8#$(umask)) ))" ;;
        *) printf '%s' "$mode" ;;
    esac
}

# 写入临时文件（mktemp 独占创建 + 随机后缀：原来的 .index.tmp.$$ 只有 pid 空间，
# 可被同目录写权限方抢先占位/换符号链接 → index.json 内容写进任意文件，injection-audit B-P2-1）
TMP_FILE="$(mktemp "${BLACKBOARD}/.index.XXXXXX")"
printf '%s' "$JSON_CONTENT" > "$TMP_FILE"

# 模式对齐失败不许把脚本带崩（包一层 if !），但必须出声：静默退化成 600 比报错更难查
if ! chmod "$(_target_mode "$INDEX_FILE")" "$TMP_FILE"; then
    echo "WARN: 恢复 index.json 文件模式失败，可能落成 600: ${INDEX_FILE}" >&2
fi

# 备份上一版：闸门只保证"形状合法"，保证不了"内容正是你想要的"（把整个注册表误写成空 tasks
# 照样能过闸）。留一份 .index.bak 让这类事故可回滚；首写没有上一版就不造文件。
# 失败只 WARN 不带崩：备份是保险，不是写入的前提。
if [ -f "$INDEX_FILE" ]; then
    if ! cp -p "$INDEX_FILE" "${BLACKBOARD}/.index.bak"; then
        echo "WARN: 备份上一版 index.json 失败，本次写入继续但不保证可回滚: ${INDEX_FILE}" >&2
    fi
fi

# 原子替换；失败必须清理临时文件并报错。
# 原来写成 `mv` 后判断 `$?`：文件头是 set -euo pipefail，mv 非 0 时脚本已在这一行终止，
# 那段清理分支永远进不去（死代码，实测 mv 失败只留一堆 .index.tmp.* 垃圾）→ 改成 if ! cmd。
if ! mv -f "$TMP_FILE" "$INDEX_FILE"; then
    rm -f "$TMP_FILE"
    echo "ERROR: Failed to write index.json" >&2
    exit 1
fi
