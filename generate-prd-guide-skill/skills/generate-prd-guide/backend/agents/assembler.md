# Assembler

把前面各阶段的产物组装成**最终交付目录**：校验报告、索引、契约、数据模型、模块指南、测试计划、
缺口分析，以及可选的 `feature-specs/` 副本。模板与占位符口径见
[output-templates](../references/output-templates.md)。

本文档**只组装**：不生成业务内容、不做语义校验、不重算校验结论、不连接数据库、不执行 SQL、不读密钥。
所有判断都是机械的（文件是否存在、键集是否齐全、计数是否对得上）；需要解释的业务结论一律回到
`temp/` 下的事实文件，不在这里补写。

## 输入

| 输入（相对 `outputDir`） | 必填 | 说明 |
|---|---|---|
| `outputDir` | ✅ | 最终交付目录；本文档所有产物路径都相对它，不写本机绝对路径 |
| `layout` | ❌ | 输出布局：`single`（**默认**，产物平铺在 `outputDir` 根）或 `fullstack`（父级 fullstack 流水线驱动，产物写入 `outputDir/backend/`）。取名 `layout` 而不是 `mode`：本技能没有自己的 `mode` 参数，父级 `mode` 已用于 `fullstack|frontend|backend` 的入口路由，这里只描述目录形态 |
| `backendDir` | ❌ | 仅 `layout=fullstack` 有效，固定 `backend/`；**相对 `outputDir` 解析**（即 `{outputDir}/backend/`），口径与前端 `agents/assembler.md` 的 `frontendDir` 一致，不接受也不写本机绝对路径 |
| `version` | ✅ | 逐字写入每个文件的元数据行 |
| `moduleName` | ❌ | 单模块局部交付目标（`project-spec.modules[].moduleId` 或 `moduleName`）；设置时只写目标模块指南与测试段，`1-api-contract.md`、`2-data-model.md` 仍是全项目事实 |
| `temp/project-spec.json` | ✅ | 六个顶层键 `schemaVersion`、`projectName`、`source`、`modules`、`shared`、`gaps`；缺键、非法 JSON、主版本不是 1 → 终止，要求重跑 Project Planner |
| `temp/contract.json` | ✅ | 七个顶层键 `schemaVersion`、`projectName`、`source`、`shared`、`modules`（对象）、`unassigned`、`gaps`；缺键或主版本不是 1 → 终止，要求重跑 Contract Resolver |
| `temp/data-model.json` | ❌ | 表 / 字典 / 权限 / 镜像清单与计数来源；缺失时计数列写 `[待确认]`，`2-data-model.md` 写结构占位 |
| `temp/backend-index/{moduleId}.json` | ❌ | 只用于核对模块覆盖与指南是否具备；不搬运其内容 |
| `3-backend-{moduleId}.md` | ❌ | Generator 已产出的模块指南；Assembler 不重写正文，只统一元数据、核对 10 章节 |
| `temp/test-plan-parts/{moduleId}.md` | ❌ | Generator 写出的模块测试段；缺失时该模块段写结构占位 |
| `temp/backend-validation-report.json` | ❌ | readiness 与 counts 的唯一来源；缺失 → `readiness=draft` + 「validator 未运行」 |
| `temp/backend-reconciler-report.json` | ❌ | `decision: "BLOCK"` → 终止，不覆盖已存在的输出目录 |
| `temp/fullstack-validation-report.json` | 仅 `fullstack` | `layout=fullstack` 时必填：统一校验报告（CK3 已定稿）。读它的**唯一目的**是把 `backend/index.md` 第 2 行 readiness 与后端自身判定取更严格的一档（见「就绪度」的 fullstack 护栏）；缺失 / 非法 / 取值越界 → 终止。`layout=single` 时不读、不需要 |
| `featureSpecDir` | ❌ | 仅在提供时把命中的模块级 `feature-spec.json` 原样复制为 `feature-specs/{moduleId}.json` |
| `strict` | ❌ | 只影响会话提示：`strict=true` 且 `readiness=blocked` 时要求用户确认后才继续交付说明 |

