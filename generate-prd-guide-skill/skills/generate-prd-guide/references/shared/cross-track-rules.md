# 跨轨一致性规则 X01–X04

统一校验阶段的跨轨规则。它们只比较**前端实际承载的事实**与 L1/L2 事实，不重新解析 PRD，也不
改写任何输入文件。

- 输入：`temp/project-spec.json`、`temp/feature-spec.json`、`temp/frontend-bound-index.json`、
  `temp/contract.json`、`temp/data-model.json`；X01 在可用时另读 `temp/coverage-matrix.json`。
  跨轨校验跑在 Unified Reporter ⏸CK3 之前，`shared/` 尚未生成（阶段 6 才复制），因此一律取 `temp/`
  位置；复核已组装交付时把 `--project-spec/--feature-spec/--contract/--data-model` 显式指向
  `shared/` 同名文件即可，判定口径不变。
- 输出：finding 数组，固定四键 `{rule, level, message, evidence}`；由统一报告原样并入
  `shared/validation-report.json` 与 `0-validation-report.md`。
- 就绪度映射见 [fullstack-output](./fullstack-output.md) §3；X02 的 P0 直接阻塞。

## 1. 规则总表

| 规则 | 级别 | 检查 | 主要证据 |
|---|---|---|---|
| X01 | P1 | 前端绑定/覆盖矩阵引用的端点必须存在于 `contract.json` | `frontend-bound-index.bindings[]`；可用时 `coverage-matrix.pages[].actions[]` |
| X02 | P0（不一致）/ P1（字段找不到） | 前端实际承载的字段名/类型/必填性必须与契约一致 | `frontend-bound-index.pages[].modules[].fields[].api` |
| X03 | P1 | 前端字段 `dictCode` 必须存在于数据模型或 L0 字典表 | `feature-spec.pages[].modules[].fields[].dictCode` |
| X04 | P1 | `feature-spec` 模块必须存在于 `project-spec` | `feature-spec.pages[].modules[].moduleId` |

## 2. X01：端点存在性

**判定**

- 遍历 `frontend-bound-index.bindings[]`，对每条非空 `operationId`，必须在下列位置之一找到同名
  `operationId`：
  - `contract.modules[<moduleId>].endpoints[]`；
  - `contract.modules.shared.endpoints[]`。
- 只出现在 `contract.unassigned[]` 的端点**不算存在**；`unassigned` 不是已归属契约。
- `coverage-matrix.json` 可用时，对 `status: "covered"` 的每个 action，其 `endpointId` 也必须满足
  上述存在性；`draft` / `uncovered` 动作不参与 X01（分别由契约 draft 与矩阵 gap 负责）。
- 不得重新解析 PRD/API 文档判断端点；X01 只复用矩阵与绑定索引。

**级别**：P1。

**证据**

- 绑定侧：`frontend-bound-index.bindings[<i>].operationId`；
- 覆盖矩阵侧：`coverage-matrix.pages[<i>].actions[<j>]`。

**message**：写明引用来源与缺失的 `operationId`，例如
`前端绑定引用的端点 deviceExport 不存在于 contract.json`。

**修复**：补契约端点并重跑 Contract Resolver → Binder；或删除该动作/字段并重跑前端生成。

## 3. X02：字段名 / 类型 / 必填性一致

**比较对象**

- 遍历 `frontend-bound-index.pages[].modules[].fields[]` 中带 `api` 对象的字段。
- 只比较前端**实际承载**的三个维度：字段名（`apiFieldName`）、类型（`apiType`）、必填性（`required`）。
- **不比较**鉴权、幂等、错误码、分页等前端不承载的属性；这些属性只属于契约与后端指南。

**定位契约字段**

1. 若 `api.contractRef` 是字段定位（`contract.modules.<moduleId>.schemas.<DTO>.fields[<j>]` 或
   `contract.modules.shared.schemas.<DTO>.fields[<j>]`）且可解析，直接取该字段；
2. 否则按 `moduleId` 在 `contract.modules[<moduleId>].schemas` 中查找，找不到再查
   `contract.modules.shared.schemas`；DTO 键按码点升序、字段按数组顺序，取第一个 `name` 等于
   `apiFieldName` 的字段。

**判定**

| 情形 | 结果 |
|---|---|
| 字段名不一致（通过 `contractRef` 定位后 `name != apiFieldName`） | P0 |
| 类型不一致：两边去首尾空白、转小写后不相等（不做类型别名映射） | P0 |
| 必填性不一致：两边都非 `null` 且布尔值不同 | P0 |
| 契约中找不到该字段 | P1，message 必须含「契约中找不到字段」 |
| `apiFieldName` 为 `null`、`api.confidence` 为 `draft` / `unconfirmed`、或字段无 `api` 对象 | 跳过（占位与缺端点已由 Binder/readiness 负责） |

