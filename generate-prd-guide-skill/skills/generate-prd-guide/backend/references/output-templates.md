# 输出模板（output-templates）

最终交付目录里每份文档的**骨架、占位符与取值口径**。Assembler（[assembler](../agents/assembler.md)）按本文件
组装；数据模型、模块指南、测试计划的正文由各自阶段填写，本文件只规定结构与字段来源，
**不提供任何业务内容**。

- 事实来源只有 `temp/project-spec.json`、`temp/contract.json`、`temp/data-model.json`、
  `temp/backend-validation-report.json` 与各阶段已产出的 Markdown；模板本身不引入新事实。
- 文件顺序固定（写入顺序即序号顺序）：
  `0-backend-validation-report.md` → `index.md` → `1-api-contract.md` → `2-data-model.md` →
  `3-backend-{moduleId}.md`（按 `moduleId` 码序）→ `4-test-plan.md` → `9-gap-analysis.md` →
  `feature-specs/`（可选）。
- 占位符 `{name}` 必须整体替换；形如 `<moduleId>` 的片段与含它的整段骨架一律放在 `text` 围栏内。
- 每个文件**恰好一行**元数据；时间戳只出现在该行，不进入标题、表格行与正文。
- 示例 JSON 必须能被 `json.loads` 解析；不写省略号、注释与伪键。

## 1 通用约定

### 1.1 占位符

| 占位符 | 取值来源 |
|---|---|
| `{projectName}` | `temp/project-spec.json.projectName`；为 `null` 时写 `[待确认]`（项目名缺失） |
| `{version}` | 输入参数 `version`，逐字搬运 |
| `{generatedAt}` | 组装时刻的 ISO-8601 UTC 时间戳（如 `2026-12-10T00:00:00Z`），只出现在元数据行 |
| `{readiness}` | 按 [assembler](../agents/assembler.md) 的就绪度算法得出：`ready` / `draft` / `blocked` |
| `{moduleId}` | `temp/project-spec.json.modules[].moduleId`，键空间与 `temp/contract.json.modules` 一致 |
| `{moduleName}` | `temp/project-spec.json.modules[].moduleName`，PRD 原文，不翻译 |
| `{endpointCount}` / `{moduleCount}` / `{tableCount}` | §1.3 的计数口径 |
| `{p0}` / `{p1}` / `{p2}` | `temp/backend-validation-report.json.counts`；报告缺失时写 `0` 并在摘要注明「validator 未运行」 |

`temp/contract.json` 的 `modules` 是对象，键为 `moduleId`（另有保留键 `shared`）；模板里写成
`modules[moduleId]` 时指这个对象的下标，不是数组下标。

### 1.2 元数据行与时间戳

每个输出文件在标题行**紧接着**插一行（中间不留空行），格式逐字如下：`index.md` 的元数据行位于第 3 行
（第 1 行标题、第 2 行 readiness），其余文件位于第 2 行。

```text
<!-- generatedAt: {generatedAt} · version: {version} · 时间戳仅此一行，重跑对比时删除 -->
```

- 只允许这一行含时间戳；表格行、图注、正文、SQL 注释里一律不写生成时间。
- 重跑对比的做法是**删掉含 `generatedAt` 或 `生成时间` 的行**后逐文件比较，因此除本行外内容必须只由输入决定。
- `feature-specs/` 是原样复制的副本，不插入、不改写元数据行。

### 1.3 计数口径

| 指标 | 来源与算法 |
|---|---|
| 模块端点数 | `temp/contract.json.modules[moduleId].endpoints` 的条数 |
| 项目端点数 | 各模块端点数 + `modules.shared.endpoints` 条数（不含 `unassigned`） |
| draft 端点数 | 上述端点中 `confidence == "draft"` 的条数 |
| 模块表数 | `temp/data-model.json.tables` 中 `ownerModule == moduleId` 的条数（含 `reuse: "new"` 与 `"existing"`） |
| 新表 / 复用表 | 分别数 `reuse == "new"` 与 `reuse == "existing"` |
| 字典数 / 权限点数 | `dictionaries[].dictCode` 与 `permissions[].perm` 各自去重后的条数 |
| 镜像文件数 | `temp/data-model.json.mirrors` 条数 |
| 缺口数 | `readiness` 只认校验报告 `counts`；`9-gap-analysis.md` 的行数另计，不参与 readiness |

`temp/data-model.json` 可缺。缺时所有计数列写 `[待确认]`，`2-data-model.md` 写结构占位（§1.5）。

### 1.4 路径与链接

- 文档内所有路径相对 `outputDir`：同目录文件写 `./{文件名}`，子目录写 `./feature-specs/{moduleId}.json`。
- 不写绝对路径、不写 `~`、不写 `../` 跳出 `outputDir`。
- `index.md` 的「产物链接」是唯一必须覆盖全部产物的位置；链接目标必须是本次实际写出的文件。
- 引用 `temp/` 下的中间产物时写**反引号路径**（如 `` `temp/contract.json` ``），不做成链接：
  中间产物不进交付目录，链接会断。

### 1.5 空态写法

| 场景 | 写法 |
|---|---|
| 某级别无缺口 | `无 P0 缺口。`（按级别分别写，不省略小节） |
| 校验报告缺失 | `validator 未运行`，同时 `readiness` 取 `draft` |
| 数据模型缺失 | `数据模型未生成（temp/data-model.json 缺失）` |
| 模块无端点 | `本模块暂无端点（契约分片为空）` |
| 值未知但必须出现 | `[待确认]` + 一句依据；不得写 `unknown`、`N/A`、`-` 这类含混占位 |
| 共享端点为空 | `无共享端点。` |

## 2 `0-backend-validation-report.md`

排序第一。把 `temp/backend-validation-report.json` 渲染成可读报告；不重新判级、不改写 `message`。

### 2.1 结构

````text
# 后端校验报告（{projectName} · {version}）
<!-- generatedAt: {generatedAt} · version: {version} · 时间戳仅此一行，重跑对比时删除 -->

## 摘要

| 项 | 值 |
|---|---|
| readiness | {readiness} |
| P0 | {p0} |
| P1 | {p1} |
| P2 | {p2} |
| 结论 | {一句话：可进入实现 / 需确认后进入 / 阻塞} |

## P0 阻塞项

| 规则 | 说明 | 证据 |
|---|---|---|
| {rule} | {message} | `{evidence}` |

