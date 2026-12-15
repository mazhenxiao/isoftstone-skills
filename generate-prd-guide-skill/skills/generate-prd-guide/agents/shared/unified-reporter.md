# Unified Reporter

把双轨校验结论合成**一份统一报告**：`temp/fullstack-validation-report.json` 是 fullstack 唯一的
readiness 来源，`0-validation-report.md` 的分段结构（三段 + 可选 `未归类`）与
「规则 → 修复 → 重跑阶段」映射表也由本文档定义。

本 agent 只在 `mode=fullstack` 运行，排在 CK3 之前、Fullstack Assembler 之前。它只做**归一化、
合并、去重、排序与就绪度判定**：不改写任何输入文件、不重新判定 R/V/B/X 规则、不重算后端报告、
不新增 `R01–R15` / `V01–V04` / `V11–V16` / `V21–V23` / `B01–B25` / `X01–X04` 中的任何规则号。
唯一由本文档定义的标识是 `RECON-B`：它是**报告分类伪规则**（reporting-only），只用于统一报告 JSON
与 `0-validation-report.md` 第 2 段的分段和计数，**不是** B 规则也不是 X 规则；不得写进
[backend-validation-rules](../../backend/references/backend-validation-rules.md) 等权威规则表，
后续脚本（含 `scripts/fullstack/check_output.py`）也不得校验它，只能按普通字符串分段。
前端 R/V 规则与后端 B 规则的语义分别归
[Reconciler](../reconciler.md)、[Validator](../validator.md)、
[Backend Validator](../../backend/agents/validator.md)、
[Backend Reconciler](../../backend/agents/reconciler.md)；跨轨 X 规则见
[cross-track-rules](../../references/shared/cross-track-rules.md)。最终布局与 readiness 行格式见
[fullstack-output](../../references/shared/fullstack-output.md) §3。

## 输入

| 输入 | 必填 | 内容与来源规则 |
|---|---|---|
| `temp/validation-report.json` | ✅ | 前端 Validator 报告。读 `blockingIssues[]`（→ P0）、`issues[]`、`consistencyIssues[]`（后两者按 V 规则表定级）；`validationResult`（`failed`）与 `status`（`BLOCKED`）是就绪度输入门禁，任一命中 → 顶层 `blocked`；`prdOnly` / `designOnly` 是**汇总视图**，必须被三个明细数组覆盖（见职责 2），不得静默丢弃；`summary` 只用于 CK3 展示。缺失或非法 JSON → **终止**，提示重跑前端 Validator |
| `temp/reconciler-report.json` | ✅ | 前端 Reconciler 报告。读 `blockers[]`（→ P0）、`warnings[]`（→ P1）；`indexChecks` / `summary` 只用于 CK3 展示，不并入 findings。缺失或非法 → **终止**，提示重跑前端 Reconciler |
| `temp/backend-validation-report.json` | ✅ | 后端 Validator 报告，`{readiness, counts, findings}` 三键。`findings[]` 已是四键 `{rule, level, message, evidence}`，**原样并入**，不改、不重算、不升降级；其 `readiness` 与 `counts` 是就绪度输入门禁（`blocked` → 顶层 `blocked`，`draft` → 至多 `draft`，即使 `findings` 为空）。缺失、非法、取值越界或 `counts` 与 `findings` 不一致 → **终止**，提示重跑 Backend Validator |
| `temp/backend-reconciler-report.json` | ✅ | 后端 Reconciler 报告：`missingFiles` / `missingModules` / `missingEndpoints` / `missingSections` / `decision`（单模块模式另有 `singleModule`）。按「职责」第 4 步合成 `RECON-B`。缺失或非法 → **终止**，提示重跑 Backend Reconciler（`assembled=false`） |
| `temp/fullstack-cross-track.json` | ✅ | 跨轨 X01–X04 的 finding 数组（四键），由主会话调用 `scripts/fullstack/validate_cross_track.py` 产出（默认读 `temp/` 下的组装前位置，见该脚本 CLI 段）；**逐条原样并入**。缺失、非法或顶层不是数组 → **终止**，提示重跑跨轨校验。脚本核心接口只校验 `frontend-bound-index.bindings[].operationId` 的端点存在性（X01）；`coverage-matrix.json` 中 `covered` 动作 `endpointId` 的复检是主会话可选的附加步骤，不在脚本入参内，也不得由本 agent 补判 |
| `temp/frontend-bound-index.json` | ✅ | Contract Binder 产物。**只读 `unbound` 数组的条数**：不读 `pages` / `bindings`、不读其余四个顶层键、不据此新增任何 finding，只作为就绪度封顶门禁（见「算 readiness」第 9 行）。缺失、非法 JSON、顶层非对象或 `unbound` 不是数组 → **终止**，提示重跑 Contract Binder。必填而非可选：fullstack 阶段 2.5 必跑，缺该文件说明流水线不完整；设成可选会让「有 `unbound` 仍写 `ready`」重新成为可能 |
| 规则文件 | ✅ | 定级与就绪度口径：本文档、[cross-track-rules](../../references/shared/cross-track-rules.md)、[fullstack-output](../../references/shared/fullstack-output.md) |