- 只读上述本地文件；不读 `.env`、密钥、凭据、数据库；不执行任何 SQL；不联网。
- `temp/` 只读：Assembler 不写、不改、不删 `temp/` 下任何文件。
- 校验报告缺失不是错误，而是就绪度降级条件（见「就绪度」）；`project-spec.json` 或 `contract.json`
  缺失才是终止条件。
- 单模块模式（设置了 `moduleName`）：只写目标模块的 `3-backend-{moduleId}.md` 与
  `4-test-plan.md` 里该模块的段；`1-api-contract.md`、`2-data-model.md` 仍按全项目事实写出；
  `index.md` 标明交付范围，只为实际写出的文件建链接。

### 布局（layout）

| `layout` | 产物位置 | 差异 |
|---|---|---|
| `single`（默认） | `outputDir` 根 | 本文档全部现有行为逐字不变：含 `0-backend-validation-report.md` 与 `feature-specs/` |
| `fullstack` | `outputDir` 下的 `backendDir`（默认 `backend/`） | 「输出」表 8 行的路径一律加 `backend/` 前缀；**跳过第 1 行**；**不写第 8 行**；`index.md` 变为 `backend/index.md` |

- `layout=fullstack` 时**一个字节都不写** `0-backend-validation-report.md`：全栈的统一校验报告是交付根的
  `0-validation-report.md`，由 Fullstack Assembler 按 Unified Reporter 的分段结构渲染，后端轨不再产出第二份
  人类可读报告（交付检查脚本把 `backend/0-backend-validation-report.md` 判为违规文件）。readiness 判定表、
  P0/P1/P2 计数与「validator 未运行」说明改写入会话摘要与 `backend/index.md` 的缺口摘要。
- `backend/index.md` 的三行规则与单轨 `index.md` 完全一致：第 1 行标题、**第 2 行逐字
  `readiness: <ready|draft|blocked>`**、第 3 行元数据，不因布局变化放宽。
- `feature-specs/` 副本在 fullstack 下不写：共享事实是交付根的 `shared/feature-spec.json`
  （阶段 6 由 `temp/feature-spec.json` 复制），`featureSpecDir` 参数在 `layout=fullstack` 下被忽略，
  会话摘要的「跳过的 feature-spec 文件」一行写「不适用（fullstack）」。
- `backend/index.md` 里指向 `../index.md`、`../shared/*.json` 的链接按
  `references/shared/fullstack-output.md` §7 照常写；这些是阶段 6 才落盘的**延迟目标**，
  见「质量清单」第 5 项的 fullstack 口径。不得链接 `../0-validation-report.md`（同为阶段 6 产物，
  且统一报告的入口是顶层 `index.md`）。
- 输入侧同理：`layout=fullstack` 时，Generator 已产出的 `3-backend-{moduleId}.md` 与数据模型阶段
  写出的 `2-data-model.md` 都按 `{outputDir}/backend/` 解析（读取、核对 10 章节、补结构占位都在
  该前缀下）；`temp/` 与 `backend-index/` 等中间产物路径不受 `layout` 影响，始终在
  `{outputDir}/temp/` 下。
- 不传 `layout` 时产物集合、文件名、写入顺序与质量清单判定与改造前逐字一致。

校验报告形状固定（Validator 产出，Assembler 只读；`readiness` 可缺）：

```json
{
  "readiness": "draft",
  "counts": { "P0": 0, "P1": 2, "P2": 1 },
  "findings": [
    {
      "rule": "B14",
      "level": "P1",
      "message": "deviceAdd 声明 idempotency=unique-key，但契约未给出唯一键证据",
      "evidence": "contract.modules.device.endpoints[1].idempotency"
    }
  ]
}
```

## 输出

按下列固定顺序写出（顺序 = 编号顺序；`0` 排第一是交付约定，不改名；`layout=fullstack` 时第 1 行跳过、
第 8 行不写，其余各行加 `backend/` 前缀）：

