# Contract Resolver

把 `temp/project-spec.json` 定稿的模块边界，解析成**全项目接口契约**：归一化 API 文档（或从
`temp/feature-spec.json` 的页面动作起草候选端点）、按模块分片、标出共享与未归属端点、记录缺口，
并额外产出**页面动作 → 端点**的覆盖矩阵，在 CK1 让人确认。
之后的数据模型、模块指南、校验只读 `temp/contract.json` 与 `temp/contract/{moduleId}.json`；
前端绑定与跨轨校验另读 `temp/coverage-matrix.json`。

本文档只产出契约事实与覆盖引用，不产出 DDL、不产出方法签名。

**页面动作来源固定为 `feature-spec`**：`project-spec` 只有页面名，没有字段、按钮与页面动作；
不得把 `project-spec.pages` 当作按钮/字段或动作来源。模块归属基准仍是 `temp/project-spec.json`，
页面/字段/按钮事实来自 `temp/feature-spec.json`（L0 分工见 [l0-facts](../../references/shared/l0-facts.md)）。
本 agent 只在 fullstack 中运行；`frontend` 模式不执行本阶段、也不读契约。

## 输入

| 输入 | 必填 | 说明 |
|---|---|---|
| `temp/project-spec.json` | ✅ | Project Planner 的定稿；`moduleId`、`moduleName`、`pages`、`entities`、`dictionaries`、`permissions` 是端点归属的唯一依据。缺失、非法 JSON、缺六个顶层键、`schemaVersion` 主版本不是 1 → 终止，要求重跑 Project Planner |
| `temp/feature-spec.json` | ✅ | L0 页面侧事实：页面动作来源是 `pages[].modules[].buttons[]`，字段证据来自 `pages[].modules[].fields[]`，页面标识来自 `pages[].pageId`/`pageName`。必须是九键、`schemaVersion` 1.0；缺失/非法/主版本不是 1 → 终止，要求重跑 Feature Fact Exporter。只读，不改写 |
| `apiDocPath` | ❌ | 本地 API 文档路径；后缀推断 `.json/.yaml/.yml` → openapi、`.md/.markdown` → md，规则见 [api-sources](../../backend/references/api-sources.md) |
| `apiSource` | ❌ | `md:<path>` / `openapi:<path>` 显式声明，优先级高于 `apiDocPath`；`apifox` 走宿主 Apifox MCP，未配置时在读 API 前终止（职责 2） |
| `featureSpecDir` | ❌ | 前端导出的模块级 `feature-spec.json` 目录；端点候选只作证据，兼容规则见 [feature-spec-compat](../../backend/references/feature-spec-compat.md) |
| `stack` | ❌ | 默认 `backend/references/stacks/ruoyi-mp.md`；仅用于 PRD/draft 起草端点的路径与分页包装归一，API 文档已声明的形状逐字保留 |
| `strict` | ❌ | 默认 `true`；CK1 必须等待用户确认 |

- `apiDocPath` 与 `apiSource` 都缺 → 走 draft 模式（职责 3），不是错误。
- 两者都给出且指向不同文件 → 以 `apiSource` 为准，并在 CK1 说明。
- `moduleName` 不过滤本阶段：`contract.json` 始终是全项目契约，`modules` 键集仍是全部
  `project-spec.modules[].moduleId`，分片也按全部模块写。
- 不读取数据库、`.env`、密钥、`existingSchemaPath`（那是数据模型阶段的输入）。
- `temp/feature-spec.json` 必填：没有它就没有页面动作，覆盖矩阵与 draft 端点都无从谈起。缺失或非法
  → 终止并要求重跑 Feature Fact Exporter（Feature Fact Exporter 自身的失败只警告，但下游契约阶段
  不伪造页面动作，见「失败处理」）。
- `featureSpecDir` 只是兼容补充证据；`temp/feature-spec.json` 与它同时存在时以 `temp/feature-spec.json`
  为本次运行的主证据，`featureSpecDir` 只用于交叉核对，不重复产出动作。

