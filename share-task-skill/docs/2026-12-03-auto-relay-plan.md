# 自动接力（auto relay）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 给 share-task 黑板加一个 `/share-task:auto` 命令，让两个及以上 AI CLI 会话靠定时轮询无人值守地接力完成任务，终态自动擦黑板，且绝不死循环。

**Architecture:** 事件溯源。`relay/{token}/log/*.json` 是不可变流痕（唯一真相），`relay.json` 是可从日志重放的投影。`relay.sh` 是投影与日志的唯一写者（mkdir 锁 + O_EXCL 取号），`waiter.sh` 只读轮询、按退出码唤醒 AI，`skills/auto/SKILL.md` 把退出码翻译成 AI 的下一步动作。接力靠 `turn` 字段做令牌式单写权。

**Tech Stack:** bash + `node -e`（零第三方依赖，不用 jq），测试为纯 bash 断言脚本。

**Spec:** `share-task-skill/docs/2026-12-03-auto-relay-design.md`（本计划逐节实现它，§引用均指该文档）

## Global Constraints

- **bash 3.2 兼容**（macOS 自带 `/bin/bash`）：禁用 `declare -A` 关联数组、`mapfile`/`readarray`、`${v,,}` 大小写转换、`&>>`、`**` glob。需要 map 时用 `node -e` 或换行分隔的 `key=value` 串。
- 零第三方依赖：JSON 一律 `node`，**不用 jq**；不新增 npm 依赖。
- **JS 主体的家**：Task 2 之后状态机 JS 落在 `scripts/relay-core.cjs`（`relay.sh` 只留参数解析、`mkdir` 锁、信号 trap、退出码与调用）。各 task 的 `Modify: scripts/relay.sh` 一律读作"`relay.sh` 与其调用的 `relay-core.cjs`，改动落在哪个文件为准"。`node --check scripts/relay-core.cjs` 是每次提交前的语法关卡（`bash -n` 查不了 JS）。
- 每个脚本首行 `#!/usr/bin/env bash`，紧跟 `set -euo pipefail`。
- 锁用 `mkdir`（POSIX 原子），**不用 `flock`——macOS 没有 flock**（§九）。
- 路径必须正确引号包裹：黑板路径可能含中文/空格（README Q7 既有约定）。
- `skills/{start,set,get,consume,clear}/SKILL.md` 与 `scripts/{produce,consume,sync-index,watcher}.sh` 严格零 diff——唯一例外是 `clear/SKILL.md` 全量模式加 1 行（§十一）。
- 现有 4 个命令的点号地址解析规则（README §4.1）保持不变；`auto` 只在"1 参含点 / 2 参"上复用它，**不采纳"0 参回落 join"**（§七）。
- 版本：`package.json` 1.1.0 → 1.2.0。注意 `.claude-plugin/plugin.json` 无 version 字段，不动它。
- 提交信息沿用仓库风格：`feat(auto-relay): ...` / `test(auto-relay): ...` / `docs(auto-relay): ...`。

## 文件结构

```
share-task-skill/
├── scripts/
│   ├── relay.sh                    新增：CLI 外壳——参数解析、mkdir 锁、信号与退出码
│   ├── relay-core.cjs              新增：状态机原语，投影与日志的唯一写者（从 relay.sh 的 `node -e` 抽出；**必须 .cjs**，因为 package.json 有 `"type": "module"`，`.js` 会被当 ESM 而 `require` 失效）
│   └── waiter.sh                   新增：带退出条件的只读轮询器
├── skills/auto/
│   └── SKILL.md                    新增：唯一命令入口 + AI 决策循环模板
├── references/
│   └── relay-protocol.md           新增：协议规范 + oc/qodercli 接入模板
├── test/                           新增：零依赖 bash 测试（仓库原先无测试框架）
│   ├── helpers.sh                  断言 + 临时黑板 + relay 调用简写
│   ├── run.sh                      跑全部 *.test.sh，聚合失败数
│   ├── relay.test.sh               join/post/submit/approve/reject/ack/phase/status
│   ├── guard.test.sh               六道闸
│   ├── waiter.test.sh              退出码 1/2/3/4/5 + 孤儿自杀
│   ├── wipe.test.sh                擦除边界 + tombstone + rebuild
│   └── isolation.test.sh           现有脚本零 diff + 不污染 + 中文路径
├── README.md                       改：命令速查一行 + 新节 + 目录树 + 依赖表
├── skills/clear/SKILL.md           改：全量模式 +1 行
└── package.json                    改：version + test script
```

## Review Focus

规格没写、但真人用起来一定会踩的失败模式。每条在对应 task 有测试钉住：

1. **同 token 上 relay 与普通 push/pull 并存** —— 期望：`auto --post` 的内容绝不进 `topics/`，`consume.sh` 永不吐出接力留言（Task 8）
2. **宿主 CLI 退出后 waiter 变孤儿** —— 期望：≤1 个采样周期自杀，不留 pid/lock（Task 6）
3. **`relay.json` 损坏或不存在** —— 期望：`check`/`waiter` 降级为"条目不存在"（退出码 5 / PENDING=0），不崩、不写（Task 4、5）
4. **已 wipe 的 token 被迟到 `join` 重建** —— 期望：tombstone 拦住，`ERR=resurrect_denied` 并提示历史（Task 7）
5. **黑板路径含中文或空格** —— 期望：所有子命令照常工作（Task 8）