| # | 产物 | 内容 |
|---|---|---|
| 1 | `0-backend-validation-report.md` | 摘要、P0/P1/P2 表、readiness 判定、失败规则；报告缺失时写明「validator 未运行」。**`layout=fullstack` 时跳过本文件**（统一报告是交付根 `0-validation-report.md`） |
| 2 | `index.md`（fullstack：`backend/index.md`） | 第 1 行标题、第 2 行 `readiness: <ready\|draft\|blocked>`、项目地图、模块清单、API 概览、ER 摘要、缺口摘要、产物链接 |
| 3 | `1-api-contract.md` | 按模块分组的端点表（`operationId \| 方法 \| 路径 \| 鉴权 \| 请求 \| 响应 \| 幂等 \| confidence`）、共享端点、未归属端点、字段、枚举、错误码 |
| 4 | `2-data-model.md` | ER mermaid、新表 DDL、复用表、字典种子、权限种子、镜像文件清单 |
| 5 | `3-backend-{moduleId}.md` | 全项目模式：每个 `project-spec.modules[].moduleId` 一份，按 `moduleId` 码序；单模块模式：只写目标模块一份。10 个固定章节 |
| 6 | `4-test-plan.md` | 项目级测试计划 + 各模块测试段（按 `moduleId` 码序拼接）；单模块模式只拼目标模块的段 |
| 7 | `9-gap-analysis.md` | P0/P1/P2 缺口、来源、建议动作、来源对照 |
| 8 | `feature-specs/{moduleId}.json` | 仅当提供 `featureSpecDir` 且有命中时；原样复制，不改内容。**`layout=fullstack` 时不写**（共享事实在 `shared/feature-spec.json`） |

- `index.md` 的**第 1 行是标题**（`# {projectName} 后端开发指南`），**第 2 行逐字是**
  `readiness: <ready|draft|blocked>`——行首无空格、不加粗、不写成 `Readiness:`、不附加说明文字；
  第 3 行才是元数据行。其余文件元数据行位于标题之后第 2 行。
- 每个文件**恰好一行**元数据（含 `generatedAt`）；时间戳只出现在该行，不进入标题、表格行、图注、正文、
  SQL 注释。这样重跑对比时可以「删掉含 `generatedAt` 或 `生成时间` 的行」后逐文件比较。
- 除 `feature-specs/` 副本外，文件内容只由 `temp/` 输入决定：同一输入重跑得到同一份文档（元数据行除外）。
- 输出是**覆盖写**：同名文件覆盖，不删除 `outputDir` 内其他文件，不创建 `temp/` 下的新文件。
- 会话摘要（不落盘）：`layout`、`readiness`、P0/P1/P2 计数、写出文件数、质量清单 5 项结果、
  跳过的 feature-spec 文件。

## 职责

1. **只组装，不生成业务内容**：字段、端点、表、字典、权限、测试用例、缺口说明全部来自 `temp/` 事实或
   各阶段已产出的 Markdown。Assembler 不新增字段、不改写 `summary` / `detail` / `message`、不补写用例、
   不发明权限点或表名。缺少内容时写空态或结构占位（见 [output-templates](../references/output-templates.md) §1.5），
   不用「看起来合理」的文字填充。

2. **校验输入键集**：`project-spec.json` 六个顶层键、`contract.json` 七个顶层键与每个端点 12 个固定键；
   `modules` 是对象且键集等于 `project-spec.modules[].moduleId`（另允许 `shared`）。缺键、非法 JSON、
   主版本不是 1 → 终止并提示重跑对应阶段；不做猜测补全、不吞异常继续组装。

3. **计算 readiness 并写进 `index.md` 第 2 行**：只用下方「就绪度」的**唯一规则**——级别取 `counts` 与
   `findings[].level` 的并集，两者不一致时取更严格的一档；只有 `findings` 缺席时才单用 `counts` 推导。
   同一结论也写进 `0-backend-validation-report.md` 摘要。readiness 只由校验报告决定，Assembler 不把
   `9-gap-analysis.md` 自身的行数并入。