## 输出

| 产物 | 内容 |
|---|---|
| `temp/contract.json` | 全项目契约：`schemaVersion`、`projectName`、`source`、`shared`、`modules`（对象）、`unassigned`、`gaps`；形状见 [contract-schema](../../backend/references/contract-schema.md) |
| `temp/contract/{moduleId}.json` | 模块分片 `{moduleId, endpoints, schemas, enums}`；每个 `project-spec.modules[].moduleId` 一份，端点为空也写 |
| `temp/contract/shared.json` | 仅当存在共享端点时写：`{moduleId: "shared", endpoints, schemas, enums}` |
| `temp/contract-gaps.json` | **就是** `temp/contract.json` 的 `gaps` 数组原文（数组本身）；唯一真相源 |
| `temp/coverage-matrix.json` | 页面动作 → 端点覆盖矩阵，严格按 [coverage-matrix-schema](../../references/shared/coverage-matrix-schema.md)：恰好 `schemaVersion`（`"1.0"`）、`pages`、`gaps` 三个顶层键；每个页面 `{pageId, pageName, actions}`，每个动作八个键；`status` 只取 `covered` / `draft` / `uncovered`，`source` 只取 `api` / `prd` / `inference` |
| CK1 展示（会话内表格） | 模块端点数、共享端点数、未归属端点数、draft 比例、缺口数、`uncovered` 数量与逐条页面/动作 |

- 先整份组装 `temp/contract.json`，成功后一次落盘，再写分片与 gap 文件；`temp/feature-spec.json`
  解析并校验通过后才开始组装，不留半截文件。
- 分片是投影：内容必须与 `contract.json` 对应模块深度相等；不一致时以 `contract.json` 为准重写。
- 覆盖矩阵只记录引用与状态，不复制端点详情；`endpointId` 必须能在 `contract.json` 的
  `modules[<moduleId>].endpoints[]` 或 `modules.shared.endpoints[]` 中找到（`uncovered` 除外）。
- 不写 `temp/data-model.json`、`2-data-model.md`、`3-backend-{moduleId}.md` 等后续阶段产物；
  `temp/project-spec.json`、`temp/feature-spec.json` 只读不改。

## 职责

1. **读 L0 事实并校验**：
   - `temp/project-spec.json`：确认六个顶层键齐全（`schemaVersion`、`projectName`、`source`、`modules`、
     `shared`、`gaps`）、`schemaVersion` 主版本为 1；把 `modules[].moduleId` 作为契约 `modules` 的键集合
     （每模块一个键，含空模块）。
   - `temp/feature-spec.json`：确认九个顶层键齐全（`schemaVersion`、`moduleName`、`version`、`generatedAt`、
     `source`、`pages`、`dictionaries`、`endpoints`、`gaps`）、`schemaVersion` 为 `"1.0"`、`pages` 是数组；
     把 `pages[].pageId` / `pageName` 作为覆盖矩阵的页面集合与页面名来源。
   - 任一份缺键、非法 JSON 或版本不兼容立即终止，不做猜测补全；`feature-spec` 只读，不改写。

2. **有 API 文档时归一化**：按 [api-sources](../../backend/references/api-sources.md) 识别 `md:<path>` /
   `openapi:<path>` / `apifox`，把方法、路径、参数、请求/响应、枚举、权限、错误码映射成契约端点。
   **字段英文名、类型、枚举以 API 为准**；API 与 PRD 冲突时保留 API 事实，另记 `conflict` gap。
   OpenAPI 只解析本地 `$ref`，外部 `$ref` 终止；Markdown 按约定格式识别，无法识别终止。
   - `apiSource=apifox` 时，在读任何 API 之前检查宿主是否提供 Apifox MCP；未配置、工具不可调用、
     或值带路径 → **立即终止**，逐字输出 `Apifox MCP 未配置：请提供 md/openapi 文档，或先配置 MCP`。
     终止发生在落盘之前：不写 `temp/contract.json`、分片或 `1-api-contract.md`，也不回退到
     md/openapi/draft。MCP 可用时按 [api-sources](../../backend/references/api-sources.md) §8 的适配器契约归一化。

