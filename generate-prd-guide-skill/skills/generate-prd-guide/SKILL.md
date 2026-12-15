---
name: generate-prd-guide
description: |
  根据 PRD（.md/.docx）+ 设计图自动生成全栈开发引导文档（v3 架构，默认 fullstack）：
  前端沿用 v2 设计图驱动流程，后端复用 generate-backend-guide 的接口契约、数据模型 DDL、
  模块级实现指南与测试计划；前后端共享同一份需求事实（feature-spec.json / project-spec.json）。
  
  触发词：生成开发指南、前端开发文档、根据 PRD 生成、PRD 转开发文档、全栈开发指南、
  后端开发指南、接口契约、数据模型 DDL、backend guide、API contract、PRD to backend
  
  参数：mode prdPath projectSpecPath designPath apiDocPath apiSource moduleName version outputDir projectName stack conventionsPath featureSpecDir moduleMapPath existingSchemaPath migrationDate strict
  示例：/generate-prd-guide mode=fullstack prdPath=@prd.md designPath=@design.yaml moduleName=开工管理 version=v1.0 outputDir=@output
  单轨前端：/generate-prd-guide mode=frontend prdPath=@prd.md designPath=@design.yaml moduleName=开工管理 version=v1.0 outputDir=@output
  单轨后端：/generate-prd-guide mode=backend prdPath=@prd.md version=v1.0 outputDir=@output
  
  三种模式：fullstack（默认，阶段 0–6，shared/ + frontend/ + backend/ 分层输出）、
  frontend（旧前端布局）、backend（按 backend/SKILL.md 执行旧后端流水线）。
  
  v2 特点：设计图驱动、模块级生成、多文件输出、缝隙检测、API 完整定义
  
  v2.1：新增 feature-spec.json 共享事实导出。
  
  v3：默认全栈，一次产出前端与后端交付；显式传 mode 可回退到单轨模式。

arguments: mode prdPath projectSpecPath designPath apiDocPath apiSource moduleName version outputDir projectName stack conventionsPath featureSpecDir moduleMapPath existingSchemaPath migrationDate strict
argument-hint: "[mode=fullstack|frontend|backend] [prdPath=...] [projectSpecPath=...] [designPath=...] [apiDocPath=...] [apiSource=...] [moduleName=...] outputDir=... version=... [projectName=...] [stack=ruoyi-mp] [conventionsPath=...] [featureSpecDir=...] [moduleMapPath=...] [existingSchemaPath=...] [migrationDate=YYYY-MM-DD] [strict=true]"
compatibility: fullstack 需要 PRD（.md/.docx）或已定稿 project-spec.json，且必须有设计图（.yaml/.md/.html）；frontend 需要 PRD + 设计图；backend 同 generate-backend-guide；不要求联网与数据库
---

# generate-prd-guide（v3：默认 fullstack，frontend / backend 单轨保留）

默认 `mode=fullstack`：一次产出前端与后端交付，布局见 [fullstack-output](references/shared/fullstack-output.md)。`mode=frontend` 沿用下文 v2 设计图驱动流程与旧前端布局（本文所有「v2」章节只描述该模式）；`mode=backend` 按 [backend/SKILL.md](backend/SKILL.md) 执行。

按 `mode` 生成全栈 / 前端 / 后端开发引导文档。**v2 架构采用设计图驱动**，目标是让开发者拿到文档后**不需要回头看 PRD**，所有细节都在文档里。

## 核心变更（v2 vs v1）

| 维度 | v1 架构 | v2 架构 |
|------|--------|--------|
| 驱动方式 | PRD 驱动 | **设计图驱动** |
| 生成粒度 | 页面维度 | **模块维度** |
| 输出结构 | 单一大文件 | **主索引 + 多个子文件** |
| PRD 链接 | 章节引用 | **每个字段都有 PRD 锚点链接** |
| API 映射 | 可选 | **字段清单中直接标注 API 字段名** |
| 缝隙检测 | 无 | **独立缝隙清单文件** |
| 页面关系图 | 无 | **mermaid 页面跳转关系图** |
| API 详情 | 仅接口名 | **完整参数定义 + TypeScript 类型** |
| 设计图引用 | 行号 | **文件名 + 行号 + 内容片段（格式感知）** |

---

## 检查点 CK0–CK3（fullstack）

`mode=fullstack` 的四个门禁按出现顺序执行；`strict`（默认 `true`）时每个检查点都**暂停等待用户确认**，用户明确「继续」后才进入下一阶段。`strict=false` 只降级可选检查点（CK2 与无阻塞的 CK1）；**CK0 的默认模式确认、CK1 的 `uncovered>0`、CK3 的 `blocked` / `draft` 不受 `strict` 影响，始终暂停**。`frontend` 不进入 CK0–CK3，仍沿用 v2 工作流内的既有确认步骤；`mode=backend` 的 CK0–CK3 见 [backend/SKILL.md](backend/SKILL.md)，本文不重复其规则。

| 检查点 | 位置 | 必须展示 | 通过条件 |
|---|---|---|---|
| **CK0** | Project Planner 之后、Contract Resolver 之前 | 模块地图（`project-spec.modules[]` 的 `moduleId` / `moduleName` / `pages` / `dependsOn`）、覆盖范围（`feature-spec.pages[]` 与模块归属的差异、`unassigned` 页面、`gaps` 条数）、本次交付范围（`moduleName` 收窄结果）、`projectName`、**默认模式确认** | 模块边界与范围获确认；`projectName` 非空；默认模式已确认 |
| **CK1** | Contract Resolver 之后、Contract Binder 之前 | 契约五项：模块端点数、共享端点数、未归属端点数、draft 比例、缺口数；外加 `coverage-matrix` 的 `uncovered` 数量与逐条 `pageId` / `pageName` / `actionName` / `actionId` | 五项已逐一展示；`uncovered` 数量为 0 或已**显式确认**后方可进入 2.5 |
| **CK2** | Data Model Designer 之后、后端 Generator 之前 | 新表 / 复用表、ER 关系、字典与权限种子、跨模块依赖、缺口（展示项与门禁见 [data-model-designer](agents/shared/data-model-designer.md) 的 CK2） | `strict=true` 时表归属、列类型、字典取值须获确认；`strict=false` 时完成展示后可降级继续。两种情况下均须在写出 `backend/2-data-model.md` 前完成 CK2 展示 |
| **CK3** | Unified Reporter 之后、Backend Assembler（阶段 5.5）之前 | 统一 readiness（`ready` / `draft` / `blocked`）、P0/P1/P2 计数与阻塞项、跨轨 X01–X04 结论、命中规则与需重跑的阶段、`未归类` 条数、`temp/frontend-bound-index.json` 的 `unbound` 条数（非空即封顶 `draft`） | `blocked`（任一前端 BLOCK 或后端 P0）**暂停**，修复并重跑后才可组装；`draft` 需显式确认 |