- 五个报告与绑定索引都是**只读**输入：不修改 `temp/` 下任何文件，不补写缺失规则，不把某轨的结论搬到另一轨。
- `temp/frontend-bound-index.json` 不是报告，只是就绪度门禁来源，取值口径见
  [frontend-bound-index](../../references/shared/frontend-bound-index.md) §6（`unbound` 非空即 readiness 封顶 `draft`）。
- 任一必填输入缺失或非法即**终止**，不写半份报告、不写空占位；修复方式是重跑对应校验阶段。
- 前端 R/V 规则与后端 B 规则**逐条保留**：不合并同号规则、不重编号、不把 `B16` 写成 `R16`，也不把
  两条同名规则折成一条。`RECON-B` 不占用也不扩展 `B01–B25` 与 `X01–X04` 的编号空间，永不改写为 B/X
  编号；它只在本题材内用于分段与计数，后续脚本不得把它当成可校验规则。
- 除 `RECON-B` 外，`rule` 不在 `R01–R15` / `V01–V04` / `V11–V16` / `V21–V23` / `B01–B25` / `X01–X04`
  内时（如 `V99`、`B26`、`X99`），**既不得丢弃、也不得终止**：`rule` 原文照抄、`level` 强制 `P1`，
  统一列入报告末段 `## 未归类` 交人工确认
  （[cross-track-rules](../../references/shared/cross-track-rules.md) §8）。不改写、不重编号、不猜它属于哪一轨。
- 不读 PRD、设计图、契约、数据模型与任何交付 Markdown：输入只有上面五个报告，外加绑定索引的
  `unbound` 条数这一个键。

## 输出

| 产物 | 内容 |
|---|---|
| `temp/fullstack-validation-report.json` | 覆盖写，恰好三个顶层键 `readiness`、`counts`、`findings`；UTF-8、LF、两空格缩进、末尾换行；不写时间戳、不写生成命令、不写绝对路径 |
| `0-validation-report.md`（交付文档结构定义） | 由 [Fullstack Assembler](./fullstack-assembler.md) 按本文档「0-validation-report.md 分段结构」小节渲染；本 agent 只定义结构，不写该文件 |
| CK3 展示（会话内） | 结论行 `readiness: ready\|draft\|blocked`、P0/P1/P2 计数、阻塞项列表、命中规则与重跑阶段、绑定索引 `unbound` 条数（第 9 行命中时点名）、`未归类` 条数与规则号（存在未知规则时） |

报告形状（`counts` 三键始终存在，为 0 也写 0；`findings` 每条恰好四键，没有第五个键）：

```json
{
  "readiness": "blocked",
  "counts": { "P0": 1, "P1": 2, "P2": 1 },
  "findings": [
    {
      "rule": "X02",
      "level": "P0",
      "message": "字段「设备状态」类型不一致：契约 string，前端 Integer",
      "evidence": "frontend-bound-index.pages[0].modules[0].fields[1].api"
    },
    {
      "rule": "B16",
      "level": "P1",
      "message": "端点重复归属：重复键 route GET /system/device/page、operationId devicePage 共 2 处",
      "evidence": "contract.modules.device.endpoints[0]"
    },
    {
      "rule": "R09",
      "level": "P1",
      "message": "2 个字段缺少 PRD 链接",
      "evidence": "reconciler-report.warnings[0]@page-device-form.md#M3"
    },
    {
      "rule": "B24",
      "level": "P2",
      "message": "未评估（单模块模式）：共享实体列一致性需对方模块指南",
      "evidence": "3-backend-device.md#库表与字段映射"
    }
  ]
}
```

### 0-validation-report.md 分段结构

交付报告由 Assembler 渲染，结构固定为「标题 → 摘要 → 第 1–3 段 + 可选末段 `未归类`」，段序与段内行序
都不因内容多少改变：

```text
# 全栈统一校验报告

## 摘要
| 项 | 值 |        # readiness；P0/P1/P2 计数；第 1–3 段各自条数行（始终写）；可选「未归类」条数行（仅该段非空时写）
## 1. 前端问题（R/V）
## 2. 后端问题（B / RECON-B）
## 3. 跨轨一致性问题（X）
## 未归类          # 仅当存在未知规则 finding 时出现，固定排在最后
```

- 分段判定只看 `rule`：`R01–R15`、`V01–V04`、`V11–V16`、`V21–V23` → 第 1 段；`B01–B25` 与
  `RECON-B` → 第 2 段；`X01–X04` → 第 3 段；其余规则号（未知规则）→ 末段 `## 未归类`。
  同一规则只出现在一段里。