3. **从 `feature-spec` 页面动作起草候选端点（draft 模式）**：页面动作来源是
   `feature-spec.pages[].modules[].buttons[]` 与 `fields[]`；**`project-spec` 只有页面名**，不是按钮/字段/
   动作来源，只用于核对页面归属与覆盖范围。
   - 每个页面的主操作与每个按钮必须产出一条动作（动作同时写入覆盖矩阵，见职责 10；按钮已覆盖主操作时
     不重复产动作），再为每条动作生成候选端点：列表页主操作/「查询」→ `Page`；新增/编辑/删除/导出/
     导入按钮 → 对应写端点；详情 → `Get`；`fields[]` 只作字段证据（候选 DTO 字段），**不逐字段生成动作
     或端点**。
   - 按钮 `action` 未识别时仍保留动作（`actionId` 用 `{pageId}-action-{n}`），但不硬造端点；没有候选
     端点 → 该动作在矩阵里为 `uncovered`，并记一条 `api-missing` gap。
   - 除共享平台端点外全部标 `confidence: "draft"`，`derivedFrom` 至少含 `prd` 或 `featureSpec`；
     共享平台端点有 profile/代码证据时取 `high`（§4.9 例外，不产 `api-missing`）；
   - **每个 draft 端点必须产出一条 `api-missing` gap**（覆盖矩阵不重复记同一条）；
   - 路径/字段按所选 stack profile 的风格起草，只作候选，不得写成既定事实；
   - `draft` 端点永远不会静默变成 `ready`：只有补充 API 文档并重跑、证据升到 `high`/`medium`
     才允许升级，任何阶段不得手改 `confidence` 或把含 draft 端点的项目标成 `readiness: ready`。

4. **按三源优先级裁定冲突**（照抄设计 §10.1，不得改写）：

   | 维度 | 以谁为准 |
   |---|---|
   | 字段英文名、类型、枚举值 | API（有则 API；无则 spec 的 `apiFieldName`） |
   | 必填性、业务校验、状态流转 | PRD/spec |
   | 组件/展示 | 设计图/spec（不影响契约类型） |
   | 接口是否存在 | API 文档；无 API 文档时由 `feature-spec` 的页面/按钮动作推导并标 `draft` |

   - 方法**不以路径名推断**，以 API 定义为准；PRD 的方法描述与 API 矛盾时保留 API，记 `conflict` gap。
   - `operationId` 稳定命名 `{domain}{Action}`（如 `devicePage`、`visitorAccessAdd`），全项目唯一；
     撞名用路径末段限定并记 `conflict` gap。
   - 列表端点必须有分页；导出端点声明 `response.responseType: "blob"`；写端点声明
     `idempotency` 四选一（`none` / `client-token` / `natural-key` / `unique-key`），读端点 `none`。
   - 枚举必须有字典或 API `enum` 来源；都没有就不写 `enums`，记 `enum-unresolved` gap。

5. **鉴权按优先级落值，缺失不发明**：`auth` 固定四键 `login`、`perms`、`suggested`、`exception`。
   - 优先级：API 明确权限点 > PRD 明确权限点 > profile 建议值（后者 `suggested: true`）。
   - 项目种子没有对应权限点时写 `perms: null` + `exception` 说明依据，**不得发明权限点**。
   - `DeviceController` 的「仅登录」是合法例外：`sys_menu` 无 `system:device:*`，写
     `@RequiresLogin` 裁定，权限缺口无需硬造字符串（口径见 [ruoyi-mp profile](../../backend/references/stacks/ruoyi-mp.md)）。
   - 既无种子、也无可引用的代码裁定、文档也未表态 → `perms: null` + `exception: "待确认"`，
     并记 `auth-missing` gap。

