# L0 需求事实：project-spec 与 feature-spec

L0 是 frontend 与 backend 轨道共同读取的**需求事实层**。它由两份文件按事实域分工，不做整份派生：

| 文件 | 定位 | 唯一生产者 | 权威面 | schemaVersion |
|---|---|---|---|---|
| `project-spec.json` | 模块侧规范源 | Project Planner | 模块边界、实体归属、字典归属、权限、模块级页面名、共享端点候选 | `"1.0"` |
| `feature-spec.json` | 页面侧规范源 | 前端 Scanner + PRD 抽取 → Feature Fact Exporter | 页面、页面内模块、字段、按钮、字段字典引用、端点引用、设计候选 | `"1.0"` |

- `project-spec` 的权威定义见 [project-spec-schema](../../backend/references/project-spec-schema.md)。
- `feature-spec` 的权威定义见 [feature-spec-export](../feature-spec-export.md)，可解析示例见
  [feature-spec.example.json](../feature-spec.example.json)。
- 两份文件都只能由各自的唯一生产者写入；消费方只读。任何一方都不得把对方的事实搬进自己的顶层键。

## 1. `project-spec` 的六个顶层键

顶层**恰好六个键**，不增不减：

| 顶层键 | 职责 | 关键约束 |
|---|---|---|
| `schemaVersion` | 固定 `"1.0"` | 消费方按主版本 1 读取 |
| `projectName` | 项目名 | 取参数或 PRD 一级标题；都缺写 `null` 并记 gap |
| `source` | 输入来源 | 固定三键 `prdPath`、`normalizedPath`、`conversionReport`，值可为 `null` |
| `modules` | **模块事实** | 每条模块记录九个键；承载模块 ID/名称、章节、发现方式、**模块级页面名**、实体、字典、权限、依赖 |
| `shared` | **共享事实** | 固定四键 `entities`、`dictionaries`、`permissions`、`endpoints` |
| `gaps` | 缺口 | 固定四键加两个可选键；`type` 四选一 |

六个顶层键承载的业务事实：

- **模块**：`modules[].moduleId` / `moduleName` / `prdChapters` / `discovery` / `dependsOn`。
- **实体**：`modules[].entities`（新表只归唯一 owner module）与 `shared.entities`（被复用的平台实体）。
- **字典**：`modules[].dictionaries` 与 `shared.dictionaries`，只写 `dictCode`。
- **权限**：`modules[].permissions` 与 `shared.permissions`。
- **模块级页面名**：`modules[].pages`，是页面/菜单/弹窗**名称**清单。
- **共享端点候选**：`shared.endpoints`，字符串形如 `GET /system/dict/data/type/{dictType}`；只是候选，不是契约承诺。

**`project-spec` 没有字段，也没有按钮，更没有页面动作。** 模块记录固定九个键，没有 `fields`、`buttons`、
`actions` 槽位；页面动作与字段一律由 `feature-spec` 提供。不得为了「补全页面」在 `project-spec` 里发明
`query` / `create` / `export` 之类的动作，也不得把 `feature-spec` 的字段清单写进 `project-spec`。

## 2. `feature-spec` 的九个顶层键

顶层恰好九个键，`schemaVersion` 固定 `"1.0"`：

| 顶层键 | 职责 | 关键约束 |
|---|---|---|
| `schemaVersion` | 固定 `"1.0"` | 主版本 1 兼容；`2.x` 终止 |
| `moduleName` | 本次导出的模块名 | 入参 `moduleName`，只用于匹配与提示 |
| `version` | 版本提示 | 入参 `version`，不参与取舍 |
| `generatedAt` | 导出时刻 | UTC ISO-8601；本文件唯一时间戳 |
| `source` | 输入路径 | 固定三键 `prdPath`、`designPath`、`apiDocPath`，路径相对化 |
| `pages` | **页面事实** | 页面 → 页面内模块 → 字段 / 按钮；承载页面动作 |
| `dictionaries` | 字典投影 | 由字段 `dictCode` 汇总去重；只搬运，不造选项 |
| `endpoints` | 端点引用 | API 文档端点与字段端点引用的并集，去重 |
| `gaps` | 缺口 | 只搬运上游条目，不新增、不合成 |

九个顶层键承载的业务事实：

- **页面**：`pages[].pageId` / `pageName` / `route` / `pageType`。
- **页面内模块**：`pages[].modules[].moduleId` / `moduleName` / `moduleType`。
- **字段**：`pages[].modules[].fields[]`，含 `label`、`apiFieldName`、`type`、`required`、`readonly`、
  `component`、`dictCode`、`prdSection`，条件规则原文可放 `prdRules`。
- **按钮/页面动作**：`pages[].modules[].buttons[].name`（PRD 原文）与 `action`（归一化动作，未识别写 `null`）。
- **字段字典引用**：字段的 `dictCode`（来自 `prd.rules.dict`）。
- **端点引用**：`endpoints[]`（`operationId` / `method` / `path` / `summary`）与字段 `api.endpoint`。
- **设计候选**：`route`、`pageType`、`moduleType`、`component`、字段中文名等布局/组件候选。

`feature-spec` **不新增顶层键**承载设计候选：设计候选放进现有页面/模块/字段对象。设计候选只读，
不得回写 `project-spec`，也不得升级为契约或 DDL 事实。

