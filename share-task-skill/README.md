# share-task — 跨 AI CLI 平台任务共享

在同一台机器上的不同 AI CLI 工具（Claude Code、OpenCode、QoderCLI 等）之间共享任务上下文与会话摘要。

**解决的痛点**：在 Claude Code 里干了半天的任务，想换到 OpenCode 继续，上下文全丢。share-task 通过一块文件级"共享黑板"，让任意一端把会话摘要**自动推送**到其他端，其他端**自动接收并注入上下文**，无缝接力。

- 零服务、零第三方依赖：bash + node，文件即协议
- 双模式：push（自动投递 + 自动消费，主推）与 pull（手动拉取，保底）
- 接力模式：`auto` 让两端 AI 会话在同一块黑板上**交柄接力**把任务推下去，直到终验通过自动擦黑板（见 §5.5）
- 消息带原子写入与并发保护，多会话同时消费安全

## 一、工作模式

| 模式 | 链路 | 用法 |
|---|---|---|
| **push（主推）** | A 平台 `set` → 写摘要 + 自动投递消息 → B 平台 hook/指令自动消费 → 摘要自动注入 B 的上下文 | B 端零操作 |
| **pull（保底）** | A 平台 `set` 写摘要 → B 平台 `get` 手动读取注入 | 永远可用，不受队列状态影响 |
| **relay（接力）** | A 平台 `auto --post` 留言并交柄 → B 平台后台等待器被唤醒 → 干活 → 交回 → 终验 → 擦黑板 | 两端各执行一次 `auto {token}.{平台}` 即参与 |

**物理边界（诚实声明）**：AI 会话无法被文件事件远程唤醒。push 模式的"自动"指：

- 对端会话**运行中** → 下一轮用户输入时经 hook 自动感知并消费（人无感）
- 对端会话**未运行** → 下次会话启动时（SessionStart）自动感知并消费

relay 模式绕过这条边界的方式是**后台任务退出通知**（`waiter.sh` 只在"有事发生"时退出，宿主因此唤醒会话），因此它的自动程度取决于本平台是否具备该能力——**这件事必须逐平台实测，不要照抄别人的结论**（见 `references/relay-protocol.md` §八/§九 的两档模板）。

## 二、安装

### 2.1 Claude Code（安装插件）

```text
# 1. 注册 marketplace
/plugin marketplace add mazhenxiao/isoftstone-skills

# 2. 安装插件
/plugin install share-task@isoftstone-skills
```

重启 Claude Code 后，`/share-task:start` 等 6 个命令可用（含接力的 `/share-task:auto`）。

### 2.2 Claude Code（启用自动消费 hooks —— push 模式的关键）

只装插件不装 hooks，claude 侧仍可手动 `/share-task:consume`；装了 hooks 才是全自动。两种方式任选：

**方式 A：源码仓方式（推荐，hook 路径稳定）**

```bash
git clone https://github.com/mazhenxiao/isoftstone-skills ~/skills/isoftstone-skills
bash ~/skills/isoftstone-skills/share-task-skill/install.sh hooks
```

`install.sh hooks` 会向 `~/.claude/settings.json` 幂等注册 SessionStart + UserPromptSubmit 两个 hook（重复执行安全，只增不删）。hook 指向 clone 出来的稳定路径，插件升级不影响。

**方式 B：手动注册（不 clone 仓库）**

编辑 `~/.claude/settings.json`，将 `<PLUGIN_ROOT>` 替换为插件实际路径（marketplace 安装后在 `~/.claude/plugins/cache/isoftstone-skills/share-task/<版本>/`，注意升级后版本号变化需同步更新），合并以下配置：

```json
"hooks": {
  "SessionStart": [
    { "hooks": [{ "type": "command", "command": "bash '<PLUGIN_ROOT>/scripts/consume.sh' --auto --platform claude" }] }
  ],
  "UserPromptSubmit": [
    { "hooks": [{ "type": "command", "command": "bash '<PLUGIN_ROOT>/scripts/consume.sh' --auto --platform claude" }] }
  ]
}
```

**验证**：重启 Claude Code 后执行——

```bash
bash '<PLUGIN_ROOT>/scripts/consume.sh' --auto --platform claude
```

队列空时无输出、退出码 0 即正常。之后每次会话启动、每轮用户输入前都会自动检查一次（毫秒级文件操作，无感）。