- `## 未归类` 段承载未知规则的 finding：`规则` 列照抄原文，`级别` 恒为 `P1`，`修复建议` 写
  「保留原文，交人工确认」，`重跑阶段` 写「人工确认（规则号不在映射表）」。该段为 0 条时整段省略
  （不写标题、也不写 `本段无 finding。`），正常报告因此仍只有三段。
- 摘要必须对得上：第 1–3 段条数加 `未归类` 条数之和 = `counts.P0 + counts.P1 + counts.P2`。
  每条 finding 恰好落在一段里，没有 finding 落在段外，也没有 finding 同时出现两段。
- 摘要表里被省略的**只有**「`未归类` 条数」这一行：`未归类` 段为 0 条时该行不写；第 1、2、3 段的
  条数行**始终写**（为 0 就写 `0`），摘要表本身与 readiness、P0/P1/P2 计数行永不省略。
- 下游已落地的 `scripts/fullstack/check_output.py` 按本小节验收 `0-validation-report.md`，口径唯一：
  合法形状 = 第 1–3 段（三个标题存在、顺序固定）**加可选第 4 段** `## 未归类`。未知规则 finding 为 0 条时
  必须**没有** `## 未归类`（写了空标题也不合法，此时仍只有三段）；存在该段才要求其条数等于报告里无法
  归类的 finding 条数，且「第 1–3 段条数 + `未归类` 条数 = `counts.P0 + counts.P1 + counts.P2`」成立。
  第四段是合法形状而非 schema 违规；检查脚本不得拒收含 `## 未归类` 的报告，也不得把该段里的未知
  `rule` 当规则号校验（同 `RECON-B` 只按字符串分段）。
- 每段是一张六列表：`规则 | 级别 | 问题 | 定位 | 修复建议 | 重跑阶段`。`问题` 取 `message`，
  `定位` 取 `evidence`，后两列**查下面的映射表**，不即兴编写。
- 段内行序与 `findings` 的排序一致（`(level, rule, evidence, message)`）；第 1–3 段无 finding 时写一行
  `本段无 finding。`，不省略标题；`未归类` 段为 0 条时整段省略。
- 报告内不写时间戳、不写生成命令、不写绝对路径；readiness 只取报告 JSON 的值。

### 规则 → 修复 / 重跑阶段映射表

查表规则是确定性的：命中哪一行就用哪一行；同一规则的修复建议与重跑阶段**不随 finding 变化**。
`定位` 一列说明 `evidence` 的可核对方式，供读者回查原始记录。