## P1 需确认项

| 规则 | 说明 | 证据 |
|---|---|---|
| {rule} | {message} | `{evidence}` |

## P2 提示项

| 规则 | 说明 | 证据 |
|---|---|---|
| {rule} | {message} | `{evidence}` |

## readiness 判定

| 条件 | 取值 |
|---|---|
| 存在 P0（`counts.P0 > 0` 或任一 `findings[].level == "P0"`） | `blocked` |
| 无校验报告 | `draft`（原因：validator 未运行） |
| 无 P0 但有 P1（`counts.P1 > 0` 或任一 `findings[].level == "P1"`） | `draft` |
| 存在任一 `未评估（证据不可用）` / `未评估（单模块模式）` P2 占位 | `draft`（未评估状态，不是规则降级） |
| 无 P0、无 P1 | `ready` |
| 契约存在 `confidence: "draft"` 端点 | 不得写 `ready`，降为 `draft` |

`未评估（证据不可用）` / `未评估（单模块模式）` 占位仍按 `P2` 计入 `counts.P2` 与 P2 提示表，
只是同一个占位同时把 readiness 压到 `draft`；计数口径不因这一行改变。

## 失败规则

| 规则 | 级别 | 处置 | 修复建议 |
|---|---|---|---|
| {rule} | {level} | {暂停 / 记录 / 提示} | {建议动作，来源见下} |
````

### 2.2 字段来源与纪律

| 章节 | 来源 |
|---|---|
| 摘要 `readiness` / 计数 | 校验报告 `readiness`（缺失时按 §2.3 规则推导）与 `counts`；见 §2.3 |
| P0 / P1 / P2 表 | `findings[]` 按 `level` 分组，组内按 `rule` 码序；`message`、`evidence` 逐字搬运 |
| readiness 判定 | 固定表（本文件），不由 Assembler 现场编造 |
| 失败规则 | 同一 `findings[]` 再按 `rule` 聚合一次，`处置` 按校验规则的级别语义（P0 阻塞 / P1 记录 / P2 提示），修复建议写报告 `message` 已含的动作或 `[待确认]` |

- 报告缺失或无法解析：本文件仍必须写出，摘要写 `readiness = draft`、`validator 未运行`，三个级别表写
  `validator 未运行，无数据。`，失败规则表写 `—（validator 未运行）`。
- 不改写 `rule`、`level`、`message`、`evidence`；不合并两条 finding，也不丢弃未知 `rule`（未知规则照原样展示）。

### 2.3 报告 JSON 形状

`temp/backend-validation-report.json` 由 Validator 产出，Assembler 只读：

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

- 级别判定只有一条规则：`counts` 与 `findings[].level` 取并集（任一 P0 → `blocked`；否则任一 P1 → `draft`；
  否则 `ready`），两者不一致时即取更严格的一档；只有 `findings` 缺席时才单用 `counts` 推导。
  规则全文见 [assembler](../agents/assembler.md) 的「就绪度」，此处不另立口径。
- `readiness` 可缺：缺时按上一条规则从 `counts` / `findings` 推导；报告给了 `readiness` 但与判定冲突时，
  取两者中更严格的一档（`blocked` > `draft` > `ready`），并在摘要「结论」写明「报告 readiness 与 counts
  不一致」，不允许把 `blocked` 放宽成 `ready`。
- `findings` 允许为空数组；不得为 `null`。

## 3 `index.md`

项目地图 + 模块清单 + API/ER 概览 + 缺口摘要 + 产物链接。**第 1 行是标题，第 2 行逐字是
`readiness: <ready|draft|blocked>`**（行首无空格、不加粗、不加冒号变体），第 3 行是元数据行。

### 3.1 结构

````text
# {projectName} 后端开发指南
readiness: {readiness}
<!-- generatedAt: {generatedAt} · version: {version} · 时间戳仅此一行，重跑对比时删除 -->

## 项目地图

- 需求来源：`{projectSpecSource.prdPath}`（归一化稿 `temp/prd.normalized.md` 只在 temp，不随交付目录发布）
- 契约来源：{contract.source.type}（`{contract.source.ref}` 或 `null`）
- 规模：{moduleCount} 个模块 / {endpointCount} 个端点 / {newTableCount} 张新表 / {reuseTableCount} 张复用表 / {dictCount} 个字典 / {permCount} 个权限点
- 共享项：实体 {sharedEntities}；字典 {sharedDictionaries}；端点 {sharedEndpointCount} 个

```mermaid
flowchart LR
  M1["{moduleId} {moduleName}"] --> M2["{depModuleId} {depModuleName}"]
  S["shared 平台能力"] --> M1
```

## 模块清单

| moduleId | 模块名 | 端点数 | 表数 | readiness | 依赖 |
|---|---|---|---|---|---|
| {moduleId} | {moduleName} | {moduleEndpointCount} | {moduleTableCount} | {readiness} | {dependsOn 或 —} |
| （合计） | {moduleCount} 个模块 | {endpointCount} | {tableCount} | {readiness} | — |

单模块模式（设置了 `moduleName`）在此默认全项目形状上扩展，**不改变**默认形状：

- 在 `index.md` 项目地图（mermaid 图）之前插入一行 `交付范围：单模块局部交付（{moduleId}）`；
- 模块清单表末追加 `交付` 列：目标模块写 `已交付`，其余模块写 `未生成（单模块模式）`；
- 仍列出**全部项目模块**，并保留「（合计）」行（合计口径不变）。

## API 概览

| 分组 | 端点数 | draft | 方法分布 | 备注 |
|---|---|---|---|---|
| {moduleId} {moduleName} | {n} | {draft} | {GET 2 / POST 1} | {—} |
| shared | {n} | {draft} | {GET 3} | 共享平台端点 |
| unassigned | {n} | — | — | 未归属，见 `./1-api-contract.md` 末节 |

## ER 摘要

- 新表 {newTableCount} 张、复用表 {reuseTableCount} 张；完整 ER 图与 DDL 见 `./2-data-model.md`
- 按模块：{moduleId} → {表名（new/existing）…}

| 表名 | 归属模块 | 复用标记 | 说明 |
|---|---|---|---|
| {tableName} | {ownerModule} | {new / existing} | {注释} |

## 缺口摘要

