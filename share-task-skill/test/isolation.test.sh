#!/usr/bin/env bash
# isolation.test.sh — Task 8：接力命名空间与既有链路互不感知（§四），且不改坏任何既有文件
#                    — 本文件是"约束守卫"，长期驻留：将来谁在 relay 里顺手写了 index.json，这里就红
# (a) 接力全程不产生 index.json / topics/，且黑板根（含 dotfile）不留接力之外的东西
# (b) 同 token 的 push 链路双向互不感知：接力不吞队列，普通链路消费后仍能拿到摘要正文
# (c) 中文 + 空格路径的黑板跑得通            (d) 既有文件相对 branch-base 一个字节、一个权限位都没变
#     终审 M④ 修正本行的读法：(d) 的准确口径是"**被钉的那 9 个既有文件**没变"，不是"既有文件一个
#     都没动"——注入加固波 3/4 之后 install.sh 与 clear/SKILL.md 按设计改过（install.sh 走 P0-6 豁免，
#     clear/SKILL.md 从不下钉），所以 (d) 真正的守卫是下面那组 md5 常数 + 独立于 md5 的性质钉子。
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; . "$ROOT/test/helpers.sh"; setup_bb
PRODUCE="$ROOT/scripts/produce.sh"
CONSUME="$ROOT/scripts/consume.sh"

# 本文件私有的形状/数量工具（helpers.sh 全项目共用且约定只增不改，判据就留在守卫文件里）
# _count <dir> —— 目录条目数，含 dotfile（与 ls -A 同口径）；目录不存在时返回 0
_count() { ls -A "$1" 2>/dev/null | grep -c .; }
# _nonempty <dir> —— 把"条目 > 0"折成 yes/no：断言"有流痕"但不钉死条数，状态机加记录不会假红
_nonempty() {
  if [ "$(_count "$1")" -gt 0 ]; then
    echo yes
  else
    echo no
  fi
}
# _shape <dir> —— 目录内容清单（含 dotfile）。必须用 -A：普通 ls 藏掉 `.relay.json.*.tmp`
# 这类点开头残留，而 §四 禁止的恰恰是 relay 在黑板根留下的**任何东西**。
_shape() { ls -A "$1" | tr '\n' ' '; }
# _xbit <file> —— 可执行位折成 yes/no（md5 只看内容，看不见 chmod -x）
_xbit() {
  if [ -x "$1" ]; then
    echo yes
  else
    echo no
  fi
}

# ---- (a) 跑完一轮接力：index.json 与 topics/ 一个都不许出现 ----
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "x" >/dev/null
assert_no_file "接力进行中不建 index.json" "$BB/index.json"
assert_no_file "接力进行中不建 topics/" "$BB/topics"
assert_eq "黑板根只有 relay 的两样（含 dotfile 口径）" "$(_shape "$BB")" "relay relay.json "
relay oc post "y" --submit >/dev/null
relay claude approve >/dev/null
assert_no_file "终态后仍没有 index.json" "$BB/index.json"
assert_no_file "终态后仍没有 topics/" "$BB/topics"
# 交柄/终验这一串写投影之后，relay-core.cjs:656 的 `.relay.json.<pid>.<ts>.<随机段>.tmp` 必须已被
# rename 掉：崩溃或锁残留把它留在黑板根，就是 §四 禁止的越界垃圾，这里用 ls -A 抓住。
assert_eq "终态时黑板根无 tmp/pid 残留" "$(_shape "$BB")" "relay relay.json "
relay claude wipe >/dev/null
assert_no_file "wipe 后 index.json 还是没被建出来" "$BB/index.json"
assert_no_file "wipe 后 topics/ 还是没被建出来" "$BB/topics"
assert_eq "wipe 后黑板根只剩 relay.json（dotfile 也算）" "$(_shape "$BB")" "relay.json "