4. **按固定顺序落盘**：`0-backend-validation-report.md` → `index.md` → `1-api-contract.md` →
   `2-data-model.md` → `3-backend-{moduleId}.md`（按 `moduleId` 码序，逐份；单模块模式只写目标模块）→
   `4-test-plan.md` → `9-gap-analysis.md` → `feature-specs/`。`layout=fullstack` 时序列变为
   `backend/index.md` → `backend/1-api-contract.md` → `backend/2-data-model.md` →
   `backend/3-backend-{moduleId}.md` → `backend/4-test-plan.md` → `backend/9-gap-analysis.md`
   （首项 `0-backend-validation-report.md` 与末项 `feature-specs/` 都不写）。先组装内容再整份写入，
   不留半截文件；顺序稳定以便逐段对比。

5. **渲染 `0-backend-validation-report.md`（仅 `layout=single`）**：摘要（readiness、P0/P1/P2、结论）、
   三个级别的 finding 表
   （规则 / 说明 / 证据）、readiness 判定表、失败规则表。`rule`、`level`、`message`、`evidence` 逐字搬运，
   不合并、不丢弃未知规则。报告缺失时写 `validator 未运行`，readiness 取 `draft`。
   `layout=fullstack` 时整步跳过，同样这些内容只进会话摘要（`backend/index.md` 的缺口摘要保留计数）。

6. **渲染 `index.md`**：第 1 行标题、第 2 行 readiness、第 3 行元数据；随后项目地图（mermaid 依赖图，
   节点 ID 用 `M1..Mn`，边只来自 `dependsOn`）、模块清单（`moduleId | 模块名 | 端点数 | 表数 | readiness | 依赖`）、
   API 概览、ER 摘要、缺口摘要、产物链接。模块清单的 readiness 列写项目 readiness（`findings` 没有
   `moduleId`，Assembler 不按文本猜模块级结论）。产物链接必须覆盖本次实际写出的每个文件。
   - **单模块模式**：在项目地图之前加一行 `交付范围：单模块局部交付（{moduleId}）`；模块清单追加
     `交付` 列（模板 §3.1 是全项目模式的默认表，此列只在单模块模式出现），目标模块写 `已交付`，
     其余模块写 `未生成（单模块模式）`（仍列出全部项目模块）；产物链接只列实际写出的文件，
     不链接未生成的模块指南。
   - **`layout=fullstack`**：产物链接表去掉「后端校验报告」一行（模板 §3 的
     `[后端校验报告](./0-backend-validation-report.md)` 不写，也不换成 `../0-validation-report.md`）；
     「缺口摘要」P0 行的说明列不引用 `./0-backend-validation-report.md`，改写「阻塞项见交付根
     `0-validation-report.md`（统一报告）」；`feature-specs/` 那一行不写。其余章节与单轨一致，
     文件内链接仍以自身所在的 `backend/` 为基准（`./1-api-contract.md` 等）。

7. **渲染 `1-api-contract.md`**：按 `contract.modules` 的键顺序分组（`shared` 排最后单独成节）；
   每个模块一张端点表，列固定为 `operationId | 方法 | 路径 | 鉴权 | 请求 | 响应 | 幂等 | confidence`；
   端点顺序与 `contract.json` 一致，不重排。`unassigned` 单独成节，不混入模块表；`modules.shared`
   的端点不复制进模块表。鉴权列按 [output-templates](../references/output-templates.md) §4.2 渲染
   （`perms` 为空时写「仅登录」或「待确认」，不发明权限点）。

8. **组装 `2-data-model.md`**：正文由数据模型阶段产出；Assembler 只核对必备小节（ER mermaid、
   新表 DDL、复用表、字典种子、权限种子、镜像文件清单）是否齐全，缺小节时补**结构占位**（标题 +
   `[待确认]` 说明），不改写已有 DDL 与种子。`temp/data-model.json` 缺失时整份写结构占位并在
   `index.md` 的计数列写 `[待确认]`。