---

## Task 1: 测试脚手架与 `relay.sh join`

**Files:**
- Create: `test/helpers.sh`, `test/run.sh`, `test/relay.test.sh`
- Create: `scripts/relay.sh`
- Modify: `package.json`（加 `"scripts": { "test": "bash test/run.sh" }`）

**Interfaces:**
- Consumes: 无
- Produces: `relay.sh <blackboard> <token> <platform> join [--verifier <p>] [--max-rounds <n>]` → 首行 `JOINED=<platform> SEQ=<n> PARTICIPANTS=<count> TURN=<当前持柄方> STATUS=<status>`；退出码 0 成功 / 2 参数或黑板未配置。**只有首个 join 方获得 `turn`**，后续 join 不夺柄（`TURN` 回显当前持柄方，不是 join 方）——否则 Task 2 "claude 先 post" 的前提不成立。`helpers.sh` 自身推导并导出 `ROOT`（= 插件根）、`RELAY`、`WAITER`（两个脚本绝对路径），并提供 `setup_bb`、`assert_eq <desc> <actual> <expected>`、`assert_contains <desc> <haystack> <needle>`、`assert_file`、`assert_no_file`、`relay <platform> <subcommand> [args]`（固定 token=`report`）、`done_testing`。测试文件只需 `ROOT=$(...) ; . helpers.sh` 一行样板，后续 task 不再重复定义。

- [ ] **Step 1: 写 `test/helpers.sh`** —— `setup_bb` 用 `mktemp -d` 建临时黑板并导出 `BB`；四个 assert 累加 `PASS`/`FAIL` 计数并在 stderr 打印失败详情；`relay()` 展开为 `bash "$ROOT/scripts/relay.sh" "$BB" report "$@"`；`done_testing` 打印 `合计 N 通过 / M 失败` 并按 M 决定退出码。
- [ ] **Step 2: 写 `test/run.sh`** —— 遍历 `test/*.test.sh` 逐个 `bash`，非零退出累加失败数，末尾汇总并 `exit`。
- [ ] **Step 3: 写失败测试** `test/relay.test.sh`

```bash
#!/usr/bin/env bash
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; . "$ROOT/test/helpers.sh"; setup_bb
out="$(relay claude join)"; assert_contains "join 回报身份" "$out" "JOINED=claude"
assert_contains "首条流痕 seq=1" "$out" "SEQ=1"
assert_file "投影已建" "$BB/relay.json"
assert_file "日志区已建" "$BB/relay/report/log/000000001.json"
out="$(relay oc join)"
assert_contains "双方参与" "$out" "PARTICIPANTS=2"
assert_contains "后来者不夺柄" "$out" "TURN=claude"
out="$(relay oc join)"
assert_contains "重复 join 幂等（不再写流痕）" "$out" "SEQ=2"
assert_contains "重复 join 不夺柄" "$out" "TURN=claude"
assert_no_file "不碰 index.json" "$BB/index.json"
assert_no_file "不碰 topics 队列" "$BB/topics"
setup_bb; relay claude join >/dev/null 2>&1 & relay oc join >/dev/null 2>&1 & wait
assert_eq "并发 join 不丢流痕" "$(ls "$BB/relay/report/log" | wc -l | tr -d ' ')" "2"
assert_eq "seq 无重复" "$(node -e 'const fs=require("fs"),d=process.argv[1];const s=fs.readdirSync(d).map(f=>JSON.parse(fs.readFileSync(d+"/"+f,"utf8")).seq);console.log(new Set(s).size)' "$BB/relay/report/log")" "2"
done_testing
```

- [ ] **Step 4: 跑测试确认失败** —— `bash test/relay.test.sh`，预期 `scripts/relay.sh: No such file or directory`。
- [ ] **Step 5: 实现 `scripts/relay.sh` 的骨架 + `join`** —— 参数解析（`blackboard token platform subcommand`，未知 subcommand → exit 2）；锁的 seams 定型为**一次调用一把锁**：`needs_lock()` 登记写动词 → `acquire_lock()` 用 `mkdir "$BB/relay/$TOKEN/.lock"` 自旋重试、锁目录 mtime 超 10s 视为死锁抢占 → `trap 'release_lock' EXIT` 释放，且 `INT`/`TERM` 必须 `release_lock; exit 130/143`（bash 的信号 trap 执行完会**返回脚本继续跑**，只写 `trap 'release_lock' INT TERM` 会导致释放锁后照常写投影 = 双写）。取号在 node 侧 `appendLog()`：`fs.writeFileSync(f, data, {flag:"wx"})`，EEXIST 则 seq+1 重试。`join` 在锁内读投影 → 建条目（缺省 `owner`/`verifier` = 首个 join 方、`turn` = 自己、`status=running`、`round=0`、`maxRounds` 缺省 12、`seq` = 日志实际最大 seq）→ 追加 `kind=join` 流痕（统一 9 键 + 首建条目额外带 `turn/verifier/maxRounds`，见设计 §五）→ tmp+mv 写回投影；投影解析失败或写入失败一律 `die` 退出，**不得**用空投影覆盖（日志已追加，覆盖会静默丢掉其他 token 条目）。重复 join 幂等：已存在 participants 只更新 `updatedAt`，不重置 phase、不再写 join 流痕。
- [ ] **Step 6: 跑测试确认通过** —— `bash test/relay.test.sh`，预期全部 PASS 且退出码 0。
- [ ] **Step 7: 提交**

