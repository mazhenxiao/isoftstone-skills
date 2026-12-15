# feature-spec.json 导出规则

本 skill 在 Assembler 阶段额外导出一份 `{outputDir}/feature-spec.json`，作为前端与后端 skill 之间的**模块级共享事实**。

> **定位边界**：`feature-spec.json` 只导出前端已经确认的事实（页面、模块、字段、字典、端点、缺口），**不是接口契约**。接口契约（鉴权、幂等、错误码、请求/响应体、状态机）由 `generate-backend-guide` 的 Contract Resolver 产出，以 `temp/contract.json`、`1-api-contract.md` 为准。消费方不得把本文件中的字段当作契约承诺。
>
> 示例见 `references/feature-spec.example.json`（可被 `json.load` 解析）。

## 1. schemaVersion 兼容规则

- `schemaVersion` 固定为 `"1.0"`，形如 `主版本.次版本`。
- 消费方只接受主版本 `1.x`：`1.0`、`1.1` 可直接读取；`2.x` 视为不兼容，终止并提示升级。
- 缺必需键：消费方**终止读取**并报错，不做猜测补全。必需键为全部 9 个顶层键：`schemaVersion, moduleName, version, generatedAt, source, pages, dictionaries, endpoints, gaps`。
- 未知键：消费方**忽略**，不报错（保证生产方可在次版本中向前演进）。
- schema 由生产方（本 skill）维护；消费方（`generate-backend-guide`）只按其 `references/feature-spec-compat.md` 做兼容校验，不另立第二份 schema。

## 2. 顶层结构与构造来源

| 键 | 类型 | 构造来源 |
|---|---|---|
| `schemaVersion` | string | 固定 `"1.0"` |
| `moduleName` | string | 入参 `moduleName` |
| `version` | string | 入参 `version` |
| `generatedAt` | string | 导出时刻，UTC ISO8601（如 `2026-12-10T00:00:00Z`） |
| `source` | object | `{ prdPath, designPath, apiDocPath }`，取入参路径并相对化（见 §3.2）；`apiDocPath` 未传时写 `null` |
| `pages` | array | `enhancedIndex.pages` → `modules` → `fields` / `buttons` |
| `dictionaries` | array | 由各字段 `prd.rules.dict` 汇总去重得到（见 §2.2） |
| `endpoints` | array | `apiDetails.endpoints` 与各字段 `api.endpoint` 的并集，去重后输出 |
| `gaps` | array | `gapAnalysis`（`prdUnmatched` / `apiUnmatched`）+ `validationReport.consistencyIssues` |

### 2.1 pages

- 每个 `enhancedIndex.pages[i]` 输出一个页面对象：`pageId`、`pageName`、`route`、`pageType`、`modules`。
- `route` / `pageType` 缺失时写 `null`，不改写、不推断。
- 每个 module 输出：`moduleId`、`moduleName`、`moduleType`、`fields`、`buttons`。
- 每个 button 输出：`name`（PRD 原文按钮名）、`action`（归一化动作，如 `query` / `create` / `export`；未识别时写 `null`）。

### 2.2 dictionaries

- `enhancedIndex` 没有独立的字典注册表，字典编码只挂在字段上：`field.prd.rules.dict`（如 `project_format`）是 `dictCode` 的唯一来源。
- 遍历全部 `pages[].modules[].fields[]`，收集非空 `prd.rules.dict`，按 `dictCode` 去重（同名只输出一项）；每项输出 `dictCode`、`dictName`、`items[{ label, value }]`。
- `dictName` 优先取 `enhancedIndex` 中该字典的显示名（如 `field.prd.rules.dictName`），无则写 `null`；`items` 优先取 `enhancedIndex` 中该字典的选项列表，无则写 `[]`。不猜测、不补造选项。
- 解析不完整的字典照常输出（`dictName = null` 或 `items = []`），**不合成 gap**：缺失数据源由上游在 `gapAnalysis` 中记录（见 §2.4），本文件只做搬运。

### 2.3 endpoints

- 来源一：`apiDetails.endpoints`（API 文档解析结果）。
- 来源二：各字段的 `api.endpoint`（形如 `POST /api/pm3/start-apply/list`，需拆成 `method` + `path`）。
- 去重键 `method + path`（大写方法、原样路径）；同一键合并，`operationId` 取首个非空值。
- 每项输出 `operationId`、`method`、`path`、`summary`；缺失字段写 `null`。

### 2.4 gaps

- 来源只有两类：`gapAnalysis.prdUnmatched`、`gapAnalysis.apiUnmatched`，以及 `validationReport.consistencyIssues`。**只搬运上游已有条目，不新增、不合成**；缝隙的完整描述与收敛结论仍以 `9-gap-analysis.md` 为准。
- 上游条目带的是**名称不是 ID**，逐项按下表映射后输出 `pageId, moduleId, field, detail, source, type`：