- 同一字段的多个维度不一致合并为**一条** P0 finding，message 列出全部不一致维度及期望值/实际值。
- `required` 任一侧为 `null` 时跳过必填性比较，不因此报 P0。
- 类型占位串（含 `[待确认:`）不得参与比较。

**级别**：不一致 P0；字段找不到 P1。

**证据**：`frontend-bound-index.pages[<pageIndex>].modules[<moduleIndex>].fields[<fieldIndex>].api`。

**message**：例 `字段「设备状态」类型不一致：契约 string，前端 Integer`。message 必须可定位到
页面/模块/字段中文名，且只由输入决定。

**修复**：以契约为准修正前端绑定或字段定义；契约本身错误则回 L1 修正后重跑 Binder 与前端生成。
前端与契约的字段名/类型/必填性不得出现第二套真相。

## 4. X03：字典编码存在性

**判定**

- 遍历 `feature-spec.pages[].modules[].fields[]` 的非空 `dictCode`（`null` / 空字符串跳过）。
- 该编码必须至少出现在：
  - `data-model.dictionaries[].dictCode`；或
  - `project-spec.modules[].dictionaries`；或
  - `project-spec.shared.dictionaries`。
- `data-model.json` 缺失或没有 `dictionaries` 键时，退化为只查 `project-spec`；仍找不到即报错，
  不得因为数据模型缺失而放行全部字典。

**级别**：P1。

**证据**：`feature-spec.pages[<i>].modules[<j>].fields[<k>].dictCode`。

**message**：例 `字段「设备状态」引用的字典 device_status 不存在于 data-model.json 或 L0 字典表`。

**修复**：在数据模型补字典种子，或修正字段 `dictCode` 后重跑对应阶段；不得在前端临时造字典。

## 5. X04：模块存在性

**判定**

- `feature-spec.pages[].modules[].moduleId` 必须逐字存在于 `project-spec.modules[].moduleId`。
- 比较区分大小写与短横线；`M1` 之类的局部编号必须已映射为正式 `moduleId`。
- 允许同一模块在多个页面重复出现；只校验存在性，不校验重复。

**级别**：P1。

**证据**：`feature-spec.pages[<i>].modules[<j>].moduleId`。

**message**：例 `feature-spec 模块 ghost 不存在于 project-spec.modules`。

**修复**：在 CK0 确认模块归属并补 `unassigned` gap，或修正 `feature-spec` 模块映射后重跑；
不通过新增「幽灵模块」消除报错。

## 6. finding 形状与排序

每条 finding 恰好四个键：

| 键 | 类型 | 规则 |
|---|---|---|
| `rule` | string | `X01` / `X02` / `X03` / `X04` |
| `level` | string | `P0` / `P1` / `P2` |
| `message` | string | 可直接展示的中文说明；不得为空；不含时间戳与绝对路径 |
| `evidence` | string | ASCII 定位串，使用 `文件.字段[下标].字段` 形式 |

```json
[
  {
    "rule": "X01",
    "level": "P1",
    "message": "前端绑定引用的端点 deviceExport 不存在于 contract.json",
    "evidence": "frontend-bound-index.bindings[0].operationId"
  },
  {
    "rule": "X02",
    "level": "P0",
    "message": "字段「设备状态」类型不一致：契约 string，前端 Integer",
    "evidence": "frontend-bound-index.pages[0].modules[0].fields[1].api"
  }
]
```

- 排序：`(level, rule, evidence, message)` 升序；`level` 的字符串序恰好是 `P0` → `P1` → `P2`。
- 去重键：`(rule, evidence, message)`；同一键只保留一条。
- 同一字段只产一条 X02；同一 `dictCode` 在同一字段只产一条 X03；同一模块只产一条 X04。

## 7. 与 readiness 的关系

| 命中 | readiness |
|---|---|
| 任一 X02 P0 | `blocked`，CK3 暂停 |
| X02 P1、X01、X03、X04 | 至多 `draft` |
| 无 X 规则命中 | 不改变前端 R / 后端 B 得出的 readiness |

- X 规则 findings 原样并入统一报告，不合并同号规则、不改级别。
- 存在 `unbound` / 契约 `draft` 时 readiness 已封顶 `draft`（分别由
  [Unified Reporter](../../agents/shared/unified-reporter.md) 就绪度表第 9 行与第 8 行落地，两者都不产
  finding）；X 规则不重复抬高或降低封顶。

## 8. 确定性与边界

- 只读输入，不修改 `project-spec.json`、`feature-spec.json`、`frontend-bound-index.json`、
  `contract.json`、`data-model.json`、`coverage-matrix.json`。
- 不写时间戳、不写生成命令、不写绝对路径；同一输入必须得到同一 findings 数组。
- 不把 X 规则扩成通用契约校验：字段级一致性只覆盖前端承载的三个维度；鉴权/幂等/错误码/
  分页留给后端 B 规则。
- 未知 `rule` 或未知 `level` 不得静默丢弃；按 `P1` 展示并保留原文，交人工确认。