```bash
git add share-task-skill/test share-task-skill/scripts/relay.sh share-task-skill/package.json
git commit -m "feat(auto-relay): relay.sh join + 事件溯源写入骨架与零依赖测试脚手架"
```

## Task 2: `post` / `submit` 交柄与写侧持柄校验

**Files:**
- Modify: `scripts/relay.sh`
- Modify: `test/relay.test.sh`

**Interfaces:**
- Consumes: Task 1 的 `join`；锁与取号 seams：`needs_lock()`/`acquire_lock()`/`release_lock()`（bash 侧，一次调用一把锁 + EXIT trap）与 node 侧 `appendLog()`
- Produces: `relay.sh ... post <text> [--to <platform>] [--submit]` → `POSTED=<seq> TURN=<to> ROUND=<n> STATUS=<handoff|verifying>`；`--submit` 时 `TURN=<verifier>`。拒绝时首行 `ERR=not_your_turn` 或 `ERR=no_such_participant:<p>`，退出码 1，且**日志与投影零新增**。两方场景 `--to` 可省（自动给对方）；参与方 ≥3 时 `--to` 必填，缺省报 `ERR=to_required`。本 task 同时交付两处 seams：`post` 登记进 `needs_lock()`，且 node 侧 `appendLog()` 开头断言 `relay/{token}/.lock` 必须已存在，否则 `die("内部错误：未持锁即写流痕", 1)`——后续任何写动词都必须走这把锁，漏登记会立刻响亮失败而不是静默降级。

- [ ] **Step 1: 写失败测试**（追加到 `test/relay.test.sh`）

```bash
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
out="$(relay claude post "需 GET /api/list?kw=")"; assert_contains "post 交柄给 oc" "$out" "TURN=oc"
assert_contains "post 进 handoff" "$out" "STATUS=handoff"
assert_contains "轮次计一次" "$out" "ROUND=1"
out="$(relay claude post "抢柄")"; assert_contains "非持柄方被拒" "$out" "ERR=not_your_turn"
assert_eq "拒绝不产生流痕" "$(ls "$BB/relay/report/log" | wc -l | tr -d ' ')" "3"
out="$(relay oc post "接口就绪" --submit)"; assert_contains "submit 转终验" "$out" "STATUS=verifying"
assert_contains "submit 交柄给 verifier" "$out" "TURN=claude"
```

- [ ] **Step 2: 跑测试确认失败** —— `bash test/relay.test.sh`，预期新断言 FAIL。
- [ ] **Step 3: 实现 `post`/`submit`** —— 锁内依次校验：条目存在 → `status` 非终态 → `platform == turn` → `--to` 合法（存在于 participants）。`round` 在每次交柄时 +1（不按完整循环计，§十一）。`--submit` 写 `kind=msg`、`to=verifier`、`to_status=verifying`；普通 post 写 `kind=msg`、`to_status=handoff`。
- [ ] **Step 4: 跑测试确认通过** —— `bash test/relay.test.sh`。
- [ ] **Step 5: 提交** —— `git commit -m "feat(auto-relay): post/submit 令牌式交柄与写侧持柄校验"`

## Task 3: `check` 判据与 `ack` 水位推进

**Files:**
- Modify: `scripts/relay.sh`
- Modify: `test/relay.test.sh`
- Create: `test/guard.test.sh`（本 task 先建，放 ack 相关断言）

**Interfaces:**
- Consumes: Task 1、2
- Produces: `relay.sh ... check` → `PENDING=1|0 REASON=<new_msg|not_my_turn|no_new|terminal|missing> MAX_SEQ=<n> MY_SEQ=<n> TURN=<p> STATUS=<s> TAIL_KIND=<k> TAIL_TO=<p>`（只读，不加锁、不写文件）。`relay.sh ... ack` → `ACKED=<seq>`（把 `participants.<platform>.lastSeenSeq` 推到 `maxSeq`）。判据是 `check` 的**唯一实现处**，Task 5 的 waiter 复用它，不得在 waiter 里重写。

- [ ] **Step 0: 先落地 Task 2 复审遗留的 3 条硬化项**（本 task 是下一个改 `relay.sh` 的人，单独一个 commit）
  1. `acquire_lock()` 的重试循环里补 `mkdir -p "$BLACKBOARD/relay/$TOKEN"`：Task 2 新增了"拒绝后清空目录"的 bash 侧 `rmdir`，而正在自旋等锁的竞争者此刻还没有 `.lock`、目录是空的，父目录只在进入前建一次 → 它会永久 `ENOENT`，表现为一次虚假的 `ERROR: 获取 relay 锁超时`（实测 rc=1、耗时 25s）。
  2. 关掉 `join` 的 `turn` 重铸口：`doJoin` 里的 `normalizeEntry` 仍会给缺失的 `turn` 填上自己，于是手工损坏投影后任何平台 `join` 一次就能夺柄（实测 `oc post` 被拒 → `oc join` 得 `TURN=oc` 且**零新增流痕** → `oc post` 成功），这与 `post` 侧"缺 turn 一律 fail-closed"的注释自相矛盾，而且这次夺取不被 `rebuild` 重放。改成 join 同样只对原始值判定，并把 `test/relay.test.sh` 里那条 fail-closed 断言补上 join 侧。
  3. 补 §十三 item 11 缺的那一半：**post ∥ join 并发**的确定性断言（两者都必写记录，`seq` 连续无重复且两条俱在）。现有同平台并发 post 测试只跑了一次 `appendLog`，从未进入 O_EXCL 的碰撞重试分支，"而非 rename 覆盖"这一半实际未被任何测试触及。