| 级别 | 数量 | 说明 |
|---|---|---|
| P0 | {p0} | {无 P0 缺口。 / 阻塞项见 ./0-backend-validation-report.md} |
| P1 | {p1} | {需确认项} |
| P2 | {p2} | {提示项} |

- 契约缺口 {contractGapCount} 条、项目事实缺口 {projectSpecGapCount} 条，明细见 `./9-gap-analysis.md`

## 产物链接

- [后端校验报告](./0-backend-validation-report.md)
- [接口契约](./1-api-contract.md)
- [数据模型](./2-data-model.md)
- [后端实现指南 · {moduleId}](./3-backend-{moduleId}.md)（每个模块一行，按 moduleId 码序）
- [测试计划](./4-test-plan.md)
- [缺口分析](./9-gap-analysis.md)
- 共享事实副本：`./feature-specs/{moduleId}.json`（仅当提供 `featureSpecDir`；无则不写本行）
````

单模块模式（设置了 `moduleName`）下「产物链接」只列**本次实际写出**的文件：仅出现目标模块的
`[后端实现指南 · {moduleId}](./3-backend-{moduleId}.md)` 一行，其余模块的指南链接不写（链接目标必须真实存在，
不留死链）；`1-api-contract.md`、`2-data-model.md` 仍是全项目事实，照常链接。

`layout=fullstack`（父级流水线，阶段 5.5）下本模板的差异只有三处，其余逐字沿用（口径见
[assembler](../agents/assembler.md)「布局（layout）」）：

- 「产物链接」去掉 `[后端校验报告](./0-backend-validation-report.md)` 一行，并删除
  `feature-specs/` 那一行；不改成 `../0-validation-report.md`（统一报告的入口是顶层 `index.md`）。
- 「缺口摘要」P0 行的说明列写「阻塞项见交付根 `0-validation-report.md`（统一报告）」，
  不引用 `./0-backend-validation-report.md`。
- 全部路径加 `backend/` 前缀（模板内的 `./` 链接仍相对 `backend/index.md` 自身），并可按
  `references/shared/fullstack-output.md` §7 增加 `../index.md`、`../shared/*.json` 链接。

### 3.2 约束

- 模块清单的 `readiness` 列**写项目 readiness**：`findings` 没有 `moduleId` 字段，Assembler 不按
  `message` 文本猜模块级结论。需要模块级结论时看 `0-backend-validation-report.md` 的证据列。
- `flowchart` 的节点 ID 用 `M1..Mn` 顺序编号（`moduleId` 含短横线，直接做节点 ID 会破坏 mermaid 语法），
  标签写 `{moduleId} {moduleName}`；依赖边只来自 `project-spec.modules[].dependsOn`，不推断。
- 无依赖时只画节点，不画边；`shared` 节点只在 `project-spec.shared` 非空时出现。
- 链接必须指向本次实际写出的文件；`feature-specs/` 未生成时删除该行，不留死链。

## 4 `1-api-contract.md`

全项目契约，按模块分组。端点表列固定为
`operationId | 方法 | 路径 | 鉴权 | 请求 | 响应 | 幂等 | confidence`，列名与顺序不得改动。

### 4.1 结构

````text
# 接口契约（{projectName} · {version}）
<!-- generatedAt: {generatedAt} · version: {version} · 时间戳仅此一行，重跑对比时删除 -->

## 概览

- 契约来源：{openapi / markdown / draft}（`{source.ref}` 或 `null`）
- 统一前缀：`{shared.basePath}`；分页默认：{pageNum / pageSize / 10}
- 鉴权基线：{登录：是 / 否}；分页端点 {pagedCount} 个；导出端点 {exportCount} 个
- 规模：{endpointCount} 个端点（模块 {moduleEndpointCount} + 共享 {sharedEndpointCount}），draft {draftCount} 个

## {moduleName}（{moduleId}）

| operationId | 方法 | 路径 | 鉴权 | 请求 | 响应 | 幂等 | confidence |
|---|---|---|---|---|---|---|---|
| {operationId} | {GET} | `{/system/device/page}` | {鉴权单元格} | {请求单元格} | {响应单元格} | {idempotency} | {confidence} |

### 鉴权例外（本模块）

| operationId | 依据 |
|---|---|
| {operationId} | {auth.exception 全文} |

## 共享平台端点（shared）

| operationId | 方法 | 路径 | 鉴权 | 请求 | 响应 | 幂等 | confidence |
|---|---|---|---|---|---|---|---|
| {operationId} | {GET} | `{/system/dict/data/type/{dictType}}` | {鉴权单元格} | {请求单元格} | {响应单元格} | none | {confidence} |

### 鉴权例外（shared）

| operationId | 依据 |
|---|---|
| {operationId} | {auth.exception 全文} |

## 未归属端点（unassigned）

| operationId | 方法 | 路径 | 摘要 | 来源 |
|---|---|---|---|---|
| {operationId} | {GET} | `{/system/alarm/list}` | {summary} | `{source}` |

## 请求 / 响应字段

| 模块 | DTO | 字段 | 类型 | 必填 | 来源 |
|---|---|---|---|---|---|
| {moduleId} | {DeviceSaveDTO} | {deviceCode} | string | 是 | {apiDoc} |

## 枚举与字典

| 枚举 | 来源 | 字典编码 | 取值 |
|---|---|---|---|
| {device_status} | dict | {device_status} | {0 正常}、{1 停用} |

## 错误码汇总

| 端点 | code | message | when |
|---|---|---|---|
| {operationId} | {500} | {操作失败} | {设备编码重复或保存失败} |
````

### 4.2 单元格渲染规则

| 字段 | 写入规则 |
|---|---|
| 鉴权 | `auth.login: false` → `公开`；`auth.perms` 非空 → `` `@RequiresPermissions("{perms}")` ``；`perms` 为 `null` 且 `exception` 含「待确认」→ `待确认`；其余 `perms: null` → `仅登录（见鉴权例外）` |
| 请求 | `query` 与 `body` 拼接为 `query: {DTO 或参数列表}；body: {DTO 或 —}`；两者都空写 `—`（不得写 `null`） |
| 响应 | `response.wrapper` 后接 `←` 与 `fields`（空写 `—`）；导出端点追加 `（blob）` |
| 幂等 | 逐字写 `idempotency` 值；`none` 对写端点不改写、不补注释 |
| confidence | 逐字写 `high` / `medium` / `draft`；`draft` 不折叠、不省略 |