# ---- (b) 同 token 已在跑普通 push/pull：接力既不进它的队列，也不碰它的注册表 ----
setup_bb
mkdir -p "$BB/report/oc"
printf '{"version":1,"tasks":{"report":{"oc":{"platform":"oc"},"claude":{"platform":"claude"}}}}\n' > "$BB/index.json"
printf '# 摘要\n\n普通链路的投递\n' > "$BB/report/oc/2026-12-04-101500.md"
bash "$PRODUCE" "$BB" report oc "report/oc/2026-12-04-101500.md" >/dev/null
before="$(bash "$CONSUME" --list --blackboard "$BB" --platform claude)"
assert_contains "普通链路确实投出了一条" "$before" "共 1 条待消费"
queue_before="$(_shape "$BB/topics/report.claude/queue")"
relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "接力的话" >/dev/null
relay oc post "接力做完" --submit >/dev/null
relay claude approve >/dev/null
after="$(bash "$CONSUME" --list --blackboard "$BB" --platform claude)"
assert_eq "接力留言没混进待消费队列" "$after" "$before"
assert_eq "接力不增删队列里的消息文件" "$(_shape "$BB/topics/report.claude/queue")" "$queue_before"
# 钉"接力在自己区里有流痕"，但不钉死第几号记录（那是状态机的实现细节，加记录不该红）
assert_eq "接力流痕落在自己的 relay 区" "$(_nonempty "$BB/relay/report/log")" "yes"
log_count="$(_count "$BB/relay/report/log")"
# 命名空间切分：普通链路的东西只活在 report/（摘要）与 topics/（队列），relay 一样都不往里写
assert_eq "摘要区仍只有普通链路的 oc" "$(_shape "$BB/report")" "oc "
assert_no_file "接力不在摘要区建平台目录" "$BB/report/claude"
# 反方向：接力不得吃掉队列里那条消息，而且**普通链路消费后必须还能真正交付摘要**——
# 只看"消费数归零"是空断言：摘要正文被接力删掉时消息照样归档进 failed/、计数同样归零。
consumed="$(bash "$CONSUME" --blackboard "$BB" --platform claude)"
assert_contains "消费输出带注入块表头" "$consumed" "来自 oc 的任务摘要"
assert_contains "消费输出带摘要正文（链路真的还能用）" "$consumed" "普通链路的投递"
assert_eq "消息归档进 done/" "$(_count "$BB/topics/report.claude/done")" "1"
assert_eq "没有被误判成 failed/" "$(_count "$BB/topics/report.claude/failed")" "0"
assert_eq "队列已取空" "$(_count "$BB/topics/report.claude/queue")" "0"
assert_contains "消费数归零" "$(bash "$CONSUME" --list --blackboard "$BB" --platform claude)" "共 0 条待消费"
assert_eq "消费接力期间不动 relay 流痕" "$(_count "$BB/relay/report/log")" "$log_count"
assert_file "消费后接力区完好" "$BB/relay/report"
# 默认 wipe 不越界带走别人的队列与注册表（§十 删除边界，这里做集成级复证）
setup_bb
mkdir -p "$BB/topics" "$BB/report/oc"
printf '{"version":1,"tasks":{"report":{"oc":{}}}}\n' > "$BB/index.json"
: > "$BB/topics/report.claude"
relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "x" >/dev/null; relay oc post "y" --submit >/dev/null; relay claude approve >/dev/null
relay claude wipe >/dev/null
assert_file "不带 --all 的 wipe 不删队列" "$BB/topics/report.claude"
assert_file "不带 --all 的 wipe 不删注册表" "$BB/index.json"

# ---- (c) 中文 + 空格路径：黑板根是 AI 配的，不能只认 ASCII 无空格 ----
setup_bb_cjk() {
  local d
  d="$(mktemp -d "${TMPDIR:-/tmp}/中文 目录.XXXXXX")" || {
    echo "FATAL: mktemp -d 失败" >&2
    exit 1
  }
  BB_KEEP="${BB_KEEP}${d}
"
  BB="$d"
  export BB
}
setup_bb_cjk
assert_eq "黑板路径确实含中文与空格" "$(basename "$BB" | grep -c '中文 ')" "1"
relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "路径里有空格" >/dev/null
assert_contains "脏路径下 check 照常判据" "$(relay oc check)" "PENDING=1 REASON=new_msg"
assert_eq "脏路径下黑板根形状同样干净" "$(_shape "$BB")" "relay relay.json "
relay oc ack >/dev/null
relay oc post "做完了" --submit >/dev/null
assert_contains "脏路径下 submit 交柄给终验方" "$(relay claude check)" "STATUS=verifying"
relay claude approve >/dev/null
assert_contains "脏路径下 wipe 照常擦" "$(relay claude wipe)" "WIPED=report"
assert_no_file "脏路径下也留不下 relay/" "$BB/relay"
assert_eq "脏路径 wipe 后只剩 relay.json（含 dotfile）" "$(_shape "$BB")" "relay.json "