- [ ] **Step 1: 写失败测试**（`test/guard.test.sh`）

```bash
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "给 oc" >/dev/null
assert_contains "oc 该动手"   "$(relay oc check)"   "PENDING=1"
assert_contains "oc 知道原因"  "$(relay oc check)"  "REASON=new_msg"
assert_contains "claude 不该动" "$(relay claude check)" "PENDING=0"
assert_contains "claude 原因是非持柄" "$(relay claude check)" "REASON=not_my_turn"
relay oc ack >/dev/null
assert_contains "ack 后无新流痕" "$(relay oc check)" "REASON=no_new"
printf 'broken{' > "$BB/relay.json"
assert_contains "投影损坏不崩" "$(relay oc check; echo rc=$?)" "rc=0"
assert_contains "损坏时按缺失降级" "$(relay oc check)" "REASON=missing"
```

- [ ] **Step 2: 跑测试确认失败** —— `bash test/guard.test.sh`。
- [ ] **Step 3: 实现 `check` 与 `ack`** —— `check` 按 §六 判据短路，顺序固定为：条目不存在或投影不可读 → `missing`（**rc=0** + stderr 一行 `WARN=projection_unreadable`）；`status ∈ {approved,blocked}` → `terminal`；`status ∉ {handoff,verifying}`（即 `running/idle`）→ `no_new`（§六 要求 status 可动作，契约不许新增 REASON 值）；`turn != me` → `not_my_turn`（**必须排在水位之前**，否则 Step 1 的 `claude post 后自查` 会变成 `no_new`）；`maxSeq <= my.lastSeenSeq` → `no_new`；区间 `(my.lastSeenSeq, maxSeq]` 内存在 `kind ∈ {msg,reject}` 且（`kind == reject` 或 `to == me`）→ `new_msg`，否则 `no_new`。`MAX_SEQ`/`TAIL_*` 只来自扫 `relay/$TOKEN/log/` 目录（日志为准），`STATUS`/`TURN`/水位来自投影；**check 永不重建投影**（复原是 `rebuild` 的职责，原计划"投影缺失时用日志重算"与它自己的测试矛盾，已删）。日志区不可读（非 ENOENT 的 readdir 失败）也折成 `PENDING=0 REASON=missing` + `WARN=log_unreadable` + rc=0：check 是 waiter 的输入，**任何情况下都必须输出完整 10 键**。
- [ ] **Step 4: 跑测试确认通过** —— `bash test/run.sh`（此时两个 test 文件都要绿）。
- [ ] **Step 5: 提交** —— `git commit -m "feat(auto-relay): check 介入判据唯一实现与 ack 水位推进"`

## Task 4: 终态动词 `approve` / `reject` / `phase` 与 `status` 视图

**Files:**
- Modify: `scripts/relay.sh`
- Modify: `test/relay.test.sh`

**Interfaces:**
- Consumes: Task 1–3
- Produces: `approve` → `APPROVED=<seq> STATUS=approved`；`reject <text>` → `REJECTED=<seq> TURN=<to> STATUS=handoff`；`phase <idle|working|waiting|done|exited>` → `PHASE=<p>`；`stop [reason]` → `STOPPED=<platform> STATUS=blocked`（杀自己 `waiterPid` + 写 `kind=timeout` 再转 blocked，§九超时出口）；`status` → §七 的多行视图（首行含参与方计数与 `轮次 n/max`，持柄方行带 `★`，末行"最后流痕"）；`log [n] [--all]` → 倒序 `<seq> <actor> → <to> | <kind> | <text>`。`approve`/`reject` 仅当 `platform == verifier && status == verifying`，否则 `ERR=not_verifier` / `ERR=not_verifying`，退出码 1。**终态守卫 `ERR=terminal` 在本 task 落地**，Task 5 只加新闸门不改守卫位置。

- [ ] **Step 1: 写失败测试**（追加）

```bash
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay oc post "做完了" --submit >/dev/null
assert_contains "终验通过" "$(relay claude approve)" "STATUS=approved"
assert_contains "终态后拒写" "$(relay oc post "复活")" "ERR=terminal"
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
assert_contains "视图含参与计数" "$(relay claude status)" "参与 "
assert_contains "视图含轮次" "$(relay claude status)" "轮次 "
assert_contains "视图标持柄方" "$(relay claude status)" "★"
setup_bb; relay claude join >/dev/null
assert_contains "急停转 blocked" "$(relay claude stop "对端无响应")" "STATUS=blocked"
assert_contains "blocked 后拒 post" "$(relay claude post "x")" "ERR=terminal"
```

