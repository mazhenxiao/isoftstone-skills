---
name: generate-backend-guide
description: |
  从 PRD（.md/.docx）或已定稿的 project-spec.json 生成后端交付物：接口契约、数据模型 DDL、
  模块级后端实现指南与测试计划；默认技术栈 ruoyi-mp（RuoYi 风格 + Spring Boot 3 +
  MyBatis-Plus + MySQL 8）。一次读取整份 PRD，发现模块后按模块 fan-out；与 generate-prd-guide
  （前端）通过 feature-spec.json 共享同一份需求事实。

  触发词：后端开发指南、接口契约、数据模型 DDL、backend guide、API contract、PRD to backend。

  边界：只产出 DDL、SQL、方法签名、注解与实现说明，不生成可编译业务源码。
arguments: prdPath projectSpecPath outputDir version projectName moduleName designPath apiDocPath apiSource featureSpecDir moduleMapPath existingSchemaPath migrationDate stack conventionsPath strict
argument-hint: [prdPath=...] [projectSpecPath=...] outputDir=... version=... [projectName=...] [moduleName=...] [designPath=...] [apiDocPath=...] [apiSource=...] [featureSpecDir=...] [moduleMapPath=...] [existingSchemaPath=...] [migrationDate=YYYY-MM-DD] [stack=ruoyi-mp] [conventionsPath=...] [strict=true]
compatibility: 本地 PRD（.md/.docx）或已定稿的 project-spec.json；.docx 转换依赖同机安装的 doc-to-markdown 技能；不要求联网与数据库
---

# generate-backend-guide

项目级后端开发指南生成器。输入一份 PRD（整项目），输出**接口契约 + 数据模型 + 模块级后端实现指南 + 测试计划**。

- 一份需求事实（`feature-spec.json` / `project-spec.json`）驱动前后端，字段名、枚举、必填性只有一个真相源。
- 每条产出都能追溯到 PRD / API 文档 / 设计图，或明确标记 `[待确认]`。
- 只产出 DDL、SQL、方法签名、注解与实现说明，**不产出可编译的完整后端代码**。

## 参数

### 核心参数

| 参数 | 必填 | 说明 |
|---|---|---|
| `prdPath` | ◐ | PRD 路径（`.md`/`.docx`）；与 `projectSpecPath` 二选一 |
| `projectSpecPath` | ◐ | 已定稿的最终 `project-spec.json`；没有 PRD 时用它启动，文件原样落盘、不重新序列化 |
| `outputDir` | ✅ | 输出目录 |
| `version` | ✅ | 版本号 |
| `stack` | ❌ | 技术栈 profile：内置名（`ruoyi-mp`）或本地 Markdown 路径；默认 `ruoyi-mp` |
| `projectName` | ❌ | 项目名；缺省取 PRD 标题 |

### 可选/高级参数

| 参数 | 必填 | 说明 |
|---|---|---|
| `moduleName` | ❌ | 单模块局部交付；必须命中 `project-spec.modules[].moduleId` 或 `.moduleName`，不命中则在 Project Planner 之后终止并列出可用模块。只收窄 Indexer / Generator / Validator 的指南工作与 Reconciler / Assembler 的交付范围；Project Planner、Contract Resolver、Data Model Designer 仍产出全项目事实 |
| `designPath` | ❌ | 设计说明：本地 `.md` 文件或目录（**目录递归只取 `*.md`**，其他格式忽略并记一条 `low-confidence` gap）。只以 `gaps` 候选形式提供页面/菜单名（CK0 确认后才可入 `pages`）与字段中文名，**不用于**权限、类型或业务规则 |
| `apiDocPath` | ❌ | OpenAPI JSON/YAML 或 Markdown 接口文档 |
| `apiSource` | ❌ | `md:<path>` / `openapi:<path>` / `apifox`；`apifox` 需要宿主 Apifox MCP，未配置时在 Contract Resolver 前终止 |
| `featureSpecDir` | ❌ | 前端 skill 导出的模块级 `feature-spec.json` 目录 |
| `moduleMapPath` | ❌ | 显式模块映射 JSON，模块发现歧义时使用 |
| `existingSchemaPath` | ❌ | 已有 `schema.sql`，用于识别复用表 |
| `migrationDate` | ❌ | 迁移文件日期，`YYYY-MM-DD`；提供时校验格式并逐字用于 `docker/mysql-migrate/{migrationDate 或 YYYY-MM-DD}-{topic}.sql`，缺省时写**字面占位** `{YYYY-MM-DD}` 而非运行当天日期，使重跑逐字节一致 |
| `conventionsPath` | ❌ | 项目后端规范；覆盖/补充 profile |
| `strict` | ❌ | 默认 `true`；P0 缺口存在时暂停等待确认 |