- 路径列放行内代码并保留 `{name}` 路径变量原样；加 `basePath` 前的形态不出现（`path` 本就不含前缀）。
- 端点顺序与 `temp/contract.json` 一致（模块内按 `path` 码序、再按 `method`），不重排。
- `modules.shared` 端点单独成节，不复制进任何模块节；`unassigned` 只出现在末节，不混入模块表。
- 每个含 `perms: null` 端点的分组（含 `shared`）都要有自己的「鉴权例外」小节，`exception` 全文照抄。
- 字段、枚举两节只渲染 `schemas` / `enums` 已有内容；某模块为空时该节写 `无` 或不列该模块行，不编造字段。
- 错误码汇总把各端点 `errors[]` 拉平成行；`errors` 全空时写 `无错误码声明。`

## 5 `2-data-model.md`

全项目数据模型：ER mermaid、新表 DDL、复用表、字典种子、权限种子、镜像文件清单。
正文由数据模型阶段产出，本节规定必备小节与可重复执行的写法。

### 5.1 结构

````text
# 数据模型（{projectName} · {version}）
<!-- generatedAt: {generatedAt} · version: {version} · 时间戳仅此一行，重跑对比时删除 -->

## 概览

- 新表 {newTableCount} 张、复用表 {reuseTableCount} 张；字典 {dictCount} 个；权限点 {permCount} 个
- 数据隔离：{含 dept_id 的表清单 或 无}

## ER 图

```mermaid
erDiagram
  smart_park_area ||--o{ smart_park_device : "包含"
  smart_park_device ||--o{ smart_park_device_log : "状态流水"
```

## 表清单

| 表名 | 归属模块 | 复用标记 | 主键 | 说明 |
|---|---|---|---|---|
| {tableName} | {ownerModule} | {new / existing} | {id} | {注释} |

## 新表 DDL

### {tableName}

```sql
CREATE TABLE IF NOT EXISTS `{tableName}` (
  /* 列定义逐列写出，不得省略：主键、dept_id、审计列、del_flag、remark、索引；完整示例见 5.2 */
);
```

## 守卫式变更（ALTER）

```sql
-- 逐列 / 逐索引守卫，见 5.2
```

## 复用表

| 表名 | 复用来源 | 本模块使用的列 | 归属 |
|---|---|---|---|
| {sys_user} | {existingSchemaPath 或平台已有} | {user_id, dept_id} | shared |

## 字典种子

```sql
-- 每个 dictCode 一组 sys_dict_type + sys_dict_data，显式 ID、INSERT IGNORE；写法见 5.3
```

## 权限种子

```sql
-- 每个权限点一行 sys_menu（menu_type 取 M/C/F、显式 menu_id）；写法见 5.3
-- sys_role_menu 仅在 PRD 明确角色时生成
```

## 镜像文件清单

| 类型 | 路径 | 需同步的块 |
|---|---|---|
| 应用自建表 DDL | smartpark-modules/{module}/src/main/resources/schema.sql | 新表 DDL |
| 应用种子 | smartpark-modules/{module}/src/main/resources/data.sql | 字典 / 权限种子 |
| 容器初始化 | docker/mysql-init/01-schema.sql、02-data.sql | 同上 |
| 停机迁移 | docker/mysql-migrate/{migrationDate 或 YYYY-MM-DD}-{topic}.sql（配套同名 .sh） | 同上 |

## 待确认

| 项 | 原因 | 来源 |
|---|---|---|
| [待确认] | {缺什么} | `temp/data-model.json.gaps` |
````

- 「镜像文件清单」表是 ruoyi-mp（`mirrorMode=repo-files`）示例；`mirrorMode=none` 时整节只写
  `无仓库镜像（所选 profile 的 mirrorMode=none）`，不列任何仓库或容器路径。
- 停机迁移行的日期：提供了 `migrationDate` 时逐字使用（`YYYY-MM-DD`）；未提供时写字面占位
  `{YYYY-MM-DD}`（这是**刻意的固定值**，不是待替换的模板变量），不写运行当天日期，保证重跑逐字节一致。

### 5.2 新表 DDL 与守卫式 ALTER

`CREATE TABLE IF NOT EXISTS` 是唯一的新表写法；列变更不用 MySQL 不支持的 `ADD COLUMN IF NOT EXISTS`，
改用 `information_schema` 判存 + 动态 SQL，保证重复执行不报错。

```sql
CREATE TABLE IF NOT EXISTS `smart_park_device_log` (
  `id` bigint NOT NULL COMMENT '主键',
  `device_id` bigint NOT NULL COMMENT '设备ID',
  `dept_id` bigint NULL COMMENT '归属部门（数据隔离）',
  `old_status` varchar(16) NULL COMMENT '原状态',
  `new_status` varchar(16) NOT NULL COMMENT '新状态',
  `oper_by` varchar(64) NULL COMMENT '操作人',
  `oper_time` datetime NULL COMMENT '操作时间',
  `create_by` varchar(64) NULL COMMENT '创建者',
  `create_time` datetime NULL COMMENT '创建时间',
  `update_by` varchar(64) NULL COMMENT '更新者',
  `update_time` datetime NULL COMMENT '更新时间',
  `del_flag` char(1) NOT NULL DEFAULT '0' COMMENT '删除标志（0 正常 2 删除）',
  `remark` varchar(255) NULL COMMENT '备注',
  PRIMARY KEY (`id`),
  KEY `idx_device_log_device` (`device_id`),
  KEY `idx_device_log_dept` (`dept_id`),
  KEY `idx_device_log_time` (`oper_time`)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COMMENT = '设备状态变更流水';
```

列守卫（加列）：

```sql
SET @ddl := (
  SELECT IF(
    COUNT(*) = 0,
    'ALTER TABLE `smart_park_device` ADD COLUMN `remark` varchar(255) NULL COMMENT ''备注''',
    'DO 0'
  )
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'smart_park_device'
    AND COLUMN_NAME = 'remark'
);
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
```

索引守卫（加索引）：

```sql
SET @ddl := (
  SELECT IF(
    COUNT(*) = 0,
    'ALTER TABLE `smart_park_device` ADD INDEX `idx_device_area` (`area_id`)',
    'DO 0'
  )
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'smart_park_device'
    AND INDEX_NAME = 'idx_device_area'
);
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
```

