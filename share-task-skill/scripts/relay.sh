#!/usr/bin/env bash
# relay.sh — 自动接力（auto relay）的 CLI 外壳：参数解析、mkdir 锁、信号 trap、退出码；
#            状态机与 relay.json/log 的唯一写者都在同目录的 relay-core.cjs 里（node 调用它）
# 用法：relay.sh <blackboard> <token> <platform> <subcommand> [args...]
# 示例：relay.sh /path/to/blackboard report claude join --verifier claude --max-rounds 12
#       relay.sh /path/to/blackboard report claude post "需 GET /api/list?kw="
# 说明（权威设计：docs/2026-12-03-auto-relay-design.md）：
#   - §五 事件溯源：流痕用 O_EXCL（flag wx）创建，已存在则 seq+1 重试，不存在"覆盖输家"这条路；
#     投影 relay.json 在同一次锁内读→改→tmp/mv 写回，且投影 seq 恒等于日志最大 seq
#   - §九 锁用 mkdir（POSIX 原子，macOS 无 flock）自旋重试，锁目录 mtime 超 10s 视为死锁抢占；
#     本文件拿到 token 锁后往 .lock/owner 写自己的 shell pid（wipe 删目录前据此核对锁身份）；
#     node 侧 appendLog 开头断言锁目录存在，漏登记 needs_lock 的动词会响亮失败而非静默无锁写
#   - 两把锁与取锁顺序（评审 C-1）：relay.json 是一份**全局**文件，按 token 的 .lock 防不住跨 token
#     的读-改-写丢更新，故 node 另取一把全局锁 relay/.lock 保护"投影读→改→写回"整段。顺序恒为
#     token → global（bash 先拿 token 锁才起 node，node 持全局锁期间不再申请任何 token 锁），
#     反向不存在 → 无死锁；全局锁有界等待 15s + 死进程/10s 过期抢占 → 无活锁。只读动词（check/
#     status/log）两把锁都不取，waiter 的 5s 轮询不受影响
#   - §四 隔离：只写 relay.json 与 relay/，永不碰 index.json 与 topics/
#   - §六 介入判据只在 check 一处实现（Task 5 的 waiter 复用它的输出）：check 纯只读、不加锁、
#     投影坏了也只降级不重建；ack 只推水位、不写流痕，但它是投影的读-改-写，故与 join/post 同锁
#   - 输出单行 KEY=VALUE 供 AI / waiter.sh 解析；参数错误不产生流痕，也不改投影
#   - §九 守卫类拒绝走 stdout 首行 ERR=<code>（no_entry / terminal / not_your_turn / self_delivery /
#     no_peer / to_required / no_such_participant:<p>）+ 退出码 1，且日志与投影零新增；参数错误才是 stderr + 2
#   - 退出码：0 成功 / 1 运行期错误（守卫拒绝、锁超时、投影损坏、写盘失败）/ 2 参数或黑板未配置
#     被信号中止时 130（INT）/ 143（TERM），且中止前必已释放锁
#   - bash 3.2 兼容，零第三方依赖（JSON 走 relay-core.cjs 的 node，不用 jq）
#   - 中文提示里引用变量必须写成 ${VAR}：bash 会把紧随其后的多字节字符并进变量名（set -u 下直接 unbound）

set -euo pipefail

