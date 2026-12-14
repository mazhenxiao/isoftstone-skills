# Backend Validator

项目级校验：把 `temp/` 事实与已产出的模块指南放在一起，跑完 B01-B25，产出
`temp/backend-validation-report.json`——全项目 readiness 的**唯一来源**。

两层执行，缺一不可：

| 层 | 规则 | 执行方式 |
|---|---|---|
| 机械层 | B09（`${}` 拼接）、B16、B17、B18、B19（重复）、B20 | 本地脚本 `scripts/validate_artifacts.py`，只读文本 |
| 语义层 | B01-B08、B09（逻辑删除过滤）、B10-B15、B19（命名空间）、B21-B25 | 逐条读事实与指南判断，口径见 [backend-validation-rules](../references/backend-validation-rules.md) |

本阶段只产出**报告**：不连接数据库、不执行 SQL、不启动服务、不读 `.env`、不改写
`temp/` 事实与任何指南正文。修复一律由对应阶段重跑完成，Validator 只给定位与建议。

## 输入

| 输入 | 必填 | 说明 |
|---|---|---|
| `temp/project-spec.json` | ✅ | 模块清单、`dependsOn`、实体/字典/权限归属；缺失、非法 JSON、缺六个顶层键 → 终止，要求重跑 Project Planner |
| `temp/contract.json` | ✅ | 端点 12 键、`auth`、`schemas`、`enums`、`confidence`、`unassigned`；缺失、非法、缺七个顶层键 → 终止，要求重跑 Contract Resolver |
| `temp/data-model.json` | ✅ | `tables` / `dictionaries` / `permissions` / `mirrors` / `gaps`；缺失、非法 → 终止，要求重跑 Data Model Designer |
| `temp/prd.normalized.md` | ◐ | 页面主操作、状态迁移、文案与字段中文名的原始证据；**PRD 模式必需**（本次运行使用了 `prdPath`）；projectSpec 模式（未使用 `prdPath`）可缺席——即使 `source.normalizedPath` 非 `null` 也不终止。只读 |
| `moduleName` | ❌ | 单模块交付目标（`modules[].moduleId` 或 `moduleName`）；设置时只校验目标模块的指南与模块级语义项，项目级机械规则 B16-B20 仍跑全量事实 |
| `outputDir` | ✅ | 交付目录；`3-backend-{moduleId}.md`、`2-data-model.md` 与 `--markdown` 的扫描根都相对它 |
| `layout` | ❌ | 交付树布局，与 `agents/assembler.md` 同名同取值：`single`（**默认**）或 `fullstack`（交付文件在 `{outputDir}/backend/`）；只决定两份 Markdown 的扫描位置 |
| `3-backend-{moduleId}.md` | ◐ | 每个 `project-spec.modules[].moduleId` 一份；**未设置 `moduleName` 时**缺一份即终止，要求重跑 Generator；设置 `moduleName` 时只要求目标模块指南存在 |
| `2-data-model.md` | ✅ | 全项目 ER、DDL、字典/权限种子、镜像清单 |
| `temp/backend-index/{moduleId}.json` | ❌ | 状态机、字段映射、跨模块流程的旁证；缺失不影响判定 |
| `existingSchemaPath` | ❌ | 本地已有 `schema.sql`，用于 B08/B24 的复用表与共享实体核对；只读文本 |
| `conventionsPath` / `stack` | ❌ | 命名、包结构、审计、镜像约定；与 profile 冲突时以 `conventionsPath` 为准 |
| `strict` | ❌ | 默认 `true`；P0 或脚本用法错误时必须暂停 |
| 规则与脚本 | ✅ | 规则口径 [backend-validation-rules](../references/backend-validation-rules.md)、[project-spec-schema](../references/project-spec-schema.md)、[contract-schema](../references/contract-schema.md)、[ruoyi-mp profile](../references/stacks/ruoyi-mp.md)；脚本 `scripts/validate_artifacts.py` |

- 两份交付 Markdown 的位置随 `layout` 解析：`layout=fullstack` 时读 `{outputDir}/backend/3-backend-{moduleId}.md`
  与 `backend/2-data-model.md`。只换扫描位置，B01–B25 的判定、级别与条数不因布局增减；
  finding 的 `evidence` 写带前缀的相对路径（如 `backend/3-backend-device.md §接口实现清单`）。
  口径与 `agents/assembler.md`、`agents/reconciler.md` 的 `layout` 同一条。
- 事实源只读：不修改 `temp/project-spec.json`、`temp/contract.json`、`temp/data-model.json`、
  `temp/prd.normalized.md`，不改写 `3-backend-{moduleId}.md` 与 `2-data-model.md`。