# ---- (d) §四.1 零 diff 清单：4 个既有脚本 + 4 个 SKILL.md + install.sh 一字节都没变 ----
# 依据（权威条款）：docs/2026-12-03-auto-relay-design.md
#   §四.1 "现有实现零 diff"：produce/consume/sync-index/watcher 四个脚本 + start/set/get/consume 四个
#         SKILL.md 全部不改，install.sh 不新增 hook；
#   §十一 改动文件清单：既有文件里只允许 `clear/SKILL.md`（+v3 段落）、README、package.json 版本号，
#         以及 install.sh 的 **P0-6 例外**（只改注册进 installed_plugins.json 的 version 值来源，
#         不动 hook 注册、不改其余任何逻辑）。
# 所以本块钉 start/set/get/consume 四个 SKILL.md 与 install.sh（钉住不设陷阱）；
# **故意不钉** clear/SKILL.md、README.md、package.json —— 它们按设计会被后面的 task 改。
# 基线值取自主线基线提交 be07c1e8d（branch-base）。install.sh 是唯一的例外，见它的豁免记录。重生成命令（仓库任意层级都能跑，两边都给）：
#   macOS : for f in scripts/consume.sh scripts/produce.sh scripts/sync-index.sh scripts/watcher.sh \
#             skills/start/SKILL.md skills/set/SKILL.md skills/get/SKILL.md skills/consume/SKILL.md install.sh; do
#             printf '%s ' "$f"; git show be07c1e8d:share-task-skill/$f | md5 -q; done
#   Linux : 同上，把 `md5 -q` 换成 `md5sum | cut -d" " -f1`（本文件的 _md5 已按此兜底）
# 写成常数而非运行时 git show：断言不依赖 git 历史（浅克隆、把包拷出仓库跑测试都照常有效）。
# 变红时的处理顺序（默认不允许直接改常数）：
#   1) 先按 §四.1 认定这是**污染** → 改实现，常数不动；
#   2) 只有设计文档已明确放行（§十一 清单被修订、需求方确认过）才算正当改动。此时换基线值的那次提交里
#      必须留三样：变更 commit 号、旧值→新值对照、一句话理由。缺任一条就当作 (1) 处理。
# 豁免记录 3（授权出处 = injection-audit.md B-P1-1/B-P2-4 + 需求方 2026-12-04 指令，见
#   wave4-pinned-scripts-brief.md 待修 1/2；红→绿证据见 wave4-pinned-scripts-report.md）：
#   变更：① scan_earliest 的 node 出口对八个字段统一 `replace(/[\t\r\n]+/g,"")`，字段值里的 tab 不再
#           让下面那条 `IFS=$'\t' read` 整体位移一位（实测：timestamp 里塞 `\t../victim.md` 就能把
#           越界路径顶进 SUMMARY_FILE，合法 summaryFile 反而被挤掉）。
#         ② 读摘要前加拒绝式 case：summaryFile 为空/绝对路径/以点开头/含任何 `..` 段一律不读，
#           落进既有"摘要不可用 → 归档 failed/"分支；合法相对名改为 `cd "$BLACKBOARD"` 后按相对路径读。
#           实测修复前 `../victim_secret.md` 的哨兵内容被原样打印进注入块。
#       消息格式、目录布局、退出码、注入块文案零改动。
#   旧值 → 新值：3b44fe9f097caf2bcad04b1ccb0ef919 → 69828f84b6aca6110a3b23b3e9b8a5ee
#   变更 commit：e71f844（常数与代码同提交；本轮未再换值）
#   理由：summaryFile 是对端可控字符串，不校验就是黑板外的任意读；字段里的 tab 会让下游按 tab 切分
#         的 read 整体位移（等于绕过上一条闸门）。
BASE_MD5_CONSUME=69828f84b6aca6110a3b23b3e9b8a5ee
# 豁免记录 4（授权出处 = injection-audit.md B-P1-2 + 需求方 2026-12-04 指令，待修 3）：
#   变更：node 投递块里对 token 与每个 recipient 各加一次 `^[A-Za-z0-9._-]+$` 校验 —— 非法 recipient
#         跳过并向 stderr 告警计数（合法收件人照常投递，不静默吃掉），非法 token 整批拒投 exit 1。
#         实测修复前 index.json 里一个 `/../../../escape_target` 键就能在**黑板之外**建出
#         queue/*.json（pathLib.join 折叠 `..`）= 任意目录写原语。消息 JSON 结构未变。
#   旧值 → 新值：388f7cabbdd4430c80b45d50b9a09a73 → 4fcdf8bc7fff4836c3aec8bb7b35c361（轮 2 再换，见记录 8）
#   变更 commit：e71f844（常数与代码同提交）
#   理由：token/recipient 来自 index.json 与命令行，pathLib.join 折叠 ".." 后能在黑板外建目录
#         = 任意目录写原语；单段安全名白名单是这条 sink 的唯一约束。
BASE_MD5_PRODUCE=87a1483765b4391564fa74e8263054f2
# 豁免记录 5（授权出处 = injection-audit.md B-P2-1/B-P2-2 + 需求方 2026-12-04 指令，待修 6/7）：
#   变更：`.index.tmp.$$` → `mktemp "${BLACKBOARD}/.index.XXXXXX"`（mkdir 之后创建）；`mv` 后的
#         `$?` 清理分支改成 `if ! mv …`（文件头是 set -euo pipefail，原分支永远进不去 = 死代码，
#         实测 mv 失败只留 .index.tmp.* 垃圾、没有 ERROR 行）。实测修复前按 pid 预测临时名放符号链接
#         可把 index.json 内容写进黑板外任意文件，换 mktemp 后劫持失败。对外契约仍是"原子写 index.json"。
#   旧值 → 新值：64340d3d20bb0ee02b20ade938c68bee → d50c270ca148837f15ed61555ae4039b（轮 2 再换，见记录 8）
#   变更 commit：e71f844（常数与代码同提交）
#   理由：按 pid 预测的临时名可被抢先占位/换成符号链接，把 index.json 内容写进黑板外任意文件；
#         且 set -e 下的 `$?` 清理分支永远进不去，mv 失败只会留垃圾、没有 ERROR 行。
#   注：本文件 :181 的钉死循环里 sync-index.sh 一直在集内（brief 说"不在钉死集"与代码不符，故一并换基线）。
BASE_MD5_SYNC_INDEX=d986dbd40536bfae4d330d4af4ba3ba0  # 轮 3 再换，见下方豁免记录 9
# 豁免记录 6（授权出处 = injection-audit.md B-P1-3/B-P2-3 + 需求方 2026-12-04 指令，待修 4/5）：
#   变更：① notify() 的 osascript 从"把 body/title 拼进 -e 源码"改成 `on run argv` + argv 传数据
#         （原来只转义 " 不转义 \，topic 目录名里的 `\"` 提前闭合字符串字面量 → 对端文本落进
#          AppleScript 编译器，实测 -2740 语法错且 watcher 被 set -e 打断 = 通知功能被远端打挂）。
#          标题/正文文案一字未改（`share-task 新消息` / `平台 X：N 条待消费（…）`）。
#         ② `.watcher-state.tmp.$$` → mktemp（同 B-P2-1，实测按 pid 预测可劫持 state 写入）。
#   旧值 → 新值：48c0fb403f275c57b8b6898931638c3d → a1c91678bc204692d30375257938fe00（轮 2 再换，见记录 8）
#   变更 commit：e71f844（常数与代码同提交）
#   理由：① 拼进 AppleScript 源码的对端文本可提前闭合字符串字面量（实测 -2740 语法错 + watcher 被打断）
#         = 远端可打挂通知功能；② state 临时名同 B-P2-1 可被劫持成任意文件写。
BASE_MD5_WATCHER=dc96f7257f3d545e2f6085480b3d73da
BASE_MD5_SKILL_START=ddce72cbb50a07b85d2d620271bc8807
# 豁免记录 7（授权出处 = injection-audit.md B-P2-5/A-P1-3 + 需求方 2026-12-04 指令，待修 8）：
#   变更：update 模式"删旧日志只留最新"的文档模板 —— `cd {blackboard}/{token}/{platform}/` 加引号，
#         `ls -t *.md | tail -n +2 | xargs rm -f` 换成 `ls -td ./*.md` 取最新 + `find . -maxdepth 1
#         -name '*.md' ! -path "$newest" -print0 | xargs -0 rm -f --`。实测旧模板：目录里一个
#         `x.md y.md` 会把最新一条 `x.md` 一起误删；名字以 `-` 开头时 `ls` 直接把 `-rf.md` 当选项报错、
#         整条清理静默失效（旧日志永不清）。保留策略（最新一条留下、其余删）不变，bash 3.2 实测通过。
#   旧值 → 新值：f5d65b9c3f34f89b2647cbd87e2a6a62 → d7d6b95db83060471653619243fdcfad
#   变更 commit：e71f844（常数与代码同提交；本轮未再换值）
#   理由：模板是给 AI 照抄执行的，旧写法在 `x.md y.md` / `-rf.md` 下会误删最新摘要或整条静默失效，
#         保留策略本身没动。
BASE_MD5_SKILL_SET=d7d6b95db83060471653619243fdcfad
BASE_MD5_SKILL_GET=f9ebd9dce2e7530f690b1a57e5b9be81
BASE_MD5_SKILL_CONSUME=21e38b0859b34ad2daa28a35ae6ee2bb
# 豁免记录 1（§四.1 对 install.sh 内容的第一次放行，授权出处 = §十一 P0-6 + 需求方 2026-12-04 指示）：
#   变更：注册进 installed_plugins.json 的 version 不再硬编码 '1.1.0'，改为从同目录 package.json 读取；
#         读不到就报错退出（不静默写占位值）。hook 注册与其余逻辑零改动。
#   旧值 → 新值：6046b58e611259095f6249c91e770cdb → 4c7b407854675dabb17d9a51c675d0f0
#   理由：硬编码常量和 package.json 各写各的，Task 11 把包版本 1.1.0 → 1.2.0 时漏改这里，
#         装出来的插件被登记成旧版本；改取 package.json 后这类漂移整类消失。
#   本文件常数与 install.sh 改动在同一次提交里换（历史任意时刻都不红）。重算基线：
#     printf '%s ' install.sh; git show HEAD:share-task-skill/install.sh | md5 -q   # 豁免生效后
# 豁免记录 2（授权出处 = injection-audit.md P0-2/P0-3 + 需求方 2026-12-04 指令）：
#   变更：install.sh 三处 node 脚本体（读 package.json version 的 node -p、register_plugin、uninstall）
#         从"双引号串拼 $变量"改为"单引号脚本体 + 数据只走 env"，脚本体内不再出现任何 $ 插值；
#         install_hooks 在算出 hook_command、并在任何写动作（含 mkdir ~/.claude）之前拒绝含单引号的
#         PLUGIN_ROOT（exit 2）；uninstall 里的顶层 `return` 换成正向 if 块（node 24 把 -e 按 script
#         编译，顶层 return 是 SyntaxError，本机实测 uninstall 原本整段失效）。
#         hook 命令的三段语义 bash + consume.sh + --auto --platform claude 原样保留（下方有钉子）。
#   旧值 → 新值：4c7b407854675dabb17d9a51c675d0f0 → 740202ebc0f377f1d8f2df7c786341e6
#   理由：version 取自待安装插件自带的 package.json、installPath/hooks 取自 clone 目录名，都是分发方
#         可控数据；拼进 node -e 双引号体即落进 JS 代码位 —— 审计实测"装一次机 = 操作者本机任意命令"
#         （临时 HOME 下哨兵文件落地），写进 settings.json 的那条是同一 sink 的持久化变体（每会话自动跑）。
#   红→绿证据与复现脚本：.superpowers/sdd/2026-12-03-auto-relay-plan/install-sh-security-report.md
BASE_MD5_INSTALL=b0d1ac8b71ee00675260ab80762dcce1
# 豁免记录 8（授权出处 = injection-audit.md B-P2-1/B-P2-3 + 控制器 600 回归裁定
#   + wave4-review-1.md N-1/N-2 + 需求方 2026-12-04 指令，见 wave4-round2-brief.md）：
#   变更：① sync-index.sh / watcher.sh 在 mktemp 之后、mv 之前把临时文件模式对齐"应有模式"
#           （有既有目标沿用它的模式，无目标按 umask 推 0666 & ~umask），chmod 失败打 WARN 不崩。
#         ② produce.sh 收件人白名单在 SAFE_NAME 之后追加 `__proto__` 与以点开头名字的拒绝分支
#           （走同一条 WARN/计数通道，文案种类未增）。
#         ③ produce.sh 区分"无对端注册"与"对端已注册但收件人全被拒"两种 stderr 诊断（N-2），
#           退出码、stdout 文案、消息 JSON、目录布局一律未变。
#   旧值 → 新值：sync-index d50c270ca148837f15ed61555ae4039b → 5c15a37bbdbbeea1d3fe4cc010887330
#               watcher  a1c91678bc204692d30375257938fe00 → dc96f7257f3d545e2f6085480b3d73da
#               produce  4fcdf8bc7fff4836c3aec8bb7b35c361 → 87a1483765b4391564fa74e8263054f2
#   变更 commit：本轮提交（与三个新常数同批；控制器提交后补实号）
#   理由：mktemp 建的文件是 0600 而 mv 替换 inode，index.json / .watcher-state-* 会被静默压成 600，
#         共读黑板的其他用户跑 produce.sh 直接 EACCES = 投递功能被打挂；`__proto__` 会以对象键身份
#         进 node 原型链，`.` 开头名字撞黑板 dotfile，文档 §二 早已要求排除而代码未做。
# 豁免记录 9（授权出处 = 需求方 2026-12-07 会话指令「sync-index 防护补丁」，事故证据 = 本机真实黑板
#   /Users/issuser/work/share-tasks/index.json 被写成 0 字节，无 git 跟踪、无副本，只能靠会话记忆里
#   的旧 cat 手工重建）：
#   变更：① `$#` -ne 2 时打用法并 exit 1（原来直接取 `$1`/`$2`，set -u 下缺参只吐一行
#           `unbound variable`，调用方看不出是哪个参数没传）。
#         ② 写入前加内容闸门：空/纯空白、非法 JSON、顶层非对象、缺对象形态的 `tasks` 四种形状一律
#           拒绝 —— stderr 一行 ERROR + exit 1，**index.json 与目录状态一字不动**。
#         ③ 覆盖已存在的 index.json 前 `cp -p` 一份 `{blackboard}/.index.bak`（首写不造文件；cp 失败
#           只 WARN，不带崩写入）。
#         ④ 硬依赖 node（缺失即 exit 1 拒写）。produce/consume 早已要求 node，此处只是把失败点提前。
#       落盘手法（mktemp + 模式对齐 + if ! mv）、退出码语义、index.json 的 schema 一律未变；
#       start/set/clear 三个调用方现存的形状全部照写（用例里逐个回归）。
#   旧值 → 新值：5c15a37bbdbbeea1d3fe4cc010887330 → d986dbd40536bfae4d330d4af4ba3ba0
#   变更 commit：本轮提交（常数与代码同提交；控制器提交后补实号）
#   理由：本脚本是无锁整文件覆盖写，而调用方的 JSON 全由上游 node 片段拼接 —— 拼参出错就是空串或
#         半截文档，实测一次 `node -e` 取参写错（process.argv[1] 是脚本位）即把注册表清成 0 字节。
#         闸门 + 上一版副本是把"一次拼串错误 = 全板报废"降级成"一次非零退出"的最低成本手段。
#   用例：test/index-guard.test.sh（37 断言，含红→绿前后的空串/空白/非法 JSON/缺 tasks/tasks 非对象
#         与三个合法形状的回归、.index.bak 首写与覆盖两分支、644 模式回归）
# 豁免记录 10（授权出处 = 需求方 2026-12-14 会话指令「shell 定界全仓清扫」；该规则此后由仓库级 lint
#   设成 FAIL，见 docs/adding-a-skill.md「shell 写法坑」与 scripts/skill_lint.py check_shell_mangling）：
#   变更：install.sh 一处 echo 文案把变量引用改成花括号定界（`$INSTALL_PATH` → `${INSTALL_PATH}`），
#         紧跟其后的是全角「（非软链接）」；分支、退出码、写入路径、node 脚本体形状零改动。
#         上方 P0-2/P0-6/P0-3 三条独立于 md5 的性质钉子仍为绿。
#   旧值 → 新值：740202ebc0f377f1d8f2df7c786341e6 → b0d1ac8b71ee00675260ab80762dcce1
#   变更 commit：代码改动在 fe90f88，本记录与该常数的换值在紧随其后的提交里补齐
#   理由：`$VAR` 紧跟全角标点时，bash 会把全角标点的高位字节并进变量名，运行到该行才 `unbound variable`
#         ——`bash -n` 查不出来，且只在走到该分支时暴露。命中的正是"目标目录已存在、将覆盖"这条
#         只有重复安装才会走到的提示分支，属于装过机的人才会撞上、CI 默认路径又看不见的那类。
#   欠账说明：按 §四.1「本文件常数与 install.sh 改动在同一次提交里换」，fe90f88 当场就该换值；
#         那次只跑了仓库 lint 与 generate-prd-guide 套件，没跑 share-task 自己的 7 个测试文件，
#         所以基线从 fe90f88 起一直是红的（单独 checkout 那个提交跑仍会红，不回改历史，在此留痕）。
#   用例：scripts/test/skill-lint.test.sh「shell 定界隐患」反例（同类写法此后在提交前就被拦）
_md5() {
  # macOS 用 md5，Linux 兜底 md5sum；两边都要给出同一个 32 位十六进制串
  if command -v md5 >/dev/null 2>&1; then
    md5 -q
  else
    md5sum | cut -d' ' -f1
  fi
}
# 四个既有脚本：文件还在（删除/改名 = 变相改动，md5 读不到只会报"期望 32 位实际空串"，看不出根因）、
# 内容逐字节一致、并且可执行位没被剥掉（skills/ 与 references/ 里存在按路径直接调用的写法，
# chmod -x 后 md5 照旧、链路照崩，所以 mode 也属于契约）。
for name in consume produce sync-index watcher; do
  var="BASE_MD5_$(echo "$name" | tr 'a-z-' 'A-Z_')"
  assert_file "scripts/$name.sh 未被删除或改名" "$ROOT/scripts/$name.sh"
  assert_eq "scripts/$name.sh 与 branch-base be07c1e8d 一致" \
    "$(_md5 <"$ROOT/scripts/$name.sh")" "${!var}"
  assert_eq "scripts/$name.sh 保留可执行位" "$(_xbit "$ROOT/scripts/$name.sh")" "yes"