CK0 的默认模式确认：**未显式提供 `mode` 且参数呈旧用法时，CK0 显示默认 `mode=fullstack` 并要求确认或切换**。用户选择单轨时以 `mode=frontend` / `mode=backend` 重跑入口，不进入 Feature Facts 之后的 fullstack 阶段。模块数超过 8 时 CK0 提示可分批运行，但不强制拆分、不改模块归属。

CK1 的 `uncovered` 数量为 0 时写「无」；大于 0 时必须逐条确认，未确认不得进入 2.5。draft 比例大于 0 时 CK1 标红，并说明 readiness 至多 `draft`。

CK3 的 readiness 唯一来源是 `temp/fullstack-validation-report.json`，任何阶段不得自行改写；P0 未清零时 CK3 暂停，不调用 Fullstack Assembler。

---

## 模式

入口参数为 `mode=fullstack|frontend|backend`，**默认 `fullstack`**。

| 模式 | 必填输入 | 执行阶段 | 输出布局 |
|---|---|---|---|
| `fullstack`（默认） | `prdPath` 或 `projectSpecPath`；`designPath` | 0–6 全阶段 | `shared/` + `frontend/` + `backend/` |
| `frontend` | `prdPath`、`designPath`、`moduleName` | 阶段 0–1 + 前端生成/组装 | 旧前端布局 |
| `backend` | `prdPath` 或 `projectSpecPath` | 按 `backend/SKILL.md` | 旧后端布局 |

模式规则：

- 未显式提供 `mode` 且参数呈旧用法时，CK0 显示默认 `mode=fullstack` 并要求确认或切换。
- 默认值变化：本技能默认由单轨前端改为 `fullstack`；显式传 `mode` 时按该模式单独执行，`frontend` / `backend` 保持旧阶段、旧布局与旧 readiness 口径，不叠加任何 fullstack 阶段。
- `frontend` 模式不读取、不产出 `contract.json`；需要契约绑定时使用 `fullstack` + `moduleName`，从而既不绕过 CK1 引入未确认契约，也不改变旧前端基线产物。
- `mode=backend` 直接按 `backend/SKILL.md` 原样执行，复用其流水线、确定性脚本与夹具；根 `SKILL.md` 只做入口转发，不改写后端规则。其后端 Assembler 用默认 `layout=single`，产物平铺在 `outputDir` 根（含 `0-backend-validation-report.md` 与可选 `feature-specs/`）。
- `fullstack` 缺少 `designPath` 时终止并提示改用 `mode=backend`，不静默降级；缺少 API 文档时契约进入 draft，仍执行 CK1，前端受影响字段标 `[待确认: contract-draft]`，readiness 至多 `draft`。
- 契约解析的页面动作来源是 `feature-spec` 的页面/模块/按钮/字段；`project-spec` 只有页面名，不能单独提供页面动作，模块归属基准仍是 `project-spec.modules`。
- `moduleName` 在 `frontend` 为必填、`fullstack` / `backend` 为可选；设置时只收窄前端页面范围与后端模块指南/测试段，L1/L2 仍是全项目事实。
- `coverage-matrix.json` 只在 `fullstack` 产出；`frontend` / `backend` 单轨模式不产出，输出保持旧布局。

### 模式与技能根（backend 路径解析）

`mode=backend` 下 `backend/` 就是该模式技能的根：对后端 agents 而言 `<skill>` 即 `backend/`。因此 `backend/SKILL.md` 与 `backend/agents/*` 中出现的 `<skill>/scripts/...`、`scripts/...` 一律在 `backend/` 内部解析（例如 `backend/agents/spec-loader.md` 的 `<skill>/scripts/prepare_prd.py` 即 `backend/scripts/prepare_prd.py`）。根 `scripts/` 只放全栈脚本，不复制后端脚本，避免两套规则并存。

两个 `backend/` 不是一回事：**技能根的 `backend/`** 是后端子技能的规则目录（`backend/SKILL.md`、`backend/agents/*`、`backend/scripts/*`），只在解析技能内路径时出现；**交付目录的 `{outputDir}/backend/`** 只在 `mode=fullstack` 存在，是后端轨的嵌套产物子树，由阶段 5.5 的 [backend/agents/assembler.md](backend/agents/assembler.md)（`layout=fullstack`）写出，且其中**没有** `0-backend-validation-report.md`。`mode=backend` 没有这层产物子树：技能根仍是 `backend/`，产物平铺在 `outputDir` 根（`layout=single`）。两套布局不会同时出现在同一个交付目录里。

---

## 参数

参数按模式校验：`✅` = 必填，`◐` = 二选一之一必填，`❌` = 可选，`—` = 该模式忽略。任何模式都无法判定的缺口在运行前交互式询问；`mode=backend` 的参数细则以 [backend/SKILL.md](backend/SKILL.md) 为准。