### 2.3 OpenCode（指令驱动）

OpenCode 没有 hook 机制，靠全局指令文件驱动。把下面的模板追加到 `~/.config/opencode/AGENTS.md`（`<PLUGIN_ROOT>` 替换为插件实际路径；本机源码仓或 clone 均可）：

```markdown
## share-task 跨平台上下文

每次会话开始时及每个任务开始前，执行：
bash '<PLUGIN_ROOT>/scripts/consume.sh' --auto --platform oc
若输出包含摘要块，将其作为任务上下文参与后续推理，然后继续原任务。
写入摘要时遵循 <PLUGIN_ROOT>/references/cross-platform-protocol.md 的写入协议（生成摘要 + 调 produce.sh）。
```

### 2.4 QoderCLI

同 OpenCode，把上面的模板贴进 QoderCLI 的全局指令文件，仅将 `--platform oc` 换成 `--platform qodercli`。

> 接力模式（`auto`）的接入模板不在这里，在 `references/relay-protocol.md` §九，分**有后台通知 / 无后台通知（阻塞档）**两档；用哪一档取决于本平台实测结果（同文档 §八 的能力矩阵）。

### 2.5 依赖

| 依赖 | 用途 |
|---|---|
| bash（**3.2 兼容**） | 全部脚本；macOS 自带的 3.2.57 即可（锁用 `mkdir`，不用 `flock`——macOS 没有） |
| node | JSON 读写（produce / consume / relay-core / hooks 注册，不依赖 jq）；接力侧用到 `fs.rmSync`，故需 **node ≥ 14.14** |
| macOS（可选） | 仅 watcher.sh 的系统通知用到 osascript，缺失时降级为日志行 |

**平台标识约定**：`claude` / `oc` / `qodercli`（自定义平台名亦可，不含点号即可）。

## 三、5 分钟上手（claude ↔ oc 双向）

场景：Claude Code 与 OpenCode 协作同一任务，口令定为 `report`。

> 前提：claude 已装插件 + hooks（§2.2）；oc 已贴指令模板（§2.3）。

### 第 1 步：claude 侧注册

Claude Code 会话中：

```text
/share-task:start report.claude
```

首次运行会提示输入黑板目录的绝对路径（如 `~/work/share-tasks`）——**所有平台必须共用同一块黑板**。预期输出：

```text
黑板已配置 — 路径: ~/work/share-tasks
本平台身份已注册 — 口令: report, 平台: claude
```

### 第 2 步：oc 侧注册（通过首次写入）

OpenCode 会话中，对 AI 说：

> 把当前任务摘要写入 share-task 黑板，口令 report，平台 oc

AI 按 AGENTS.md 指令执行写入协议：生成摘要 → 写 `{blackboard}/report/oc/<时间戳>.md` → 更新 index.json（**这一步同时完成了 oc 的注册**）→ 自动投递一条消息到 `topics/report.claude/queue/`。

### 第 3 步：claude 自动接收

在 Claude Code 输入任意消息（或新开 会话）时，hook 自动消费，上下文里出现：

```text
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
来自 oc 的任务摘要 | report.oc | 2026-08-20T10:15:30+08:00
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
（摘要全文）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
以上摘要已注入上下文，请在后续思考和对话中参考此内容。
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
```

### 第 4 步：claude 侧回投

```text
/share-task:set
```

免参调用自动沿用上次的 `report.claude`：生成当前会话摘要写入黑板，并投递到 `topics/report.oc/queue/`（oc 已注册，见第 2 步）。输出确认：

```text
摘要已写入 — 位置: {blackboard}/report/claude/<时间戳>.md, 状态: set
消息已投递 → topics/report.oc/queue/000000001.json
```

### 第 5 步：闭环

oc 下次会话/任务开始时自动消费注入；之后再循环第 4 步或反向写入。任一时刻都可 `get` 手动拉取对端最新摘要作保底。

> **关键规则：注册即订阅。** `set` 只向 index.json 中已注册（`tasks.{token}` 下有平台条目）的对端投递。双方都完成注册（各自的第 1/2 步）之后，推送链路才通；此前 `set` 会提示"无对端平台注册，仅写入摘要未投递"。

## 四、命令手册

### 4.1 参数格式：点号地址