done
# SKILL.md 与 install.sh：§四.1 同样要求零 diff，按同一套常数-vs-运行时设计钉住（与 git 无关）
for spec in \
  "skills/start/SKILL.md:BASE_MD5_SKILL_START" \
  "skills/set/SKILL.md:BASE_MD5_SKILL_SET" \
  "skills/get/SKILL.md:BASE_MD5_SKILL_GET" \
  "skills/consume/SKILL.md:BASE_MD5_SKILL_CONSUME" \
  "install.sh:BASE_MD5_INSTALL"; do
  path="${spec%%:*}"
  var="${spec##*:}"
  assert_eq "$path 内容未被改动（基线 = 上方常数；install.sh 见豁免记录）" "$(_md5 <"$ROOT/$path")" "${!var}"
done
# P0-6 的**性质**钉子，独立于 md5：md5 会在下次正当改动时被换掉，这条不会。
# 版本常量一旦回到硬编码，package.json 升版就会漏改它（Task 11 实际就漂了 1.1.0）。
assert_eq "install.sh 不硬编码注册版本号（取 package.json）" \
  "$(grep -cE "version: '[0-9]" "$ROOT/install.sh" || true)" "0"
# P0-2 的**性质**钉子，同样独立于 md5：node 脚本体一旦回到双引号串，version / installPath 这类
# 分发方可控数据就重新落进 JS 代码位（injection-audit.md P0-2 实测"装一次机 = 本机任意命令"）。
# 数据只许走 env/argv，所以"双引号 node -e/-p"这个形状本身必须是 0 次。
assert_eq "install.sh 不含双引号 node 脚本体（数据只走 env）" \
  "$(grep -cE 'node -[ep][[:space:]]*"' "$ROOT/install.sh" || true)" "0"