| 参数 | `fullstack`（默认） | `frontend` | `backend` | 说明 |
|---|---|---|---|---|
| `mode` | ❌ | ❌ | ❌ | 唯一模式开关；省略即 fullstack |
| `prdPath` | ◐ | ✅ | ◐ | PRD 文档路径（`.md`/`.docx`） |
| `projectSpecPath` | ◐ | — | ◐ | 已定稿的最终 `project-spec.json`；`frontend` 模式必须走 `prdPath` |
| `designPath` | ✅ | ✅ | — | 设计图文档路径（`.md`/`.yaml`/`.html` 或 ASCII 框图）；`backend` 忽略，需字段中文名时按 `backend/SKILL.md` 作为可选证据 |
| `moduleName` | ❌ | ✅ | ❌ | 模块名称（如：开工管理）；不命中模块时终止并列出可用模块 |
| `version` | ✅ | ✅ | ✅ | 版本号 |
| `outputDir` | ✅ | ✅ | ✅ | 输出目录 |
| `apiDocPath` | ❌ | ❌ | ❌ | API 设计文档路径，用于生成接口映射 |
| `projectName` | ❌ | ❌ | ❌ | 项目名；缺省取 PRD 标题 |
| `stack` | ❌ | — | ❌ | 后端技术栈 profile，默认 `ruoyi-mp` |
| `conventionsPath` | ❌ | — | ❌ | 项目后端规范，覆盖/补充 profile |
| `featureSpecDir` | ❌ | ❌ | ❌ | 外部 `feature-spec.json` 目录；与内部 L0 冲突时记 gap |
| `existingSchemaPath` | ❌ | ❌ | ❌ | 已有 `schema.sql`，用于识别复用表 |
| `migrationDate` | ❌ | — | ❌ | `YYYY-MM-DD`；缺省写字面占位 `{YYYY-MM-DD}`，保持重跑一致 |
| `strict` | ❌ | ❌ | ❌ | 默认 `true`；`strict=false` 只降级可选检查点（CK2 与无阻塞的 CK1），CK0 默认模式确认、CK1 `uncovered>0`、CK3 `blocked` / `draft` 始终暂停 |

### 后端专用可选参数

| 参数 | 必填 | 说明 |
|---|---|---|
| `apiSource` | ❌ | `md:<path>` / `openapi:<path>` / `apifox`；只由后端轨消费（`mode=backend`，或 fullstack 的 Contract Resolver），`frontend` 忽略 |
| `moduleMapPath` | ❌ | 显式模块映射 JSON；只由后端轨消费（`mode=backend`，或 fullstack 的 Project Planner），`frontend` 忽略 |

- `fullstack` 缺 `designPath`：终止并提示改用 `mode=backend`，不静默降级。
- `fullstack` / `backend` 同时提供 `prdPath` 与 `projectSpecPath`：按用法歧义终止，要求只保留一个。
- 参数缺失时交互式询问。

---

## 运行环境

本技能只依赖本地文件读写与 Markdown 模板，不调用任何平台专有工具，输入为本地 PRD 与设计图文件，无需联网。

| 宿主能力 | 执行方式 |
|---|---|
| 提供子代理 / Agent 工具 | 各阶段派子代理并行生成（默认路径） |
| 不提供子代理工具 | 主会话按阶段顺序串行执行；阶段之间只加载该阶段的规则文件（见「SubAgent 上下文管理」），控制上下文体积 |

产物为 Markdown 文档，与宿主无关，可在任意环境中交接。

---

## 工作流程（fullstack 模式）

编排由主会话负责：按阶段派 subagent、在检查点停下、决定是否降级到单轨；不另设总控 agent。固定流水线：

```text
Scanner → Validator → Indexer（复用前端阶段 0/0.5/1）
→ Feature Facts（temp/feature-spec.json）
→ Project Planner ⏸CK0 → Contract Resolver ⏸CK1 → Contract Binder
→ Data Model Designer ⏸CK2 → Frontend Generator（读 bound index） / Backend Generator
→ Frontend Assembler（frontend/ 树，阶段 4.5）
→ Unified Reporter ⏸CK3 → Backend Assembler（backend/ 树，阶段 5.5）→ Fullstack Assembler
```

### 阶段表

| 阶段 | 执行者 | 主要输入 | 产物 | 关卡 |
|---|---|---|---|---|
| 0 输入归一化 | `agents/shared/spec-loader.md` | `prdPath` 或 `projectSpecPath` | `temp/prd.normalized.md`、`temp/conversion-report.json`、`temp/project-spec.json`（初稿/定稿） | 不可读/转换失败终止 |
| 0 Scanner | `agents/scanner.md`（复用前端阶段 0） | `designPath` | `temp/scanner-index.json` | — |
| 0.5 Validator | `agents/validator.md`（复用前端阶段 0.5） | `temp/scanner-index.json`、`prdPath`、`designPath` | `temp/validation-report.json` | 前端 P0 失败终止 |
| 1 Indexer | `agents/indexer.md`（复用前端阶段 1） | 模块索引、PRD、`apiDocPath` | `temp/indexer-enhanced.json` | — |
| 1 Feature Facts | `agents/shared/feature-fact-exporter.md` | `temp/indexer-enhanced.json`、`temp/validation-report.json` | `temp/feature-spec.json` | 必须在 Project Planner 之前 |
| 1 Project Planner | `agents/shared/project-planner.md` | `temp/project-spec.json`、`temp/feature-spec.json` | `temp/project-spec.json`（定稿） | ⏸CK0 |
| 2 Contract Resolver | `agents/shared/contract-resolver.md` | `temp/project-spec.json`、`temp/feature-spec.json`、API 文档 | `temp/contract.json`、`temp/contract/{moduleId}.json`、`temp/contract-gaps.json`、`temp/coverage-matrix.json` | ⏸CK1 |
| 2.5 Contract Binder | `agents/shared/contract-binder.md`（`scripts/fullstack/bind_contract.py`） | `temp/indexer-enhanced.json`、`temp/contract.json`、`temp/coverage-matrix.json` | `temp/frontend-bound-index.json` | 契约非法终止 |
| 3 Data Model Designer | `agents/shared/data-model-designer.md` | `temp/project-spec.json`、`temp/contract.json`、PRD 证据、`existingSchemaPath` | `temp/data-model.json`、`backend/2-data-model.md` | ⏸CK2 |
| 4 Frontend Generator | `agents/generator-module.md`（读 bound index） | `temp/frontend-bound-index.json` | `frontend/page-*.md`、`frontend/modal-*.md`；`frontend/index.md`、`frontend/1-dict-nav.md`、`frontend/2-approval-flow.md`、`frontend/9-gap-analysis.md` 是阶段 4.5 的产物，不在本阶段写；前端 Reconciler 属阶段 5 | 生成器自检 |
| 4 Backend Generator | `backend/agents/generator-module.md` | `temp/data-model.json`、`temp/contract/*` | `backend/3-backend-{moduleId}.md`、`temp/test-plan-parts/{moduleId}.md`；`backend/1-api-contract.md`、`backend/4-test-plan.md` 是阶段 5.5 的产物，不在本阶段写 | 生成器自检 |
| 4.5 Frontend Assembler | `agents/assembler.md`（`mode=fullstack`、`frontendDir=frontend/`） | `temp/indexer-enhanced.json`、`temp/validation-report.json`、`temp/feature-spec.json`、阶段 4 的 `frontend/page-*.md` / `frontend/modal-*.md` | `frontend/index.md`、`frontend/1-dict-nav.md`、`frontend/2-approval-flow.md`、`frontend/9-gap-analysis.md`；**不写**顶层 `index.md`、`0-validation-report.md`、`shared/*`，也不在 `frontend/` 内写 `feature-spec.json` | 必须早于阶段 5：`agents/reconciler.md` 的 R03 / R13–R15 以 `frontend/index.md` 为判定目标；`frontend/` 内不得出现 `readiness:` 行 |
| 5 双轨校验 | `agents/reconciler.md`、`backend/agents/validator.md`、`backend/agents/reconciler.md`、`agents/shared/unified-reporter.md` | 双轨产物 + `temp/*` 组装前事实（`shared/` 尚未落盘） | `temp/backend-validation-report.json`、`temp/backend-reconciler-report.json`、`temp/fullstack-cross-track.json`、`temp/fullstack-validation-report.json` | ⏸CK3 |
| 5.5 Backend Assembler | `backend/agents/assembler.md`（`layout=fullstack`） | `temp/project-spec.json`、`temp/contract.json`、`temp/data-model.json`、`temp/backend-validation-report.json`、`temp/backend-reconciler-report.json`、`temp/fullstack-validation-report.json`、`backend/3-backend-*.md` | `backend/index.md`、`backend/1-api-contract.md`、`backend/4-test-plan.md`、`backend/9-gap-analysis.md`；`backend/2-data-model.md` 由阶段 3 Data Model Designer 写出，本阶段只核对与补结构占位（`temp/data-model.json` 缺失时）；`backend/3-backend-{moduleId}.md` 同理由 Generator 写正文；**不写** `backend/0-backend-validation-report.md` 与 `backend/feature-specs/` | CK3 之后、统一组装之前：readiness 与 `index.md` 第 2 行取后端判定与统一报告中更严格的一档（统一值只会等于或严于后端判定） |
| 6 统一组装 | `agents/shared/fullstack-assembler.md` | 上述全部产物（`backend/` 树由阶段 5.5 写好、`frontend/` 树由阶段 4 + 4.5 写好，本阶段只复核） | `index.md`、`0-validation-report.md`、`shared/*.json`、`frontend/`、`backend/` | 组装后自检 |