参数缺失时交互式询问。`prdPath` 与 `projectSpecPath` 都缺时终止；两者**同时提供**时按用法歧义终止：
列出两个来源，要求用户只保留一个，不自行择一。

> `projectSpecPath` 是「无 PRD 启动」的正式入口：Spec Loader 校验其键集（六个顶层键、`source` 三键、
> 模块九键、`shared` 四键、`gaps` 条目四必有键）后**逐字节**写入 `temp/project-spec.json`，不重算 `source`；
> 下游遇到 `source.normalizedPath: null`（projectSpec 模式，未使用 `prdPath`）不终止，改为记 `low-confidence` gap 或 `[待确认]`；PRD 模式（使用了 `prdPath`）缺归一化 md 仍终止。
> `moduleName` 只收窄交付范围，不改写任何事实文件；`designPath` 只以 `gaps` 候选形式提供页面/菜单名（CK0 确认后才入 `pages`）与字段中文名。

> `stack` 既接受内置 profile 名（当前内置 `ruoyi-mp`，见 `references/stacks/ruoyi-mp.md`），也接受一个 Markdown profile 路径（测试用示例：`fixtures/stacks/plain-spring.md`）。profile 决定包结构、Controller 返回类型、分页类型、权限注解、ID/审计/逻辑删除与数据范围写法；与各 agent、模板里的 ruoyi-mp 默认值冲突时以 profile 为准，阶段顺序与校验规则不变。`conventionsPath` 的规则优先级高于 profile，但不得与本技能的安全边界冲突。

## 运行环境

只依赖本地文件读写与宿主 Agent 工具，不需要联网、不需要数据库、不启动服务。

| 宿主能力 | 执行方式 |
|---|---|
| 提供子代理 / Agent 工具 | 各阶段派子代理；模块级阶段并发上限 4（默认路径） |
| 不提供子代理工具 | 主会话按阶段串行执行，阶段之间只加载该阶段的 agent 与 reference |

产物为 Markdown 与 JSON，与宿主无关，可交接给任意环境。

## 工作流程

```text
Spec Loader → Project Planner ⏸CK0 → Contract Resolver ⏸CK1 → Data Model Designer ⏸CK2
          → Backend Indexer ×N → Backend Generator ×N → Backend Validator ⏸CK3
          → Reconciler → Assembler
```

`⏸` 表示人工检查点，`strict=true`（默认）时必须等待用户确认或输入明确的「继续」口令。

| 阶段 | 负责文件 | 产物 |
|---|---|---|
| Spec Loader | `agents/spec-loader.md` | `temp/project-spec.json`（PRD 模式为事实初稿，projectSpec 模式为逐字节副本）；PRD 模式另写 `temp/prd.normalized.md`、`temp/prd-conversion-report.json` |
| Project Planner | `agents/project-planner.md` | `temp/project-spec.json`（模块地图、共享项） |
| Contract Resolver | `agents/contract-resolver.md` | `temp/contract.json`、`temp/contract/{moduleId}.json`、`temp/contract-gaps.json` |
| Data Model Designer | `agents/data-model-designer.md` | `temp/data-model.json`、`2-data-model.md` |
| Backend Indexer | `agents/backend-indexer.md` | `temp/backend-index/{moduleId}.json` |
| Backend Generator | `agents/generator-module.md` | `3-backend-{moduleId}.md`、`temp/test-plan-parts/{moduleId}.md` |
| Backend Validator | `agents/validator.md` | `temp/backend-validation-report.json`（被 fullstack 驱动时传 `layout=fullstack`，指南扫描根为 `backend/`） |
| Reconciler | `agents/reconciler.md` | `temp/backend-reconciler-report.json`（同上，`layout=fullstack` 时索引目标是 `backend/index.md`） |
| Assembler | `agents/assembler.md` | 最终输出目录；被父级 fullstack 流水线调用时（`layout=fullstack`）即根技能的阶段 5.5 |

