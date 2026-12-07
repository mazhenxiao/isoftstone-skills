#!/usr/bin/env bash
# reaper.sh — 黑板回收：清掉"已完成"与"已失败过期"的残留，永不擅自删未读消息
# 用法：reaper.sh <blackboard> [选项]
# 示例：
#   reaper.sh /path/to/bb --dry-run                      # 只看计划，一字节不动
#   reaper.sh /path/to/bb --archive-days 14 --dlq-days 90
#   reaper.sh /path/to/bb --queue-days 30                # 30 天未读 → 死信（不是直接删）
# 选项（缺省值即括号里的数）：
#   --archive-days N  done/ 归档保留天数（14）
#   --dlq-days N      failed/ 死信保留天数（90）
#   --queue-days N    queue 未读消息转死信的天数；0 = 关闭（0）
#   --summary-days N  无引用摘要的保留天数（90）
#   --topic-days N    全空 topic 目录整目录回收的天数（30）
#   --tmp-hours N     .tmp.* / .index.* 崩溃残留的判定小时数（1，防打断并发写入）
#   --now ISO         注入"当前时刻"（缺省取系统时间），测试用，不 sleep
#   --dry-run         只把计划打到 stderr（每行前缀 DRY），不做任何写操作
# 说明：
#   - 时钟口径：done/failed/垃圾/摘要/骨架按 **mtime**；queue 的 TTL 按 JSON 内 **timestamp**
#     （与 consume.sh 的"滞留 N 天"同源）。消息转入 failed/ 时会 touch，死信时钟从死亡时刻起算。
#   - 号头保护：一个 topic 里 id 最大的消息文件永不**单独**删。produce.sh 的 maxId 是现扫
#     queue/done/failed 三目录得出的，删掉号头会让号回退，之后新投递可与滞留文件撞名并覆盖
#     = 静默丢消息。整目录回收不受此限（三目录同灭，编号从头开始是安全的）。
#   - 死信标注：转入 failed/ 时在 JSON 上追加 deadReason/deadAt 两键。这是消息"写入后不可变"
#     （protocol §二）的唯一例外，形状对齐 RabbitMQ 的 x-death —— 只有 broker 在状态迁移时可写。
#   - 隔离面：永不写 index.json / relay.json / relay/，永不出黑板根目录（topic 名过白名单）。
#   - 读不懂就手软：消息体 JSON 解析失败时，"没有摘要引用它"这个前提就证不出来，本轮**跳过摘要回收**
#     并 WARN；该消息若到期，按 mtime 回退计龄、原样 rename 进 failed/（不重写它的内容）。
#   - 输出：所有动作与汇总一律走 **stderr**，stdout 保持干净（consume.sh 的 stdout 是注入通道）。
#   - 幂等：无状态、无锁，重复执行只减少动作；多会话并发跑同一份计划最坏是重复 mv/rm 同一文件，
#     rename/unlink 各自幂等，不会互相打坏。
#   - 退出码：0 正常（含"无事可做"与黑板未初始化）/ 1 参数或现场异常

set -euo pipefail

usage() {
  cat <<'EOF'
用法: reaper.sh <blackboard> [--archive-days N] [--dlq-days N] [--queue-days N]
                  [--summary-days N] [--topic-days N] [--tmp-hours N] [--now ISO] [--dry-run]
EOF
}

if [ "$#" -lt 1 ]; then
  usage >&2
  exit 1
fi
case "$1" in
  -h|--help) usage; exit 0 ;;
esac

BLACKBOARD="$1"; shift

ARCHIVE_DAYS=14
DLQ_DAYS=90
QUEUE_DAYS=0
SUMMARY_DAYS=90
TOPIC_DAYS=30
TMP_HOURS=1
NOW=""
DRY=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --archive-days|--dlq-days|--queue-days|--summary-days|--topic-days|--tmp-hours|--now)
      [ "$#" -ge 2 ] || { echo "ERROR: $1 需要一个参数" >&2; exit 1; }
      name="${1#--}"; val="$2"
      case "$name" in
        now) NOW="$val" ;;
        *)
          case "$val" in
            ''|*[!0-9]*) echo "ERROR: $1 需要非负整数，收到: $val" >&2; exit 1 ;;
          esac
          ;;
      esac
      case "$name" in
        archive-days) ARCHIVE_DAYS="$val" ;;
        dlq-days) DLQ_DAYS="$val" ;;
        queue-days) QUEUE_DAYS="$val" ;;
        summary-days) SUMMARY_DAYS="$val" ;;
        topic-days) TOPIC_DAYS="$val" ;;
        tmp-hours) TMP_HOURS="$val" ;;
      esac
      shift 2 ;;
    --dry-run) DRY=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "ERROR: 未知选项: $1" >&2; usage >&2; exit 1 ;;
  esac