- [ ] **Step 2: 跑测试确认失败** —— `bash test/relay.test.sh`。
- [ ] **Step 3: 实现** —— **守卫顺序在此 task 一次性定型，后续 task 只往里加闸不改顺序**：条目存在 → `status` 非终态（否则 `ERR=terminal`）→ `platform == turn`（否则 `ERR=not_your_turn`）→ 动词专属校验（verifier/round/指纹）。终态守卫放在写入公共入口（`post/submit/approve/reject/phase/ack` 都先过"条目存在 + 非终态"），避免每个动词重复；`ack` 与 `phase exited` 在终态下仍允许（各方读到码 3 后要推进水位并标 exited，否则 owner 的 `--confirm-exited` 永远等不齐）。**交接说明**：`ERR=terminal` 已由 Task 2 提前在 `post/submit` 分支落地，本 task 要做的是把它上提到公共写入入口、覆盖 `approve/reject/phase/ack` 并实现上述两条豁免，同时**裁定** `verifying` 下持柄 verifier 用 `post --to X` 回 `handoff` 是否必须留 `kind=reject` 痕（设计 §六 状态机只给 `verifying` 两个出口，§五 的 kind 表把 `reject` 定义为"终验打回"；Task 2 现记的是 `msg`，审计痕迹与 Task 5 指纹输入都受影响）。另补 Task 2 遗留的一处裁定落地：`participants == 1` 时 `--submit` 走 `ERR=solo_relay`（单人接力是 v1 非目标，不给它开"交柄给自己"的特例），该分支不得新增流痕。
- [ ] **Step 4: 跑测试确认通过** —— `bash test/run.sh`。
- [ ] **Step 5: 提交** —— `git commit -m "feat(auto-relay): approve/reject/phase 动词与状态视图"`

## Task 5: 防死循环六道闸

**Files:**
- Modify: `scripts/relay.sh`
- Modify: `test/guard.test.sh`

**Interfaces:**
- Consumes: Task 1–4
- Produces: 写入类动词新增拒绝路径，全部以 `ERR=<code>` + `STATUS=blocked` 表达：`ERR=max_rounds`（round > maxRounds）、`ERR=ping_pong`（同方向连续两条 `kind=msg` 的 text hash 相同）、`ERR=terminal`（approved/blocked 后一切写入）、`ERR=not_your_turn`。指纹用 `cksum` 首段，同一平台内稳定即可（§十二）。

- [ ] **Step 1: 写失败测试**（追加到 `test/guard.test.sh`）

```bash
setup_bb; relay claude join --max-rounds 2 >/dev/null; relay oc join >/dev/null
relay claude post "r1" >/dev/null; relay oc post --submit "r2" >/dev/null
assert_contains "第三次交柄超轮次" "$(relay claude reject "r3")" "ERR=max_rounds"
assert_contains "超限即 blocked" "$(relay claude check)" "REASON=terminal"
assert_file "blocked 流痕是第 5 条" "$BB/relay/report/log/000000005.json"
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
relay claude post "同一句话" >/dev/null; relay oc post "x" >/dev/null
assert_contains "同向重复被拦" "$(relay claude post "同一句话")" "ERR=ping_pong"
```

> 轮次语义按 §十一 锁定为"一次交柄计 1"，`maxRounds: 2` 下第 3 次交柄必超限——测试里不写魔数，让阈值本身说话。

- [ ] **Step 2: 跑测试确认失败** —— `bash test/guard.test.sh`。
- [ ] **Step 3: 实现** —— `round` 上限与指纹检查在 `post`/`reject` 的锁内、写日志**之前**执行；命中即写一条 `kind=blocked` 流痕 + `status=blocked`，然后返回 ERR（blocked 本身是终态，所以这次写要绕过终态守卫——用内部标记，别开特例口子给外部动词）。
- [ ] **Step 4: 跑测试确认通过** —— `bash test/run.sh`。
- [ ] **Step 5: 提交** —— `git commit -m "feat(auto-relay): max_rounds 与 ping_pong 闸门，异常路径统一收敛到 blocked"`

## Task 6: `waiter.sh` 只读轮询器与退出码契约

**Files:**
- Create: `scripts/waiter.sh`
- Create: `test/waiter.test.sh`

**Interfaces:**
- Consumes: Task 3 的 `relay.sh ... check`（判据复用，不重写）
- Produces: `waiter.sh <blackboard> <token> <platform> [--interval 5] [--timeout 540] [--parent-pid <pid>] [--confirm-exited]`。退出码严格等于 §八表：`1` 有该我看的流痕 / `3` 终态到达 / `4` 超时 / `5` 条目或日志区消失 / `2` 参数错误；**外加 `6` 同平台已有 waiter 在跑**（Pre-flight 裁定：不复用 5，5 的语义必须保持"条目消失=全局急停"的纯粹，否则排查时分不清"被擦黑板"还是"自己起重了"；6 与 3/5 同样禁止重启）。`--confirm-exited` 供 owner 收尾用：全员 `phase=exited` → 码 3，超时未齐 → 码 4。**退出摘要有 stdout 契约**（§二 实测结论，宿主通知只带退出码、不带 stdout，也分辨不出是哪个 token）：退出前必须打一行 `RELAY_EXIT=<码> TOKEN=<t> PLATFORM=<p> REASON=<check 的 REASON> ROUND=<n>/<max>`，`--confirm-exited` 模式下 `REASON` 取 `all_exited`/`waiting_peers`。判定仍只靠退出码，stdout 是给人的定位线索。默认 `--timeout` 由 600 改为 **540**：宿主对后台命令有 10 分钟强停线，waiter 必须自己先到点返回码 4，否则"这一轮是谁结束的"无法区分、链条静默断裂。单实例锁 `relay/{token}/.waiter-<platform>.pid`。