usage() {
  cat <<'EOF'
用法: relay.sh <blackboard> <token> <platform> <subcommand> [args...]

参数:
  blackboard  黑板根目录（绝对路径，需已存在）
  token       任务口令（如 report）
  platform    本平台标识（claude / oc / qodercli …），即调用方自己
              token 与 platform 都只允许字母数字和 . _ -（注入加固波 2 · P1-1：这两个名字会原样
              进 TURN= / TAIL_TO= 等单行契约，含空格、=、*、$() 的名字在入口即退码 2，不写任何文件）
  subcommand  动作；支持 join / post / submit / check / ack / approve / reject / phase / stop / wipe / rebuild / status / log
  args        join: [--verifier <platform>] [--max-rounds <n>]
              post:  <正文> [--to <platform>] [--submit]；正文以 -- 开头时写成 post -- "<正文>"
              submit: <正文>（= post --submit 的别名；收件人恒为 verifier，给 --to 只会 WARN 后忽略，
                      verifier 已持柄时会被拒——该 approve/reject，不该再交一次柄）
              check: 无参数。§六 介入判据的唯一实现处，纯只读：不加锁、不建目录、不写任何文件，
                     Task 5 的 waiter 复用它，不得另写一份判据
              ack:   无参数。把 participants.<platform>.lastSeenSeq 推到日志当前 maxSeq；
                     不写流痕（§五 8 种 kind 里没有 ack），但它是投影的读-改-写 → 与 join/post 同锁
              approve: 无参数。终验通过 → status=approved（终态）
              reject:  <理由> [--to <platform>]。终验打回 → status=handoff、turn=<打回对象>；
                       缺省打回给"最近一次把柄交给我的人"（倒扫日志得出，投影里没有这个字段）
              phase:   <idle|working|waiting|done|exited>。只改自己的阶段；写一条痕但**不推水位**
              stop:    [理由]。杀自己的 waiter（读 relay/{token}/.waiter-<platform>.pid）+
                       一条 kind=timeout 痕把任务转 blocked
              wipe:    [--force] [--all]。终态收尾（§十）：杀本 token 下所有在跑的 waiter →
                       摘投影条目 + 写 tombstone → 删 relay/{token}/ 整目录（含 .lock 与 pid 文件）。
                       只允许 approved/blocked；blocked 必须带 --force（二次确认）；--all 才连带删
                       {token}/ 摘要区与 topics/{token}.* 队列（默认不越界，见 §十 删除边界）。
                       身份限制：调用方必须是 owner / verifier / 已登记参与方之一，陌生平台一律
                       ERR=no_such_participant:<p>（擦黑板是破坏性动作，--force 不是身份通行证）。
                       不删 relay.json 本身——tombstone 要在里面拦住迟到 join 复活已擦的任务
              rebuild: 常规用法无参数（仅首条流痕读不出时带 --owner/--max-rounds，见下）。
                       从 relay/{token}/log/ 按 seq 升序重放，复原 relay.json 里本 token 的条目
                       （participants/turn/round/status/verifier/maxRounds）；不写流痕、不动别人的条目。
                       投影丢失或可疑时的复原手段（§五 日志是唯一真相）。两个前置：
                       ① relay.json 本身读不出时先 `mv relay.json relay.json.broken` 再跑（rebuild
                          自己也要读这份文件，不挪开就谁也复原不了）；
                       ② 该 token 已有 tombstone 案底时拒绝复活条目，请改跑 wipe 收尾（残骸清理）。
                       仅当首条流痕读不出（条目事实的唯一载体）时需人工补齐：
                       rebuild --owner <p> --max-rounds <n> [--verifier <p>，缺省 = owner]；
                       少给一项就 ERR=rebuild_damaged（绝不凭空把 maxRounds 抬回默认 12）
              status:  无参数。§七 多行状态视图，纯只读（不加锁、不建目录、不写盘）
              log:     [N|--all]。倒序流痕视图，缺省 20 条，纯只读

成功输出（单行 KEY=VALUE）:
  join   JOINED=<platform> SEQ=<n> PARTICIPANTS=<count> TURN=<持柄方> STATUS=<status>
         TURN=- 表示条目没有持柄方（手工损坏/从未交柄的投影）：无人持柄 = 谁都不能 post
  post   POSTED=<seq> TURN=<新持柄方> ROUND=<n> STATUS=handoff|verifying
  check  PENDING=1|0 REASON=<new_msg|not_my_turn|no_new|terminal|missing> MAX_SEQ=<n> MY_SEQ=<n>
         TURN=<p> STATUS=<s> TAIL_KIND=<k> TAIL_TO=<p> ROUND=<n> MAX_ROUNDS=<n>
         十个键每次调用都在（缺值给 - / 空串 / 0），解析方不必分支判键；判据本体：
           PENDING=1 ⟺ status ∈ {handoff,verifying} && turn == 我 && MAX_SEQ > MY_SEQ
                        && 区间 (MY_SEQ, MAX_SEQ] 内存在一条 kind == reject
                           或 (kind == msg && to == 我) 的记录（不看它是不是尾记录）
         MAX_SEQ/TAIL_* 扫日志得出（日志为准），STATUS/TURN/MY_SEQ 读投影得出。
         条目不存在或投影读不出/损坏 → PENDING=0 REASON=missing 且退出码仍为 0：读侧只降级、
         永不重建投影；损坏（非缺失）时另往 stderr 打一行 WARN=projection_unreadable。
         日志区整体读不出同样折成 missing + WARN=log_unreadable，但终态优先（waiter 靠 terminal 退出）。
         日志区**不存在**而条目还在（被人整体删掉）也折成 missing + WARN=log_missing（评审 I-7）：
         同一现场 waiter 给码 5，两套判据不许吵架；条目本来不存在（未发起/已 wipe）时保持安静
  ack     ACKED=<seq> 推进后的水位（只前进不回退）；终态下仍允许（读到码 3 后要推水位再标 exited）
  approve APPROVED=<seq> STATUS=approved
  reject  REJECTED=<seq> TURN=<打回对象> STATUS=handoff
  phase   PHASE=<阶段> SEQ=<痕号>（exited 记 kind=exit，其余记 kind=phase）
  stop    STOPPED=<platform> STATUS=blocked
  wipe    WIPED=<token> DELETED=<空格分隔的相对路径清单>（§十 第 6 步：删了什么必须看得见）
          清单里 relay.json#relays.<token> 表示"摘条目"；崩溃复原时另带 NOTE=residue_cleaned
  rebuild REBUILT=<日志最大seq> PARTICIPANTS=<n> TURN=<p> STATUS=<s> ROUND=<r> OWNER=<p>
          VERIFIER=<p> MAX_ROUNDS=<n>（重放只读日志，不写流痕）
  status  多行（非 KEY=VALUE）：首行"自动任务 <token>  |  参与 N 方  |  状态 X  |  轮次 r/max"，
          中间每方一行"  <platform>  <role>  <phase>[ ★] 已读到 #<n>"（★ 标当前持柄方），
          末行"最后流痕  #<seq> <actor> → <to> | <kind> | <text>"；无条目时单行"…  |  无条目…"且退出码 0
  log     首行"流痕 <token>  共 <N> 条  显示 <M> 条"，其后倒序每行"<seq> <actor> → <to> | <kind> | <text>"
被拒时首行 ERR=<code>（退出码 1。除 max_rounds/ping_pong 会补写一条 kind=blocked 痕、把条目推成终态外，
日志与投影零新增。顺序按 post 的守卫排列；reject 不会出 max_rounds——打回不涨轮次）:
  no_entry 条目不存在            terminal 已 approved/blocked（闸 5）
  not_your_turn 调用方不持柄（闸 1 写侧，含投影缺 turn 的 fail-closed）
  self_delivery 收件人 = 自己（含 --submit 且 verifier 就是自己；永不交柄给自己）
  no_peer  除自己外没有参与方（叫对方先 join）    to_required 参与方 ≥3 必须显式 --to
  no_such_participant:<p> 收件人不是参与方（ack/phase/stop 复用此码表示"你还没 join"，它不会静默建参与者）
  verifying_use_reject status=verifying 下 post：终验阶段只有 approve/reject 两个出口
  max_rounds    闸 3：这次交柄会让 round > maxRounds → 同时写一条 kind=blocked 痕转终态（只有 post 判）
  ping_pong     闸 4：同方向（actor→to）上一条 kind=msg 的正文指纹与本次相同 → 同上转 blocked
  not_verifier  调用方不是终验方         not_verifying 还没进 verifying（没人 submit）
  no_recipient  投影里找不到打回对象（手工损坏才会出现，reject 不猜收件人）
  solo_relay    参与方 <2 就 --submit：单人接力是 v1 非目标，请 --stop 收尾
  not_terminal     wipe：status 还是 running/handoff/verifying/idle（--force 也越不过这道闸，防误擦在跑的活）
  confirm_required wipe：status=blocked 且没带 --force。同一行带 ROUNDS=<n> STATUS=blocked LAST="<最后一条流痕正文>"，
                   供人判断后再来一次 wipe --force
  no_log           rebuild：relay/{token}/log/ 不存在或一条痕都没有——没有真相可复原，绝不建空条目
  rebuild_damaged  rebuild：首条流痕（条目事实 owner/verifier/maxRounds 的唯一载体）读不出，
                   且没给 --owner/--max-rounds。凭空兜底等于把闸 3 抬回默认 12 并把 owner 发给
                   跑 rebuild 的人，所以宁可拒；请核对日志后显式补齐
  lock_taken       wipe：relay/{token}/.lock 的主人还活着且不是本次调用（评审 I-4）。投影已摘、
                   tombstone 已落，但**不删目录**——rm -rf 会连那位竞争者的锁一起抹掉，它还以为
                   自己持锁。等它收尾后重跑 wipe 即走残留清理（NOTE=residue_cleaned）
  resurrect_denied join / rebuild：该 token 已被 wipe（命中 tombstone）。已结束的活不能靠重新 join
                   悄悄复活；rebuild 撞上"案底 + 日志区还在"的崩溃残骸时同样拒绝复活，请改跑 wipe，
                   或换新 token / 人工删掉 relay.json 里那条 tombstone

示例:
  relay.sh /path/to/blackboard report claude join
  relay.sh /path/to/blackboard report oc join --max-rounds 4
  relay.sh /path/to/blackboard report claude post "需 GET /api/list?kw="
  relay.sh /path/to/blackboard report oc post "接口就绪" --submit
  relay.sh /path/to/blackboard report oc check
  relay.sh /path/to/blackboard report oc ack

退出码: 0 成功 / 1 运行期错误 / 2 参数或黑板未配置
EOF
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

if [[ $# -lt 4 ]]; then
  usage >&2
  exit 2
fi

BLACKBOARD="$1"
TOKEN="$2"
PLATFORM="$3"
SUBCOMMAND="$4"
shift 4

# ---- 入参校验：一律 exit 2，不写文件 ----
if [[ -z "$BLACKBOARD" ]]; then
  echo "ERROR: blackboard 为空（黑板未配置，先执行 /share-task:start）" >&2
  exit 2
fi
if [[ ! -d "$BLACKBOARD" ]]; then
  echo "ERROR: 黑板目录不存在: ${BLACKBOARD} （先执行 /share-task:start）" >&2
  exit 2
fi
# 注入加固波 2 · P1-1：token/platform 是**对端自报**的名字（join 即可登记），它会原样进
# TURN= / TAIL_TO= / LAST= 这类"给人和脚本逐词解析"的单行契约（审计 P0-1 的根因放大器）。
# 旧口径只挡 4 种形状（空 / 以点开头 / __proto__ / 含 /），空格、=、*、$(…)、制表、换行全放行，
# 于是 `TURN=oc evil` 让键位整体右移、`TURN=PENDING=1 REASON=new_msg` 直接伪造一个键。
# 现在一处白名单收口：只允许 [A-Za-z0-9._-]（字母数字 + 点 + 下划线 + 连字符）。
# 分支顺序即报错优先级，且既有三条拒绝一个都不缩水：
#   ① 空 / 以点开头 / __proto__ —— 点开头会与 .lock、.waiter-*.pid 撞名，__proto__ 破坏投影对象键；
#   ② 含 / —— 路径分隔符（先于字符集判定，报错要指名"路径"而不是泛指字符）；
#   ③ 其余任何不在白名单里的字符 —— 含空白与 = 的名字在这里就退码 2，不产生任何文件。
# 收紧是行为变更：waiter.sh 码 2 命名空间里 bad_name 的语义自然扩大（本文件不改 waiter.sh）。
for seg in "$TOKEN" "$PLATFORM"; do
  case "$seg" in
    "" | "."* | "__proto__")
      echo "ERROR: token/platform 非法（空 / 以点开头 / __proto__）: [${seg}]" >&2
      exit 2
      ;;
    */*)
      echo "ERROR: token/platform 不能含路径分隔符: [$seg]" >&2
      exit 2
      ;;
    *[!A-Za-z0-9._-]*)
      echo "ERROR: token/platform 非法（只允许字母数字 . _ -）: [${seg}]" >&2
      exit 2
      ;;
  esac
done
# 终审 C①（写侧禁名）：token 不只是"一个名字"，它同时是**黑板根下的一条路径**——
# `wipe --all` 会把 blackboard/<token> 当摘要区递归删掉（removeTaskPeriphery）。字符集白名单
# 管不住这件事：index.json / relay.json / topics / relay 全都合法通过 [A-Za-z0-9._-]，于是
# 任何人 join → stop → wipe --force --all 就能永久删掉黑板主索引、投影、全体投递队列，
# 甚至别的 token 的日志区（实测见 .superpowers/.../final-review-1.md C①）。
# 名单与 relay-core.cjs 的 reservedTokenReason() 同一份，两侧都拦（node 可被直接调用）。
# 只管 TOKEN 不管 PLATFORM：platform 只进 participants 键与 relay/{token}/.waiter-<p>.pid，
# 永远不会被拼成黑板根路径，禁它只会误杀真实平台名。
case "$TOKEN" in
  relay | relay.json | index.json | topics | *.json)
    echo "ERROR: token 与黑板根保留名冲突: [$TOKEN]" >&2
    exit 2
    ;;
esac

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: 未找到 node，relay 依赖 node 处理 JSON" >&2
  exit 1
fi

# 状态机主体在同目录的 relay-core.cjs（.js 会被 package.json 的 "type": "module" 当 ESM）。
# 一律按脚本自身位置推导，既不信 CWD（AI / waiter 会从任意目录调用），也不信 test/helpers.sh
# 导出的 ROOT（生产路径上没有它，且 ROOT 可能被调用方覆盖成别处）。
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
CORE="$SCRIPT_DIR/relay-core.cjs"
if [ ! -f "$CORE" ]; then
  echo "ERROR: 未找到状态机实现 ${CORE}（应与 relay.sh 同目录，安装不完整？）" >&2
  exit 1
fi

TIMESTAMP="$(date +%Y-%m-%dT%H:%M:%S%z)"

# ---- mkdir 锁（§九：macOS 无 flock，mkdir 是 POSIX 原子操作）----
# 计划里的 seams 对应关系：with_lock = 本段 needs_lock + acquire_lock + 下方 trap release_lock（一次调用一把锁），append_log = node 侧 appendLog()；不要另造一把锁。
LOCK_DIR="$BLACKBOARD/relay/$TOKEN/.lock"
TOKEN_DIR="$BLACKBOARD/relay/$TOKEN"   # LOCK_DIR 的父目录，自旋期间可能被赢家删掉
LOCK_STALE_SEC=10    # 锁目录超过 10s 未更新 → 认定持锁进程已崩，抢占
LOCK_RETRIES=200     # 自旋上限（约 20s），超时不硬等，交人工排查
LOCK_RETRY_SEC=0.1
LOCK_HELD=0

_dir_mtime() {
  # BSD stat 优先（macOS），GNU stat 兜底；都拿不到则视为 0（不抢占）
  # P2-7：路径由变量拼出，统一加 --，名字以 - 开头时不会被 stat 当选项解释（纵深，成本两个字符）
  stat -f %m -- "$1" 2>/dev/null || stat -c %Y -- "$1" 2>/dev/null || echo 0
}

release_lock() {
  if [ "$LOCK_HELD" = "1" ]; then
    LOCK_HELD=0
    # 只放自己那一把（评审 I-4）：锁被 10s 过期抢占后，.lock/owner 里已是别人的 pid，
    # 无条件 rmdir 会把那位竞争者合法建立的锁删掉——它还以为自己持锁，于是双写投影。
    # 没有 owner 标记（写失败/老数据/别人手建的空锁目录）时无法证伪，按"是我们自己的"处理。
    local owner=""
    if [ -f "$LOCK_DIR/owner" ]; then
      owner="$(cat -- "$LOCK_DIR/owner" 2>/dev/null || true)"   # P2-7：-- 分隔
    fi
    if [ -z "$owner" ] || [ "$owner" = "$$" ]; then
      rm -rf -- "$LOCK_DIR" 2>/dev/null || true                 # P2-7：-- 分隔
    fi
  fi
}

# 陈旧锁的持有者判定（P2-3）：.lock 的 mtime 超过 10s 只说明"很久没人更新"，不等于"没主人"。
# d805b54 给 release 侧加了 owner 核对，抢占这一半还漏着——不问主人就 rm -rf，等于把活人的锁
# 抹掉，那位还以为自己持锁，于是两个写者并发读-改-写同一份 relay.json（丢更新）。
# 输出 alive / dead / unknown 三态，调用方只认 dead：
#   owner 文件（relay.sh 拿锁后写的 shell pid）读不到时退回 pid 文件（老数据/其它实现）；
#   读不出数字、或读出来是 0（kill -0 0 会打到整个进程组）→ unknown；
#   kill -0 失败但 ps 查得到 → alive（EPERM = 别人的进程，还活着，不能当成死锁抢）；
#   两者都判不出主人 → unknown：**判不出就当持锁**，继续排队直至超时交人工，绝不赌一把。
_lock_owner_state() {
  local raw pid
  raw=""
  if [ -f "$LOCK_DIR/owner" ]; then
    raw="$(cat -- "$LOCK_DIR/owner" 2>/dev/null || true)"
  fi
  if [ -z "$raw" ] && [ -f "$LOCK_DIR/pid" ]; then
    raw="$(cat -- "$LOCK_DIR/pid" 2>/dev/null || true)"
  fi
  pid="$(printf '%s' "$raw" | tr -cd '0-9')"
  case "$pid" in
    "" | "0") echo "unknown"; return 0 ;;
  esac
  if kill -0 -- "$pid" 2>/dev/null; then echo "alive"; return 0; fi
  if ps -p "$pid" >/dev/null 2>&1; then echo "alive"; return 0; fi
  echo "dead"
}

acquire_lock() {
  local i now mtime state
  i=0
  while true; do
    # 每轮重试前补一次父目录（mkdir -p 幂等，且绝不碰已存在的 .lock）：赢家释放锁之后会
    # rmdir 掉自己顺手建空的 relay/{token}/（拒绝路径零残留），此刻正在自旋的竞争者若只在
    # 进入前建过一次，后续 mkdir "$LOCK_DIR" 会永久 ENOENT —— 表现为一次虚假的「获取 relay
    # 锁超时」（Task 2 复审实测 rc=1、数十秒）。父目录不存在不是"锁被占"，不能等下去。
    mkdir -p -- "$TOKEN_DIR" 2>/dev/null || true
    if mkdir -- "$LOCK_DIR" 2>/dev/null; then
      # 锁身份标记（评审 I-4）：node 侧的 wipe 要靠它分辨"这个 .lock 是调用我的那个 relay.sh 的"
      # 还是竞争者刚建的——wipe 收尾要 rm -rf 整个 relay/{token}/，删掉别人的锁就等于让那位
      # 失去保护。写失败不致命（release_lock 与 node 侧都把"没有标记"当作自己的锁）。
      printf '%s\n' "$$" >"$LOCK_DIR/owner" 2>/dev/null || true
      LOCK_HELD=1
      return 0
    fi
    now="$(date +%s)"
    mtime="$(_dir_mtime "$LOCK_DIR")"
    if [ "$mtime" -gt 0 ] && [ $((now - mtime)) -ge "$LOCK_STALE_SEC" ]; then
      state="$(_lock_owner_state)"
      if [ "$state" = "dead" ]; then
        rm -rf -- "$LOCK_DIR"   # 只有"确认无主"才删（P2-3），并带 --（P2-7）
        continue
      fi
    fi
    if [ "$i" -ge "$LOCK_RETRIES" ]; then
      return 1
    fi
    i=$((i + 1))
    sleep "$LOCK_RETRY_SEC"
  done
}

# 崩溃/被杀时不留孤儿锁（约束 2）。
# 注意：bash 执行完 INT/TERM handler 会「返回脚本继续跑」，不会终止进程。若只写
# trap 'release_lock' INT TERM，被杀方会在放锁之后继续写投影 = 双写（投影是读-改-写，
# O_EXCL 救不了），且调用方对一次被杀的操作看到 rc=0。信号路径必须自己 exit（130/143）。
# 已知残余：信号若落在 node 前台执行期间，bash 会等该子进程跑完才执行 handler（POSIX 语义），
# 此时最后一次写入仍会落盘；只有整组投递（Ctrl-C / kill -- -pid）才会中断 node。
trap 'release_lock' EXIT
trap 'release_lock; exit 130' INT
trap 'release_lock; exit 143' TERM

# 写类子命令才需要加锁；纯读类子命令（check，以及后续的 status/log）落到默认分支：
# 不加锁、不建目录、不写盘 —— check 是 Task 5 waiter 每 5s 调一次的判据，加锁会把读侧拖进写侧竞争。
# ack 例外要登记：它一条流痕都不写（§五 8 种 kind 里没有 ack），但它是 relay.json 的读-改-写，
# 与 join/post 抢同一份投影，不登记就会在无锁状态下撕掉别人的更新。
# 新增写入动词时务必在此登记。
needs_lock() {
  case "$1" in
    join | post | submit | ack | approve | reject | phase | stop | wipe | rebuild) return 0 ;;
    *) return 1 ;;
  esac
}

if needs_lock "$SUBCOMMAND"; then
  mkdir -p -- "$TOKEN_DIR"
  if ! acquire_lock; then
    echo "ERROR: 获取 relay 锁超时（对端进程可能卡死）: $LOCK_DIR" >&2
    exit 1
  fi
fi

# node 的退出码先接住而不是让 set -e 直接终止：拒绝路径还要在放锁之后做一次空目录清理。
# §十 要求终态擦完不留残渣，而上面的 mkdir -p 在建锁目录时就顺手建了 relay/{token}/，
# 于是"条目不存在/参数错"这类零写入的调用会在黑板上留一个空壳。清理必须在 release_lock
# 之后由 bash 做（.lock 就在该目录里，node 在放锁前动手必得 ENOTEMPTY，而此刻竞争者可能正
# 在自旋等锁），且用 rmdir 而非 rm -rf：非空即失败，绝不碰已经落盘的流痕。
rc=0
node "$CORE" "$BLACKBOARD" "$TOKEN" "$PLATFORM" "$SUBCOMMAND" "$TIMESTAMP" "$@" || rc=$?

if needs_lock "$SUBCOMMAND"; then
  release_lock
  # P2-7：rmdir 的参数由变量拼出，一律带 --（token 以 - 开头时不会把名字当选项吃掉，
  # 也就不出现"该清的壳没清、反而报个看不懂的使用错误"的现场）。rmdir 而非 rm -rf：
  # 非空即失败，绝不碰已经落盘的流痕。
  rmdir -- "$BLACKBOARD/relay/$TOKEN" 2>/dev/null || true
  rmdir -- "$BLACKBOARD/relay" 2>/dev/null || true
fi

exit "$rc"