- 每张新表必须齐备：主键、`dept_id`（需要隔离时）、`del_flag`、四个审计列、`remark`、注释、必要索引。
- 默认列按所选 profile 补；`columns[]` 已显式出现的列按列名去重（显式列优先），不重复输出。
- 复用表**不重复 DDL**，只在「复用表」小节列出本模块用到的列。
- 禁止 `DROP`、`TRUNCATE`、`UPDATE` 数据行的语句进入本文档；数据修复走停机迁移脚本并标 `[待确认]`。

### 5.3 字典与权限种子

```sql
INSERT IGNORE INTO sys_dict_type (dict_id, dict_name, dict_type, status, create_by, create_time)
VALUES (1001, '设备状态', 'device_status', '0', 'admin', '2026-12-10 10:00:00');

INSERT IGNORE INTO sys_dict_data (dict_code, dict_sort, dict_label, dict_value, dict_type, create_by, create_time)
VALUES (10011, 1, '正常', '0', 'device_status', 'admin', '2026-12-10 10:00:00'),
       (10012, 2, '停用', '1', 'device_status', 'admin', '2026-12-10 10:00:00');
```

菜单/权限种子写成填空式，具体值只能来自数据模型阶段，不在模板里预置：

```text
INSERT IGNORE INTO sys_menu (menu_id, menu_name, parent_id, order_num, path, component, menu_type, perms, create_by, create_time)
VALUES (<menu_id>, '<菜单名>', <parent_id>, <order_num>, '<path>', '<component>', '<M|C|F>', '<perms>', 'admin', '<create_time>');
```

- `dict_type` / `perms` 全项目去重：同一 `dictCode` 只出现一次，跨模块共享只生成一次。
- 种子表与写法跟随所选 profile：上面的 `sys_dict_type` / `sys_dict_data` / `sys_menu` SQL 是 ruoyi-mp 示例。
  plain-spring（`mirrorMode=none`）在 PRD 明确复用平台表时保留这些种子；没有种子来源时不写种子 SQL，
  也不发明种子表。种子是否存在由 `data-model.json` 与 PRD 决定，不因切换 profile 删除。
- 没有种子来源的权限点不写 INSERT，改为「待确认」行并注明「如需按钮级授权，需先补 C 菜单与 F 权限种子」。
- `sys_role_menu` 只在 PRD 明确角色时生成；先确认 `sys_menu` 行存在，避免孤儿授权。

### 5.4 `temp/data-model.json` 最小示例

Assembler 用它取表数、字典数、权限数与镜像清单：

```json
{
  "schemaVersion": "1.0",
  "tables": [
    {
      "tableName": "smart_park_device",
      "ownerModule": "device",
      "reuse": "existing",
      "columns": [
        { "name": "device_code", "type": "varchar(64)", "nullable": false, "comment": "设备编码" }
      ],
      "indexes": []
    },
    {
      "tableName": "smart_park_device_log",
      "ownerModule": "device",
      "reuse": "new",
      "columns": [
        { "name": "device_id", "type": "bigint", "nullable": false, "comment": "设备ID" }
      ],
      "indexes": []
    }
  ],
  "dictionaries": [
    {
      "dictCode": "device_status",
      "dictName": "设备状态",
      "ownerModule": "device",
      "items": [{ "label": "正常", "value": "0", "sort": 1 }]
    }
  ],
  "permissions": [{ "perm": "system:dict:list", "ownerModule": "dict", "type": "F", "menuId": 10001 }],
  "mirrors": ["smartpark-modules/smartpark-system/src/main/resources/schema.sql"],
  "gaps": []
}
```

- 示例中的 `mirrors` 值是 ruoyi-mp（`mirrorMode=repo-files`）写法；plain-spring（`mirrorMode=none`）为 `"mirrors": []`。

## 6 `3-backend-{moduleId}.md`

每个模块一份，文件名 `3-backend-{moduleId}.md`，按 `moduleId` 码序写出。**正文必须含下列 10 个章节，
标题文字不得改写**（编号可保留 1–10）：

1. 模块概览
2. 包结构与文件清单
3. 接口实现清单
4. 库表与字段映射
5. 业务逻辑
6. 权限与数据范围矩阵
7. 字典与种子数据
8. 非功能
9. 测试清单
10. 特别强调与风险

§1「模块概览」的「业务范围」行：`prdChapters` 为空（projectSpec 启动、无 PRD 章节）时写
`—（projectSpec 启动，无 PRD 章节）`，不留悬空的 `{}` 或空串。

### 6.1 结构

````text
# {moduleName} 后端实现指南（{moduleId}）
<!-- generatedAt: {generatedAt} · version: {version} · 时间戳仅此一行，重跑对比时删除 -->

> readiness: {readiness} · 契约：`./1-api-contract.md` · 数据模型：`./2-data-model.md`

## 1. 模块概览

- 业务范围：PRD 章节 {prdChapters}；页面 {pages}
- 规模：端点 {n} 个、表 {n} 张、字典 {n} 个、权限点 {n} 个
- 依赖模块：{dependsOn 或 无}
- 就绪度：{readiness}；缺口见 `./9-gap-analysis.md`

## 2. 包结构与文件清单

```text
com.ruoyi.smartpark.{module}
├── controller/{Controller}.java
├── service/I{Entity}Service.java
├── service/impl/{Entity}ServiceImpl.java
├── mapper/{Entity}Mapper.java
├── entity/{Entity}.java
├── dto/{Entity}QueryDTO.java
├── dto/{Entity}SaveDTO.java
├── vo/{Entity}VO.java
└── support/{协作者}.java
src/main/resources/mapper/{module}/{Entity}Mapper.xml
```

- 上面的包树是 ruoyi-mp（`mirrorMode=repo-files`）示例，按所选 profile 替换：plain-spring 为
  `com.example.{module}`，含 `repository/`，无 mapper 接口与 Mapper XML。

| 文件 | 类型 | 说明 | 来源 |
|---|---|---|---|
| {文件路径} | {Controller / Service / Impl / Mapper / Entity / DTO / VO / XML} | {一句职责} | {`temp/backend-index/{moduleId}.json`} |

## 3. 接口实现清单

| 端点 | Controller 方法 | 注解 | 入参 | 出参 | 错误码 | 权限 | 数据范围 | 日志 |
|---|---|---|---|---|---|---|---|---|
| {GET /system/device/page} | {page(DeviceQueryDTO q)} | {注解单元格} | {DeviceQueryDTO} | {PageResult<DeviceVO>} | {500} | {权限单元格} | {deptAlias=d} | {否} |