- [ ] **Step 1: 写失败测试** `test/waiter.test.sh`

```bash
setup_bb
relay claude join >/dev/null; relay oc join >/dev/null
"$WAITER" "$BB" report oc --interval 1 --timeout 2 >/dev/null 2>&1; assert_eq "无留言→码4超时" "$?" "4"
relay claude post "给 oc" >/dev/null
"$WAITER" "$BB" report oc --interval 1 --timeout 8 >/dev/null 2>&1; assert_eq "有留言→码1" "$?" "1"
relay oc post "做完了" --submit >/dev/null; relay claude approve >/dev/null
"$WAITER" "$BB" report oc --interval 1 --timeout 8 >/dev/null 2>&1; assert_eq "终态→码3" "$?" "3"
rm -rf "$BB/relay/report"
"$WAITER" "$BB" report oc --interval 1 --timeout 8 >/dev/null 2>&1; assert_eq "条目消失→码5" "$?" "5"
```

- [ ] **Step 2: 跑测试确认失败** —— `bash test/waiter.test.sh`。
- [ ] **Step 3: 实现** —— 每轮检查顺序**必须**是"条目/日志区在不在 → status 是否终态 → check 判据"，把急停信号排在最前（§八）。采样用 `bash` 内置 `SECONDS` 计超时 + `sleep`；`--parent-pid` 每轮 `kill -0` 探活，失败即退出码 5（视作条目已不可用，禁止重启）。pid 文件写入自身 `$$`，启动前若已有 pid 且 `kill -0` 存活则直接以 **6** 退出（闸 6），陈旧则接管。
- [ ] **Step 4: 跑测试确认通过** —— `bash test/run.sh`。
- [ ] **Step 5: 补孤儿与双实例两条测试并确认通过**

```bash
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
sleep 30 & DEAD=$!; kill "$DEAD"; wait "$DEAD" 2>/dev/null
"$WAITER" "$BB" report oc --interval 1 --timeout 30 --parent-pid "$DEAD" >/dev/null 2>&1
assert_eq "宿主已死→立即码5" "$?" "5"
"$WAITER" "$BB" report oc --interval 1 --timeout 30 >/dev/null 2>&1 & FIRST=$!
sleep 2
"$WAITER" "$BB" report oc --interval 1 --timeout 5 >/dev/null 2>&1; assert_eq "双实例被拒→码6" "$?" "6"
kill "$FIRST" 2>/dev/null; wait "$FIRST" 2>/dev/null
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
"$WAITER" "$BB" report claude --interval 1 --timeout 2 --confirm-exited >/dev/null 2>&1; assert_eq "未齐人→码4" "$?" "4"
relay claude phase exited >/dev/null; relay oc phase exited >/dev/null
"$WAITER" "$BB" report claude --interval 1 --timeout 5 --confirm-exited >/dev/null 2>&1; assert_eq "全员exited→码3" "$?" "3"
```

- [ ] **Step 6: 提交** —— `git commit -m "feat(auto-relay): waiter 只读轮询器与五档退出码契约"`

## Task 7: `wipe` 擦黑板、tombstone 与 `rebuild`

**Files:**
- Modify: `scripts/relay.sh`
- Create: `test/wipe.test.sh`

**Interfaces:**
- Consumes: Task 1–5
- Produces: `wipe [--all] [--force]` → `WIPED=<token> DELETED=<空格分隔的相对路径>`。三档拒绝：非终态 `ERR=not_terminal`；`status=blocked` 且未带 `--force` → `ERR=confirm_required`（§十"blocked 不自动擦，需人二次确认"，输出必须带 `rounds` 与最后一条流痕供人判断）；`--all` 才越界删 `{token}/*/` 与 `topics/{token}.*`。`rebuild` → `REBUILT=<seq> PARTICIPANTS=<n>`。tombstone 上限 20 条滚动删除。迟到 `join` 命中 tombstone → `ERR=resurrect_denied`。

- [ ] **Step 1: 写失败测试** `test/wipe.test.sh`

```bash
setup_bb; relay claude join >/dev/null; relay oc join >/dev/null
assert_contains "非终态拒绝擦" "$(relay claude wipe)" "ERR=not_terminal"
assert_file "relay 区仍在" "$BB/relay/report/log/000000001.json"
relay claude post "x" >/dev/null; relay oc post "y" --submit >/dev/null; relay claude approve >/dev/null
out="$(relay claude wipe)"; assert_contains "wipe 成功" "$out" "WIPED=report"
assert_no_file "整目录连带 pid/lock 消失" "$BB/relay/report"
assert_file "tombstone 留存" "$BB/relay.json"
assert_contains "迟到 join 被拦" "$(relay oc join)" "ERR=resurrect_denied"
setup_bb; relay claude join >/dev/null
relay claude stop "卡住" >/dev/null
assert_contains "blocked 需二次确认" "$(relay claude wipe)" "ERR=confirm_required"
assert_contains "带 force 可擦" "$(relay claude wipe --force)" "WIPED=report"
setup_bb; relay claude join >/dev/null; printf '{"version":1,"relays":{}}\n' > "$BB/relay.json"
assert_contains "重放复原投影" "$(relay claude rebuild)" "PARTICIPANTS=1"
```