阶段职责的规则文件：`references/spec-extraction.md`、`references/project-spec-schema.md`、`references/contract-schema.md`、`references/backend-validation-rules.md`、`references/output-templates.md`、`references/feature-spec-compat.md`、`references/stacks/ruoyi-mp.md`。

阶段顺序不变：Reconciler 先在 Assembler 之前跑一次（`assembled=false`），Assembler 写完全部最终文件后主会话再以 `assembled=true` **调用一次**，复核最终文件与 `index.md` 链接是否齐全，复核 `BLOCK` 即不交付（见 `agents/reconciler.md`「运行时机」）。

## 检查点

| 检查点 | 位置 | 必须展示 |
|---|---|---|
| CK0 | Project Planner 之后 | 模块地图（模块清单、模块归属的实体/字典/权限、共享项、低置信度项、依赖关系） |
| CK1 | Contract Resolver 之后 | 端点分片（每模块端点数、共享端点数）、未归属端点数、`draft` 比例、缺口数 |
| CK2 | Data Model Designer 之后 | 新表/复用表清单、ER 图、字典清单、权限点清单、跨模块依赖、缺口 |
| CK3 | Backend Validator 之后 | 校验结论（P0/P1/P2 计数）、`readiness: ready\|draft\|blocked`、阻塞项与修复建议 |

`strict=true` 时，检查点出现 P0 缺口必须暂停并等待确认；用户可选择修复、查看明细或强制继续。
强制继续**不降级** readiness：P0 仍得 `readiness=blocked`（与 `agents/validator.md` 一致），
强制继续的决定写入 `9-gap-analysis.md`。

## 子代理上下文管理

- 每个阶段只加载该阶段的 agent 与 reference，不把其他阶段规则塞进上下文。
- 模块级阶段（Backend Indexer、Backend Generator）按模块派子代理，**并发上限 4**。
- 主会话只汇总各子代理的 **JSON 摘要**（模块 ID、产物路径、P0/P1 计数、缺口 ID），不持有全部模块正文。
- 子代理之间不直接对话；跨阶段数据一律落 `temp/` 下的 JSON 文件，由下一阶段按需读取。
- 单模块上下文超限时，按「库表 → 端点 → 业务规则 → 测试」分块读 PRD 对应章节，不整篇重读。

## 失败处理、幂等与重跑

| 场景 | 处理 |
|---|---|
| docx 转换失败/乱码/丢字 | 终止；展示 `doc-to-markdown` 报告；给出重存/OCR 建议 |
| PRD 不可读/为空 | 终止，提示路径 |
| `projectSpecPath` 非法/缺必需键/`source` 缺三键 | 终止，要求给出修正后的最终 project-spec；不回退到 PRD 抽取 |
| 归一化 md 缺失（PRD 模式：本次运行使用了 `prdPath`） | 终止，提示检查 `outputDir/temp`；不猜通过 |
| 归一化 md 缺失 / `source.normalizedPath` 为 `null`（projectSpec 模式：未使用 `prdPath`，即使 `normalizedPath` 非 `null`） | 不终止；本会取自 PRD 的事实记 `low-confidence` gap 或 `[待确认]`，readiness 至多 `draft` |
| `designPath` 不可读/只含不支持的格式 | 不终止；记一条 `low-confidence` gap，继续其余阶段 |
| 模块发现置信度低 | 进入 CK0，要求用户确认或提供 `moduleMapPath` |
| 无 API 文档 | draft 模式，生成候选契约，缺口写入 `9-gap-analysis.md` |
| API 文档格式无法识别 | 终止并列出支持的格式 |
| 端点无法归属模块 | 进入 `unassigned`，CK1 要求确认 |
| `moduleName` 未命中模块 | Project Planner 之后终止，列出可用 `moduleId` / `moduleName`；不写半套交付 |
| `prdPath` 与 `projectSpecPath` 同时提供 | 用法歧义终止：列出两个来源，要求用户只保留一个；不自行择一 |
| 表/字典/权限重复或冲突 | B17/B18/B19 P0，终止 |
| 模块依赖成环 | B20 P0，终止 |
| P0 校验失败 | 暂停，等待修复 / 查看 / 强制继续 |
| `featureSpec` 版本不兼容 | 终止，提示重新导出 |
| 输入哈希变化 | 警告，建议重跑前端 skill |
| 重跑 | 覆盖输出，保留 `temp/`；文件顺序稳定。逐字节对比时**忽略** `index.md` 第 3 行元数据里的 `generatedAt` 与 `contract.source.resolvedAt`，其余字节必须一致；`generatedAt` 是最终文档里唯一的时间戳 |
| 断点续跑 | 不支持；重跑覆盖输出，保留 `temp/` 事实文件 |