### 端点明细 · {operationId}

```text
{注解行：按 6.2 的顺序写登录门 / 权限点（仅种子存在时）/ 数据范围 / 日志 / 映射，一行一个}
{方法签名：{返回类型} {方法名}({入参类型} {参数名})}
```

- 注解、类型、路径一律取自本模块契约与代码事实（`temp/contract.json`、`temp/backend-index/{moduleId}.json`），
  不套用其他模块的示例；`{...}` 必须整体替换，未替换的占位符进产物即视为失败。
- 入参 / 出参字段：{DTO 字段清单，引用契约 schemas}
- 错误码：{code / message / when}
- 事务与幂等：{事务边界；idempotency 值}

## 4. 库表与字段映射

| 列 | 类型 | Entity 字段 | DTO 字段 | VO 字段 | 契约字段 | 备注 |
|---|---|---|---|---|---|---|
| {device_code} | {varchar(64)} | {deviceCode} | {deviceCode} | {deviceCode} | {deviceCode} | {—} |
| {dept_id} | {bigint} | {deptId} | {—} | {deptId} | {—} | {数据隔离，不可改} |
| del_flag | char(1) | delFlag | {—} | {—} | {—} | 逻辑删除（0 正常 / 2 删除）；手写 SQL 必须自行过滤 |

- 复用表：{表名}（{existingSchemaPath 来源}），本模块只读 {列清单}，不重复建表。

## 5. 业务逻辑

| 主题 | 规则 | 来源 |
|---|---|---|
| 事务边界 | {单表写 / 多表写在 {方法} 上加 @Transactional} | {PRD 章节 / 契约} |
| 校验 | {唯一键、必填、跨字段约束} | {PRD / API} |
| 状态机 | {状态 → 状态，终态可达} | {PRD} |
| 副作用 | {流水、消息、缓存} | {PRD} |
| 并发与幂等 | {idempotency 策略与实现手段} | {契约} |

## 6. 权限与数据范围矩阵

| 端点 | 登录 | 权限点 | 权限来源 | 数据范围 | 越权返回 |
|---|---|---|---|---|---|
| {GET /system/device/page} | 是 | {—（无种子）} | {登录门裁定} | {deptAlias = "d"} | {403 同一条业务提示} |

### 无种子例外

{按 6.3 口径写例外原因：种子（`sys_menu.perms`）没有 {module}:{entity}:{action}，本端点只挂登录门；权限列写「—（无种子）」，不写权限注解}

## 7. 字典与种子数据

| dictCode | 名称 | 取值 | 种子位置 |
|---|---|---|---|
| {device_status} | {设备状态} | {0 正常、1 停用} | {按所选 profile：ruoyi-mp 为 schema/data.sql + docker/mysql-init；plain-spring 为 ./2-data-model.md} |

## 8. 非功能

| 项 | 约定 |
|---|---|
| 分页 | {pageNum / pageSize 默认值与上限} |
| 导出 | {responseType=blob；分页为 null} |
| 审计 | {create_by/create_time/update_by/update_time 由 MyMetaObjectHandler 填充} |
| 日志 | {@Log 的 title / businessType} |
| 性能 | {需要的索引；禁止的 N+1} |

## 9. 测试清单

| 用例 | 类型 | 期望 |
|---|---|---|
| {正常分页} | 正常 | {返回 PageResult，行数与种子一致} |
| {无权限访问} | 反例 | {403} |
| {越权 dept} | 数据范围 | {不可见} |

## 10. 特别强调与风险

- 权限：无种子端点只挂 {登录门注解}；补权限需先补 C/F 种子
- 逻辑删除：手写 SQL（XML 与 @Select）必须自带 `del_flag = '0'` 过滤
- 数据权限插值：只允许 `${q.params.dataScope}`、`${params.dataScope}`、`${<ident>.params.dataScope}` 三种形式
  （`<ident>` 换成简单标识符）；其余插值写法一律按 B09 记 P0
- 契约 draft 端点：{列出，说明重跑后才可升级}
- 跨模块依赖：{依赖模块的端点/表，禁止重复建表}
````

`${}` 白名单口径（本文件的规定，不写进产物）：上面三种形式全部允许，**包括裸 `${params.dataScope}`**；
除此之外的任何 `${...}`（如 `${ew.sqlSegment}`、`${orderBy}`、手工拼接出来的同类写法）一律按 B09 记 P0，
不得用「框架会自动注入」之类理由放行。`${}` 只用于数据权限片段，不用于表名、列名、排序或权限串。

### 6.2 关键片段

接口实现清单的注解单元格按「登录 + 权限 + 数据范围 + 日志 + 映射」顺序拼，空格分隔：

```text
@RequiresLogin @DataScope(deptAlias = "d") @GetMapping("/page")
@RequiresPermissions("system:dict:list") @Log(title = "字典类型", businessType = BusinessType.QUERY) @GetMapping("/page")
```

- 有种子权限点时**只写** `@RequiresPermissions("…")`，不叠加 `@RequiresLogin`（权限切面自带登录门）。
- 本节注解片段（含下面各条）都是 ruoyi-mp 示例；plain-spring 用 `@PreAuthorize` / `@DeptScope` / `@AuditLog`。
- 无种子权限点时写所选 profile 的登录门注解（ruoyi-mp 为 `@RequiresLogin`），权限列写 `—（无种子）`，来源列写裁定依据。
- 数据隔离实体（含 `dept_id`）的列表 / 详情 / 改 / 删必须出现 `@DataScope`；
  单表 MP 查询用 `DataScopeFragments` 时，数据范围列写限定表名（如 `smart_park_device`）。
- 写端点必须给 `@Log`；读端点只在有审计要求时给。

### 6.3 无种子例外（逐字口径）

本块是**口径说明，不复制到产物**；只有标了「写进指南」的那一句进正文。

````text
口径说明（不复制到产物）：

写进指南（放在「无种子例外」小节，逐字）：
- 项目种子（sys_menu 的 perms）没有 {module}:{entity}:{action} 时，本端点只挂登录门（@RequiresLogin），
  需要数据隔离时叠加 @DataScope(...)；权限列写「—（无种子）」，依据（例外原因）写在矩阵的「权限来源」列。