- [ ] **Step 2: 跑测试确认失败** —— `bash test/wipe.test.sh`。
- [ ] **Step 3: 实现** —— wipe 全程持 `.lock`；顺序严格按 §十：终态校验 → 杀 `participants.*.waiterPid`（`kill -0` 探活再 kill）→ `rm -rf relay/{token}/`（**整目录**，含 `.lock` 自身，故锁释放靠进程退出而非 rmdir）→ 删条目写 tombstone → 输出清单。`relay.json` 本身不由 wipe 删除。`rebuild` 重放 `log/*.json` 按 seq 升序复原 participants/turn/round/status，纯读日志、不依赖旧投影。
- [ ] **Step 4: 跑测试确认通过** —— `bash test/run.sh`。
- [ ] **Step 5: 提交** —— `git commit -m "feat(auto-relay): wipe 终态擦黑板与 tombstone 防复活，rebuild 日志重放"`

## Task 8: 隔离与不污染回归测试

**Files:**
- Create: `test/isolation.test.sh`
- Modify: `package.json`

**Interfaces:**
- Consumes: 全部前序 task
- Produces: 无新接口。本 task 是约束守卫，长期驻留。

- [ ] **Step 1: 写测试** —— 断言四件事：(a) 接力跑完一轮 `join`+`post` 后 `assert_no_file "$BB/index.json"` 与 `assert_no_file "$BB/topics"`；(b) 同 token 先 `produce.sh` 投一条 push 消息再 `auto --post`，`consume.sh --list` 的待消费数**不变**（证明留言没混进队列）；(c) 黑板路径用 `mktemp -d "/tmp/中文 目录.XXXXXX"` 跑通 join/post/check；(d) 四个既有脚本未被改动——**不用 `HEAD~N`**（提交数会随修复轮次漂移，测试会变脆）：改为在本 task 里用 `git show <branch-base>:share-task-skill/scripts/produce.sh | md5` 等四条命令生成基线值，硬编码进 `test/isolation.test.sh` 的断言里，branch-base 提交号写进注释。
- [ ] **Step 2: 跑测试** —— `bash test/isolation.test.sh`；(d) 若失败说明确实污染了现有文件，**停下来修实现而不是改测试**。
- [ ] **Step 3: 跑全量** —— `bash test/run.sh`，预期 5 个 test 文件全绿。
- [ ] **Step 4: 提交** —— `git commit -m "test(auto-relay): 命名空间隔离、不污染既有链路与中文路径回归"`

## Task 9: `skills/auto/SKILL.md` 命令入口与决策循环

**Files:**
- Create: `skills/auto/SKILL.md`

**Interfaces:**
- Consumes: `relay.sh` 全部子命令、`waiter.sh` 退出码
- Produces: 面向 AI 的执行模板（后续 Task 10 的 oc/qodercli 模板从这里派生）。frontmatter `name: auto` + `description` 含触发词"自动任务、接力、auto、自动接力"，风格对齐 `skills/consume/SKILL.md`。

- [ ] **Step 1: 采用 §二 的实测记录，不要重复实验、也不得替未测平台背书** —— QoderCLI 一档已在 2026-12-03 实测确认（`run_in_background` 起 `sleep 6` → 约 6s 后收到 `<task-notification>`，摘要含 `exit code`、不含 stdout；后台命令超 10 分钟被宿主强停），本步只需把 §二 表格里那句实测结论引用进 SKILL.md 的模板选择依据。**Claude Code / OpenCode 仍是"待验证"**：本环境无法在它们的会话里做实验，模板里必须显式写成"未验证平台默认走阻塞档（`--timeout 120`）",禁止把 QoderCLI 的结论外推成"所有平台都支持"。
- [ ] **Step 2: 写参数解析节** —— 点号地址规则 + "免参严格只读、绝不隐式 join"（§七）。**并写 ERR 码表**：写侧 `ERR=no_entry|terminal|not_your_turn|self_delivery|to_required|no_such_participant:<p>|max_rounds|ping_pong|confirm_required|resurrect_denied|not_verifier|not_verifying|no_peer|solo_relay`（**语义按实现**：`no_peer` = 一个同伴都没有即 `participants == 1`；`to_required` = 有 ≥2 个同伴但没显式给 `--to`；`solo_relay` = 单人条目上 `--submit` 的专属出口，检查点必须在 `self_delivery` **之前**，否则永远不可达）与读侧 `REASON=new_msg|not_my_turn|no_new|terminal|missing` 是**两个命名空间**（同一"条目不存在"条件在写侧是 `ERR=no_entry`、在读侧是 `REASON=missing`），表里要并排列出并给出每个码的 AI 处置动作；`no_such_participant` 的动作是"叫 verifier 先 join，别改发别人"，`self_delivery` 的动作是"终验方持柄时应 `--approve`/`--reject`"。**单人接力是 v1 非目标**：`participants == 1` 时 `--submit` 必然命中 `self_delivery`（设计 §十五 让发起方默认兼任 verifier），此时没有出口可收尾——裁定为规格外，SKILL.md 要写明"接力至少 2 个参与方，只 join 了自己就 `--stop` 或 `--wipe --force` 收尾"，并在 `participants == 1` 的 submit 分支回 `ERR=solo_relay`（与"≥2 同伴但没指定 `--to`"的 `ERR=no_peer`/`to_required` 区分开），免得把"没同伴"和"交给自己"混成一件事。
- [ ] **Step 3: 写决策循环节** —— 把 §八退出码表**逐行**翻译成 AI 动作，含"码 3/5/2 禁止重启 waiter"的强约束句式；每次 `--post` 之后才允许起下一个 waiter；码 4 连续 3 次 → `auto --stop`（§十三第 5 项靠这句落地）。
- [ ] **Step 4: 写发起/加入节** —— `--verifier`/`--max-rounds` 缺省值与"发起方默认兼任 owner+verifier"。
- [ ] **Step 5: 写终态与清理节** —— owner 侧 `--confirm-exited --timeout 120` → 全员 exited 或超时即 wipe；非 owner 侧读到码 3 只 `--phase exited` 后停手。blocked 走 `--wipe {token} --force` 并先向人复述 `rounds` 与最后流痕。
- [ ] **Step 6: 校验** —— 逐条对照 §十三 验收项，确认 SKILL.md 里存在能让 AI 做对的字句；`grep -c "禁止重启" skills/auto/SKILL.md` ≥ 2；`grep -c "码 1" skills/auto/SKILL.md` ≥ 1。
- [ ] **Step 7: 提交** —— `git commit -m "docs(auto-relay): auto 命令 SKILL.md 与退出码驱动的决策循环模板"`