| 规则 | 定位口径 | 修复建议 | 重跑阶段 |
|---|---|---|---|
| R01 | `page-{pageId}.md` 存在性 | 补齐该页面的 `page-{pageId}.md` | 前端 Generator（页面）→ 前端 Assembler |
| R02 | `modal-{modalId}.md` 存在性 | 补齐该弹窗的 `modal-{modalId}.md` | 前端 Generator（弹窗）→ 前端 Assembler |
| R03 | 前端 `index.md` 存在性 | 由前端 Assembler 写出 `frontend/index.md`（不得含 `readiness:` 行） | 前端 Assembler |
| R04 | `page-*.md` 的 `## 模块` 章节 | 补该模块的独立章节正文 | 前端 Generator（页面） |
| R05 | 页面模块数量与 `scanner-index.json` 比对 | 按事实修正模块数与章节，不删减已有模块 | 前端 Indexer → 前端 Generator（页面） |
| R06 | `## 模块导航` 章节与行数 | 补导航表，行数等于模块数 | 前端 Generator（页面） |
| R07 | `## 页面关系图` 与 mermaid 块 | 补 mermaid 页面关系图 | 前端 Generator（页面） |
| R08 | 字段「中文名」列逐字比对 | 以 `scanner-index.json` 为准修正字段名，清除乱码 | 前端 Generator（页面） |
| R09 | 字段表 PRD 链接列 | 补 `[PRD](...)` 或 PRD 章节列 | 前端 Generator（页面） |
| R10 | API 接口章节路径格式 | 按契约路径修正，保留 `/api/` 前缀口径 | 前端 Generator（页面）；路径本身错先回 Contract Resolver |
| R11 | 字段表列数 7 / 8 | 补齐或收掉多余列，保持 7（审批页 8）列 | 前端 Generator（页面） |
| R12 | `## 特别强调` 章节非空 | 补实际强调项，不写空白或「无」 | 前端 Generator（页面） |
| R13 | `index.md` mermaid flowchart | 补 flowchart 标记 | 前端 Assembler |
| R14 | `## 快速导航` / `### 页面索引` | 补快速导航表 | 前端 Assembler |
| R15 | `## API 接口概览` / `## 涉及的接口` | 补接口概览章节 | 前端 Assembler |
| V01 | 页面完整性（`page` / `prdChapter`） | 补设计图页面或确认 PRD 已删页，二者择一后重跑 | Scanner → 前端 Indexer → 前端 Generator（页面） |
| V02 | 模块完整性 | 补设计图模块或确认 PRD 变更 | Scanner → 前端 Indexer → 前端 Generator（页面） |
| V03 | 字段完整性 | 补设计图必填字段或确认 PRD 删字段 | Scanner → 前端 Indexer → 前端 Generator（页面） |
| V04 | 按钮完整性 | 补设计图关键按钮或确认 PRD 删按钮 | Scanner → 前端 Indexer → 前端 Generator（页面） |
| V11 | 字段名/枚举一致性 | 以契约为准统一前端字段名与枚举 | Contract Resolver（契约错时）→ Contract Binder → 前端 Generator |
| V12 | 命名一致性 | 统一大小写与命名风格，以契约为准 | Contract Binder → 前端 Generator |
| V13 | 字典完整性 | 补 `dictCode` 并在数据模型落种子 | Data Model Designer → Contract Binder |
| V14 | 审批流完整性 | 补审批节点文档 | 前端 Indexer → 前端 Generator（页面） |
| V15 | 弹窗完整性 | 补弹窗文档 | 前端 Generator（弹窗） |
| V16 | 下拉数据源完整性 | 为 Select 补字典编码或 `options` 端点 | Data Model Designer 或 Contract Resolver → Contract Binder |
| V21 | 字段描述 | 补字段描述说明 | 前端 Generator（页面） |
| V22 | 按钮点击行为 | 补按钮点击行为说明 | 前端 Generator（页面） |
| V23 | 模块标题规范性 | 改为「模块 M{N}：{名称}」 | 前端 Generator（页面） |
| B01、B02、B04 | 契约 `endpoints[]` / `request` / `auth` / `errors` | 按 `backend-validation-rules` 补端点、鉴权、错误码 | Contract Resolver → Backend Validator |
| B03、B07 | `data-model` 列/类型、字典取值 | 补列、类型或字典取值 | Data Model Designer → Backend Validator |
| B05、B06、B08、B09、B10、B11、B15 | 模块指南正文与 SQL 围栏 | 按规则补权限矩阵、状态机、DDL、事务、命名、日志与注释 | 后端 Generator → Backend Validator |
| B12、B13、B14 | 契约 `pagination` / `idempotency` | 补分页、幂等声明与唯一索引 | Contract Resolver（索引缺失时加 Data Model Designer） |
| B16、B17、B18、B19、B20 | 契约 / 数据模型 / `dependsOn` | 契约重复 → 契约去重；表/字典/权限重复 → 数据模型去重；依赖成环 → 模块归属重排 | Contract Resolver 或 Data Model Designer 或 Project Planner → Backend Validator |
| B21、B22、B25 | 模块指南权限矩阵、注释、跨模块流程 | 按规则补指南章节正文 | 后端 Generator → Backend Validator |
| B23、B24 | ER 与共享实体列一致性 | 对齐 ER 与共享实体列 | Data Model Designer → Backend Validator |
| `RECON-B` / `missingFiles` | `backend-reconciler-report.missingFiles` | 补齐缺失文件或修掉不可解析的相对链接 | 后端 Generator / Data Model Designer / Assembler（按缺失文件归属） |
| `RECON-B` / `missingModules` | `backend-reconciler-report.missingModules` | 为缺失模块补 `3-backend-{moduleId}.md` | 后端 Indexer → 后端 Generator |
| `RECON-B` / `missingEndpoints` | `backend-reconciler-report.missingEndpoints` | 把端点补进「接口实现清单」；端点已废弃则回契约 | 后端 Generator（端点废弃时先 Contract Resolver） |
| `RECON-B` / `missingSections` | `backend-reconciler-report.missingSections` | 补指南 10 章节，或补 `4-test-plan.md` 模块段与五个子标题 | 后端 Generator / Assembler |
| X01 | `frontend-bound-index.bindings[].operationId` | 补契约端点，或删掉前端多余动作/字段 | Contract Resolver → Contract Binder → 前端 Generator |
| X02 | `frontend-bound-index.pages[].modules[].fields[].api` | 以契约为准改前端绑定；契约本身错则先改契约 | Contract Resolver（契约错时）→ Contract Binder → 前端 Generator |
| X03 | `feature-spec.pages[].modules[].fields[].dictCode` | 在数据模型补字典种子，或修正 `dictCode` | Data Model Designer → Contract Binder |
| X04 | `feature-spec.pages[].modules[].moduleId` | 在 CK0 确认模块归属并补 `unassigned` gap | Project Planner → Contract Resolver |

- 映射表覆盖 `R01–R15`、`V01–V04`、`V11–V16`、`V21–V23`、`B01–B25`、`X01–X04`、`RECON-B` 四类缺口。
  `R08`、`R01`、`R03`、`R04` 虽是 BLOCK 型，也照本表给出重跑阶段，不另造门禁。
