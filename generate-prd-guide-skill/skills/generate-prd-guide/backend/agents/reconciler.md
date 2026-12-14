# Reconciler

产物完整性审查：确认本次交付**该有的文件都在、该覆盖的模块与端点都已覆盖、范围内每份指南的 10 个章节
齐全、组装后测试计划的模块段与子标题都落到 `4-test-plan.md`、`index.md` 的相对链接都能解析**，
把结论写成 `temp/backend-reconciler-report.json`，
供主会话做交付门禁（`layout=single` 组装前后各一次，`layout=fullstack` 只在组装前一次，见「运行时机」）。

只做机械核对：文件是否存在、键集是否齐全、计数是否对得上、相对链接目标是否存在。
不判断内容对不对（那是 [validator](./validator.md) 的 B01-B25），不补写正文，不改写任何产物，
不连接数据库、不执行 SQL、不读 `.env`。

## 输入

| 输入 | 必填 | 说明 |
|---|---|---|
| `outputDir` | ✅ | 交付目录；本文档所有路径都相对它，不写本机绝对路径 |
| `assembled` | ◐ | 默认 `false`；`layout=single` 时主会话在 Assembler 写完全部最终文件后以 `true` 再调用一次，`layout=fullstack` 不传 `true`（阶段 5 单次，见「运行时机」）。取值决定检查面 |
| `layout` | ❌ | 交付树布局，与 `agents/assembler.md` 同名同取值：`single`（**默认**，交付文件平铺在 `outputDir` 根）或 `fullstack`（父级流水线，交付文件在 `{outputDir}/backend/`）。只改变**扫描位置**，不改规则、级别与条数 |
| `temp/project-spec.json` | ✅ | `modules[].moduleId` 是「模块全覆盖」的唯一基准；缺失或非法 → 终止，要求重跑 Project Planner |
| `temp/contract.json` | ✅ | `modules[*].endpoints` 与 `unassigned` 是「契约端点全覆盖」的唯一基准；缺失或非法 → 终止，要求重跑 Contract Resolver |
| `moduleName` | ❌ | 单模块交付目标（`modules[].moduleId` 或 `moduleName`）；设置时模块覆盖与端点覆盖的基准只有该模块，其它模块指南缺失不算 BLOCK |
| `2-data-model.md` | ✅ | 数据模型文档；缺失即 `missingFiles` |
| `3-backend-{moduleId}.md` | ◐ | 未设置 `moduleName` 时每个模块一份；设置时只要求目标模块一份。用于模块覆盖、章节齐全与端点覆盖 |
| `temp/test-plan-parts/{moduleId}.md` | ❌ | 只用于第 6 步的测试计划落地核对（仅 `assembled=true`）；只核对范围内模块，范围外的残留片段忽略；缺失不算 BLOCK |
| `index.md` | ◐ | `assembled=true` 时必须存在且相对链接可解析；`assembled=false` 时不检查（见「运行时机」）。fullstack 下本行是 `backend/index.md`，顶层 `index.md` 不是审查目标 |
| `temp/backend-validation-report.json` | ❌ | 只读，`readiness=blocked` 时在报告摘要里提示「上游仍有 P0」，但不改本次 decision |

- 只读上述本地文件；不写 `temp/` 其他文件、不改任何 `.md` 产物。
- 不读 `.env`、密钥、凭据；不连接数据库；不上传任何输入到第三方；**不派子代理**。
- `project-spec` 与 `contract` 缺键或不合法是终止条件；指南缺正文不是终止条件，而是 `missingFiles`。
- 单模块模式（设置了 `moduleName`）：模块覆盖与端点覆盖的基准只有目标模块，其它模块指南缺失
  **不记入任何数组、不算 BLOCK**；报告追加信息键 `singleModule: true`，`decision` 仍只看四个数组。

### 布局（layout）

| `layout` | 交付文件位置 | 索引目标 |
|---|---|---|
| `single`（默认） | `outputDir` 根 | `index.md` |
| `fullstack` | `{outputDir}/backend/` | `backend/index.md`（阶段 5.5 产物；**顶层 `index.md` 归阶段 6，不是审查目标**） |