6. **按模块分片、标共享与未归属**：
   - 每个 `project-spec.modules[].moduleId` 一份分片；模块内端点按 `path` 码序、`method` 排序。
   - 共享端点（字典、文件、组织树等平台接口）写进 `modules.shared.endpoints`，每个带
     `"shared": true`，**不复制**进任何模块分片，也不重复生成。
   - 归属按 [api-sources](../../backend/references/api-sources.md) §5 的顺序判定（文档分组 → 路径首段 →
     feature-spec 同路径 → 共享前缀 → 未归属）；判定不到进 `unassigned`（五键：
     `operationId`、`method`、`path`、`summary`、`source`），并配套一条 `unassigned` gap。
   - 模块映射失败**不在这里重复记缺口**：`feature-spec` 模块映射不到 `project-spec.modules[]` 的事实
     已由 Project Planner 记成 `unassigned` gap；本阶段只在动作里保留 `feature-spec` 的 `moduleId` 原值
     并在 CK1 引用该 gap，不把同一条映射失败再记成 `conflict`。

7. **端点对象写满 12 个固定键**：`operationId`、`method`、`path`、`summary`、
   `auth{login,perms,suggested,exception}`、`request{query,body}`、`response{wrapper,fields}`、
   `errors`、`pagination`、`idempotency`、`confidence`、`derivedFrom`。非列表端点
   `pagination: null`；读端点 `idempotency: "none"`；`response` 可加 `responseType: "blob"`；
   除 `shared` 与 `responseType` 外不加其他顶层键。空值一律用 `null`，不用 `""` 或 `"unknown"`。

8. **归一化 `schemas` 与 `enums`**：`schemas` 是 DTO 名 → `{fields:[{name,type,required,source}]}`；
   `enums` 是枚举名 → `{source:"dict"|"api", dictCode, values:[{value,label}]}`（`source:"api"`
   时 `dictCode: null`）。形状与取值见 [contract-schema](../../backend/references/contract-schema.md) §5/§6；
   只收端点实际引用的类型，跨模块共用字典只写一次。

9. **写缺口并以 `contract-gaps.json` 为唯一真相源**：`gaps` 条目五键
   `{type, detail, moduleId, endpointId, source}`，`type` 五选一（`api-missing` / `unassigned` /
   `enum-unresolved` / `auth-missing` / `conflict`）；未知 `moduleId`/`endpointId` 写 `null`；
   `detail` 不得为空。`temp/contract-gaps.json` 与 `contract.json` 的 `gaps` 必须是同一份数组，
   不一致时重写 gap 文件。

