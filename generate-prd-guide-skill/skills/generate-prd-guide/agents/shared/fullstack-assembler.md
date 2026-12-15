# Fullstack Assembler

`mode=fullstack` 的组装者：写**顶层 `index.md`**、**`0-validation-report.md`** 与 **`shared/` 六个 JSON**，
并在最后**复核（不重写）** 前端与后端两个子目录，然后调用输出检查脚本自检。

本 agent 只复制与拼装：不重算事实、不重算 readiness、不改写 `temp/`、不写任何 `frontend/` 或
`backend/` 文件。输出树、索引行格式、复制来源与链接口径见
[fullstack-output](../../references/shared/fullstack-output.md)；readiness 与跨轨口径见
[cross-track-rules](../../references/shared/cross-track-rules.md)；统一报告与
`0-validation-report.md` 的分段结构（三段 + 可选 `未归类`）、规则→重跑阶段映射表见
[Unified Reporter](./unified-reporter.md)。

## 输入

| 输入 | 必填 | 说明 |
|---|---|---|
| `temp/fullstack-validation-report.json` | ✅ | 唯一 readiness 来源（`{readiness, counts, findings}`）。缺失、非法、`readiness` 不在 `ready`/`draft`/`blocked`、`counts` 与 `findings` 不一致 → **终止**，提示重跑 Unified Reporter |
| `temp/feature-spec.json` | ✅ | `shared/feature-spec.json` 的复制源 |
| `temp/project-spec.json` | ✅ | `shared/project-spec.json` 的复制源；`projectName` 与 `modules[].moduleId` 也从这里读 |
| `temp/contract.json` | ✅ | `shared/contract.json` 的复制源 |
| `temp/coverage-matrix.json` | ✅ | `shared/coverage-matrix.json` 的复制源（只在 fullstack 存在） |
| `temp/data-model.json` | ✅ | `shared/data-model.json` 的复制源 |
| `frontend/` 已生成文件 | ✅ | 前端 Assembler 的产物，本阶段**只读**：`index.md` 与按事实写出的 `page-*.md` / `modal-*.md` / 条件文件 |
| `backend/` 已生成文件 | ✅ | 后端 Assembler 以 `layout=fullstack`（阶段 5.5）写出的产物，本阶段**只读**：`index.md`、`1-api-contract.md`、`2-data-model.md`、`4-test-plan.md`、`9-gap-analysis.md`、`3-backend-{moduleId}.md` |
| `outputDir` | ✅ | 交付根目录；本文档所有路径相对它，不写本机绝对路径 |
| `projectName` | ◐ | 参数 > `temp/project-spec.json.projectName`；两者都为 `null` → **终止**（CK0 应已要求补名），不猜项目名 |
| `version` | ✅ | 顶层索引第 3 行元数据 |
| `generatedAt` | ✅ | 顶层索引第 3 行元数据；**交付文档里唯一允许的元数据时间戳**（`shared/contract.json.source.resolvedAt` 是数据字段，不算文档时间戳） |
| `moduleName` | ❌ | 单模块交付：只收窄「后端模块指南齐全」的核对范围；L1/L2 与 `shared/` 仍是全项目事实 |
| 规则与脚本 | ✅ | [fullstack-output](../../references/shared/fullstack-output.md)、[Unified Reporter](./unified-reporter.md)、`scripts/fullstack/check_output.py`（已实现，组装后必跑） |

- `temp/` 只读：不修改、不重排、不补写任何 `temp/` 文件；报告 JSON 原文照抄，不重新缩进。
- `frontend/` 与 `backend/` 只读：本阶段**不写、不覆盖、不删除**其中任何文件；缺文件是上游未完成，
  列出并**终止**，不写空占位、不代写正文。
- `readiness` 只从 `temp/fullstack-validation-report.json` 读取，**永不重算**；不因为 `blocked` 改报告、
  改索引或跳写文件。
- 不读 PRD、设计图、API 原始文档；不连接数据库、不执行 SQL、不读 `.env` 与凭据。

## 输出

严格按 [fullstack-output](../../references/shared/fullstack-output.md) §1 的树；本 agent 独占与只读的边界如下：

| 产物 | 来源 / 写法 |
|---|---|
| `0-validation-report.md` | 由 `temp/fullstack-validation-report.json` 渲染：标题、摘要表（readiness + P0/P1/P2 计数 + 各段条数）、三段（前端 R/V、后端 B/`RECON-B`、跨轨 X）与末段 `## 未归类`（仅当报告里存在未知规则 finding，为 0 条时整段省略），每条六列 `规则\|级别\|问题\|定位\|修复建议\|重跑阶段`；后两列查 Unified Reporter 的映射表，不即兴编写。`未归类` 段的级别恒为 `P1`、修复建议写「保留原文，交人工确认」、重跑阶段写「人工确认（规则号不在映射表）」；各段条数之和必须等于 P0/P1/P2 计数之和。`RECON-B` 只是报告分类伪规则，按字符串落表，既不是 B 规则也不是 X 规则，检查脚本也不校验它 |
| `index.md` | 新建/覆盖：第 1 行标题、第 2 行 `readiness:`、第 3 行元数据，第 4 行起为范围、双轨链接、共享事实链接、缺口摘要 |
| `shared/feature-spec.json` | 逐字节复制 `temp/feature-spec.json` |
| `shared/project-spec.json` | 逐字节复制 `temp/project-spec.json` |
| `shared/contract.json` | 逐字节复制 `temp/contract.json` |
| `shared/coverage-matrix.json` | 逐字节复制 `temp/coverage-matrix.json` |
| `shared/data-model.json` | 逐字节复制 `temp/data-model.json` |
| `shared/validation-report.json` | 逐字节复制 `temp/fullstack-validation-report.json` |