- `layout=fullstack` 时只换扫描位置：四类缺口的判定内容、级别与条数**不因布局改变而增减**，
  但 `missingFiles` / `missingSections` 的字符串一律写带前缀的相对路径（如
  `backend/3-backend-order.md`、`backend/index.md -> ./1-api-contract.md`）。
- 链接可解析性按文件自身所在目录判定：`backend/index.md` 里的 `./1-api-contract.md` 解析为
  `backend/1-api-contract.md`；指向 `../shared/*.json`、`../index.md` 的**延迟目标**（阶段 6 才落盘）
  在 `assembled=true` 复核时不要求存在，也不算断链——终检由 `scripts/fullstack/check_output.py` 负责。
  `backend/index.md` 若链接 `./feature-specs/…` 或 `./0-backend-validation-report.md`，按断链记入
  `missingFiles`（fullstack 下这两个产物都不存在）。
- `temp/` 路径不受 `layout` 影响：报告与事实文件始终在 `outputDir/temp/` 下。

## 输出

| 产物 | 内容 |
|---|---|
| `temp/backend-reconciler-report.json` | 五个判定键 `missingFiles`、`missingModules`、`missingEndpoints`、`missingSections`、`decision`；单模块模式另加信息键 `singleModule: true`（不参与 `decision`） |
| CK3 后的会话摘要（不落盘） | decision、四类缺口的条数与逐条定位、建议重跑的阶段 |

形状固定：除单模块信息键 `singleModule` 外不增删键。

```json
{
  "missingFiles": ["3-backend-order.md", "index.md -> ./feature-specs/order.json"],
  "missingModules": ["order"],
  "missingEndpoints": ["device/deviceExport"],
  "missingSections": ["3-backend-device.md: 测试清单"],
  "decision": "BLOCK",
  "singleModule": true
}
```

- 四个数组元素都是字符串，且**排序去重**（按 UTF-8 码点升序），同一输入得到同一份报告。
- `singleModule` 只在设置了 `moduleName` 时出现，恒为 `true`；它是信息键，不改变五键判定，也不参与 `decision`。
- `missingFiles` 同时承载两类事实：缺失的必需文件写文件名（如 `3-backend-order.md`）；
  `index.md` 中不可解析的相对链接写 `index.md -> {原链接目标}`（去掉 `#锚点` 与 `?query` 后照抄）。
- `missingSections` 同时承载两类事实：一是指南的 10 个固定章节缺失，写 `{文件名}: {章节名}`
  （如 `3-backend-device.md: 测试清单`）；二是 `assembled=true` 时 `4-test-plan.md` 的模块段或子标题缺失，
  写 `4-test-plan.md: {moduleId} 模块段` 或 `4-test-plan.md: {moduleId}/{子标题文字}`
  （如 `4-test-plan.md: device/反例`）。两类都按 UTF-8 码点升序去重。
- `decision` 只有两个值：四个数组**任一非空** → `"BLOCK"`；全为空 → `"PASS"`。
- 覆盖写：UTF-8、LF、两空格缩进、末尾换行；不写时间戳、不写绝对路径、不写修复日志。

## 职责

1. **最终文件齐全**：`assembled=false`（组装前）只核对 `2-data-model.md` 与每个在范围内的 `moduleId` 的
   `3-backend-{moduleId}.md`（单模块模式范围内只有目标模块）；`index.md`、`0-backend-validation-report.md`、
   `1-api-contract.md`、`4-test-plan.md`、`9-gap-analysis.md` 是 Assembler 独占产物，此时**不核对、
   不写进 `missingFiles`**（见「运行时机」）。`assembled=true`（组装后）要求上述**全部最终文件都存在
   （含 `index.md`）**，缺任何一个都写进 `missingFiles` 并 `BLOCK`；指南要求仍是范围内那几份。