- 表里没有的规则号只可能来自未知输入：不为它编造修复阶段，也不改号、不折成某条已知规则。
  `规则` 列照抄原文，`修复建议` 写「保留原文，交人工确认」，`重跑阶段` 写「人工确认（规则号不在映射表）」，
  finding 落在末段 `## 未归类`（[cross-track-rules](../../references/shared/cross-track-rules.md) §8：
  未知规则按 `P1` 保留原文，不静默丢弃）。

## 职责

1. **读入并校验五个报告与绑定索引**：逐个 JSON 解析；顶层形状不对（非对象 / `findings` 不是数组 /
   `fullstack-cross-track.json` 不是数组 / `frontend-bound-index.json` 的 `unbound` 不是数组）→
   终止并列出文件与解析错误，不写产物。绑定索引在解析 `unbound` 后即放下，不校验其余键。
   `backend-reconciler-report.json` 的 `decision` 只认 `BLOCK` / `PASS`；其它值 → 终止。
   取值枚举同时校验：前端 `validationResult` 只认 `passed` / `passed_with_warnings` / `failed`，
   `status` 只认 `BLOCKED` / `CONTINUE`（键缺失按「无门禁」处理，不当作通过）；后端 `readiness`
   只认 `blocked` / `draft` / `ready`，`counts` 必须与其 `findings[].level` 计数一致。越界或计数
   不符 → 终止并列出文件、键与实际值，不猜。

2. **归一化前端 V finding（保留 V 规则号）**：三个数组分别处理，`rule` 原样保留，**不重编号**：

   | 数组 | `level` 取值 |
   |---|---|
   | `blockingIssues[]` | 一律 `P0`（规则号只认 `V01–V04`） |
   | `issues[]` | 按 V 规则表定级：`V01–V04` → `P0`；`V11–V16` → `P1`；`V21–V23` → `P2` |
   | `consistencyIssues[]` | 按 V 规则表定级：`V11–V16` → `P1`；`V21–V23` → `P2`；`V01–V04` 若出现也记 `P0` |

   - 定级只查 V 规则表，**不按数组硬绑级别**：`V21–V23` 落进 `consistencyIssues[]` 仍是 `P2`，
     `V01–V04` 落进 `issues[]` / `consistencyIssues[]` 仍是 `P0`；不得把 `consistencyIssues[]` 一律
     记成 `P1`。
   - `evidence` 写 `validation-report.<数组名>[<i>]`，记录含非空 `file` 时追加 `@<file>`，含非空
     `module` 时再追加 `#<module>`；下标是源数组的 0 起序号，`i` 与数组顺序一致。`evidence` 始终是
     ASCII 定位串，页面/模块的中文标识只进 `message`，不进 `evidence`。
   - `message` 必须是人可读文本，按下面的固定规则生成，**不得只留 `page_missing` 这类机器码**：
     1. 身份标识按 页面（键序 `page` → `pageId` → `pageName`，标签「页面」）→ 模块（`module` →
        `moduleId` → `moduleName`，「模块」）→ 字段（`field` → `fieldName` → `label`，「字段」）→
        `name`（「对象」）取值：每类只取第一个非空值，多个类别同时非空时按「页面、模块、字段、对象」
        顺序全部保留，缺项跳过。身份值原样照抄，不改写、不翻译。上游 Validator 惯用 `pageName` /
        `moduleName` / `fieldName` / `label` 命名（见 [Validator](../validator.md)），这些变体与
        `page` / `module` / `field` 等价。
     2. 上游原文按 `message` → `issue` → `detail` → `suggestion` 取**第一个非空值**，原样照抄、不改写：
        上游说明落在 `issue` / `detail` / `suggestion` 里也不丢。
     3. 有上游原文 → 用它；若存在身份标识且其值不是原文的子串，前置 `<标签>「<值>」：`（多个身份按第 1
        条顺序拼接），再接原文。
     4. 无上游原文 → 按固定顺序用 `；` 连接：身份标识（如 `页面「开工申请列表页」`）、`type` 原文、
        `PRD <prdChapter>`，缺项跳过。
     5. 组合结果为空，或结果里既没有身份标识也没有中文字符（例如结果逐字等于 `type`，如 `page_missing`）
        → 终止并报 `validation-report.<数组>[<i>]` 与 `type`。
     6. 示例：`blockingIssues[0]` 有 `page: 开工申请列表页`、`suggestion`、`type: page_missing`、无其余文本
        → `页面「开工申请列表页」：补充列表页设计图或确认 PRD 是否已删除此页面`；同一记录若只有 `type`
        与 `prdChapter` → `页面「开工申请列表页」；page_missing；PRD 5.1.5.2`。
   - 记录缺 `rule` → 终止（没有原文可保留，不猜规则号）。`rule` 在 `V01–V04` / `V11–V16` / `V21–V23`
     内 → 按上面的规则表定级；不在 V 集合内（含格式合法的 `V99`）→ 走未知规则兜底（`rule` 原文 +
     `level` 强制 `P1` + `## 未归类`），**不终止、不丢弃**。
   - `prdOnly` / `designOnly` 是汇总视图，**不产生独立 finding，也不得静默丢弃**：`pages` / `modules` /
     `fields` 三个数组的每个非空条目，都必须能在 `blockingIssues[]`、`issues[]`、`consistencyIssues[]`
     **三个明细数组**里找到对应记录（覆盖检查扫全部三个数组，不只看 `blockingIssues`）。
     条目身份取法（确定性，不猜）：字符串 → 身份值列 `[自身]`；对象 → 按所在数组的固定键序收集
     **全部非空取值**（不是只取第一个非空值），保持键序、去掉重复值，得到有序身份值列——
     `pages`：`page` → `pageId` → `pageName` → `name`；`modules`：`module` → `moduleId` → `moduleName` →
     `name`；`fields`：`field` → `fieldName` → `label` → `name`。键序固定、取值逐字比较，不做大小写、
     空白或别名归一化；Validator 输出的 `pageId` / `pageName` / `moduleId` / `moduleName` / `fieldName` /
     `label` 都是合法身份键，**不得因为用了这些键名就判定条目取不到身份**。
     记录的对照取值按**同一身份类别、同一键序**收集**全部非空取值**（同样不只取第一个），得到对照值列；
     条目与记录两侧都是有序列表，比较顺序不影响结论，重跑逐字节一致。
     命中条件（满足其一即可）：① 条目身份值列中**任一取值**与记录同类别对照值列中**任一取值**逐字相等
     （类别内跨键配对也算命中，例如 `pageId` 与 `pageName` 取值相同即可，不要求同名键；空的取值不参与
     配对）；② 该记录的 `message` / `issue` / `detail` / `suggestion` 文本包含条目身份值列里**任一取值**。
     条目身份值列为空（所有身份键都空或都不是字符串）→ 终止，报 `temp/validation-report.json` 的
     `<prdOnly|designOnly>.<数组>[<i>]` 与条目原文（输入不可判定）；条目身份值列非空、但三个明细数组与
     两组命中条件都查完仍无对应记录 → 终止并报同一 locator，说明「汇总说有缺口、明细里没有对应 finding」
     的输入自相矛盾；**不得为它发明 V 规则号**。