# P0-3 的**性质**钉子：hook_command 会被宿主在每个会话里重新解析执行，路径里一个 ' 就闭合外层引号，
# 所以含单引号的 PLUGIN_ROOT 必须被拒绝且零副作用；同时不许把好路径一起挡掉（正反例各复证一遍）。
# 现场全在 mktemp -d 内、HOME 也指过去 —— 绝不写真实 ~/.claude（临时目录交给 BB_KEEP 统一清）。
p03_home="$(mktemp -d "${TMPDIR:-/tmp}/p03-home.XXXXXX")"
p03_root="$(mktemp -d "${TMPDIR:-/tmp}/p03-root.XXXXXX")"
BB_KEEP="${BB_KEEP}${p03_home}
${p03_root}
"
good_dir="$p03_root/插件 目录"
mkdir -p "$good_dir/scripts"
cp "$ROOT/install.sh" "$good_dir/install.sh"
printf '#!/usr/bin/env bash\n' > "$good_dir/scripts/consume.sh"
if HOME="$p03_home" bash "$good_dir/install.sh" hooks >/dev/null 2>&1; then good_rc=0; else good_rc=$?; fi
assert_eq "hooks: 空格/中文路径照常注册（rc=0）" "$good_rc" "0"
assert_file "hooks: 正例确实写了 settings.json" "$p03_home/.claude/settings.json"
assert_contains "hooks: 命令三段语义未变（consume.sh --auto --platform claude）" \
  "$(F="$p03_home/.claude/settings.json" node -e 'const fs=require("fs");const d=JSON.parse(fs.readFileSync(process.env.F,"utf8"));const l=(d.hooks||{}).SessionStart||[];process.stdout.write(String((l[0]||{}).hooks&&(l[0].hooks[0]||{}).command||""))')" \
  "scripts/consume.sh' --auto --platform claude"