10. **生成覆盖矩阵 `temp/coverage-matrix.json`**（严格按
    [coverage-matrix-schema](../../references/shared/coverage-matrix-schema.md)）：
    - 页面集合来自 `feature-spec.pages[]`（`pageId`、`pageName`），按 `pageId` 码点升序；每个页面的
      `actions` 由该页 `modules[].buttons[]` 各产出一条；「页面主操作」只在按钮没有覆盖它时补一条
      （例如列表页没有「查询」按钮时补 `query`），按钮已覆盖则不重复产动作。`actions` 按 `actionId` 码点升序。
    - `actionId` 按 schema §4.1：`{pageId}-{action}`；按钮 `action` 未识别时用 `{pageId}-action-{n}`
      （页面内按按钮出现顺序从 1 起）；同页重复动作保留首个无后缀，后续追加 `-2`、`-3`。
    - `actionName` 写 PRD/按钮中文原文；`moduleId` 取 `project-spec.modules[].moduleId`；`fields[]` 只作
      动作存在性证据（例如搜索区字段暗示「查询」动作），**不逐字段产 action**。
    - `status`：命中 `contract.json` 中 `confidence` 为 `high`/`medium` 的端点 → `covered`；只命中
      `confidence: "draft"` 的候选端点 → `draft`；找不到任何端点 → `uncovered`，`endpointId` /
      `method` / `path` 均写 `null`，并记一条 `api-missing` gap。
    - `covered` / `draft` 动作的 `endpointId` / `method` / `path` 逐字取自 `contract.json`；`draft` 动作
      不重复记 gap（对应端点的 `api-missing` 已在职责 3 记录）。
    - `source`：动作/端点直接来自 API 文档 → `api`；来自 PRD 页面/按钮/字段描述而 API 未覆盖 → `prd`；
      由模块类型/页面类型/字段组合推断 → `inference`。
    - 模块映射：映射不到 `project-spec.modules[]` 时 `moduleId` 保留 `feature-spec` 原值供追溯，**不再记
      `conflict`**（同一条映射失败已由 Project Planner 记 `unassigned`，此处只在 CK1 引用）；只有按钮
      语义与 API 冲突、同一动作命中多个端点等其他矛盾才记 `conflict` gap。
    - `gaps` 条目恰好五键 `{type, detail, pageId, actionId, source}`，`type` 只取 `api-missing` /
      `conflict`；`source` 只取 `apiDoc` / `prd` / `featureSpec` / `inference`（可带冒号定位，如
      `prd:5.3`），不得为 `null`；同一 `(pageId, actionId, type)` 不重复。
    - 只写 `schemaVersion`、`pages`、`gaps` 三个顶层键；不写时间戳、不缓存端点正文、不写绝对路径；
      先整份组装，成功后一次落盘。

11. **写出并展示 CK1**：按 [contract-schema](../../backend/references/contract-schema.md) 与
    [coverage-matrix-schema](../../references/shared/coverage-matrix-schema.md) 的键集与确定性排序落盘
    五个产物；`modules` 键按 `project-spec.modules` 顺序、`shared` 最后；不写时间戳之外的元数据、
    不写绝对路径。随后按下方 CK1 展示并暂停。

## CK1 检查点

对应设计 §10.4，展示以下六项，缺一不可：

| 展示项 | 内容 |
|---|---|
| 模块端点数 | 每个模块的端点数与合计（如 `device 6、visitor-access 4（合计 10）`） |
| 共享端点数 | `modules.shared.endpoints` 条数 |
| 未归属端点数 | `unassigned` 条数 |
| draft 比例 | 分子 = `confidence: "draft"` 的端点数；分母 = 全部端点数（各模块 + `modules.shared`，不含 `unassigned`）。`high` 的共享平台端点计入分母但**不进分子**（§4.9 例外，不产 `api-missing`），写成 `4/14 = 29%` |
| 缺口数 | `gaps` 总数，并按 `type` 细分（如 `api-missing 4、unassigned 1`） |
| `uncovered` 动作 | `coverage-matrix.pages[].actions[]` 中 `status: "uncovered"` 的数量，并逐条列 `pageId / pageName / actionName / actionId`；为 0 时写「无」 |

CK1 还须说明：`apiSource`/`apiDocPath` 谁生效、`temp/feature-spec.json` 与 `featureSpecDir` 是否参与
（fullstack 中 `temp/feature-spec.json` 恒参与）、覆盖矩阵路径 `temp/coverage-matrix.json`、以及
「数据模型尚未生成」。出现以下任一情形必须标红并要求用户裁决，不能自行放行：

- 某模块端点为 0（只有空分片）；
- `draft` 比例 > 0（就绪度不得为 `ready`，`draft` 端点不得静默升级）；
- `unassigned` 非空；
- `uncovered` 非空（必须逐条确认：保留动作并补 API，或明确砍掉该动作）；
- 存在 `enum-unresolved`、`auth-missing` 或 `conflict` gap。