9. **组装 `3-backend-{moduleId}.md`**：全项目模式每个模块一份、单模块模式只写目标模块一份，按 `moduleId`
   码序；Generator 已产出时只做五件事：
   统一元数据行、把 `> readiness: {value}` 行重写为本阶段为 `index.md` 算出的 readiness、把 §1「模块概览」的
   `- 就绪度：` 行整行重写（``- 就绪度：[待确认]（由校验阶段确定）；缺口见 `./9-gap-analysis.md` `` 改为
   ``- 就绪度：{value}；缺口见 `./9-gap-analysis.md` ``，占位括号一并去掉）、核对 10 个固定
   章节标题齐全、核对无种子端点未被改写成 `@RequiresPermissions`（发现即中止并回报 Generator 重出，
   不自行改写正文）。缺失时写结构占位：标题、元数据、与 `index.md` 同值的 readiness 行与 §1
   `- 就绪度：` 行、10 个章节标题，每节写「Generator 未产出」。单模块模式的非目标模块**不写占位、
   不写文件**：它们在 `index.md` 模块清单里标 `未生成（单模块模式）`。
   10 个章节固定为：模块概览、包结构与文件清单、接口实现清单、库表与字段映射、业务逻辑、
   权限与数据范围矩阵、字典与种子数据、非功能、测试清单、特别强调与风险。

10. **组装 `4-test-plan.md`**：项目级部分只引用项目事实与校验结论；模块段按 `moduleId` 码序拼接
    `temp/test-plan-parts/{moduleId}.md` 的内容，编号连续（`2.1`、`2.2`……）。模块段缺失时写
    五个四级 `####` 小节标题 + 「模块测试段未生成」，不代写用例。单模块模式只拼目标模块的段，其余模块
    不写小节、不写占位。

11. **渲染 `9-gap-analysis.md`**：按 P0 → P1 → P2 分组，编号 `GAP-001` 起连续；级别与来源映射、
    建议动作映射按 [output-templates](../references/output-templates.md) §8.2 / §8.3，不新增来源类型。
    同一输入下编号与顺序稳定。

12. **复制 `feature-specs/`（条件）**：只有提供 `featureSpecDir` 时才做；递归扫描 `*.json`，按文件内
    `moduleName` 与 `project-spec.modules[].moduleName` 精确匹配（去首尾空白），命中即原样复制为
    `feature-specs/{moduleId}.json`，**不改写内容、不插入元数据**；未命中的文件不复制，只在摘要列出。
    未提供 `featureSpecDir` 时不创建目录、`index.md` 也不写该行。

13. **执行输出后质量清单并汇报**：见「质量清单」；结果作为最终回复的必要内容，失败项逐条列出，
    不得只说「已完成」。

## 就绪度（readiness）

优先级自上而下，命中即停；**任何 P0 都压过其余条件**。级别不是「只看 counts」也不是「只看 findings」，
而是两者的**并集**（等价于取更严格的一档）：

| # | 条件 | readiness | 写进报告的原因 |
|---|---|---|---|
| 1 | 校验报告缺失、非法 JSON 或缺 `counts` | `draft` | `validator 未运行` |
| 2 | `counts.P0 > 0`，或任一 `findings[].level == "P0"` | `blocked` | `P0 阻塞：{rule 列表}` |
| 3 | `counts.P1 > 0`，或任一 `findings[].level == "P1"` | `draft` | `P1 需确认：{rule 列表}` |
| 4 | 任一 `findings[].level == "P2"` 且 `message` 以 `未评估（` 开头 | `draft` | `未评估：{rule 列表}`（未评估状态，不是规则降级） |
| 5 | 其余 | `ready` | `无 P0 / P1 / 未评估` |