2. **模块全覆盖**：`project-spec.modules[].moduleId` 逐个在 `3-backend-{moduleId}.md` 中出现；
   缺的写进 `missingModules`。设置 `moduleName` 时基准只有目标模块：其它模块指南缺失**不写进
   `missingModules`**，也不 BLOCK。`contract.modules` 里多出的键（`shared` 除外）不写进任何数组，
   只在摘要里标「契约有、事实无」，交 Validator 的 B16 口径处理。

3. **契约端点全覆盖**：对每个在范围内的 `moduleId`，`contract.modules.{moduleId}.endpoints[].operationId`
   都要在该模块指南的「接口实现清单」里出现至少一次；缺的写 `{moduleId}/{operationId}` 到
   `missingEndpoints`。`modules.shared.endpoints` 的端点按要求**不进模块表**，不参与本项核对。
   `contract.unassigned` 的端点不要求出现在模块指南；其覆盖由 `9-gap-analysis.md` 保证。

4. **指南 10 章节齐全**：每份在范围内的 `3-backend-{moduleId}.md` 必须含 10 个固定二级章节标题，文字逐字一致：
   模块概览、包结构与文件清单、接口实现清单、库表与字段映射、业务逻辑、权限与数据范围矩阵、
   字典与种子数据、非功能、测试清单、特别强调与风险。标题行判定为 `## N. 标题`：编号可省略也可
   自定（如 `## 4. 库表与字段映射` 与 `## 库表与字段映射` 都算命中），章节名必须逐字一致；
   等价的判定正则是 `^##\s+(?:\d+\.\s*)?{章节名}\s*$`（行尾空白忽略）。缺的写
   `{文件名}: {章节名}` 到 `missingSections`；同一文件缺两节就是两条。

5. **`index.md` 链接可解析**（仅当 `assembled=true`；fullstack 下本文件是 `backend/index.md`）：
   逐个提取相对链接，解析基准是
   `index.md` 所在目录，去掉 `#锚点` / `?query` 后检查目标存在；外链（`http(s)://`、`mailto:`）、
   纯锚点（`#...`）跳过。不可解析的写 `index.md -> {target}` 到 `missingFiles`。
   围栏代码块里的示例链接不参与判定。`assembled=false` 时跳过本步；`assembled=true` 而
   `index.md` 缺失时由第 1 步记 `missingFiles`，不再判定链接。

6. **测试计划落地**（仅当 `assembled=true`）：核对 `temp/test-plan-parts/` 的模块段是否已经落到
   `4-test-plan.md`。范围与模块覆盖一致：未设置 `moduleName` 时取 `project-spec.modules[]` 全部
   `moduleId`；设置 `moduleName` 时只取目标模块（下称「在范围内」）。

   - `4-test-plan.md` 缺失时第 1 步已记 `missingFiles`，本步跳过，不重复记。
   - 对范围内每个 `moduleId`，要求存在模块段标题 `### 2.x {moduleName}（{moduleId}）`，`2.x` 的
     编号可以是任意数字；且该段内五个 `####` 子标题**文字逐字一致**：`#### 正常`、`#### 反例`、
     `#### 权限矩阵`、`#### 数据范围`、`#### 幂等`。
   - 整个模块段缺失 → `4-test-plan.md: {moduleId} 模块段`；模块段在但缺某个子标题 →
     `4-test-plan.md: {moduleId}/{子标题文字}`（如 `4-test-plan.md: device/反例`）。
   - 范围外的模块**不参与**本步：`temp/test-plan-parts/{moduleId}.md` 存在但该 `moduleId` 不在
     范围内时忽略它——不要求落地、不记数组、不 BLOCK（单模块重跑只交付目标模块）。
   - 本步只做**标题级**落地核对：模块段与五个子标题的存在性、层级和文字逐字一致；不判断小节正文
     是否为空或仍为占位。结构占位（如「模块测试段未生成」）满足本步，不因此 BLOCK；正文质量由
     Generator 自检与 Validator 语义层负责。
   - `assembled=false` 时跳过本步：`4-test-plan.md` 是 Assembler 独占产物，组装前不判定。