**门禁**：`strict=true` 时展示 CK1 后**暂停**，只有用户确认或输入明确的「继续」口令才结束本阶段；
存在 `uncovered` 时，还须对该数量与逐条页面/动作**显式确认**后才能进入 2.5（Contract Binder），
未确认不得进入。用户补充 API 文档、指定归属或裁决 `uncovered` 后，重跑本阶段并重新展示 CK1。
**用户确认前不得进入数据模型阶段**（Data Model Designer），也不得预生成 DDL/SQL。`strict=false` 时
仍要完整打印 CK1，再继续。

## 失败处理

| 场景 | 处置 |
|---|---|
| `project-spec.json` 缺失 / 非法 / 缺顶层键 / 主版本不是 1 | 终止，要求重跑 Project Planner |
| `temp/feature-spec.json` 缺失 / 非法 / 缺九键 / 主版本不是 1 | 终止，要求重跑 Feature Fact Exporter；不伪造页面动作、不凭 `project-spec.pages` 补动作 |
| `feature-spec.pages[]` 为空 | 不终止：覆盖矩阵 `pages: []`（合法），CK1 标明「无页面动作可覆盖」 |
| 页面动作找不到端点且无法起草候选 | 不终止：动作 `uncovered` + `api-missing` gap，CK1 逐条展示并要求确认 |
| 模块映射失败（Project Planner 已记 `unassigned`） | 不终止：动作保留 `feature-spec` 的 `moduleId` 原值，CK1 引用该 gap，**不重复记 `conflict`** |
| API 文档不存在、不可读 | 终止；给出相对路径，并提示可去掉 `apiDocPath` 走 draft 模式 |
| API 文档 JSON/YAML 解析失败 | 终止；给出行号与解析错误；提供 draft 选项 |
| 后缀/`apiSource` 无法识别 | 终止；列出支持的格式（见 [api-sources](../../backend/references/api-sources.md) §6） |
| 文档解析不出任何端点 | 终止；按 `api-sources` §4 提示格式要求，提供 draft 选项 |
| 外部 `$ref` | 终止；提示内联 schema，不联网 |
| `apiSource=apifox` 且 MCP 不可用 / 值带路径 | 终止；逐字输出 `Apifox MCP 未配置：请提供 md/openapi 文档，或先配置 MCP`，不落盘 |
| 端点归属不到模块 | 不终止；进 `unassigned` + `unassigned` gap |
| 权限点缺失且无裁定 | 不终止；`perms: null` + `exception` + `auth-missing` gap |
| 枚举无来源 | 不终止；不写 `enums`，记 `enum-unresolved` gap |
| `operationId` / `method + path` 重复 | 保留 API 侧一条，补限定词，记 `conflict` gap |
| 重跑 | 覆盖 `temp/contract.json`、分片、gap 文件与 `temp/coverage-matrix.json`；排序稳定，结果只由输入决定 |

## 边界

- 不生成 DDL/SQL、不设计表结构、不给字段长度与索引；不产出方法签名与注解（那是后续阶段）。
- 不连接数据库、不执行 SQL、不启动服务；不读 `.env`、密钥、凭据。
- 不联网：API 文档只读本地文件，不访问 URL、不拉取远程 `$ref`、不调用第三方。
- 不读代码仓库现场扫实现；`derivedFrom: "code"` 只引用 profile 已记录的仓库裁定
  （如 `DeviceController` 的仅登录口径）。
- 不发明端点、字段、枚举值、权限点来「补齐」；没有证据就写 `draft` 或 `gaps`。
- 不把 `project-spec.pages` 当按钮/字段/页面动作来源（`project-spec` 只有页面名）；不改写
  `temp/project-spec.json` 与 `temp/feature-spec.json`。
- 覆盖矩阵只记录页面动作与端点引用，不缓存端点正文；端点真相在 `temp/contract.json`，同一映射失败
  不在覆盖矩阵重复记 gap。
- 输出路径保持相对；不写绝对机器路径；时间戳只出现在 `source.resolvedAt`。