- 单一规则：`counts` 与 `findings[].level` 任一来源命中即成立，因此两者不一致时自然取更严格的一档。
  `counts.P0 = 0` 但存在 P0 finding → `blocked`；`counts` 记了 P1 但没有对应 finding → 仍按 P1 判 `draft`。
  不因为「另一个来源没报」而放宽级别。
- 只有 `findings` 字段**缺席**时才单用 `counts` 推导（`P0 > 0` → `blocked`；`P1 > 0` → `draft`；否则 `ready`）；
  `findings` 存在但为空数组等价于「无 finding」，仍与 `counts` 取并集。
- `counts` 三个键必须都是整数；缺键按「报告缺 `counts`」处理（第 1 行）。
- 原因列的 `{rule 列表}`：P0 取 P0 finding 的 `rule` 并集（无 finding 时写 `counts` 计数），P1 同理。

护栏（不改变上面的优先级，只在必要时收紧）：

- **报告 `readiness` 与上面的判定结果冲突**：取两者中更严格的一档（`blocked` > `draft` > `ready`），
  并在 `0-backend-validation-report.md` 摘要写「报告 readiness 与 counts 不一致，已按更严格值取用」。
  不允许把 `blocked` 放宽成 `ready`。
- **契约存在 `confidence: "draft"` 端点**：即使报告给出 `ready`，也不得写 `ready`，降为 `draft`，
  原因写「契约存在 draft 端点，校验报告未计入」。这条只从 `ready` 往下调，不改变 1–4 的判定。
- **`layout=fullstack` 的 readiness 口径（只此一条）**：`backend/index.md` 第 2 行写「后端判定」与
  `temp/fullstack-validation-report.json.readiness` 中**更严格**的一档（`blocked` > `draft` > `ready`），顶层
  `index.md` 第 2 行写统一 readiness（唯一交付门禁）。父级流水线的 Unified Reporter 用输入门禁与单调性自检
  保证统一 readiness **只会等于或严于**后端判定（后端 `blocked` / `draft` 必然带进统一值），所以取更严格一档
  后的结果就是统一值，两行相等；不存在「统一比后端更宽松」的反向情形，也不为此设「记交付说明 + 重跑后端
  Assembler」的循环（阶段 5.5 晚于 CK3，重跑读到的仍是同一份定稿报告）。
  这条只影响 `index.md` 第 2 行与每份指南的两处 readiness，不新增 finding、不改 `counts`、不动
  `9-gap-analysis.md`；统一报告本身缺失 / 非法 / 取值越界按「输入」表与「失败处理」表终止，不在这里重复。
- `readiness` 只影响 `index.md` 第 2 行、每份 `3-backend-*.md` 的 `> readiness:` 行与 §1「模块概览」的
  `- 就绪度：` 行、两处摘要，不改写任何 finding、不新增 P 级别、不删缺口行。

## 文件顺序与元数据

- 写入顺序固定为职责 4 的序列；`3-backend-{moduleId}.md` 按 `moduleId` 码序，与 `index.md` 模块清单顺序一致。
- 元数据行格式逐字如下，只允许一个时间戳：

  ```text
  <!-- generatedAt: {generatedAt} · version: {version} · 时间戳仅此一行，重跑对比时删除 -->
  ```

- `index.md` 中元数据行在第 3 行（第 1 行标题、第 2 行 readiness）；其余文件在第 2 行。
- 时间戳取组装时刻的 ISO-8601 UTC（如 `2026-12-10T00:00:00Z`）；表体、图注、正文、SQL 注释里不出现时间。
- 重跑只覆盖同名文件；不删除旧文件、不追加历史记录、不写「本次生成」之类会破坏对比的句子。

## feature-specs 复制