7. **写报告并判定 decision**：先按上面六步收集四个数组，排序去重后一次覆盖写报告；
   `decision` = 任一数组非空 ? `BLOCK` : `PASS`。写后自检 JSON 可解析、五个判定键齐全，
   单模块模式另含 `singleModule: true`。

8. **BLOCK 时暂停**：`strict=true`（默认）时展示缺口清单与「补哪个文件、重跑哪个阶段」的建议，
   等用户处置；BLOCK 期间组装前不进入 Assembler、组装后不交付，也不覆盖已存在的输出目录。
   `PASS` 时：`assembled=false` 交给 Assembler，`assembled=true` 放行交付；两种情况都在摘要里附上
   `readiness` 供对照（不改写它）。

## 运行时机

pipeline 把 Reconciler 排在 Validator 之后、Assembler 之前，但 `index.md` 与其余最终文件由 Assembler
写出，组装前无法判定它们。因此 **`layout=single`**（`mode=backend` 单轨）下主会话按 `assembled` 输入
**调用两次**（同一份判定报告、同一套检查，后一次覆盖前一次）；**`layout=fullstack` 只调用一次**（见本节最后一条）：

| 调用 | 调用方 / 时点 | `assembled` | 判定范围 |
|---|---|---|---|
| 组装前（首次） | 主会话在 Validator 出报告、全部 Generator 跑完后调用 | `false`（默认） | 核对 `2-data-model.md`、范围内的 `3-backend-*.md`、模块覆盖、端点覆盖、10 章节。**跳过** `index.md`、最终链接、第 6 步测试计划落地与 Assembler 独占文件，不把它们记入任何数组，decision 可为 `PASS` |
| 组装后（复核，**仅 `layout=single`**） | 主会话在 Assembler 写完全部最终文件后**立即再调用一次**；`layout=fullstack` 不做这次调用 | `true` | 六步全跑：最终文件齐全（含 `index.md`）、`index.md` 链接可解析、模块/端点覆盖、10 章节、第 6 步测试计划落地（只核对范围内模块，范围外残留的 part 忽略、不 BLOCK）；任一范围内缺口即 `BLOCK`。单模块模式要求目标模块指南与目标模块测试段，而非每个模块 |

- 两次都由主会话串行调用（不派子代理），只读目录、只写同一份报告；判定范围写在报告之外的会话摘要里，
  报告形状不变（仍以五个判定键为准，单模块模式只多一个信息键 `singleModule`）。
- `layout=single` 的组装后复核是交付前的最后一道门禁：`assembled=true` 时缺 `index.md` 或任一最终文件就是
  `BLOCK`，不是「待写」；`BLOCK` 期间不交付目录。`layout=fullstack` 没有这次调用，交付门禁是 CK3（阶段 5）
  与阶段 6 的 `scripts/fullstack/check_output.py`。
- Assembler 的「质量清单」5 项与本阶段第 1-5 步一一对应；第 6 步（测试计划落地）没有对应清单项，
  只由组装后复核判定（`layout=single`）。组装后复核未通过即 BLOCK，不得只汇报「已完成」。
- `readiness=blocked` 不是 BLOCK 的理由（那是 Validator 的结论），但摘要必须写明，由用户决定是否继续。
- **`layout=fullstack`（父级流水线）只调用一次**：`assembled=false`（默认，不传 `true`），在阶段 5、CK3 之前按
  `backend/` 核对 Generator 已写出的指南，**不再安排组装后复核**。理由：`backend/index.md`、
  `backend/1-api-contract.md`、`backend/4-test-plan.md`、`backend/9-gap-analysis.md` 都是阶段 5.5 产物，而
  阶段 5.5 一定晚于 CK3——`temp/backend-reconciler-report.json` 已被 Unified Reporter 读走并据此定稿 readiness，
  之后再调用只会覆盖一份没有消费者的报告，它给出的 `BLOCK` 也没有处置方（CK3 已过，阶段 6 只复核）。
  因此 fullstack 下组装后那棵树的终检门禁是阶段 6 由 `agents/shared/fullstack-assembler.md` 调用的
  `scripts/fullstack/check_output.py`，不是本 agent 的第二次调用；`backend/**` 的最终齐全性与断链由它判定。
  顶层 `index.md` 是阶段 6 产物，任何一次调用都不核对它（口径见「布局（layout）」）。