带地址的命令（start / set / get / consume / clear / auto）统一支持 `{token}.{platform}` 写法（推荐），并兼容旧的两参数写法：

| 输入 | 解析 |
|---|---|
| 1 个参数且含点号 | 按最后一个点拆分：token = 前段，platform = 后段（platform 不含点号） |
| 2 个参数 | 旧格式：token = $1，platform = $2 |
| 0 个参数 | set/get 走 lastToken/lastPlatform 免参回落；clear 进入全量清除；start 提示输入；**auto 是有意例外——免参严格只读，绝不 join** |

示例：`/share-task:set report.claude` 等价于 `/share-task:set report claude`。

### 4.2 命令速查

| 命令 | 作用 | 示例 |
|---|---|---|
| `/share-task:start` | 配置黑板路径 + 注册本平台身份（首次或变更时） | `/share-task:start report.claude` |
| `/share-task:set` | 生成会话摘要写入黑板 + 自动投递对端 | `/share-task:set`（免参） |
| `/share-task:get` | 手动拉取指定平台的最新摘要（pull 模式） | `/share-task:get report.oc` |
| `/share-task:consume` | 手动消费推送给本平台的消息（push 补充/排查） | `/share-task:consume` |
| `/share-task:clear` | 清除任务数据与消息队列 | `/share-task:clear report.oc` |
| `/share-task:auto` | 自动接力：登记参与方、留言交柄、终验、擦黑板（免参 = 只读状态视图） | `/share-task:auto report.oc` |

### 4.3 各命令要点

**start** — 配置黑板路径（交互确认，写入 config.json），并注册 `tasks.{token}.{platform}` 条目（status: pending）。点号后缀即**自己**：`start report.oc` 表示"我是 oc"。重复 start 幂等：条目已存在只更新时间，不重置状态。

**set** — 按 `references/log-template.md` 模板生成 500-1000 字结构化摘要（任务描述/关键决策/代码变更/结论/遗留问题），写入 `{blackboard}/{token}/{platform}/`，随后 best-effort 投递。护栏：最终确定的 platform 与 config.json 中本平台身份不一致时会要求确认，防止误写他人摘要槽位。

**get** — 读 `{token}/{platform}` 下最新一篇摘要注入上下文（这里的 platform 是**写入方**）。状态为 pending 时提示对端尚未提交。

**consume** — 消费 `topics/*.{本平台}/queue/` 中投给本平台的消息。claude 侧正常由 hooks 自动完成，此命令用于手动补消费与排查。单次上限 3 条，剩余提示"下轮自动继续"。

**clear** — 三种模式：
- `/share-task:clear report.oc`：删除该条目摘要 + index 记录 + 对应 topic 队列整目录（**不动 relay 区**：平台粒度 ≠ token 粒度，接力收尾走 `auto --wipe`）
- `/share-task:clear`：清空黑板全部任务（含 topics/ 与接力区 relay.json + relay/，保留 index.json 骨架），需二次确认
- `/share-task:clear --compact`：仅清理各 topic 的 done/、failed/ 归档，**不动 queue**
- `/share-task:clear --reap`：按保留期分级回收（done/ 14d、failed/ 90d、无引用摘要 90d、全空 topic 30d、临时残留 1h），同样**不动 queue**；差别是它连摘要区与空骨架一起管，且反复跑都幂等

**auto** — 自动接力（详见 §5.5）。带地址即"登记参与"（幂等，不夺柄）；免参是严格只读的状态视图。写动作走 `--post` / `--submit` / `--approve` / `--reject`，只读动作是 `--check` / `--log` / `--status`；收尾 `--stop`（转 blocked）与 `--wipe`（只认终态，blocked 需 `--force` 二次确认）。

## 五、工作原理

### 5.1 三层架构

```text
┌─ 感知触发层（每平台一个触发器）─────────────────────────┐
│ claude:    SessionStart + UserPromptSubmit hooks（全自动） │
│ oc/qodercli: AGENTS.md / 全局指令，会话/任务开始时执行     │
│ watcher.sh（可选兜底）→ macOS 系统通知，面向人             │
└──────────────────┬────────────────────────────┘
                   ↓ 调用（stdout 即注入内容）
┌─ 共享逻辑层（bash + node 脚本，唯一实现）────────────────┐
│ scripts/produce.sh   投递（收件人自动推导）                │
│ scripts/consume.sh   消费：读队列→读摘要→归档→格式化输出  │
│ scripts/watcher.sh   轮询通知（state 去重防通知风暴）      │
└──────────────────┬────────────────────────────┘
                   ↓ 读写
┌─ 投递契约层（平台中立的文件结构）────────────────────────┐
│ {blackboard}/topics/{token}.{platform}/queue|done|failed  │
└─────────────────────────────────────────────────────────┘
```