3. **归一化前端 R finding（保留 R 规则号）**：`blockers[]` → `P0`，`warnings[]` → `P1`；
   `evidence` 写 `reconciler-report.<blockers|warnings>[<i>]`，追加 `@<file>` 与 `#<module>` 的规则
   同上；`message` 取原 `message`，为空时按第 2 步同一组合规则（含 `message → issue → detail →
   suggestion` 的上游原文链与身份键变体）用记录里的身份键与 `issue`/`detail`/`suggestion` 拼装，仍为空
   或只剩机器码 → 终止（与 V 记录同口径，不留纯机器码）。
   缺 `rule` → 终止（没有原文可保留）；`rule` 不在 `R01–R15` 内 → 走未知规则兜底（`rule` 原文 +
   `level` 强制 `P1` + `## 未归类`），**不终止、不丢弃**。
   `reconciliationResult`、`summary`、`indexChecks` 不产生 finding。

4. **合成后端交付完整性 finding**（`RECON-B`，`B01–B25` 之外）：
   - `decision == "PASS"` → 不产生任何 finding。
   - `decision == "BLOCK"` → 对 `missingFiles`、`missingModules`、`missingEndpoints`、`missingSections`
     四个数组中**每一个非空数组**产生一条 `P0` finding：
     `rule` 恒为 `RECON-B`；`evidence` 为 `backend-reconciler-report.<key>`；`message` 为
     `后端完整性缺口 <key>：<数组条目按原顺序以 、 连接>`（条目不重排、不改写、不截断）。
     `singleModule` 是信息键，不产生 finding；`decision == "BLOCK"` 而四数组全空 → 输入自相矛盾，终止。
   - 不改名、不合并 B 规则，不把 `RECON-B` 混进 `B01–B25`。

5. **前端/后端 finding 原样保留**：`temp/backend-validation-report.json` 的每条 finding 四键
   **逐字复制**，`rule`、`level`、`message`、`evidence` 都不重算、不缩写、不改级；出现 `P0/P1/P2`
   之外的级别 → 终止（无法「原样保留」），列出该条 `rule` 与 `evidence`。`rule` 不在 `B01–B25` 内时
   原样复制不再适用（它分不进第 2 段）：走未知规则兜底（`rule` 原文 + `level` 强制 `P1` + `## 未归类`），
   **不终止、不丢弃**。
   `temp/fullstack-cross-track.json` 的 X01–X04 finding 同样逐条并入，级别不动；X 记录缺 `rule` →
   终止（没有原文可保留）；`rule` 不在 `X01–X04` 内 → 同样走未知规则兜底（`rule` 原文 + `P1` +
   `## 未归类`），不终止、不丢弃（[cross-track-rules](../../references/shared/cross-track-rules.md)
   §8 的「不静默丢弃」由兜底段保证）。`level` 不在三档内 → 按 `P1` 并入并在 `message` 前保留原级别
   原文（同上 §8），不静默丢弃。