| 输出字段 | 取值规则 |
|---|---|
| `pageId` | 用条目的 `page`（页面名称）在已输出的 `pages[].pageName` 中查找，命中取其 `pageId`，否则 `null` |
| `moduleId` | 用条目的 `module`（模块名称）在已输出的 modules 中查找，命中取其 `moduleId`，否则 `null` |
| `field` | 取条目的 `label`，无则 `null` |
| `detail` | 依次取 `reason` / `conflictDesc` / `missingDataSource`；`consistencyIssues` 条目取其 `desc` / `description` / `detail`；均无则 `null` |
| `source` | 来自 `gapAnalysis.prdUnmatched` / `apiUnmatched` 写 `"gapAnalysis"`；来自 `validationReport.consistencyIssues` 写 `"validationReport.consistencyIssues"` |
| `type` | 按下方判定表自上而下取首个命中 |

`type` 判定顺序：

| 上游形状 | 输出 `type` |
|---|---|
| 来自 `gapAnalysis.apiUnmatched`，或 `reason` 表明 API 未定义（`api = null` / `api.confidence = "unmatched"`） | `api-missing` |
| 条目带缺失数据源标记（`type = "missingDataSource"` 或含 `missingDataSource` 字段） | `missing-datasource` |
| `type = "conflict"`，或来自 `validationReport.consistencyIssues` | `inconsistent` |
| 其余 `type = "field"` 条目 | `prd-unclear` |

- 各字段无对应值时写 `null`；不改写 `detail` 文案，不合并同名字段的多条缝隙。

## 3. 字段映射

| feature-spec 字段 | 取值规则 |
|---|---|
| `label` | 保留设计图/PRD 中文原文，不翻译、不缩写 |
| `apiFieldName` | 取 `field.api.apiFieldName`；无 API 匹配时写 `null` |
| `component` | 取 `field.component`（如 `Input` / `Select` / `DatePicker`） |
| `required` / `readonly` | 取 `field.prd.rules.required` / `readonly`：`"Y"` → `true`，`"N"` → `false`；条件文本（`"条件必填：[条件]"` / `"条件只读：[条件]"`）或其它未识别值 → `null`；原文另存于 `prdRules`（见 §3.1） |
| `type` | 取 `field.api.apiType`；无 API 类型时写 `"[待确认]"` |
| `dictCode` | 取 `field.prd.rules.dict`；无关联写 `null` |
| `prdSection` | 保留 PRD 章节号（如 `"2.1"`、`"5.1.5.2"`），与 `prd.section` 一致 |

约束：

- 不写入绝对本地路径：`source` 中的路径按 §3.2 相对化后写入。
- 不做类型推断：API 未给出类型时统一 `"[待确认]"`，避免前后端对同一字段产生两套类型。
- 字段顺序与 `enhancedIndex` 中一致，便于 diff 对比。

### 3.1 prdRules（条件规则的原文透传）

- 当 `required` / `readonly` 是条件文本（`条件必填：…` / `条件只读：…`）而无法归一为布尔值时，在同一字段上输出可选 `prdRules` 对象，保留原文：

  ```json
  { "prdRules": { "required": "条件必填：[开工申请已提交]", "readonly": "条件只读：[审批节点]" } }
  ```

- 只透传无法归一为布尔值的原文；无此类内容时省略该键（不写空对象）。
- `prdRules` 是**证据透传**，不参与契约语义，消费方可忽略。
- 不因条件必填/条件只读生成 gap（上游缝隙清单已覆盖）。

### 3.2 路径规则（`source.prdPath` / `designPath` / `apiDocPath`）

调用方常以 `prdPath=@prd.md` 形式传参，harness 可能将其解析为绝对路径，因此**禁止原样搬运**：

1. 入参本身是相对路径 → 原样写入。
2. 入参是绝对路径 → 相对 `outputDir` 计算后写入（如 `docs/prd.md`）。
3. 无法相对化（不在 `outputDir` 子树内）→ 只写 `basename`（如 `prd.md`）。
4. `apiDocPath` 未传 → 写 `null`。

任何情况下都不得写出机器绝对路径。

## 4. 失败策略

- 导出失败（`enhancedIndex` 缺键、JSON 序列化异常、磁盘写入失败）只在控制台输出警告：`[feature-spec] 导出失败：<原因>`。
- **不阻塞前端产物**：已生成的 `index.md`、`page-*.md` 等文件保持原样，不删除、不回滚、不中断 Assembler。
- 失败时**不写入半截文件**；写入前先在 `temp/` 组装完整 JSON，成功后再落到 `outputDir/feature-spec.json`。
- 重跑时覆盖同名文件（幂等），`generatedAt` 更新。

## 5. 与 index.md 的衔接

- 导出成功后，`index.md` 必须包含一行链接：`共享事实：feature-spec.json`（相对路径 `./feature-spec.json`）。
- 导出失败时该行可省略，并在控制台警告中说明；`index.md` 其余章节与现有模板保持一致。