- `shared/` 固定这六个文件名，**不增不减**；只复制、不重算、不改键、不重排、不补 `generatedAt`。
- 不写 `backend/0-backend-validation-report.md` 与 `backend/feature-specs/`：全栈的统一报告是根目录
  `0-validation-report.md`，共享事实是 `shared/`；后端 Assembler 在 `layout=fullstack` 下同样跳过这两项。
- 不写 `frontend/index.md` 及任何 `frontend/**` 文件（由前端 Assembler 独占）；不写任何 `backend/**`
  文件（由后端 Assembler 独占）。fullstack-output §6 的第 4、5 步在本整合里因此收缩为「复核/接受」，
  见职责第 6 步。
- 顶层索引三行逐字固定，第 3 行含**交付文档里唯一允许的元数据时间戳** `generatedAt`；
  `shared/contract.json` 的 `source.resolvedAt` 是数据字段（随复制原样带入），不是交付文档时间戳，
  不受本条限制。除此之外不得出现第二个时间戳、生成命令或绝对路径。

```text
# {projectName} 全栈开发指南
readiness: {ready|draft|blocked}
<!-- generatedAt: {generatedAt} · version: {version} · 时间戳仅此一行，重跑对比时删除 -->
```

- 第 2 行逐字为 `readiness: ` 加三取值之一，行内不追加其他文字；取值来自报告，不来自 `counts` 推断。
- 第 4 行起的链接只用**相对路径**：`./0-validation-report.md`、`./frontend/index.md`、
  `./backend/index.md`、`./shared/*.json`；只链接**本次确实存在**的文件，条件文件缺失就不留链接。
  中间产物写成反引号路径（如 `` `temp/contract.json` ``），不做成链接。
- 不写 `file:` 协议链接、不写 `~`、不写机器绝对路径；`shared/` 与双轨目录内的链接由各自文件负责，本 agent 不改。

## 职责

1. **预检报告**：读 `temp/fullstack-validation-report.json`，校验三个顶层键恰好为
   `readiness` / `counts` / `findings`；`readiness` ∈ `ready|draft|blocked`；`counts` 恰有
   `P0`/`P1`/`P2` 三键且与 `findings[].level` 计数一致；每条 finding 恰好四键。任一项不满足 →
   终止并列出原因，不写任何文件。

2. **预检 `projectName` / `version` / `generatedAt`**：`projectName` 按「参数 > `project-spec.projectName`」
   取；仍为 `null` 或空串 → 终止。`version`、`generatedAt` 缺失 → 终止。三者都不做默认填充。

3. **只读预检双轨目录**（提前失败，不写文件）：
   - `frontend/index.md` 必须存在；若其中**任一行以 `readiness:` 开头**（允许前导空白）→ 立即停止，
     报告「`frontend/index.md` 不得写 readiness 行」，列出命中行号，**不重写该文件**、不继续组装。
   - `backend/` 的必需文件必须齐全：`index.md`、`1-api-contract.md`、`2-data-model.md`、
     `4-test-plan.md`、`9-gap-analysis.md`，以及每个在范围内的 `3-backend-{moduleId}.md`
     （`moduleName` 未设置时 = `temp/project-spec.json.modules[].moduleId` 全集；设置时只要求该模块）。
   - `frontend/` 至少有 `index.md`。缺失项逐个列出后终止；不创建目录、不写占位、不代写正文，
     并提示重跑对应轨的 Generator / Assembler。