6. **去重**：合并后以 `(rule, evidence, message)` 为键去重，同一键只留一条；同键级别不一致时留
   **更严重**的一条（`P0` > `P1` > `P2`）。去重发生在排序、计数与就绪度判定之前，且不改动其余键值。

7. **排序**：按 `(level, rule, evidence, message)` 升序；`level` 的字符串序恰好是
   `P0` → `P1` → `P2`，同一规则内按 `evidence`、`message` 码点序。排序稳定，同一输入逐字节同输出。

8. **算 readiness**（唯一口径，自上而下命中即停，输入是去重排序后的 findings 加四条输入门禁）：

   | # | 条件 | readiness |
   |---|---|---|
   | 1 | 任一 `P0` finding（覆盖前端 BLOCK、后端 P0、`X02` P0、`RECON-B` P0） | `blocked` |
   | 2 | 前端 `validationResult == "failed"` 或 `status == "BLOCKED"`（即使 `blockingIssues` 为空） | `blocked` |
   | 3 | 后端报告 `readiness == "blocked"`（即使其 `findings` 为空） | `blocked` |
   | 4 | 任一 `R02` / `R05` / `R09` / `R10` finding | `draft` |
   | 5 | 任一后端 `B01–B25` 的 `P1` finding | `draft` |
   | 6 | 任一 `X01` / `X02` / `X03` / `X04` finding（`X02` P1 落在此行） | `draft` |
   | 7 | 任一 `P2` 且 `message` 以 `未评估` 开头 | `draft` |
   | 8 | 后端报告 `readiness == "draft"`（draft 端点护栏；其 `findings` 为空也生效） | `draft` |
   | 9 | `temp/frontend-bound-index.json` 的 `unbound` 非空（条数 > 0，即存在未绑定的页面动作） | `draft` |
   | 10 | 其余 | `ready` |

   - **单调性**：第 1–3 行只会给 `blocked`，第 4–9 行只会给 `draft`，第 10 行只在全部未命中时出现；
     命中的第一条决定结果。因此最终 readiness **不会比任何一个输入门禁更宽松**：输入里有 `blocked`
     就得不到 `draft`/`ready`，输入里有 `draft` 就得不到 `ready`。不允许出现「输入说 draft、输出说
     ready」的降级。
   - 封顶型前端 WARN **只有** `R02`（弹窗文件缺失）、`R05`（模块数量与事实不一致）、`R09`（字段缺
     PRD 链接）、`R10`（API 路径格式异常）四类，命中任一即 `draft`。
   - 其余前端 WARN（`R06`、`R07`、`R11`、`R12`、`R13`、`R14`、`R15`）与全部 V 记录
     （`V11–V16`、`V21–V23`）**只计数**，它们自身既不能把 `ready` 压成 `draft`，也不能把 `draft`
     抬回 `ready`；`V01–V04` 是 P0，已被第 1 行覆盖。
   - `未评估` 占位只认 `P2` 且 `message` **以** `未评估` 开头（后端 Validator 的
     `未评估（证据不可用）` / `未评估（单模块模式）`）；其它 P2 不影响 readiness。
   - `X02` 的两档都接住：P0 走第 1 行，P1 走第 6 行；`X02` P1 不会因为「不是 P0」被放行成 `ready`。
   - `## 未归类` 里的未知规则被强制为 `P1`，不属于 `R02/R05/R09/R10`、`B01–B25`、`X01–X04` 中任何一类，
     也不以 `未评估` 开头：**不因「未知」本身**压 readiness。只有输入门禁（第 1–3 行）或其它规则命中时
     才改变结论。
   - 第 1–3 行任一命中即 `blocked`、不再看后续行；第 8 行保证「空的 findings + draft 端点」不会被写成
     `ready`；第 9 行保证「有 `unbound` 动作」不会被写成 `ready`（[cross-track-rules](../../references/shared/cross-track-rules.md)
     §6 的封顶口径由此落地，`unbound` 本身不产 finding）。第 9 行排在全部 `blocked` 行之后，因此
     `unbound` **永远不会把已有的 `blocked` 放宽成 `draft`**，只会在其余条件都不命中时把 `ready` 压成
     `draft`。判定示例同时也是最小测试集：

     | 输入 | 期望 | 命中行 |
     |---|---|---|
     | findings 全空，后端 `readiness: draft` | `draft` | 8 |
     | findings 全空，前端 `validationResult: failed` | `blocked` | 2 |
     | findings 全空，后端 `readiness: blocked` | `blocked` | 3 |
     | 仅一条 `X02` P1 | `draft` | 6 |
     | findings 全空，`unbound` 有 1 条 | `draft` | 9 |
     | `unbound` 有 1 条且任一 `P0` finding | `blocked` | 1 |
     | 仅一条 `R06` P1 | `ready` | 10 |
     | 一条 `X02` P0 + 一条 `R02` | `blocked` | 1 |