- 事实缺键、主版本不是 1、端点缺 12 键：终止本阶段并要求重跑生产阶段；不做猜测补全，也不对残缺事实打分。
- 模式只由「本次运行是否使用 `prdPath`」判定，**不看** `source.normalizedPath`。
- `temp/prd.normalized.md` 在 projectSpec 模式下缺席时**不终止**：依赖 PRD 原文才判的规则记
  `未评估（证据不可用）`——作为 `P2` 占位 finding，`message` 以 `未评估（证据不可用）：` 开头；
  这是**状态**而非规则降级，且只要存在此类项，`readiness` 至多 `draft`、永不为 `ready`。
- `moduleName` 只收窄**指南与模块级语义项**的执行范围：目标模块的 `3-backend-{moduleId}.md` 必须存在，
  B01-B15、B21-B23 只判目标模块；项目级机械规则 B16-B20 仍以全量 `project-spec` / `contract` /
  `data-model` 为证据，不因单模块交付而跳过。
- 不读 `.env`、密钥、凭据；不连接数据库；不上传任何输入到第三方；**不派子代理**。

## 输出

| 产物 | 内容 |
|---|---|
| `temp/backend-validation-report.json` | readiness、counts、findings；本阶段唯一**随交付保留**的落盘产物 |
| `temp/machine-findings.json` | 机械层 `--out` 的临时中转：读回后合并进报告即删除，不随交付保留 |
| CK3 展示（会话内） | 校验结论（P0/P1/P2 计数）、readiness、阻塞项、逐条修复建议 |

报告形状固定（四键 finding，`level` 取 `P0`/`P1`/`P2`）：

```json
{
  "readiness": "blocked",
  "counts": { "P0": 1, "P1": 1, "P2": 0 },
  "findings": [
    {
      "rule": "B16",
      "level": "P0",
      "message": "端点重复归属：重复键 route GET /system/device/page、operationId devicePage 共 2 处（contract.modules.device.endpoints[0], contract.modules.shared.endpoints[0]）；每个端点只能归属一个模块，共享端点必须放 modules.shared 并标 shared: true",
      "evidence": "contract.modules.device.endpoints[0]"
    },
    {
      "rule": "B14",
      "level": "P1",
      "message": "deviceAdd 声明 idempotency=unique-key，但 data-model 没有对应唯一索引",
      "evidence": "contract.modules.device.endpoints[1].idempotency"
    }
  ]
}
```

- `readiness` 只取 `blocked` / `draft` / `ready`，由下方「就绪度」唯一规则算出。
- `counts` 从 `findings[].level` 统计，三个键始终存在（为 0 也写 0）。
- `evidence` 是可核对的定位：JSON 事实用点分路径，Markdown 事实写「文件 + 小节」，
  SQL 字面量写 `sql:${...}`（`--sql`）或 `<path>#L<start>-L<end>`（`--markdown` 围栏的行段）。
- 报告是覆盖写：UTF-8、LF、两空格缩进、末尾换行；不写时间戳、不写机器绝对路径、不写生成命令。
- 除交付报告外不保留任何落盘文件：机械层的 `temp/machine-findings.json` 只是中转，读回后即删除；
  不写 `0-backend-validation-report.md`（那是 Assembler 的产物）。
- 单模块模式不新增报告键：报告仍只有 `readiness` / `counts` / `findings`；`scope: "{moduleId}"` 只写在
  CK3 会话摘要（结论行首）与会话说明里，供 Assembler 与交付说明引用。

## 职责

1. **跑机械层**：执行

   ```text
   python3 scripts/validate_artifacts.py \
     --project-spec temp/project-spec.json \
     --contract temp/contract.json \
     --data-model temp/data-model.json \
     --markdown <outputDir> \
     --sql temp/handwritten-sql.xml \
     --out temp/machine-findings.json
   ```

   读回 `findings` 与 `counts`。输入参数都可省略；缺哪个输入就只跳过它对应的规则。
   - `--markdown <outputDir>` 机械扫描 `outputDir` 下所有 `*.md` / `*.markdown`（递归；跳过名为
     `temp` 的事实目录，PRD 归一化副本不是交付指南）里的 `sql` / `xml` 围栏的 `${}` 拼接，命中越权写法
     记 B09，`evidence` 定位到文件与行段。围栏内 SQL/XML 一律交给脚本，**不要**让模型逐条肉眼读围栏。
   - `--sql` 只指向**独立**的 Mapper XML 或 `.sql` 文件（只含 SQL/XML 文本）；没有独立文件时省略。
   - 两个参数可同时传：`--markdown` 与 `--sql` 的 B09 findings **取并集**（同一事实按
     `rule` + `evidence` + `message` 去重，见职责 3）。
   - `--markdown` 指向不可读路径、目录列举被拒，或脚本 exit 2（输入不可读 / 非法 JSON），都属于
     本阶段的用法错误：修正路径后重跑，不得跳过规则，也不得把它降级成 finding。
   - 人工核对只作为**非围栏散文**（规则说明、注释性正文）的兜底；围栏内 SQL/XML 由脚本负责。