- 上条的单次调用**只适用于 `layout=fullstack`**：`layout=single`（`mode=backend` 单轨）保留组装后那次
  `assembled=true` 复核（六步全跑、含 `index.md` 与第 6 步测试计划落地），两次调用的时点与判定范围逐字不变。

## BLOCK 处置与重跑落点

| 缺口 | 建议动作 |
|---|---|
| `missingFiles` 里的模块指南 | 重跑该模块 Generator |
| `missingFiles` 里的 `2-data-model.md` | 重跑 Data Model Designer（CK2 确认后渲染） |
| `missingFiles` 里的 `index.md`（`assembled=true` 时缺失） | 重跑 Assembler 写出 `index.md`，再以 `assembled=true` 复核 |
| `missingFiles` 里的 `index.md -> ...` | 重跑 Assembler 补文件，或删掉不该存在的链接行（如未生成 `feature-specs/`） |
| `missingModules` | 重跑缺失模块的 Indexer 与 Generator；单模块模式下非目标模块缺失不算缺口 |
| `missingEndpoints` | 重跑该模块 Generator，把端点补进「接口实现清单」；端点确实已废弃则回到 Contract Resolver 修订契约 |
| `missingSections`（指南 10 章节） | 重跑该模块 Generator 或用结构占位补齐章节标题（不代写正文） |
| `missingSections`（`4-test-plan.md` 模块段 / 子标题） | 重跑 Assembler 承接对应 `temp/test-plan-parts/` 的模块段；范围内模块缺 part 时先重跑该模块 Generator。不为范围外残留的 part 补段 |

## 失败处理

| 场景 | 处置 |
|---|---|
| `project-spec.json` / `contract.json` 缺失或非法 | 终止，要求重跑对应阶段；不写报告 |
| `outputDir` 不存在 | 终止，提示检查 `outputDir`；不创建目录、不猜路径 |
| 任一数组非空 | `decision=BLOCK`，暂停并展示清单；组装前不进入 Assembler、组装后不交付 |
| 四个数组全空 | `decision=PASS`：组装前交 Assembler，组装后放行交付 |
| `assembled=true` 且最终文件（含 `index.md`）缺失 | 记入 `missingFiles` → `decision=BLOCK`；重跑 Assembler 补齐后再次复核，不交付缺文件的目录 |
| 设置了 `moduleName` 但非目标模块的指南缺失 | **不 BLOCK、不记数组**：单模块交付只要求目标模块指南，另记 `singleModule: true` |
| 指南存在但为空文件 | 记为 `missingSections`（10 章节全缺），不算 `missingFiles` |
| `index.md` 存在但含本机绝对路径 | 记为 `missingFiles` 的 `index.md -> {绝对路径原文}`，交 Assembler 改写为相对链接 |
| 重跑 | 覆盖报告；排序去重后结果只由目录现状与两个事实文件决定 |

## 边界

- 只核对完整性：不判断内容对错、不判规则级别、不改写 readiness、不新增缺口类型。
- 不连接数据库、不执行 SQL、不启动服务；不读 `.env`、密钥、凭据；不把任何输入上传到第三方。
- 不派子代理：本阶段在主会话内串行完成。
- 不补写正文、不生成 DDL / 方法签名 / 测试用例、不发明模块或端点。
- 不改写 `3-backend-*.md`、`2-data-model.md`、`index.md` 与 `temp/` 事实；修复一律走重跑。
- 输出只有一个本地 JSON，路径相对 `outputDir`；不写绝对路径、不写时间戳。