`temp/` 下的路径一律相对 `<outputDir>`。fullstack 的前端阶段 0.5 只写 `temp/validation-report.json`，**不写**根 `0-validation-report.md`：`0-validation-report.md` 由 Fullstack Assembler 在 CK3 通过后按 Unified Reporter 的分段结构渲染；Unified Reporter 只产出 `temp/fullstack-validation-report.json`。最终布局见「输出布局与资产清单（fullstack 模式）」。

### 顺序规则

1. `frontend` 模式只执行 Scanner → Validator → Indexer → 前端 Generator / Reconciler / Assembler，不进入 Feature Facts 之后的步骤（不执行 Project Planner、Contract Resolver、Contract Binder、Data Model Designer、Unified Reporter、Fullstack Assembler）。
2. `fullstack` 的 Feature Fact Exporter 必须在 Project Planner 之前运行：页面动作、字段与按钮只存在于 `feature-spec`，Planner 与 Contract Resolver 都要读它。
3. 前端 Generator 必须在 Contract Binder 之后运行，且只读 `temp/frontend-bound-index.json` 获取端点与字段形状，不回头读 `contract.json`、不自行推断。
   阶段 4.5 前端 Assembler（`agents/assembler.md`，传 `mode=fullstack` + `frontendDir=frontend/`）必须晚于前端 Generator、早于阶段 5：
   fullstack 下 `agents/reconciler.md` 的 R03 与 R13–R15 以 `frontend/index.md` 为判定目标，索引未落盘时只能 BLOCK（重跑阶段 4.5），
   顶层 `index.md` 不是它的审查目标。
4. 后端 Generator 必须在 Data Model Designer 之后运行：表归属、列类型、字典与权限一律以 `temp/data-model.json` 为准。
5. 阶段 5.5 Backend Assembler 必须在 CK3 之后、阶段 6 之前运行：它调用后端子技能的
   [backend/agents/assembler.md](backend/agents/assembler.md)（`layout=fullstack`，`backendDir=backend/`），
   只写 `backend/` 树，不写交付根的 `index.md`、`0-validation-report.md`、`shared/*`；`backend/index.md`
   第 2 行 readiness 取后端判定与 `temp/fullstack-validation-report.json` 中更严格的一档（统一值只会等于或严于
   后端判定，因此它与顶层相等，见「输出布局」的 readiness 条目）。
   `backend/agents/reconciler.md` 在 fullstack 下**只在阶段 5 调用一次**（`assembled=false`）：阶段 5.5 晚于 CK3，
   组装后再复核只会覆盖一份没有消费者的报告；`backend/` 树落盘后的终检是阶段 6 的
   `scripts/fullstack/check_output.py`。单轨 `mode=backend`（`layout=single`）仍在组装前后各调用一次。
   阶段 6 的 Fullstack Assembler 对 `backend/` 只读复核，不代写后端文件。
   后端轨的 `backend/agents/validator.md` 与 `backend/agents/reconciler.md` 在同一上下文里执行，
   因此阶段 5 调用它们时也传 `layout=fullstack`（前端 `agents/reconciler.md` 对应传
   `mode=fullstack` + `frontendDir=frontend/`）；不传这些参数时两套 agents 一律按各自的 `single` /
   `frontend` 默认布局工作，单轨行为逐字不变。

补充（不改变上述五条）：Scanner 可先于 PRD 抽取启动，但 CK0 前两条输入必须汇合；数据模型可与前端生成并行（前端不读 L2），但 CK2 必须早于 CK3。

### 失败处理