逻辑只写一遍（脚本层），平台差异只体现在触发方式；消费脚本的 stdout 就是注入内容——claude 的 hook 直接注入上下文，oc/qodercli 由 AI 执行脚本后把 stdout 当上下文。

### 5.2 黑板结构

```text
{blackboard}/
├── index.json                      # 注册表：tasks.{token}.{platform} → status/logs/created/updated
├── {token}/
│   └── {platform}/                 # 摘要区（platform = 写入方）
│       └── YYYY-MM-DD-HHmmss.md    # 会话摘要文件
└── topics/                         # 消息队列（push 模式）
    └── {token}.{platform}/         # platform = 收件人
        ├── queue/                  # 待消费消息 000000001.json ...
        ├── done/                   # 已消费归档
        └── failed/                 # 无法消费归档（如摘要缺失）
```

### 5.3 消息格式

`topics/{token}.{recipient}/queue/{id:09d}.json`，扁平 JSON：

```json
{
  "id": 1,
  "topic": "report.oc",
  "token": "report",
  "source": "claude",
  "recipient": "oc",
  "action": "set",
  "summaryFile": "report/claude/2026-08-20-101530.md",
  "timestamp": "2026-08-20T10:15:30+08:00"
}
```

### 5.4 关键语义（易错点）

**platform 双语义**——两处 platform 含义相反，命令里统一用"自己"的视角理解即可：

| 场合 | platform 含义 | 示例（token=report） |
|---|---|---|
| 摘要路径 `{token}/{platform}/` | **写入方** | `report/oc/` = oc 写的摘要 |
| 消息 topic `topics/{token}.{platform}/` | **收件人** | `topics/report.oc/` = oc 消费的队列 |

因此：`set report.oc` 由 oc 自己执行；`get report.oc` 是读 oc 写的（claude 执行）；oc 消费时限定 topic 的地址 `report.oc` 后缀也是自己。

**注册即订阅**——`set` 的收件人 = index.json 中 `tasks.{token}` 的平台 keys 减去自己，无需参数指定。多端注册（如 claude + oc + qodercli）则一次 `set` 向每个对端各投一条。

**可靠性语义**：

- 消息文件**写入后不可变**；tmp + mv 原子写，防覆盖取号（并发竞态兜底）
- 多会话并发消费安全：mv 原子性保证唯一赢家，输家静默跳过
- **无重试**：摘要文件缺失 → 一次判定归档 `failed/` 并输出说明，不中断其余消息
- 消息滞留超过 **7 天**：消费时块头附加"建议确认时效"警告（不自动删除）
- 单轮消费上限 **3 条**（`consume.sh --all` 取消），未消费完下轮自动继续
- produce 为 best-effort：失败仅警告不中断 set，pull 模式（get）永远保底

### 5.5 接力模式（auto relay）

push/pull 传的是**摘要**，接力传的是**任务的柄**：两端 AI 会话在同一块黑板上把一件事推到底，中间没有人打字。

```text
A: auto --post "需 GET /api/list?kw= 支持前缀匹配"   → 留言 + 交柄给 B，自己挂起
B: waiter.sh 后台轮询（只读）→ 命中"该我看的流痕"退出码 1 → 宿主唤醒 B 的会话
B: ack → 读痕 → 改接口 → --post --submit              → 交终验，柄回到 A
A: 联调通过 → --approve → 双方 waiter 码 3 退出 → 各自 phase exited
A: --confirm-exited 确认全员退出 → --wipe             → 擦掉 relay/{token}/ 与条目，写 tombstone
```

三个要点：