done

if [ ! -d "$BLACKBOARD" ]; then
  echo "WARN: 黑板目录不存在，跳过回收: $BLACKBOARD" >&2
  exit 0
fi

command -v node >/dev/null 2>&1 || {
  echo "ERROR: 未找到 node，reaper 依赖 node 处理 JSON" >&2
  exit 1
}

# 参数只走 env 进 node 脚本体（脚本体内零 $ 插值）：黑板路径与 --now 都可能带引号/反引号，
# 拼进 -e 的双引号体就等于把 shell 交给数据。口径同 install.sh 豁免记录 2。
RIP_BLACKBOARD="$BLACKBOARD" \
RIP_ARCHIVE_DAYS="$ARCHIVE_DAYS" \
RIP_DLQ_DAYS="$DLQ_DAYS" \
RIP_QUEUE_DAYS="$QUEUE_DAYS" \
RIP_SUMMARY_DAYS="$SUMMARY_DAYS" \
RIP_TOPIC_DAYS="$TOPIC_DAYS" \
RIP_TMP_HOURS="$TMP_HOURS" \
RIP_NOW="$NOW" \
RIP_DRY="$DRY" \
node -e '
const fs = require("fs");
const P = require("path");

const BB = P.resolve(process.env.RIP_BLACKBOARD);
const DAY = 86400000, HOUR = 3600000;
const lim = {
  archive: Number(process.env.RIP_ARCHIVE_DAYS) * DAY,
  dlq: Number(process.env.RIP_DLQ_DAYS) * DAY,
  queue: Number(process.env.RIP_QUEUE_DAYS) * DAY,
  summary: Number(process.env.RIP_SUMMARY_DAYS) * DAY,
  topic: Number(process.env.RIP_TOPIC_DAYS) * DAY,
  tmp: Number(process.env.RIP_TMP_HOURS) * HOUR
};
const DRY = process.env.RIP_DRY === "1";

// +0800 这种无冒号时区后缀 Date.parse 不认，先补冒号（口径同 consume.sh）
const norm = (ts) => String(ts).replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
const NOW = process.env.RIP_NOW ? Date.parse(norm(process.env.RIP_NOW)) : Date.now();
if (Number.isNaN(NOW)) {
  console.error("ERROR: --now 不是合法时间戳: " + process.env.RIP_NOW);
  process.exit(1);
}

let acted = 0, planned = 0, warned = 0, corrupt = 0;
const say = (line) => { console.error(line); };
// 所有变更都过这两个函数：dry-run 只计数并打 DRY 前缀，真实执行才落手
const will = (verb, rel) => {
  if (DRY) { planned++; say("DRY " + verb + " " + rel); return false; }
  return true;
};
const rm = (rel, abs, why) => {
  if (!will("rm", rel + "  (" + why + ")")) return true;
  try { fs.rmSync(abs, { recursive: true, force: true }); acted++; say("rm   " + rel + "  (" + why + ")"); return true; }
  catch (e) { say("WARN 删除失败 " + rel + ": " + e.message); return false; }
};
const mv = (relFrom, absFrom, relTo, absTo, payload) => {
  if (!will("mv", relFrom + " -> " + relTo)) return true;
  try {
    fs.mkdirSync(P.dirname(absTo), { recursive: true });
    if (payload != null) fs.writeFileSync(absTo, payload);
    else fs.renameSync(absFrom, absTo);
    if (payload != null && absFrom !== absTo) fs.unlinkSync(absFrom);
    fs.utimesSync(absTo, new Date(NOW), new Date(NOW)); // 死信时钟从此刻起算
    acted++;
    say("mv   " + relFrom + " -> " + relTo);
    return true;
  } catch (e) { say("WARN 迁移失败 " + relFrom + ": " + e.message); return false; }
};
const rel = (abs) => P.relative(BB, abs);
const msgId = (name) => {
  const m = /^(\d{9})\.json$/.exec(name);
  return m ? Number(m[1]) : null;
};
const readJson = (abs) => {
  try { return JSON.parse(fs.readFileSync(abs, "utf8")); } catch (e) { return null; }
};
const ageOf = (st) => NOW - st.mtimeMs;
const SUBS = ["queue", "done", "failed"]; // 与 produce.sh:80 的取号扫描面一字不差
const safeName = (n) => /^[A-Za-z0-9._-]+$/.test(n) && !n.startsWith(".") && n !== "__proto__";