| 情形 | 处理 |
|---|---|
| `temp/contract.json` 缺失、无法解析或结构非法 | **终止**：不进入 2.5，不写 `temp/frontend-bound-index.json`，提示重跑 Contract Resolver |
| 缺端点（页面动作在契约中找不到对应端点） | **不终止**：前端对应字段/按钮写 `[待确认: contract-missing-endpoint]`，存 `coverage-matrix` 的 `uncovered` 并记 gap，readiness 封顶 `draft` |
| 缺字段（仅 PRD 推断的 draft 契约） | **不终止**：受影响字段写 `[待确认: contract-draft]`，readiness 封顶 `draft`，仍须过 CK1 / CK3 |
| `frontend` 模式 | 完全不读、不产出契约相关文件（`contract.json`、`coverage-matrix.json`、`frontend-bound-index.json`），也不执行 2.5、数据模型与跨轨校验 |
| `mode=backend` 的任何失败 | 一律按 [backend/SKILL.md](backend/SKILL.md) 处理，根 `SKILL.md` 不另立规则 |
| 模块数超过 8 | CK0 提示可分批运行（`moduleName` 收窄或按模块子集多次执行），但不强制拆分、不改模块归属 |

---

## 工作流程（frontend 模式：v2 架构）

### 阶段 0：Scanner — 设计图扫描

> 参考 `references/scanner-rules.md` 获取完整解析规则。

**职责**：从设计图出发，建立**模块索引**。

**输入**：
- `designPath`: 设计图文档路径
- `moduleName`: 模块名称

**输出**：`temp/scanner-index.json`

**处理逻辑**：
1. 读取设计图文档，识别格式（HTML/ASCII/YAML/Markdown）
2. 提取页面清单
3. 对每个页面，提取模块列表（筛选区、列表区、表单区等）
4. 对每个模块，提取字段和按钮
5. 对每个页面，提取关联弹窗
6. 模块归一化（将模块名映射到标准类型）
7. 生成 prdKeyword（为每个字段/按钮生成 PRD 搜索关键词）

**输出结构**：
```json
{
  "moduleName": "开工管理",
  "pages": [
    {
      "pageId": "start-apply-list",
      "pageName": "开工申请列表页",
      "modules": [
        {
          "moduleId": "M1",
          "moduleName": "筛选查询区",
          "moduleType": "search",
          "fields": [
            {
              "label": "申请单号",
              "component": "Input",
              "prdKeyword": ["申请单号", "申请单", "单据编号"]
            }
          ],
          "buttons": [{"name": "查询"}]
        }
      ]
    }
  ]
}
```

---

### <HARD-GATE> 阶段 0.5：Validator — 设计图与 PRD 交叉验证

> 参考 `agents/validator.md` 获取完整验证规则。

**职责**：主动比对设计图和 PRD，检测页面、模块、字段的缺失和歧义。

**输入**：
- `scannerIndex`: Scanner 输出的模块索引
- `prdPath`: PRD 文档路径
- `designPath`: 设计图文档路径

**输出**：
- `temp/validation-report.json` — 验证报告（JSON 格式，供后续步骤使用）
- `outputDir/0-validation-report.md` — 用户可读的校验报告（Markdown 格式，**必须输出**）

**验证规则优先级**：

| 优先级 | 规则 | 失败处理 |
|--------|------|---------|
| P0 | V01 页面完整性、V02 模块完整性、V03 字段完整性、V04 按钮完整性 | **终止流程** |
| P1 | V11 一致性、V12 命名一致性、V13 字典完整性、V14 审批流完整性、V15 弹窗完整性 | 记录问题 |
| P2 | V21 字段描述完整性、V22 按钮描述完整性、V23 模块标题规范性 | 提示 |

**处理逻辑**：
1. 从 PRD 中提取页面/模块/字段/按钮清单
2. 与 Scanner 输出进行双向比对（PRD→Design 和 Design→PRD）
3. 执行 P0/P1/P2 三级验证
4. **MUST**：无论 P0 是否通过，都必须生成 `0-validation-report.md` 用户可读报告
5. P0 失败时：
   - 在 `0-validation-report.md` 中清晰列出所有 P0 问题（含位置、PRD 来源、修复建议）
   - **终止后续流程**（不进入 Indexer）
   - 等待用户确认修复或忽略后继续
6. P0 通过时：`0-validation-report.md` 显示"✅ 全部通过"，继续执行

**验证报告结构**：
```json
{
  "validationResult": "passed/failed",
  "summary": { "issuesFound": 5, "p0Issues": 2, "p1Issues": 3 },
  "blockingIssues": [...],
  "issues": [...],
  "prdOnly": { "pages": [], "modules": [], "fields": [] },
  "designOnly": { "pages": [], "modules": [], "fields": [] },
  "consistencyIssues": [...]
}
```

---

### 阶段 1：Indexer — 三源交叉索引

> **前置检查**：确认 `temp/validation-report.json` 存在且 `validationResult` 为 `passed`（或用户已确认忽略 P0 问题）。如未通过 P0 且未获用户确认，**拒绝继续执行**。

> 参考 `references/indexer-rules.md` 获取完整检索规则。

**职责**：将 Scanner 输出的模块索引与 PRD、API 文档进行交叉匹配。

**输入**：
- `scannerIndex`: Scanner 输出的模块索引
- `prdPath`: PRD 文档路径
- `apiDocPath`: API 文档路径（可选）

**输出**：`temp/indexer-enhanced.json`

**核心处理逻辑**：

#### PRD 检索（四轮搜索）

对每个字段依次执行：

| 轮次 | 搜索策略 | 搜索范围 |
|------|---------|---------|
| 第 1 轮 | 字段中文名精确匹配 | PRD 全文 |
| 第 2 轮 | 模糊匹配（去掉后缀） | PRD 全文 |
| 第 3 轮 | prdKeyword + 页面上下文 | 页面对应 PRD 章节 |
| 第 4 轮 | 通用规则检索 | 通用规则章节 |

#### API 检索（如有 apiDocPath）

- 用字段英文名精确匹配 API 字段
- 用字段中文名匹配 API 说明文字
- 用 prdKeyword 匹配 API 参数说明

#### 输出结构