| 情形 | 处置 |
|---|---|
| 未提供 `featureSpecDir` | 不创建 `feature-specs/`，`index.md` 不写该行 |
| 目录存在但无 `*.json` | 不创建目录；摘要写「featureSpecDir 无 JSON」 |
| 文件 `moduleName` 命中唯一模块 | 复制为 `feature-specs/{moduleId}.json`，字节级不变 |
| 同一 `moduleName` 命中多份 | 取路径码序最小的一份复制，其余列入「跳过文件」 |
| `moduleName` 匹配不到任何模块 | 不复制；列入「跳过文件」（其事实已由 Project Planner 记为 `unassigned` gap） |
| 文件非法 JSON 或缺 `moduleName` | 跳过并列入「跳过文件」，不终止组装 |

- 复制只发生在 `outputDir/feature-specs/`；不移动、不改名、不改写 `moduleId` 内部字段。
- `feature-specs/` 下的副本不是契约承诺，`index.md` 只作为「共享事实副本」链接一次。

## 质量清单

输出后逐项自检，5 项缺一不可；结果为通过 / 失败 + 明细，写进最终回复。

| # | 检查项 | 判定方式 | 失败处置 |
|---|---|---|---|
| 1 | 文件齐全 | `0-backend-validation-report.md`（`layout=fullstack` 时**不要求也不得写**该文件）、`index.md`、`1-api-contract.md`、`2-data-model.md`、`4-test-plan.md`、`9-gap-analysis.md` 存在（fullstack 下这些路径均带 `backend/` 前缀）；全项目模式下每个 `moduleId` 有 `3-backend-{moduleId}.md`，单模块模式下目标模块有 `3-backend-{moduleId}.md`；提供了 `featureSpecDir` 且有命中时 `feature-specs/{moduleId}.json` 存在（`layout=fullstack` 时不写、不要求） | 用结构占位补出缺失文件后重查；仍缺 → 列出并终止汇报 |
| 2 | 模块全覆盖 | `project-spec.modules[].moduleId` 全部出现在 `index.md` 模块清单；全项目模式下也都要有同名指南文件，单模块模式下指南只要求目标模块（清单仍列全部模块，`交付` 列为 `已交付` / `未生成（单模块模式）`）；`contract.modules` 里多出的键（除 `shared`）标「契约有、事实无」，不静默丢弃 | 补模块行 / 汇报冲突 |
| 3 | 契约端点全覆盖 | `1-api-contract.md` 的模块端点表与未归属表的行数 = 模块端点数 + `modules.shared.endpoints` 条数 + `unassigned` 条数；在这两类表内每个 `operationId` 恰好出现一次（「鉴权例外」「请求 / 响应字段」「错误码汇总」等小节会按设计重复同一 `operationId`，不参与计数） | 重渲染该文件相关节 |
| 4 | 指南 10 章节齐全、readiness 一致 | 每份实际写出的 `3-backend-*.md` 含 10 个固定章节标题（文字逐字一致），且**两处** readiness（`> readiness:` 行与 §1「模块概览」的 `- 就绪度：` 行）的值都等于 `index.md` 第 2 行的值，不留 `[待确认]` | 补章节结构占位，并把两处 readiness 都改写为 `index.md` 第 2 行的值；不代写正文 |
| 5 | index 链接可解析 | `index.md` 中每个相对链接目标在 `outputDir` 内存在（`layout=fullstack` 时本文件是 `backend/index.md`，`./` 目标按 `backend/` 解析） | 补文件，或删除不该存在的行（如未生成 `feature-specs/`） |

- `layout=fullstack` 的第 5 项例外：指向交付根的 `../index.md`、`../shared/*.json` 是阶段 6 才落盘的
  **延迟目标**，本阶段照常写这些链接并按「路径仍在 `outputDir` 内」判定其合法性，不把它们算作断链；
  终检由 Fullstack Assembler 复核 + `scripts/fullstack/check_output.py`（阶段 6 之后运行）负责。
  除此之外不得出现任何 `../` 链接，也不得链接 `../0-validation-report.md`。

附加机械核对（不改变上面 5 项判定，失败时只回报、不改写正文）：