- **状态是事件溯源的**：`relay/{token}/log/*.json` 是唯一真相（append-only、`O_EXCL` 取号，并发不丢痕），`relay.json` 只是可重建的投影（`auto --rebuild`，保真边界见 `references/relay-protocol.md` §4.4——纯由 `ack` 前进的水位复原不回来）。接力只写这两个命名空间，**运行期永不写、也永不删 `index.json` 与 `topics/`**，所以 push/pull 链路不受影响，可并行使用；唯一会带走 `topics/` 里东西的是 `auto --wipe --all` 这条显式收尾，且**只删本 token 的队列**——黑板根的四个保留名（`relay` / `relay.json` / `index.json` / `topics`）与任何 `.json` 结尾的 token 在 `join` 入口就被拒（实测 stderr `ERROR: token 与黑板根保留名冲突: [index.json]` + 退码 2、一个文件都不建），`--all` 的删除面另有三道围栏（保留名判定 + 摘要区必须是目录 + 解析后必须恰好落在黑板根），撞上围栏时回显 `ERR=reserved_token` + 退码 1 且**未删除任何路径**（实测四组现场 `index.json`/`relay.json`/`topics/*`/`relay/<别的 token>/log` 全部存活）
- **不会死循环**：介入判据只有一条（持柄 + 区间 `(MY_SEQ, MAX_SEQ]` 内有给自己的痕），水位只由 `ack`/`post` 推进；六道闸（单写权、条目即租约、轮次上限、ping-pong 指纹、终态不可回退、waiter 单实例）把所有异常路径收敛到 `approved` / `blocked` 两个终态
- **唤醒靠后台任务退出码**：`waiter.sh` 用 1/3/4/5/6/2 六个码把"该干什么"交给会话，退出前必打一行 `RELAY_EXIT=…`。不具备后台通知能力的平台退化为前台阻塞调用，接力语义不变（两档模板见 `references/relay-protocol.md` §九）

## 六、运维与排查 FAQ

**Q1：`set` 之后对端没收到？**
看 set 输出。若为"无对端平台注册，仅写入摘要未投递"——对端还没注册（claude 端未 start / oc 端未执行过写入协议）。注册即订阅：补注册后，**下一次** set 才会投递。

**Q2：claude 侧没有自动注入？**
依次检查：`~/.claude/settings.json` 是否有 SessionStart/UserPromptSubmit hook（§2.2）；注册后是否**重启过** Claude Code；`bash '<PLUGIN_ROOT>/scripts/consume.sh' --list` 看队列里是否有待消费消息；都没有就手动 `/share-task:consume` 补一次。

**Q3：想看队列里积压了多少消息？**

```bash
bash '<PLUGIN_ROOT>/scripts/consume.sh' --list
```

**Q4：done/failed 归档越攒越多？**

```text
/share-task:clear --compact   # 立刻清空各 topic 的 done/ 与 failed/
/share-task:clear --reap      # 只回收过了保留期的：done/14d、failed/90d、无引用摘要 90d、空 topic 30d
```

两者都**不动 queue**（未读消息是别人的信）。`--reap` 另管摘要区与空骨架，想先看它打算删什么：`bash '<PLUGIN_ROOT>/scripts/reaper.sh' <blackboard> --dry-run`（计划走 stderr，一字节不改）。

**Q5：人不在任何 AI 会话里，也想被提醒有新消息？**

```bash
bash '<PLUGIN_ROOT>/scripts/watcher.sh' <blackboard绝对路径> claude [间隔秒数，默认5]
```

轮询待消费数，仅数量**增加**时发一次 macOS 通知（state 去重，防通知风暴）。默认不常驻，按需手动启动，Ctrl+C 停止。

**Q6：换了一台机器/目录，配置在哪？**
黑板路径与本平台身份存于 `<PLUGIN_ROOT>/skills/start/config.json`；任务注册表在 `{blackboard}/index.json`。重新 `/share-task:start` 即可重配。

`config.json` 是**每台机器各自的运行态文件，不在仓库里**（曾经入库过一次，把作者的黑板绝对路径带给了所有安装者，已改为由 `start` 首次运行时生成）。缺它时脚本按"未配置"处理并提示先 `/share-task:start`，不会报错。

**Q7：路径含中文，脚本报错？**
bash 中引用路径必须用**单引号**包裹：`bash '<PLUGIN_ROOT>/scripts/consume.sh' ...`。

**Q8：推送链路整体不可用，任务等不了？**
pull 模式保底：对端任何时候可 `/share-task:get {token}.{platform}` 直接读摘要，与队列状态无关。

## 七、附录

### 7.1 插件目录结构