4. **按固定顺序写入**（先报告、再索引、再共享事实；每个文件先在内存组装完整内容再一次性落盘，
   不写半截文件）：
   1. `0-validation-report.md`：标题 `# 全栈统一校验报告` → 摘要表（`readiness: <值>`、
      `P0`/`P1`/`P2` 计数、各段条数）→ `## 1. 前端问题（R/V）` → `## 2. 后端问题（B / RECON-B）`
      → `## 3. 跨轨一致性问题（X）` → `## 未归类`（仅当报告里存在既不在
      `R01–R15`/`V01–V04`/`V11–V16`/`V21–V23`/`B01–B25`/`X01–X04` 内、也不是 `RECON-B` 的 `rule` 时
      写；为 0 条时整段省略，不写空段标题）。每条 finding 一行六列：规则 | 级别 | 问题 | 定位 | 修复建议 |
      重跑阶段。分段只按规则号，行序沿用报告排序；第 1–3 段空段写 `本段无 finding。`；`未归类` 段照抄
      原规则号、级别恒为 `P1`、修复建议写「保留原文，交人工确认」、重跑阶段写「人工确认（规则号不在映射表）」，
      不改号、不丢弃；各段条数之和必须等于 P0/P1/P2 计数之和。
      不写时间戳、不写生成命令、不写绝对路径。
   2. `index.md`：第 1 行标题、第 2 行 readiness、第 3 行元数据，逐字如上；第 4 行起依次写范围
      （项目名、模块数、`moduleName` 收窄说明如有）、双轨链接（`./frontend/index.md`、
      `./backend/index.md`、`./0-validation-report.md`）、共享事实链接（六个 `./shared/*.json`）、
      缺口摘要（存在时链接 `./frontend/9-gap-analysis.md`、`./backend/9-gap-analysis.md`）。
   3. `shared/` 六个 JSON：按上表逐字节复制；复制前逐个确认源文件存在，**任一缺失 → 终止**并列出
      缺失清单，不写空对象占位、不写其后的任何文件。

5. **复制即校验**：六个文件写完后逐对比对字节（源与目标 `read_bytes()` 相等），并逐个 `json` 解析
   成功；不一致或不可解析 → 用源文件重写一次后复核，仍失败则终止并列出文件名。只复制，不从报告或
   事实里重算任何值。

6. **复核并接受 `frontend/` 与 `backend/`**（只读，不写）：确认第 3 步的清单在写完后仍成立；
   重新确认 `frontend/index.md` 无 `readiness:` 前缀行；确认 `backend/index.md` 的 readiness 与顶层一致——
   后端轨在阶段 5.5 已按「取更严格的一档」对齐统一值，而统一值只会等于或严于后端判定，因此正常流水线不会
   出现差异，本步只是复核。**若仍不一致**（报告被外部改写或流水线不完整）→ 记录差异并**停止交付**：
   不改写后端索引、不重跑后端 Assembler（阶段 5.5 晚于 CK3，重跑读到的还是同一份定稿报告），
   交 CK3 的处置流程由用户决定；这是防御分支，不是常规路径；确认本阶段未新增/删除任何
   `frontend/**` 或 `backend/**` 文件。

7. **调用输出检查脚本**（组装后自检，必跑）：

   ```bash
   python3 scripts/fullstack/check_output.py --output-dir <outputDir> --mode fullstack [--module-name <moduleId>]
   ```

   - **`--module-name` 传的是 `moduleId`**（脚本按 `shared/project-spec.json` 的
     `modules[].moduleId` 核对 `backend/3-backend-{moduleId}.md`）；技能参数 `moduleName` 是模块名时
     必须先映射成 `moduleId` 再调用，直接传模块名会被脚本判为「不在 moduleId 列表中」而报错。
   - 脚本已落地在 `scripts/fullstack/check_output.py`，本阶段**只调用、不创建**。
   - **`check_output.py` 必须接受的报告形状**（本阶段对脚本的硬要求，口径与
     [Unified Reporter](./unified-reporter.md)「0-validation-report.md 分段结构」同一条）：
     `0-validation-report.md` 合法形状 = **第 1–3 段**（`## 1. 前端问题（R/V）`、
     `## 2. 后端问题（B / RECON-B）`、`## 3. 跨轨一致性问题（X）`，必须存在且顺序固定）**加可选第 4 段**
     `## 未归类`。未知规则 finding 为 0 条时该段**必须缺席**（写空段标题同样不合法，报告保持三段）；
     出现该段时固定排在最后，其条数必须与「各段条数之和 = P0/P1/P2 计数之和」自洽，即存在该段是**合法**
     而不报错。脚本不得以「只允许三段」拒收一份含 `## 未归类` 的报告，也不得把该段里的未知 `rule` 当
     规则号校验（同 `RECON-B`，只按字符串分段）。本阶段在任一检查错误处停止交付，误判会让恰好含未知
     规则的报告无法交付。
   - 返回空错误列表 = 通过。有错误 → 逐条列出（脚本已按路径码点排序）、停止交付，**不删除**已写
     文件、不回滚、不改写 `temp/`；修好原因后整轮重跑组装，不在半成品上补写。

8. **确定性**：同一输入重跑，文件集合一致，`shared/*.json` 与 `0-validation-report.md` 逐字节一致，
   `index.md` 除第 3 行 `generatedAt` 外逐字节一致；Markdown 只保证文件集合、标题结构与事实引用稳定。
   重跑覆盖本次独占的同名文件，不清理 `frontend/`、`backend/` 中已存在且仍属本次输出的文件。

9. **交付说明**：输出 readiness（原值，`blocked` 时显式标注并交 CK3 处置，不擅自改写）、P0/P1/P2
   计数、写出的文件清单、`shared/` 复制结果、`frontend/`/`backend/` 复核结论与检查脚本结果。
   不提交 commit、不改写任何文档以「让检查通过」。