不写进指南（Generator 自检项）：
- 不要为这类端点补任何权限注解（含 @RequiresPermissions("...") 形式），也不要把种子里不存在的
  {module}:{entity}:{action} 字符串写进正文：RuoYi 对未授权权限点一律 403，角色界面里也不会有这个勾选项。
- 缺口清单同步登记「如需按钮级授权，需先补 C 菜单与 F 权限种子」，标 [待确认]。
````

- 该小节只需给出**登录门 + 例外原因**；`{module}` / `{entity}` / `{action}` 是文本占位符，按本模块实际命名替换，
  模板不预置任何具体模块的权限串。
- 该句的注解名按所选 profile 替换（plain-spring 为 `@PreAuthorize("isAuthenticated()")` 与 `@DeptScope(...)`）；
  句中的 `sys_menu` 是契约 `auth.exception` 原文（平台种子表名），不代表本模块要写 `sys_menu` 种子。
- 同一条替换规则适用于权限矩阵里的 `auth.exception` 引文：只引用原因与结论，原文位置写
  `./1-api-contract.md`；不把其他 profile 的注解名抄进指南，注解名按所选 profile 替换。
- 反向约束：`permission` 为 `null` 的端点，其端点明细、接口实现清单、权限矩阵三处都不得出现权限注解。

### 6.4 必须出现的占位符

| 占位符 | 出现位置 | 要求 |
|---|---|---|
| `{登录门注解}` | 接口实现清单、权限矩阵、特别强调 | 无种子端点必现（ruoyi-mp 为 `@RequiresLogin`，plain-spring 为 `@PreAuthorize("isAuthenticated()")`）；有种子端点不得叠加 |
| `{数据范围注解}` | 接口实现清单、权限矩阵 | 含 `dept_id` 的表对应端点必现（ruoyi-mp 为 `@DataScope`，plain-spring 为 `@DeptScope`），并写别名或限定表名 |
| `{权限注解}` | 接口实现清单、权限矩阵 | 仅当种子存在时出现（ruoyi-mp 为 `@RequiresPermissions`，plain-spring 为 `@PreAuthorize("hasAuthority(...)")`），字符串与种子 perms 逐字一致 |
| `del_flag` | 库表映射、业务逻辑、特别强调 | 新表 DDL 已有该列；手写 SQL 的过滤说明必现 |

## 7 `4-test-plan.md`

项目级 + 模块级；覆盖正常、反例、权限矩阵、数据范围、幂等五类，另按 profile 补逻辑删除反证。

### 7.1 结构

````text
# 测试计划（{projectName} · {version}）
<!-- generatedAt: {generatedAt} · version: {version} · 时间戳仅此一行，重跑对比时删除 -->

## 1 项目级

### 1.1 范围与环境

- 覆盖模块：{moduleList}；端点 {endpointCount} 个
- 环境：{本地 JUnit 5 + MockMvc；不连数据库、不起完整上下文}
- 通过标准：{全部 P0 用例通过；权限与数据范围两侧都验证}

### 1.2 测试数据与种子

| 类型 | 内容 | 来源 |
|---|---|---|
| 字典 | {device_status 0/1} | `./2-data-model.md` |
| 角色与授权 | {角色 → 权限点} | `./2-data-model.md` |
| 数据范围 | {部门树与 CUSTOM 范围} | {PRD 章节} |

### 1.3 权限矩阵

| 角色 | 权限点 | 预期 |
|---|---|---|
| {超管 *:*:*} | 全部 | 放行 |
| {无权限角色} | — | {403} |

### 1.4 回归与稳定性

- 与上一版对照：{变更端点数 / 变更表数}
- 重跑稳定性：除元数据外逐文件一致

## 2 模块测试

### 2.1 {moduleName}（{moduleId}）

#### 正常
| 用例 | 端点 | 前置 | 步骤 | 期望 | 来源 |
|---|---|---|---|---|---|
| {T-DEVICE-001} | {GET /system/device/page} | {种子数据} | {调用列表} | {PageResult，total 与种子一致} | {PRD 5.2} |

#### 反例
| 用例 | 端点 | 前置 | 步骤 | 期望 | 来源 |
|---|---|---|---|---|---|
| {T-DEVICE-002} | {POST /system/device} | {已存在 deviceCode} | {重复新增} | {错误提示，事务回滚} | {API} |

#### 权限矩阵
| 用例 | 端点 | 角色 | 期望 | 来源 |
|---|---|---|---|---|
| {T-DEVICE-003} | {GET /system/device/page} | {无权限角色} | {403} | {profile} |
| {T-DEVICE-004} | {GET /system/device/page} | {有权限角色} | {200} | {profile} |

#### 数据范围
| 用例 | 端点 | 范围 | 期望 | 来源 |
|---|---|---|---|---|
| {T-DEVICE-005} | {GET /system/device/page} | {DEPT_AND_CHILD} | {只见本部门及下级} | {PRD 5.4} |

#### 幂等
| 用例 | 端点 | 策略 | 期望 | 来源 |
|---|---|---|---|---|
| {T-DEVICE-006} | {POST /system/device} | {unique-key(deviceCode)} | {重复提交只落一条} | {契约} |
````

### 7.2 模块段来源与拼接

- 项目级部分由 Assembler 写（只引用项目事实与校验结论，不编造用例）。
- 每个模块的「2.x 模块测试」由 Generator 写入 `temp/test-plan-parts/{moduleId}.md`；Assembler 按
  `moduleId` 码序拼接为 `2.1`、`2.2`……，编号连续、不跳号。
- 模块段缺失时写结构占位：保留 `### 2.x {moduleName}（{moduleId}）` 与五个四级 `####` 小节标题，
  各表体写 `模块测试段未生成（temp/test-plan-parts/{moduleId}.md 缺失）`，不代写用例。
- 五类场景之外要求补逻辑删除反证时（profile §9），放在「反例」表并注明「逻辑删除：del_flag='2' 不可见」。
- 单模块模式（设置了 `moduleName`）下只拼接目标模块的 `temp/test-plan-parts/{moduleId}.md` 段落；
  其余模块不写占位、不留空小节，编号按实际拼接的模块连续（不跳号）。

## 8 `9-gap-analysis.md`

按级别汇总全项目缺口，每条给出**来源**与**建议动作**。编号 `GAP-001` 起连续，顺序固定
（P0 → P1 → P2；同级按来源顺序：校验 findings → 契约 gaps → 项目事实 gaps → 数据模型 gaps）。