```json
{
  "pages": [
    {
      "pageId": "start-apply-list",
      "prdChapter": "5.1.5.2",
      "prdAnchor": "#5152-开工申请列表",
      "modules": [
        {
          "moduleId": "M1",
          "fields": [
            {
              "label": "申请单号",
              "component": "Input",
              "prd": {
                "fieldName": "applyNo",
                "section": "5.1.5.2",
                "anchor": "#5152-开工申请列表 - 查询条件",
                "rules": {
                  "required": "N",
                  "readonly": "N",
                  "maxLength": 64
                },
                "confidence": "high"
              },
              "api": {
                "apiFieldName": "applyNo",
                "apiType": "String",
                "endpoint": "POST /api/pm3/start-apply/list",
                "confidence": "high"
              }
            }
          ]
        }
      ]
    }
  ],
  "gapAnalysis": {
    "prdUnmatched": [...],
    "apiUnmatched": [...]
  }
}
```

#### 置信度阈值与重试机制

**置信度阈值**：

| 等级 | 条件 | 处理 |
|------|------|------|
| 高（≥80% high） | 大部分字段 confidence = "high" | 直接继续 |
| 中（50%-80%） | 部分 high，部分 low | 提示用户，询问是否继续 |
| 低（<50% high） | 大部分 confidence = "low"/"unmatched" | **自动重试** |

**重试策略**（最多 3 次）：

1. **第 1 次重试**：扩大搜索范围
   - 第 1 轮从"精确匹配"降级为"模糊匹配"
   - 增加同义词扩展

2. **第 2 次重试**：换搜索角度
   - 用页面名称而非字段名搜索
   - 搜索 PRD 的"字段说明"/"补充规则"等非标准章节

3. **第 3 次失败**：降级到 PRD 驱动模式
   - 以 PRD 章节结构为骨架
   - 标注"设计图解析失败，以下字段基于 PRD 推断"
   - 将所有 low/unmatched 字段加入缝隙清单

**SubAgent 上下文管理**：

当 references 文件过长时，按阶段分批加载：
- Scanner 阶段：只加载 `references/scanner-rules.md`
- Validator 阶段：只加载 `agents/validator.md`
- Indexer 阶段：只加载 `references/indexer-rules.md` 的检索策略（§1-5）
- Generator 阶段：只加载 `references/output-templates.md`
- Reconciler 阶段：只加载 `agents/reconciler.md`

---

### 阶段 2：并行 Generator — 模块级生成

各 SubAgent 生成内容时，必须遵循 `references/output-templates.md` 中的模板格式。

#### Generator-Module（页面详情生成器）

> 使用模板：`references/output-templates.md` §1

**职责**：为每个页面生成独立的详情文件 `page-{pageId}.md`。

**核心要求**：
1. **设计图完整嵌入（格式感知）**：每个模块章节必须嵌入完整的设计图内容，不能只给文件链接。嵌入格式根据 `designFormat` 决定：
   - `HTML` → ` ```html ` 代码块
   - `YAML` → ` ```yaml ` 代码块
   - `ASCII/Markdown` → ` ```text ` 代码块
2. **内容提取规则**：
   - 从设计图文档中提取对应模块的内容片段
   - 保持原格式，包括注释、缩进、样式
   - 在片段开头添加注释说明来源文件和行号
3. **模板变量**：
   - `{designSnippet}`：完整的内容片段（通用，替代原 `{designYamlContent}`）
   - `{designFormat}`：设计图格式（HTML/YAML/ASCII/Markdown）
   - `{designFileName}`：设计图文件名
   - `{startLine}` / `{endLine}`：对应行号范围
   - `{wireframe}`：`render_wireframe.py --width 72` 对 `{designSnippet}` 的 stdout，放在
     「设计图结构」之前供人工核对；**只允许脚本生成**，仅 YAML 格式产出，
     `check_output.py` 会重跑渲染器逐字比对
4. **模块导航 + 页面关系图**：每个 `page-*.md` 必须包含：
   - `## 模块导航`：本页所有模块的锚点跳转表
   - `## 页面关系图`：mermaid 图展示本页与其他页面的跳转关系 + 跳转关系说明表

**输出结构**：
```markdown
# {pageName}

> 返回：[主文档索引](./index.md#页面索引) | PRD 源章节：[章节名]({prdPath}#{prdAnchor})

## 页面概览
| 项 | 值 |
|---|---|
| 页面类型 | {pageType} |
| 路由 | {route} |
| PRD 章节 | [章节名]({prdPath}#{prdAnchor}) |

## 模块 M1：{moduleName}
> 设计图：[{designPath}#L15-L28]({designPath}#L15-L28) | PRD：[{prdPath}#5152]({prdPath}#5152)

### 字段清单
| 字段名 (API) | 中文名 | 组件 | 必填 | 只读 | 精度/格式 | PRD 说明 |
|-------------|-------|------|------|------|----------|---------|
| applyNo | 申请单号 | Input | N | N | 文本 | [PRD]({prdPath}#anchor)：支持模糊搜索 |
```

#### Generator-Dict-Nav

> 使用模板：`references/output-templates.md` §3

**职责**：生成字典速查表和需求导航地图，输出 `1-dict-nav.md`。

#### Generator-Approval

> 使用模板：`references/output-templates.md` §3

**职责**：生成审批流专题，输出 `2-approval-flow.md`（如有审批流）。

#### Generator-Modal

> 使用模板：`references/output-templates.md` §2

**职责**：为每个弹窗生成独立的详情文件 `modal-{modalId}.md`。

---

### <HARD-GATE> 阶段 2.5：Reconciler 产物审查

> 在 Generator 完成后、用户确认前执行。替代原有的简单文件列表确认。

> 参考 `agents/reconciler.md` 获取完整审查规则。

**职责**：对 Generator 输出的所有 `page-*.md` / `modal-*.md` / `index.md` 进行机械式完整性审查。

**输入**：
- `scanner-index.json`（对账基准）
- `indexer-enhanced.json`（PRD/API 索引）
- `validation-report.json`（已知问题）
- 所有 `page-*.md` / `modal-*.md` / `index.md`

**输出**：
- `temp/reconciler-report.json` — 机器可读审查报告
- 控制台摘要

**4 层 15 项审查规则**：