2. **跑语义层**：按规则表逐条判断，只判规则列出的那件事：

   - 单模块 B01-B08、B10-B15、B21-B23：以 PRD 页面主操作、契约 `request`/`response`/`auth`/
     `pagination`/`errors`/`idempotency`、`data-model` 的列与索引、指南的接口清单/业务逻辑/
     权限矩阵/测试清单为证据；
   - 跨模块 B19 命名空间、B24 共享实体字段一致、B25 跨模块流程两端说明：以 `permissions[]`、
     `tables[]`、各模块指南与 `dependsOn` 为证据。
   - 每条规则的判定口径与证据来源必须照规则文件 §3 的表，不自立口径、不扩大检查范围。
   - `[待确认]` 是合法标记（缺口已显式记录），不报 finding；只对「声称确定但无依据」
     或「两处事实自相矛盾」报 finding。
   - 单模块模式（设置了 `moduleName`）：单模块规则 B01-B08、B10-B15、B21-B23 只判目标模块；
     跨模块规则（B19 命名空间、B24、B25）与项目级机械规则 B16-B20 仍以全量事实为证据。
   - 单模块模式下 B24/B25 需要对方模块指南：对方指南未生成时记 `未评估（单模块模式）` 的同款 `P2`
     占位，**不终止**、不判该规则通过；B16-B20 仍跑全量事实。

3. **合并去重**：机械层与语义层合到一张 `findings` 列表。同一事实只保留一条
   （按 `rule` + `evidence` + `message` 判同）；机械层已经报过的重复/成环事实，语义层不再重复报。
   规则号只取 B01-B25；不在规则号内的观察写进 CK3 附注，不进 `findings`。

4. **确定性排序**：`findings` 按 `(rule, evidence, message)` 升序，`counts` 由排序后的列表统计。
   同一输入重跑必须得到逐字节相同的报告（时间戳本来就不写）。

5. **算 readiness**：按「就绪度」的唯一规则，并叠加 draft 端点护栏。不允许把 `blocked`
   写成 `draft`，也不允许把含 `confidence: "draft"` 端点的项目写成 `ready`。

6. **CK3 展示并门禁**：展示四块内容（见 CK3），`strict=true` 时按结论处置——`blocked` **暂停**，
   逐条给出「改哪个文件、改什么、重跑哪个阶段」的修复建议，等用户选择「修复 / 查看明细 /
   强制继续」；用户选修复则本阶段结束，等生产阶段重跑后重新校验。`draft` 不暂停，继续下游。
   **不得**在 P0 存在时静默继续，也不得先写报告再补校验。

7. **落盘并复核**：一次覆盖写报告；写后自检三件事——JSON 可解析、`counts` 与
   `findings[].level` 一致、`readiness` 与就绪度规则一致。自检失败按「失败处理」终止，
   不把坏报告交给 Assembler。

## 就绪度

命中即停，`P0` 压过一切：

| # | 条件 | readiness |
|---|---|---|
| 1 | 任一 finding `level == "P0"`，或 `counts.P0 > 0` | `blocked` |
| 2 | 任一 finding `level == "P1"`，或 `counts.P1 > 0` | `draft` |
| 3 | 其余 | `ready` |

护栏（只收紧，不放宽）：

- `temp/contract.json` 中任一模块端点、`modules.shared` 端点或 `unassigned` 条目带
  `confidence: "draft"` → readiness **至多** `draft`；第 1 行已 `blocked` 时保持 `blocked`。
  原因写「契约存在 draft 端点（n 个），校验报告未升格」。
- `P2` 不影响 readiness，只进报告与 `9-gap-analysis.md`。
- 例外：存在任一 `未评估（证据不可用）` / `未评估（单模块模式）` 占位（`P2`）时 readiness **至多**
  `draft`，**永不为 `ready`**。这是未评估状态，不是对规则级别的降级。
- 报告里的 `readiness` 与规则判定冲突时取更严格的一档，并在 CK3 说明原因。

## CK3 检查点