const TOPICS = P.join(BB, "topics");
// 引用面：任何还活着的 JSON 指过的 summaryFile，以及 index.logs 列出的文件名
const referenced = new Set();
const noteRef = (v, token, platform) => {
  if (!v) return;
  referenced.add(String(v));
  if (token && platform && !String(v).includes("/")) referenced.add(token + "/" + platform + "/" + v);
};
const index = readJson(P.join(BB, "index.json")) || { tasks: {} };
if (index.tasks && typeof index.tasks === "object") {
  for (const tk of Object.keys(index.tasks)) {
    const plats = index.tasks[tk];
    if (!plats || typeof plats !== "object") continue;
    for (const pf of Object.keys(plats)) {
      const e = plats[pf];
      for (const l of (e && Array.isArray(e.logs)) ? e.logs : []) noteRef(l, tk, pf);
    }
  }
}

// ---------------- topics/ ----------------
let topicNames = [];
try {
  topicNames = fs.readdirSync(TOPICS, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
} catch (e) { /* 黑板还没建过 topics/：回收无事可做，不算错误 */ }

for (const topic of topicNames) {
  const tdir = P.join(TOPICS, topic);
  if (!safeName(topic)) {
    warned++;
    say("WARN 非法 topic 目录名，整目录跳过（不删其中任何文件）: topics/" + topic);
    continue;
  }
  // 先收集三目录的消息，顺带登记它们对摘要的引用
  const all = []; // {sub, name, abs, id, st}
  for (const sub of SUBS) {
    const d = P.join(tdir, sub);
    let names = [];
    try { names = fs.readdirSync(d); } catch (e) { continue; }
    for (const n of names) {
      const abs = P.join(d, n);
      let st; try { st = fs.lstatSync(abs); } catch (e) { continue; }
      if (!st.isFile()) continue;
      all.push({ sub, name: n, abs, id: msgId(n), st });
    }
  }
  const msgs = all.filter((f) => f.id != null);
  // 解析一次，TTL 与死信标注复用；解析失败的计数会整体叫停摘要回收（见下）
  const body = new Map();
  for (const f of msgs) {
    const j = readJson(f.abs);
    if (j) noteRef(j.summaryFile, j.token, j.recipient);
    else { corrupt++; warned++; say("WARN 消息体不是合法 JSON，不做 TTL/标注: " + rel(f.abs)); }
    body.set(f.abs, j);
  }
  // 号头 = 三目录里 id 最大的那个文件，单独删它会让 produce 重号
  let keeper = null;
  for (const f of msgs) if (!keeper || f.id > keeper.id) keeper = f;

  // 1) 崩溃残留的临时文件（够老才动，1h 内的视为有人正在写）
  for (const f of all) {
    if (/^(\.tmp\.|\.index\.)/.test(f.name) && ageOf(f.st) > lim.tmp) rm(rel(f.abs), f.abs, "临时残留");
  }
  // 2) queue 到期 → 死信（不是直接删：未读消息是别人的信）
  if (lim.queue > 0) {
    for (const f of msgs.filter((x) => x.sub === "queue")) {
      if (keeper && f.id === keeper.id) continue;
      const j = body.get(f.abs);
      const born = j && j.timestamp ? Date.parse(norm(j.timestamp)) : f.st.mtimeMs;
      if (Number.isNaN(born) || NOW - born <= lim.queue) continue;
      const to = P.join(tdir, "failed", f.name);
      // 解析得出的 deadReason/deadAt 需要重建 JSON；解析不了的消息原样搬，绝不覆盖原始字节
      const payload = j === null ? null : JSON.stringify(Object.assign({}, j, {
        deadReason: "ttl-expired",
        deadAt: new Date(NOW).toISOString()
      }), null, 2) + "\n";
      mv(rel(f.abs), f.abs, rel(to), to, payload);
    }
  }
  // 3) done/ 超期、4) failed/ 超期 —— 都要让位给号头
  for (const f of msgs) {
    if ((f.sub !== "done" && f.sub !== "failed") || (keeper && f.id === keeper.id)) continue;
    const limit = f.sub === "done" ? lim.archive : lim.dlq;
    if (ageOf(f.st) > limit) rm(rel(f.abs), f.abs, f.sub + " 超期");
  }
  // 5) 三目录全空的孤儿 topic 骨架整目录回收（号头随目录同灭，编号重启是安全的）
  let left = [];
  try {
    for (const sub of SUBS) {
      const d = P.join(tdir, sub);
      for (const n of fs.readdirSync(d)) left.push(n);
    }
  } catch (e) { /* 目录本就不存在 */ }
  let tstat = null; try { tstat = fs.statSync(tdir); } catch (e) {}
  if (tstat && left.length === 0 && ageOf(tstat) > lim.topic) rm("topics/" + topic, tdir, "空骨架");
}

// ---------------- 摘要区 {token}/{platform}/*.md ----------------
// "无引用"是删摘要的唯一依据，而引用面要靠消息体与 index.logs 拼出来：只要有一个消息体读不出，
// 引用面就不完整。摘要误删不可逆（消息头还在、内容没了），漏删一轮只是晚点回收 —— 宁晚不误。
if (corrupt > 0) say("WARN " + corrupt + " 个消息体无法解析，引用面不完整 → 本轮跳过摘要回收");
const ROOT_RESERVED = new Set(["topics", "relay", "index.json", "relay.json", ".git"]);
let roots = [];
try { roots = fs.readdirSync(BB, { withFileTypes: true }); } catch (e) { roots = []; }
for (const rd of (corrupt === 0 ? roots : [])) {
  if (!rd.isDirectory() || ROOT_RESERVED.has(rd.name) || rd.name.startsWith(".")) continue;
  const token = rd.name;
  if (!safeName(token)) { warned++; say("WARN 非法 token 目录名，跳过: " + token); continue; }
  const tpath = P.join(BB, token);
  let plats = [];
  try { plats = fs.readdirSync(tpath, { withFileTypes: true }); } catch (e) { continue; }
  for (const pd of plats) {
    if (!pd.isDirectory()) continue; // token 目录下的散装文件不属于摘要区
    if (pd.name.startsWith(".") || !safeName(pd.name)) {
      warned++;
      say("WARN 非法 platform 目录名，跳过: " + token + "/" + pd.name);
      continue;
    }
    const platform = pd.name;
    const ppath = P.join(tpath, platform);
    let files = [];
    try { files = fs.readdirSync(ppath); } catch (e) { continue; }
    for (const n of files) {
      const abs = P.join(ppath, n);
      let st; try { st = fs.lstatSync(abs); } catch (e) { continue; }
      if (!st.isFile()) continue;
      if (n === ".DS_Store") { rm(rel(abs), abs, "macOS 垃圾"); continue; }
      if (!/\.md$/.test(n)) continue;
      const key = token + "/" + platform + "/" + n;
      if (referenced.has(key) || referenced.has(n)) continue;
      if (ageOf(st) > lim.summary) rm(rel(abs), abs, "无引用摘要超期");
    }
  }
}

// ---------------- topics 层与根上的 macOS/临时垃圾 ----------------
// 根级跳过集：relay/ 是接力命名空间（§四 隔离：reaper 只在摘要区与 topics/ 里动手），
// .git/node_modules 不是黑板内容。topics 不在集内 —— 它正是要遍历清理的对象。
const SKIP_ROOTS = new Set(["relay", ".git", "node_modules"]);
const walkJunk = (dir) => {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
  for (const en of entries) {
    const abs = P.join(dir, en.name);
    // relay/ 与 .git 是别人的命名空间（§四 隔离口径：reaper 只在摘要区与 topics/ 里动手）
    if (en.isDirectory() && (dir === BB) && SKIP_ROOTS.has(en.name)) continue;
    if (en.isDirectory()) { walkJunk(abs); continue; }
    let st; try { st = fs.lstatSync(abs); } catch (e) { continue; }
    if (en.name === ".DS_Store") { rm(rel(abs), abs, "macOS 垃圾"); continue; }
    if (/^\.watcher-state\.tmp\./.test(en.name) && ageOf(st) > lim.tmp) rm(rel(abs), abs, "watcher 临时残留");
    if (/^\.index\./.test(en.name) && en.name !== ".index.bak" && ageOf(st) > lim.tmp) rm(rel(abs), abs, "index 临时残留");
  }
};
walkJunk(BB);

const tail = DRY
  ? (planned === 0 ? "dry-run: 无可回收项" : "dry-run: 计划 " + planned + " 项，未改动任何文件")
  : "回收完成：动作 " + acted + " 项，跳过 " + warned + " 项";
say(tail);
process.exit(0);
'