| 层级 | 规则 | 检查内容 | 级别 |
|------|------|---------|------|
| 文件级 | R01-R03 | 文件存在性（page/modal/index） | BLOCK/WARN |
| 模块级 | R04-R07 | 模块覆盖率 + 数量匹配 + **模块导航** + **页面关系图** | BLOCK/WARN |
| 字段级 | R08-R09 | 字段名匹配（防乱码）+ PRD 链接覆盖 | BLOCK/WARN |
| 内容级 | R10-R15 | API 路径 + 表格列数 + 特别强调 + **index.md 专属**（mermaid/快速导航/API概览） | WARN |

**决策逻辑**：
- BLOCK > 0 → 暂停，等待修复/查看/强制继续
- 仅 WARN → 建议修复，确认后继续
- 全部通过 → 直接进入 Assembler

---

### 阶段 3：Assembler — 组装 + 缝隙检测

> 参考 `agents/assembler.md` 获取完整组装规则。

**职责**：合并所有生成的文档片段，输出完整文档集。

**输入**：
- `enhancedIndex`: Indexer 输出的增强索引
- `generatedFiles`: 所有 Generator 生成的子文件路径
- `outputDir`: 输出目录
- `validationReport`: `temp/validation-report.json`（来自阶段 0.5）

**输出**：
- `0-validation-report.md` — **用户可读校验报告（排序第一，必须输出）**
- `index.md` — 主索引文件
- `1-dict-nav.md` — 字典速查表 + 需求导航
- `2-approval-flow.md` — 审批流专题（如有）
- `page-*.md` — 页面详情（每页一个）
- `modal-*.md` — 弹窗详情（每弹窗一个）
- `9-gap-analysis.md` — 信息缝隙清单
- `feature-spec.json` — 模块级共享事实（供后端 skill 消费）

**组装步骤**：
1. 生成所有页面/弹窗子文件
2. 生成 `index.md` 主索引
3. **生成 `0-validation-report.md`**：将 `validationReport` 转换为用户可读的 Markdown 表格（含摘要、P0/P1/P2 问题清单、缝隙清单）
4. 生成 `9-gap-analysis.md`（合并缝隙检测 + validationReport 中的 consistencyIssues）

**缝隙检测逻辑**：
- 扫描所有 `prd.confidence = "low"` 或 `"unmatched"` 的字段 → PRD 未明确
- 扫描所有 `api = null` 的字段 → API 未定义
- 扫描同一字段在不同章节的矛盾描述 → PRD 矛盾

---

## 输出布局与资产清单（fullstack 模式）

### 输出布局

```text
{outputDir}/
├── index.md                          # 全栈总索引：范围、readiness、双轨链接、共享事实
├── 0-validation-report.md            # 统一校验报告（前端 R + 后端 B + 跨轨 X）
├── shared/
│   ├── feature-spec.json             # L0 页面侧事实投影
│   ├── project-spec.json             # L0 模块侧事实
│   ├── contract.json                 # L1 接口契约
│   ├── coverage-matrix.json          # 页面动作 → 端点覆盖
│   ├── data-model.json               # L2 数据模型
│   └── validation-report.json        # 统一校验结果（readiness/counts/findings）
├── frontend/
│   ├── index.md                      # 前端索引（不写 readiness 行）
│   ├── 1-dict-nav.md
│   ├── 2-approval-flow.md
│   ├── page-*.md
│   ├── modal-*.md
│   └── 9-gap-analysis.md
└── backend/
    ├── index.md
    ├── 1-api-contract.md
    ├── 2-data-model.md
    ├── 3-backend-{moduleId}.md
    ├── 4-test-plan.md
    └── 9-gap-analysis.md
```

- 必需/条件文件集合、顶层 `index.md` 前三行格式、`shared/` 六个 JSON 的复制来源、`temp/` → 交付目录的写入顺序与链接口径：见 [fullstack-output](references/shared/fullstack-output.md)。
- readiness 只有一条口径：顶层 `index.md` 第 2 行写**统一** readiness（唯一交付门禁），`backend/index.md` 第 2 行由阶段 5.5 写后端判定与统一值中更严格的一档，`frontend/index.md` 不得出现 `readiness:` 行。Unified Reporter 的取值门禁与单调性自检（[unified-reporter](agents/shared/unified-reporter.md) 就绪度第 1–3 / 8 行）保证统一值只会**等于或严于**后端判定，因此两行的取值相同；不存在「统一比后端更宽松」的反向情形，也不设「重跑后端 Assembler」的循环（阶段 5.5 晚于 CK3，重跑读到的仍是同一份定稿报告）。阶段 6 复核若仍发现两者不等（报告被外部改写或流水线不完整）→ 记差异并**停止交付**，不改写任何索引，这是防御性分支、不是常规路径。
- 单轨模式不套用本布局：`frontend` 见下方「输出文档结构（frontend 模式）」；`backend` 见 [backend/SKILL.md](backend/SKILL.md)。

### 资产清单

| 资产 | 路径 | 用途 |
|---|---|---|
| 输出布局与写入契约 | [fullstack-output](references/shared/fullstack-output.md) | 目录树、文件集合、索引行格式、复制来源、写入顺序 |
| L0 输入归一化 | [spec-loader](agents/shared/spec-loader.md) | PRD 归一化 + `project-spec` 初稿/定稿 |
| 模块地图 | [project-planner](agents/shared/project-planner.md) | 模块边界与 CK0 |
| 页面事实导出 | [feature-fact-exporter](agents/shared/feature-fact-exporter.md) | `temp/feature-spec.json`（先于 Planner） |
| 接口契约 | [contract-resolver](agents/shared/contract-resolver.md) | `contract.json`、`coverage-matrix.json` 与 CK1 |
| 契约绑定 | [contract-binder](agents/shared/contract-binder.md) | `temp/frontend-bound-index.json` |
| 数据模型 | [data-model-designer](agents/shared/data-model-designer.md) | `data-model.json` 与 CK2 |
| 前端组装（阶段 4.5） | [frontend-assembler](agents/assembler.md) | fullstack 下写 `frontend/` 树（`mode=fullstack`、`frontendDir=frontend/`）：`frontend/index.md` 无 `readiness:` 行，不写顶层 `index.md` / `0-validation-report.md` / `shared/` |
| 统一校验 | [unified-reporter](agents/shared/unified-reporter.md) | 统一报告、readiness 与 CK3 |
| 统一组装 | [fullstack-assembler](agents/shared/fullstack-assembler.md) | 顶层索引、`shared/` 与双轨复核 |
| 后端组装（阶段 5.5） | [backend-assembler](backend/agents/assembler.md) | fullstack 下写 `backend/` 树（`layout=fullstack`），跳过 `0-backend-validation-report.md` 与 `feature-specs/` |
| 后端规则 | [backend/SKILL.md](backend/SKILL.md) | `mode=backend` 全流程与其 CK0–CK3 |
| L0 分工 | [l0-facts](references/shared/l0-facts.md) | `feature-spec` 与 `project-spec` 的域边界 |
| 覆盖矩阵 schema | [coverage-matrix-schema](references/shared/coverage-matrix-schema.md) | CK1 展示与 X01 证据 |
| 绑定索引 schema | [frontend-bound-index](references/shared/frontend-bound-index.md) | 前端生成唯一 API 形状入口 |
| 跨轨规则 | [cross-track-rules](references/shared/cross-track-rules.md) | X01–X04 与 CK3 结论 |