## 安全边界

- 不连接数据库、不执行 SQL、不启动服务；DDL/SQL 只作为文档内容输出。
- 不读取 `.env`、密钥、凭据；不上传 PRD / 设计图 / 接口文档到任何第三方。
- docx → md 转换只在本地进行；图片 base64 只写入本地 md，超大文档提示体积风险而不截断内容。
- 生成的表、字段、枚举、权限点必须有来源或标记 `[待确认]`，不得发明。
- 输出中的路径保持相对路径，避免泄露本机绝对路径；时间戳只出现在元数据。
- 出现未白名单的 `${}` 拼接时标红并说明（白名单只含数据权限片段）。

## 输出文档结构

```text
{outputDir}/
├── 0-backend-validation-report.md   # 校验报告，排序第一
├── index.md                         # 项目地图 + 模块清单 + API/ER 概览 + readiness
├── 1-api-contract.md                # 全项目契约，按模块分组
├── 2-data-model.md                  # 全项目 ER + DDL + 复用表 + 字典/权限种子
├── 3-backend-{moduleId}.md          # 每个模块一份；单模块模式只写目标模块
├── 4-test-plan.md                   # 项目 + 模块测试计划（单模块模式只含目标模块段）
├── 9-gap-analysis.md                # 缺口清单
└── feature-specs/                   # 可选：模块级 feature-spec 副本
```

`index.md` 顶部必须显示 `readiness`（取值 `ready`、`draft`、`blocked`）：

```text
readiness: draft
```

- **被父级 fullstack 流水线驱动时**（根技能传 `layout=fullstack` + `backendDir=backend/`）：上图整体下沉
  一层到 `{outputDir}/backend/`，即 `backend/index.md`、`backend/1-api-contract.md`、
  `backend/2-data-model.md`、`backend/3-backend-{moduleId}.md`、`backend/4-test-plan.md`、
  `backend/9-gap-analysis.md`；**跳过 `0-backend-validation-report.md`**（统一校验报告是交付根的
  `0-validation-report.md`）与 `feature-specs/` 副本（共享事实是交付根的 `shared/feature-spec.json`）。
  `index.md` 第 2 行 readiness 规则不变（`backend/index.md` 同样必须写）。口径见
  [assembler](agents/assembler.md)「布局（layout）」。
- 上表描述的是**默认单轨**（`layout=single`）布局：`mode=backend` 下 `outputDir` 就是本技能的交付根，
  产物平铺在其根，`backend/` 只是子技能的目录名、不是输出层；fullstack 的 `outputDir/backend/` 是
  交付树里的产物子目录，两者不要混。

重跑时文件顺序稳定、内容确定；除元数据外不写入生成时间。

## 资产清单

阶段子代理（每个文件必须含 `## 输入`、`## 输出`，以及 `## 职责` 或 `## 任务`）：

- [spec-loader](agents/spec-loader.md)
- [project-planner](agents/project-planner.md)
- [contract-resolver](agents/contract-resolver.md)
- [data-model-designer](agents/data-model-designer.md)
- [backend-indexer](agents/backend-indexer.md)
- [generator-module](agents/generator-module.md)
- [validator](agents/validator.md)
- [reconciler](agents/reconciler.md)
- [assembler](agents/assembler.md)

规则与 schema 参考：

- [spec-extraction](references/spec-extraction.md)
- [project-spec-schema](references/project-spec-schema.md)
- [contract-schema](references/contract-schema.md)
- [feature-spec-compat](references/feature-spec-compat.md)
- [backend-validation-rules](references/backend-validation-rules.md)
- [output-templates](references/output-templates.md)
- [ruoyi-mp profile](references/stacks/ruoyi-mp.md)
- [plain-spring profile](fixtures/stacks/plain-spring.md)
- [api-sources](references/api-sources.md)

校验脚本：

- [validate_artifacts](scripts/validate_artifacts.py)

## 资产自检

结构门禁由本地脚本完成（front matter、agent 章节、相对链接、`json` 围栏可解析、无绝对 home 路径）。
以下命令都在技能根目录执行：

```text
python3 scripts/check_skill_assets.py --root .
```

单元测试：

```text
python3 -m unittest discover -s tests -v
```