bad_dir="$p03_root/X'Y"
bad_home="$p03_root/home"
mkdir -p "$bad_dir/scripts" "$bad_home"
cp "$ROOT/install.sh" "$bad_dir/install.sh"
printf '#!/usr/bin/env bash\n' > "$bad_dir/scripts/consume.sh"
if HOME="$bad_home" bash "$bad_dir/install.sh" hooks >/dev/null 2>&1; then bad_rc=0; else bad_rc=$?; fi
if [ "$bad_rc" -gt 0 ]; then bad_rejected=yes; else bad_rejected=no; fi
assert_eq "hooks: PLUGIN_ROOT 含单引号 → 拒绝安装（非 0 退码）" "$bad_rejected" "yes"
assert_no_file "hooks: 拒绝时连 ~/.claude 都不创建" "$bad_home/.claude"
# 波 4 注入加固的**性质**钉子（同样独立于 md5，换基线时不许跟着松）：
# 这七条钉的是"数据不再被当路径/代码解释"这个形状本身，写法被重构掉就会红。
# 注：produce.sh 的消息 tmp 用 ".tmp." + pid + "." + Date.now()（落在已受约束的 queueDir 内），
#     不在这条钉子范围内，范围只覆盖黑板根目录下的可预测临时名。
# N-5：原来钉的是 case 行整段字面排版 + GNU 的 `\s`（本机 BSD grep 2.6.0 实测：把 `\s` 换成
# `[[:space:]]` 后整条反而 0 命中 → 按 brief 字面照抄会假红）。这里只钉"拒绝表里还留着 .. 段"
# 这一小块固定串，缩进和其余可选项的顺序不再是契约；闸门行为改由下面的行为钉子守。
assert_contains "consume.sh 读摘要前有 summaryFile 越界闸门" \
  "$(grep -cF '*/.. | */../*' "$ROOT/scripts/consume.sh" || true)" "1"