确定性脚本按反引号路径引用、**不做成 Markdown 链接**（本表的链接列只登记 agent / reference 文档，脚本沿用上表 `bind_contract.py` 的写法）：三个脚本均已落地——`scripts/fullstack/bind_contract.py`（阶段 2.5 绑定）、`scripts/fullstack/validate_cross_track.py`（阶段 5 跨轨 X01–X04，默认读写 `temp/` 下的组装前位置）、`scripts/fullstack/check_output.py`（阶段 6 组装后交付检查）。调用口径见 [unified-reporter](agents/shared/unified-reporter.md) 与 [fullstack-assembler](agents/shared/fullstack-assembler.md)。

---

## 输出文档结构（frontend 模式：v2 布局）

> 本节只描述 `mode=frontend` 的旧前端布局。`mode=fullstack` 使用分层布局，见「输出布局与资产清单（fullstack 模式）」与 [fullstack-output](references/shared/fullstack-output.md)；`mode=backend` 见 [backend/SKILL.md](backend/SKILL.md)。

```
{outputDir}/
├── 0-validation-report.md      # 校验报告（用户可读，排序第一，必须输出）
├── index.md                    # 主索引文件（页面关系图 + 快速导航 + API 概览）
├── 1-dict-nav.md               # 字典速查表 + 需求导航
├── 2-approval-flow.md          # 审批流专题（如有）
├── page-start-apply-list.md    # 列表页详情（含接口定义）
├── page-start-apply-form.md    # 表单页详情（含接口定义）
├── page-start-apply-detail.md  # 详情页详情
├── page-start-apply-approval.md # 审批页详情
├── modal-delete-confirm.md     # 删除确认弹窗
├── modal-select-project.md     # 选择项目弹窗
├── 9-gap-analysis.md           # 信息缝隙清单
└── feature-spec.json           # 模块级共享事实（schemaVersion 1.0，供后端 skill 消费）
```

---

## 输出文档特点

### 1. 主索引文件轻薄但完整

- 页面关系图（mermaid）展示页面跳转关系
- 快速导航索引所有页面/弹窗
- API 接口概览（含完整参数和 TypeScript 类型定义）
- 字典/审批流/缝隙清单摘要
- 共享事实：feature-spec.json

### 2. 设计图完整嵌入（v1.1 新增）

**修订前**：每个模块只给出设计图文件链接和行号（如 `机会管理 - 列表.yaml#L20-L68`）

**修订后**：每个模块章节**嵌入完整的设计图内容**，实现「文档即设计图」：

```markdown
## 模块 M1：筛选查询区

> PRD：[4.1.2.1.1](...) | 设计图来源：`机会管理 - 列表.yaml`

### 设计图结构（完整内容）

```yaml
# 筛选查询区 - 设计图完整内容
- type: search-form
  props:
    layout: inline
  items:
    - name: 申请单号
      type: input
      width: 200
    # ... 完整字段列表
  actions:
    - label: 查询
      type: button
```

### 字段清单
...
```

**HTML 格式示例**：

```markdown
### 设计图结构（完整内容）

```html
<!-- 搜索筛选区 -->
<div class="search-area">
  <div class="search-item">
    <label>国家</label>
    <select>...</select>
  </div>
</div>
```
```

**优势**：
- ✅ 开发者无需跳转到设计图文件
- ✅ 字段定义、样式、选项一目了然
- ✅ 阅读体验流畅，开发效率提升 100%

### 2. 子文件独立

每个页面/弹窗独立成文，开发者只需看自己负责的部分。

### 3. PRD 锚点直达

每个字段都有 `[PRD]()` 链接，一键跳转到源文档对应章节。

### 4. 模块粒度清晰

每个模块独立成节，边界清晰，不混淆。

### 5. 缝隙清单独立

所有未明确的信息集中管理，方便与产品确认。

### 6. 设计图引用精确

每个模块标注设计图文件名 + 行号范围，复杂模块嵌入 YAML 片段。

---

## 注意事项

- 审批流使用 MindWord 格式，页面跳转使用 Mermaid 格式
- 弹窗必须包含完整的来源描述，方便追踪调用链
- 字段精度描述必须与附录一致，不一致时在「特别强调」中标注
- 所有外部链接使用相对路径
- 按钮名称必须与 PRD 原文一致
- API 类型定义必须与后端确认一致

---

## v2 架构优势

| 优势 | 说明 |
|------|------|
| **减少遗漏** | 从设计图出发，先识别"有什么"，再找 PRD 说明，避免跳过设计图中有但 PRD 未明确的内容 |
| **快速定位** | 每个字段都有 PRD 锚点链接，无需全文搜索 |
| **模块清晰** | 按模块组织输出，符合开发者阅读习惯 |
| **缝隙可追踪** | 独立的缝隙清单文件，方便与产品确认 |
| **文件轻量化** | 多文件结构，每个文件只关注一个页面/弹窗，阅读和编辑都更方便 |
| **API 完整** | 含完整参数定义和 TypeScript 类型，前端可直接使用 |
| **页面关系可视化** | mermaid 图展示页面跳转关系，新人快速上手 |
| **设计图可追溯** | 文件名 + 行号 + 内容片段（支持 HTML/YAML/ASCII/Markdown），精确定位设计图位置 |