## Task 10: 跨平台协议文档与接入模板

**Files:**
- Create: `references/relay-protocol.md`
- Modify: `README.md`

**Interfaces:**
- Consumes: Task 9 的模板
- Produces: oc/qodercli 可直接粘贴的 AGENTS.md 片段。

- [ ] **Step 1: 写 `references/relay-protocol.md`** —— 数据规范（relay.json 字段表 + 8 种 kind + 退出码表）照 §五/§八 展开；接入模板分两档：**有后台通知** → 用 `run_in_background` 起 waiter；**无后台通知** → 退化为 `waiter.sh --timeout 120` 阻塞调用（§二降级方案）。明确标注"平台能力矩阵需实测确认，勿照抄"。
- [ ] **Step 2: 改 `README.md`** —— 命令速查表加 `auto` 一行；§五 工作原理加"接力模式"一小节；§7.1 目录树与 §7.2 脚本接口补 `relay.sh`/`waiter.sh`；依赖表补"bash 3.2 兼容"。
- [ ] **Step 3: 校验** —— `grep -n "auto" README.md | head` 确认三处都已更新；markdown 表格无断裂。
- [ ] **Step 4: 提交** —— `git commit -m "docs(auto-relay): 接力协议规范与跨平台接入模板，README 收录"`

## Task 11: `clear` 认识 relay 区 + 版本号

**Files:**
- Modify: `skills/clear/SKILL.md`（+1 行）
- Modify: `package.json`（1.1.0 → 1.2.0）

**Interfaces:**
- Consumes: 无
- Produces: 无

- [ ] **Step 1: 在 Phase 2B（全量清除）步骤里加一行** —— `rm -f relay.json && rm -rf relay/`，紧挨现有清空逻辑。**只改全量模式**，条目级 `clear {token}.{platform}` 不动 relay（平台粒度 ≠ token 粒度，§十一）。
- [ ] **Step 2: 校验其余四个命令零 diff** —— `git diff --stat HEAD -- skills/` 只允许出现 `skills/clear/SKILL.md`。
- [ ] **Step 3: 版本号** —— `package.json` version → `1.2.0`（`plugin.json` 无 version 字段，不动）。
- [ ] **Step 4: 跑全量测试** —— `bash test/run.sh`，预期全绿。
- [ ] **Step 5: 提交** —— `git commit -m "feat(auto-relay): clear 全量模式覆盖 relay 命名空间，版本 1.2.0"`

## Task 12: 双会话端到端人工验收

**Files:**
- Modify: `share-task-skill/docs/2026-12-03-auto-relay-design.md`（§二 能力矩阵、§十三 勾选验收结论）

**Interfaces:**
- Consumes: Task 1–11 全部产物
- Produces: 无代码。§十三 第 1 项需要两个真实 AI 会话，脚本测不出来，是本计划唯一必须人跑的验收。

- [ ] **Step 1: 起两个真实会话**（claude + oc，或两个不同 platform），各自 `auto report.<platform>`，然后 `auto report.claude status` 应显示"参与 2 方"。
- [ ] **Step 2: 跑两轮接力** —— claude `--post "需 GET /api/list?kw="` → 观察 oc 会话**在人不打字的情况下**被唤醒并完成 `--post --submit`；再 claude `--reject` 一次，确认 oc 第二次自动接手。这一步证明 §二 的核心命题（hook 不会接力，waiter 才会）。
- [ ] **Step 3: 验收与清理** —— claude `--approve` → 确认两侧 waiter 各自码 3 退出、无残留进程（`pgrep -f waiter.sh` 为空）、owner 侧自动 wipe 后 `relay.json` 只剩 tombstone。
- [ ] **Step 4: 急停演练** —— 重跑一个任务，接力中途手工 `rm -rf {blackboard}/relay/<token>/`，确认两个 waiter ≤6s 码 5 退出且不重启（§十三 第 2 项）。
- [ ] **Step 5: 回填结论并提交** —— 把实测结果（含唤醒延迟量级）写进设计文档 §二 与 §十三，`git commit -m "docs(auto-relay): 双会话端到端与急停验收结论"`