assert_contains "consume.sh 的 node 出口把 tab/换行从字段里抹掉（防位移）" \
  "$(grep -cF 'replace(/[\t\r\n]+/g, "")' "$ROOT/scripts/consume.sh" || true)" "1"
assert_contains "produce.sh 对 token/recipient 做单段安全名校验" \
  "$(grep -cF '/^[A-Za-z0-9._-]+$/' "$ROOT/scripts/produce.sh" || true)" "1"
assert_eq "watcher.sh 不把变量拼进 osascript 源码（数据只走 argv）" \
  "$(grep -cE 'osascript -e "' "$ROOT/scripts/watcher.sh" || true)" "0"
assert_contains "watcher.sh notify 走 on run argv" \
  "$(grep -c "on run argv" "$ROOT/scripts/watcher.sh" || true)" "1"
assert_contains "sync-index.sh 临时名走 mktemp 独占创建" \
  "$(grep -cF 'mktemp "${BLACKBOARD}/.index.XXXXXX"' "$ROOT/scripts/sync-index.sh" || true)" "1"
assert_contains "watcher.sh 临时名走 mktemp 独占创建" \
  "$(grep -cF 'mktemp "${BLACKBOARD}/.watcher-state.XXXXXX"' "$ROOT/scripts/watcher.sh" || true)" "1"
assert_eq "四个既有脚本的代码位不含 .tmp.\$\$ 可预测临时名（注释里提旧写法不算）" \
  "$({ grep -h '\.tmp\.\$\$' "$ROOT"/scripts/{consume,produce,sync-index,watcher}.sh 2>/dev/null | grep -vc '^[[:space:]]*#'; } | tr -d '[:space:]')" "0"
assert_contains "sync-index.sh 的 mv 失败分支用 if ! cmd（set -e 下可达）" \
  "$(grep -c 'if ! mv -f' "$ROOT/scripts/sync-index.sh" || true)" "1"
# ---- 轮 2 · N-1：mktemp + mv 不许把黑板共享文件的模式压成 600（mode 同样是对外契约） ----
# index.json 是其他用户跑 produce.sh（node 读它推收件人）的入口，压成 600 = 投递功能被打挂；
# 现有套件对产物权限位零覆盖，所以轮 1 这个回退才会静默通过 66/0。umask 在子 shell 里钉死 022，
# 判据不依赖调用方环境；现场全在 mktemp -d 内。
_mode() { stat -f '%Lp' "$1" 2>/dev/null || stat -c '%a' "$1" 2>/dev/null; }
# _watch_once —— 常驻 watcher 跑满第一轮 state 落盘就杀。判据用"内容变成 0"而不是"文件存在"：
# 沿用模式那一半现场里文件本来就存在，只看存在会假绿。TOTAL=0 ⇒ 不进 notify ⇒ 不碰 osascript。
_watch_once() {
  local wpid i=0 v
  bash "$ROOT/scripts/watcher.sh" "$BB" oc 3 >/dev/null 2>&1 &
  wpid=$!
  while [ "$i" -lt 50 ]; do
    v="$(cat "$BB/.watcher-state-oc" 2>/dev/null || true)"
    if [ "$v" = "0" ]; then
      break
    fi
    sleep 0.1
    i=$((i + 1))
  done
  kill "$wpid" 2>/dev/null
  wait "$wpid" 2>/dev/null
  return 0
}
setup_bb
( umask 022; bash "$ROOT/scripts/sync-index.sh" "$BB" '{"version":1,"tasks":{}}' ) >/dev/null 2>&1
assert_eq "sync-index 新建 index.json 模式 = 0666&~umask（644，不是 mktemp 的 600）" \
  "$(_mode "$BB/index.json")" "644"