9. **统计 counts**：`{ "P0": n0, "P1": n1, "P2": n2 }` 由排序后的 `findings[].level` 直接计数，
   三键恒在、为 0 写 0；不写其它键，不写来源分项计数。

10. **一次落盘并自检**：整份 JSON 在内存组装完再覆盖写 `temp/fullstack-validation-report.json`
    （UTF-8、LF、两空格缩进、末尾换行，不写时间戳）。写后自检五件事：JSON 可解析；`counts` 与
    `findings[].level` 一致；`readiness` 与第 8 步十行表一致（用同一份 findings **与同一份输入门禁**
    复算一次并比对，门禁包括前端 `validationResult`/`status`、后端 `readiness`、绑定索引 `unbound`
    条数）；单调性复核——
    按 `blocked` > `draft` > `ready` 比较「写出值」与每个输入门禁，任一写出值更宽松即判自检失败；
    分段复核——每条 finding 的 `rule` 要么在 `R01–R15`/`V01–V04`/`V11–V16`/`V21–V23`/`B01–B25`/
    `X01–X04` 内，要么列入 `## 未归类`（`rule` 与输入原文逐字相同、`level` 恰为 `P1`），且
    第 1–3 段与 `未归类` 的条数之和等于 `counts.P0 + counts.P1 + counts.P2`。未知规则本身不是自检失败。
    本项分段口径与已落地的 `scripts/fullstack/check_output.py` **同一条**：合法形状是三段 + 可选
    `## 未归类`，未知规则 0 条时该段必须缺席。
    任一自检失败 → 终止，不把坏报告交给 Assembler，也不写 `0-validation-report.md`。

11. **交付下游**：把报告交给 [Fullstack Assembler](./fullstack-assembler.md) 生成
    `0-validation-report.md` 与顶层 `index.md` 的 readiness 行；在 CK3 展示结论行、P0/P1/P2 计数、
    每条 P0 的规则/定位/重跑阶段、「命中封顶型 WARN 的规则号」一句说明、`未归类` 段的条数与规则号
    （若有，并标注「交人工确认」），以及命中的输入门禁
    （前端 `validationResult`/`status`、后端 `readiness`、绑定索引 `unbound` 条数）与第 8 步命中的行号，便于核对没有降级。
    本 agent 不写交付文档、不改 `frontend/` 与 `backend/`、不重算后端 readiness。

### 失败处理

下表是终止与兜底的总表。标**终止**的情形：不写 `temp/fullstack-validation-report.json`、不写
`0-validation-report.md`，逐条列出文件、键与定位，等上游重跑后整轮重来。

| 场景 | 输出要求 |
|---|---|
| 五个报告与绑定索引缺失、非法 JSON、顶层形状不对 | 文件名 + 解析/形状错误；提示重跑对应阶段 |
| 取值越界（`validationResult`、`status`、后端 `readiness`、后端 `level`）或后端 `counts` 与 `findings` 不一致 | 文件 + 键 + 实际值 |
| 记录缺 `rule`（无原文可保留，不猜规则号） | 数组下标或 `evidence`；不发明规则号 |
| `prdOnly` / `designOnly` 的非空条目在三个明细数组里都找不到对应 finding，或条目取不到身份 | `temp/validation-report.json` 的 `<键>.<数组>[i]` + 条目原文；不发明 V 规则号 |
| V / R / B / X 记录组合后只剩机器码（如 `page_missing`）、结果不含中文且无身份标识，或组合结果为空 | 数组下标 + `type`；不写只有机器码的 finding |
| `RECON-B` 的 `decision == "BLOCK"` 但四个缺口数组全空 | 文件名 + `decision`；输入自相矛盾 |
| 写后自检失败（JSON、counts、readiness 复算、单调性、分段计数） | 自检项 + 期望值 vs 实际写出值 |

**不终止**（未知规则兜底，报告照常交付）：`rule` 不在已知集合内（如 `V99`、`B26`、`X99`）→
`rule` 原文照抄、`level` 强制 `P1`、列入 `## 未归类`，在报告与 CK3 里逐条列出并标「交人工确认」；
不因「未知」本身压 readiness。此兜底对应
[cross-track-rules](../../references/shared/cross-track-rules.md) §8。

- `RECON-B` 只出现在失败信息与第 2 段报告里，不写进 `B01–B25`/`X01–X04` 权威规则表；后续脚本若
  校验它即属越界，本文档不要求也不允许脚本把它当规则号验证。