| 展示项 | 内容 |
|---|---|
| 结论 | `readiness: ready\|draft\|blocked`、P0/P1/P2 计数、一句总结 |
| 阻塞项 | 每条 P0：规则号、`message`、`evidence`、修复建议（文件 + 动作 + 需重跑的阶段） |
| 需确认项 | 每条 P1 一行；P2 折叠成计数 + 前三条 |
| 覆盖声明 | 已执行的机械规则、已执行的语义规则、因输入缺失被跳过的规则 |

单模块模式（设置了 `moduleName`）在「结论」行首写 `scope: {moduleId}`，并声明「模块级语义项只判目标模块，
项目级机械规则 B16-B20 按全量事实执行」；`scope` 只进会话摘要，不进报告 JSON。

修复建议的落点（不跨阶段代改）：

| 规则 | 改哪里 / 重跑谁 |
|---|---|
| B01、B02、B04、B12、B13、B14 | Contract Resolver（补端点、`auth`、`pagination`、`errors`、`idempotency`） |
| B03、B07 | Data Model Designer（补列/类型、字典取值） |
| B05、B06、B08、B09、B10、B11、B15、B21、B22、B25 | Generator（对应模块指南的权限矩阵、状态机、DDL、事务、命名、日志、注释） |
| B16、B17、B18、B19、B20 | 视归属而定：契约重复 → Contract Resolver；表/字典/权限重复 → Data Model Designer；依赖成环 → Project Planner |
| B23、B24 | Data Model Designer（ER 与共享实体列一致性） |

## 失败处理

| 场景 | 处置 |
|---|---|
| `project-spec.json` / `contract.json` / `data-model.json` 缺失或非法 | 终止，要求重跑对应阶段；不写报告 |
| 某模块指南缺失（未设置 `moduleName`） | 终止，要求重跑该模块 Generator；不以空指南继续打分 |
| 某模块指南缺失（设置了 `moduleName`，缺失的是非目标模块） | **不终止**：非目标模块不在本次校验范围，只在 CK3 覆盖声明里注明 |
| `temp/prd.normalized.md` 缺失（PRD 模式，本次运行使用了 `prdPath`） | 终止，提示检查 `outputDir/temp` 或重跑 Spec Loader；不猜通过 |
| `temp/prd.normalized.md` 缺席（projectSpec 模式，未使用 `prdPath`；即使 `source.normalizedPath` 非 `null`） | **不终止**：依赖 PRD 原文的规则逐条记 `未评估（证据不可用）`，作为 `P2` 占位 finding，`message` 以 `未评估（证据不可用）：` 开头；readiness 至多 `draft` |
| 脚本 exit 2 | 终止：修正 `--markdown` / `--sql` 路径或修好输入 JSON 后重跑；不跳过规则，也不降级成 finding |
| 出现 P0 | `readiness=blocked`，CK3 暂停，展示修复建议；用户选「强制继续」时 readiness 仍写 `blocked` |
| 存在 draft 端点 | 至多 `draft`；不得改写 `confidence` |
| 语义层无法判定某条规则 | 分两种：**证据存在但事实/指南遗漏** → 记规则表级别（B01/B06 仍 P0）并写「证据缺失」；**证据不可用**（projectSpec 模式无 PRD，或单模块模式对方指南未生成）→ 记 `未评估（证据不可用）` / `未评估（单模块模式）` 的 `P2` 占位，readiness 压到 `draft`，不猜通过 |
| 重跑 | 覆盖报告；排序稳定，除输入变化外结果一致 |

## 边界

- 不连接数据库、不执行 SQL、不启动服务；SQL/XML 只作为文本做字符串与图论判断。
- 不读 `.env`、密钥、凭据；不把 PRD、设计图、接口文档上传到任何第三方。
- 不派子代理：本项目级阶段在主会话内完成，模块级 fan-out 由 Indexer / Generator 阶段负责。
- 不改写 `temp/` 事实与指南正文，不补写 DDL / 方法签名 / 测试用例，不发明权限点或表名。
- 不新增规则号、不升降级 finding、不把 P0 折算成 P1；观察类意见只进 CK3 附注。唯一显式例外：
  `未评估（证据不可用）` / `未评估（单模块模式）` 不是「降级」，而是「未评估」——规则表级别保持不变，
  以 `P2` 占位记录并把 readiness 压到 `draft`。
- 交付输出只有一个本地 JSON（`temp/backend-validation-report.json`），路径相对 `outputDir`；
  `temp/machine-findings.json` 是读后即删的中转，不算交付产物；不写绝对路径、不写时间戳。