setup_bb
( umask 022
  printf '{}' > "$BB/index.json"
  chmod 600 "$BB/index.json"
  bash "$ROOT/scripts/sync-index.sh" "$BB" '{"version":1,"tasks":{}}' ) >/dev/null 2>&1
assert_eq "sync-index 沿用既有目标模式（预置 600 跑完仍 600 —— 改硬编码 644 这条必红）" \
  "$(_mode "$BB/index.json")" "600"
setup_bb
( umask 022; _watch_once )
assert_eq "watcher 新建 state 模式 = 0666&~umask（644，不是 mktemp 的 600）" \
  "$(_mode "$BB/.watcher-state-oc")" "644"
setup_bb
( umask 022
  printf '9\n' > "$BB/.watcher-state-oc"
  chmod 600 "$BB/.watcher-state-oc"
  _watch_once )
assert_eq "watcher 沿用既有 state 模式（预置 600 跑完仍 600）" \
  "$(_mode "$BB/.watcher-state-oc")" "600"
# ---- 轮 2 · N-5：consume 越界闸门的行为钉子（真载荷，不钉字面排版） ----
# 毒摘要放在黑板的父目录（父目录也是 mktemp -d，随 BB_KEEP 一起清），黑板外零写入。
esc_parent="$(mktemp -d "${TMPDIR:-/tmp}/w4r2-esc.XXXXXX")" || {
  echo "FATAL: mktemp -d 失败" >&2
  exit 1
}
BB_KEEP="${BB_KEEP}${esc_parent}
"
BB="$esc_parent/blackboard"
export BB
mkdir -p "$BB/topics/report.oc/queue"
printf 'SENTINEL-W4R2-ESCAPE-READ\n' > "$esc_parent/victim_secret.md"
printf '{"id":1,"topic":"report.oc","token":"report","source":"evil","recipient":"oc","action":"set","summaryFile":"../victim_secret.md","timestamp":"2026-12-04T10:15:30+0800"}\n' \
  > "$BB/topics/report.oc/queue/000000001.json"
escape_out="$(bash "$CONSUME" --blackboard "$BB" --platform oc --all 2>&1)"
assert_eq "越界摘要被闸门挡下并归档 failed/" "$(_count "$BB/topics/report.oc/failed")" "1"
assert_eq "越界消息没混进 done/" "$(_count "$BB/topics/report.oc/done")" "0"
assert_not_contains "越界哨兵未被读进注入块" "$escape_out" "SENTINEL-W4R2-ESCAPE-READ"
# ---- 轮 2 · 控制器追加：produce 收件人白名单与 references/relay-protocol.md §二 对齐 ----
# recipient 会进 pathLib.join 与消息对象键；轮 1 现场（e71f844）实测建出过
# topics/report.__proto__/ 与 topics/report..hidden/（见 wave4-pinned-scripts-report.md 轮 2 第三节）。
setup_bb
printf '{"version":1,"tasks":{"report":{"oc":{},"__proto__":{},".hidden":{}}}}' > "$BB/index.json"
proto_out="$(bash "$PRODUCE" "$BB" report oc report/oc/2026-12-04-101500.md 2>&1)"
assert_eq "produce 不给 __proto__/.hidden 收件人建 topic 目录" "$(_shape "$BB/topics" 2>/dev/null)" ""
assert_contains "__proto__/.hidden 计入非法收件人（同一 WARN 通道）" "$proto_out" "共跳过 2 个非法收件人名（未投递）"
assert_not_contains "全拒时不再谎称已投递（N-2）" "$proto_out" "已投递 →"
assert_contains "全拒诊断与无对端注册可区分（N-2）" "$proto_out" "对端已注册但收件人名全部非法"
# 快照断言（**不是** §四 的永久定律，只是本 task 落地当天的形状）：scripts/ 下除既有 4 个脚本外，
# 只多了 relay 的 3 个新文件 + 回收的 reaper.sh；用 ls -A 是为了连 dotfile（备份/临时文件）一起抓住。
# 将来正当新增脚本时，在这串常量里补上文件名即可 —— 换这行不违反 §四.1，也不涉及基线值豁免流程。
assert_eq "scripts/ 文件清单快照 = 既有 4 + 接力 3 + 回收 1" \
  "$(ls -A "$ROOT/scripts" | sort | tr '\n' ' ')" \
  "consume.sh produce.sh reaper.sh relay-core.cjs relay.sh sync-index.sh waiter.sh watcher.sh "

done_testing