```text
share-task-skill/
├── install.sh                    # 安装脚本：install / uninstall / hooks
├── package.json
├── .claude-plugin/plugin.json
├── skills/
│   ├── start/    SKILL.md + config.json（本机运行态，由 start 生成、不入库）
│   ├── set/      SKILL.md
│   ├── get/      SKILL.md
│   ├── consume/  SKILL.md
│   ├── clear/    SKILL.md
│   └── auto/     SKILL.md        # 自动接力唯一入口：参数映射 + 退出码驱动的决策循环
├── scripts/
│   ├── produce.sh     # 投递：index 推导收件人 → 原子写 queue
│   ├── consume.sh     # 消费：--auto/--all/--list，stdout 即注入内容
│   ├── watcher.sh     # 可选轮询通知
│   ├── sync-index.sh  # index.json 原子写入
│   ├── relay.sh       # 接力 CLI 外壳：参数解析、mkdir 锁、信号与退出码
│   ├── relay-core.cjs # 接力状态机（node）：relay.json 与 log/ 的唯一写者
│   ├── waiter.sh      # 接力唤醒器：带退出条件的只读轮询，退出码即指令
│   └── reaper.sh      # 定长回收：done/failed/无引用摘要/空 topic 骨架；默认不碰 queue
├── references/
│   ├── log-template.md            # 摘要模板（set 遵循）
│   ├── cross-platform-protocol.md # oc/qodercli 完整接入协议（push/pull）
│   └── relay-protocol.md          # 接力数据规范 + 外平台 AGENTS.md 接入模板（两档）
└── docs/
    ├── 2026-08-20-push-mode-v2-design.md   # v2 设计决策与取舍
    ├── 2026-12-03-auto-relay-design.md     # 自动接力设计：判据、六道闸、退出码契约、wipe 边界
    └── 2026-12-03-auto-relay-plan.md       # 实施计划（分任务）
```

### 7.2 脚本接口一览

```text
install.sh  [install|uninstall|hooks]                    # 安装/卸载/注册自动消费 hooks（均幂等）
produce.sh  <blackboard> <token> <source平台> <摘要相对路径>   # 投递（一般不直接调用）
consume.sh  [--auto] [--all] [--list] [--blackboard <path>] [--platform <id>] [address]
watcher.sh  <blackboard> <platform> [interval=5]         # 可选：轮询通知
sync-index.sh <blackboard> <json内容>                    # index.json 原子写入（内部使用）
relay.sh  <blackboard> <token> <platform> <verb> [args]  # 接力写侧唯一入口（auto 的动词都落在这里），退码 0/1/2
          verb: join|post|submit|check|ack|approve|reject|phase|stop|wipe|rebuild|status|log
relay-core.cjs <blackboard> <token> <platform> <verb> <timestamp> [args]
                                                         # 由 relay.sh 调（node），不要直接跑
waiter.sh <blackboard> <token> <platform> [--interval 5] [--timeout 540]
          [--parent-pid <pid>] [--confirm-exited]        # 后台/前台等待器；只读，退出码即指令
          # 退出摘要（任何码都会打一行）：RELAY_EXIT=… TOKEN=… PLATFORM=… REASON=… ROUND=n/max
```

`relay.sh` 与 `waiter.sh` 的**第一个位置参数是黑板绝对路径**（它们不读 config.json，由调用方从 `skills/start/config.json` 取）；完整契约见 `references/relay-protocol.md` 或各自 `--help`。

### 7.3 深入阅读

- `docs/2026-08-20-push-mode-v2-design.md` — push 模式 v2 设计：三层架构、消息不可变、与初版方案的 8 处差异及理由
- `references/cross-platform-protocol.md` — OpenCode/QoderCLI 完整接入协议（消费指令模板 + 写入协议 bash 步骤 + 端到端时序）
- `docs/2026-12-03-auto-relay-design.md` — 自动接力设计：物理边界与平台能力矩阵、事件溯源、介入判据、六道闸、waiter 退出码契约、wipe 删除边界
- `references/relay-protocol.md` — 接力线协议规范 + 外平台（oc / qodercli / claude）可直接粘贴的 AGENTS.md 接入模板（有后台通知 / 阻塞档两档）
- `skills/auto/SKILL.md` — 会话侧执行模板（分支表，本 README §5.5 的展开版）