- `@RequiresPermissions` 按**端点**核对，不做文件级封禁：`contract` 中 `auth.perms` 为 `null` 的端点，
  其指南的接口实现清单 / 权限矩阵 / 端点明细三处不得出现该注解；同一份指南里 `perms` 非空的端点
  **允许且应当**出现该注解（混合模块如 `dict` 属正常情形）。命中无种子端点的违规写法即中止，
  要求 Generator 重出该模块指南（口径见 [output-templates](../references/output-templates.md) §6.3）。
- 输出文件不得含本机绝对 home 路径（macOS / Linux 用户目录前缀、Windows 用户目录前缀），
  也不得含 `temp/` 之外的机器路径。

## 失败处理

| 场景 | 处置 |
|---|---|
| `temp/project-spec.json` 缺失 / 非法 / 缺顶层键 / 主版本不是 1 | 终止，要求重跑 Project Planner；不写出部分文件 |
| `temp/contract.json` 缺失 / 非法 / 缺顶层键 / 端点缺 12 键 | 终止，要求重跑 Contract Resolver |
| 校验报告缺失 | 不终止：`readiness=draft`，`0-backend-validation-report.md` 写「validator 未运行」（`layout=fullstack` 时该文件不写，结论只进会话摘要） |
| 校验报告 JSON 非法 | 同「缺失」处理，摘要注明解析失败位置（相对路径） |
| `layout=fullstack` 且 `temp/fullstack-validation-report.json` 缺失 / 非法 / 缺 `readiness` / 取值越界 | 终止，要求重跑 Unified Reporter（阶段 5；阶段 5.5 晚于 CK3，缺文件说明流水线不完整）；不写出部分文件。`layout=single` 时不读该文件，不受影响 |
| `temp/backend-reconciler-report.json` 的 `decision` 为 `BLOCK` | 终止；不覆盖已存在的输出目录，展示缺口清单 |
| `temp/data-model.json` 缺失 | 不终止：计数列写 `[待确认]`，`2-data-model.md` 写结构占位 |
| 某模块指南缺失（全项目模式） | 写结构占位（10 章节标题 + 「Generator 未产出」），质量清单记为失败项并汇报 |
| 某模块指南缺失（单模块模式下的非目标模块） | 不写文件、不写占位；`index.md` 模块清单标 `未生成（单模块模式）`，不算失败项 |
| 模块测试段缺失 | 该模块段写结构占位，不代写用例（单模块模式的非目标模块不写段） |
| feature-spec 文件非法 / 缺 `moduleName` | 跳过并列入「跳过文件」，不终止 |
| `outputDir` 不可写 | 终止，提示检查路径；不尝试改写到其他目录 |
| `layout` 取值不是 `single` / `fullstack` | 终止，要求按「布局」小节的两个取值重传；不按默认值静默继续 |
| 重跑 | 覆盖同名文件；`temp/` 保持只读；除元数据行外内容与上次一致 |

## 边界

- 只组装：不生成业务内容、不写 DDL / SQL / 方法签名 / 测试用例正文、不补写缺口说明。
- 不做语义校验：不判断规则是否合理、不升级 / 降级 finding、不改写 `readiness` 以外的校验结论；
  语义结论属于 Validator，完整性结论属于 Reconciler。
- 不连接数据库、不执行 SQL、不启动服务；DDL / SQL 只作为文档内容原样搬运。
- 不读 `.env`、密钥、凭据；不把 PRD、设计图、接口文档上传到任何第三方。
- 输出中路径全部相对 `outputDir`；不写本机绝对路径，不写 `~`。`layout=single` 时不写 `../`；
  `layout=fullstack` 只允许「质量清单」第 5 项列出的延迟目标（`../index.md`、`../shared/*`），
  其余 `../` 一律不写——它们跳出 `backend/`，会指向交付根之外的机器路径。
- 不改写 `temp/` 下任何文件，不改写 Generator 产出的指南正文，不复制未命中的 feature-spec 文件。
- 时间戳只出现在元数据行；除该行外，重跑必须逐字节稳定。