## 3. 交集规则

### 3.1 模块 ID 与名称

- 模块 ID/名称以 `project-spec.modules[]` 为归属基准；`feature-spec` 的模块必须能映射到某个
  `project-spec.modules[].moduleId`。
- `feature-spec.pages[].modules[].moduleId` 允许是前端局部编号（如 `M1`），映射由 Project Planner
  按 `moduleName`、页面归属与 PRD 章节完成；映射不上的模块**不改写** `feature-spec`，在
  `project-spec.gaps` 记一条 `unassigned` gap（`source` 写 `feature-spec`，`detail` 写明页面名与模块名）。
- 同一业务域在两边模块名不一致时，`project-spec` 的 `moduleName` 为准；差异记 `conflict` gap。
- 不得在 `project-spec` 新建「只为了让 feature-spec 映射得上」的模块；只有 PRD 证据才能新增模块。

示例（`project-spec.gaps` 中的一条）：

```json
{
  "type": "unassigned",
  "detail": "feature-spec 页面「告警中心」的模块「告警列表」映射不到任何 project-spec moduleId，需在 CK0 确认归属",
  "moduleId": null,
  "source": "feature-spec",
  "pageId": "alarm-center",
  "field": null
}
```

### 3.2 字典编码

- 字典编码的归属以 `project-spec` 为准：模块字典进 `modules[].dictionaries`，跨模块共用同时进
  `shared.dictionaries`。
- `feature-spec.dictionaries[]` 与字段 `dictCode` 是页面侧证据；`project-spec` 只吸收有 PRD 依据的
  `dictCode`，取值/选项不写入 `project-spec`。
- 同一 `dictCode` 在两边含义或取值不同时，按 PRD 写 `project-spec`，差异记 `conflict` gap
  （`source` 写 `feature-spec`）。

### 3.3 页面与页面动作

- 页面名：`project-spec.modules[].pages` 只有页面名，用于模块发现与范围确认；页面结构、页面内模块、
  字段、按钮、页面动作以 `feature-spec.pages[]` 为准。
- 页面动作：只存在于 `feature-spec`（按钮/字段）与后续 `coverage-matrix.json`；不存在于 `project-spec`。
- `project-spec` 的页面名与 `feature-spec.pageName` 同名（去空白）时合并，保留 PRD 页面名与 PRD 顺序。

### 3.4 端点引用

- `feature-spec.endpoints[]` 与 `project-spec.shared.endpoints[]` 都只是**候选**，不是契约。
- 端点真相在 L1 `contract.json`；两边候选冲突时不改 `project-spec`，由 Contract Resolver 记
  `conflict` gap 并以 API 文档为准。

## 4. 冲突规则

裁决顺序固定：

1. **与 PRD 冲突时 PRD 胜**，并记 `conflict` gap。冲突落在哪个事实域，就记在哪个文件的 `gaps`：
   - 模块/实体/字典/权限冲突 → `project-spec.gaps`；
   - 页面动作/端点覆盖冲突 → `coverage-matrix.gaps` 或 `contract.gaps`。
2. **PRD 未写时**：
   - 模块归属、模块 ID/名称、实体归属、字典归属、权限 → 听 `project-spec`；
   - 页面动作、字段、按钮、页面结构、设计候选 → 听 `feature-spec`。
3. 设计图只提供布局、组件与中文名候选；与 PRD 冲突时 PRD 胜，记 `conflict` gap。
4. 两边都没有证据 → 不发明：写入对应文件的 `gaps`，或在文档中标注 `[待确认]`。

冲突处理不得做「整份覆盖」：只改冲突事实，不重算另一份文件，不把 `feature-spec` 的内容整体搬进
`project-spec`，也不反向搬运。

## 5. 只读与写入纪律

- `project-spec` 不含时间戳；`feature-spec.generatedAt` 是 L0 唯一允许的时间戳（属于声明元数据）。
- 两份文件都是 UTF-8、LF、两空格缩进、末尾换行；路径相对 `outputDir`，不写机器绝对路径。
- `project-spec` 不写字段、按钮、页面动作；`feature-spec` 不写模块归属结论、实体、权限。
- 设计候选只读：`feature-spec` 可以被前端生成器读取，但不得回写 `project-spec`，也不得作为契约或
  DDL 的事实来源。
- 下游（coverage matrix、contract、data-model、双轨生成与校验）只按本文件与两份 schema 的键集读取，
  不另立形状。

## 6. 快速核对清单

- [ ] `project-spec` 只有六个顶层键，模块记录只有九个键。
- [ ] `project-spec` 中没有任何 `fields`、`buttons`、`actions`。
- [ ] `feature-spec` 有九个顶层键，`schemaVersion` 为 `"1.0"`，没有新增顶层键。
- [ ] `feature-spec.pages[].modules[].moduleId` 都能映射到 `project-spec.modules[].moduleId`，否则有
      `unassigned` gap。
- [ ] 字典编码归属来自 `project-spec`，页面字段引用来自 `feature-spec`。
- [ ] 冲突已按「PRD 胜 → 模块归属听 project-spec → 页面动作/字段听 feature-spec」裁决并记 gap。