### 8.1 结构

````text
# 缺口分析（{projectName} · {version}）
<!-- generatedAt: {generatedAt} · version: {version} · 时间戳仅此一行，重跑对比时删除 -->

## 摘要

| 级别 | 数量 | 说明 |
|---|---|---|
| P0 | {n} | {阻塞项} |
| P1 | {n} | {需确认项} |
| P2 | {n} | {提示项} |

- readiness 只由 `./0-backend-validation-report.md` 的 counts 决定；本文档的编号与计数不参与 readiness。

## P0（阻塞）

| 编号 | 级别 | 来源 | 模块 | 说明 | 建议动作 |
|---|---|---|---|---|---|
| GAP-001 | P0 | validator:{rule} | {moduleId 或 —} | {message} | {建议动作} |

## P1（需确认）

| 编号 | 级别 | 来源 | 模块 | 说明 | 建议动作 |
|---|---|---|---|---|---|
| GAP-002 | P1 | contract:api-missing | {moduleId} | {detail} | {建议动作} |

## P2（提示）

| 编号 | 级别 | 来源 | 模块 | 说明 | 建议动作 |
|---|---|---|---|---|---|
| GAP-003 | P2 | validator:{rule} | {moduleId 或 —} | {message} | {建议动作} |

## 来源对照

| 来源 | 原文位置 | 条数 |
|---|---|---|
| 校验规则 | `temp/backend-validation-report.json.findings` | {n} |
| 契约缺口 | `temp/contract.json.gaps` | {n} |
| 项目事实缺口 | `temp/project-spec.json.gaps` | {n} |
| 数据模型缺口 | `temp/data-model.json.gaps` | {n} |
````

### 8.2 级别与来源映射

| 来源 | 级别 | 说明列取哪个键 |
|---|---|---|
| 校验 findings | `finding.level`（唯一 P0 来源） | `message`；证据列在 `0-backend-validation-report.md` |
| 契约 `gaps` | 一律 P1（`api-missing` / `unassigned` / `enum-unresolved` / `auth-missing` / `conflict`） | `detail` |
| 项目事实 `gaps` | 一律 P1（`low-confidence` / `unassigned` / `empty-module` / `conflict`） | `detail` |
| 数据模型 `gaps` | 一律 P1（`type` ∈ `schema-unresolved` / `dictionary-unresolved` / `permission-unsourced` / `existing-schema-conflict`；`level` 等未知键忽略，P0 只来自校验 findings） | `detail` |

- **数据模型 gap 的固定形状**（数据模型阶段的固定口径，Assembler 只读）：`{type, detail, moduleId, source}`，
  可另带 `tableName` / `dictCode`；`type` 只能取上表四个值。`moduleId` 写「模块」列，`source` 写「来源」列
  （渲染为 `data-model:{type}`），`detail` 写「说明」列。
- 形状未知的条目（缺 `type` / `detail`、`type` 不在四个值内、出现其他键）**不猜测**：说明列写 `[待确认]`，
  级别固定 P1，来源列写 `data-model:unknown`，仍计 1 条，不丢弃、不跳过。
- `conflict` 若已被校验阶段升级为 P0，会另有一条 `finding` 行；此处保留 P1 行不删除，避免丢来源。
- 不合并跨来源的同类条目（来源不同就是两条线索）；摘要计数以校验报告 `counts` 为准。

### 8.3 建议动作映射

| 来源 / 类型 | 建议动作 |
|---|---|
| `api-missing` | 补充 API 文档（`apiDocPath` / `apiSource`）后重跑契约阶段，draft 端点才可升级 |
| `unassigned` | 在 CK1 指定归属，或补 `moduleMapPath` 后重跑 Project Planner |
| `enum-unresolved` | 补字典取值或 API `enum`，重跑契约与数据模型阶段 |
| `auth-missing` | 补 `sys_menu` 的 C/F 权限种子，或援引既有代码裁定后重写 `auth.exception` |
| `conflict` | 人工裁决后重跑对应阶段；契约一律以 API 为准 |
| `low-confidence` | 在 CK0 确认后把事实写回 `project-spec.json` |
| `empty-module` | 补 PRD 章节或改用 `moduleMapPath`；空模块不生成指南正文 |
| 校验 findings | 按 `rule` 的失败处理：P0 修复后重跑校验；P1 记录并确认；P2 提示 |
| 数据模型 gaps | 按 `type` 处理：`schema-unresolved` → 补表 / 列事实后重跑数据模型阶段；`dictionary-unresolved` → 补字典取值后重跑；`permission-unsourced` → 补 C/F 权限种子；`existing-schema-conflict` → 人工裁决 `existingSchemaPath`；形状未知写 `[待确认]` |

- 建议动作只能来自本表或报告原文，不写「可能」「建议考虑」这类无动作表述。
- 同一 `GAP-xxx` 编号在重跑中必须稳定：输入不变时条数与顺序不变。

## 9 `feature-specs/`

仅在提供 `featureSpecDir` 时生成；目录与文件由 Assembler 原样复制，**不改写内容、不改名内部字段**。

- 递归扫描 `featureSpecDir` 下 `*.json`（含子目录，文件名任意），逐个解析后取文件内 `moduleName`
  （去首尾空白）与 `project-spec.modules[].moduleName` 精确匹配；`moduleId` 不同不影响匹配。
- 命中即复制为 `feature-specs/{moduleId}.json`，字节级不变（元数据行也不插）。
- 同一 `moduleName` 命中多份导出时，取路径码序最小的一份，其余在会话摘要的「跳过文件」中列出。
- 未命中的文件不复制（其事实已由 Project Planner 记为 `unassigned` gap），仅在摘要列出。
- 解析失败、缺 `moduleName` 的文件跳过并列为「跳过文件」，不终止组装。
- 未提供 `featureSpecDir`、或目录下没有可复制文件时，**不创建** `feature-specs/` 目录，
  `index.md` 也不写该行。

## 10 组装收尾

- 组装完成后按 [assembler](../agents/assembler.md) 的「质量清单」自检五项规定；本文件只定义模板，
  自检口径以 agent 为准。
- 本文件中的示例（`smart_park_device`、`smart_park_device_log`、`device_status`、
  `system:dict:list`）取自 [ruoyi-mp profile](./stacks/ruoyi-mp.md) 的既成事实，只作模板示意，
  不得原样搬进与设备无关的项目产物。
