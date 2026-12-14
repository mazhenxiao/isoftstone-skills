# 接口契约 schema（contract）

`temp/contract.json` 的权威定义，也是全技能唯一的**接口事实**：端点、请求/响应、鉴权、分页、
幂等、错误、DTO 字段与枚举都在这里定稿。生产者是 Contract Resolver
（[contract-resolver](../agents/contract-resolver.md)），消费者是数据模型、模块索引与校验阶段；
Task 7（数据模型）与 Task 9（校验）按本文件 §5 `schemas`、§6 `enums`、§8 `gaps` 的形状直接读取，
不另立形状。

- 事实来源：API 文档（识别与归一化见 [api-sources](./api-sources.md)）、`temp/project-spec.json`、
  可选 `featureSpecDir`（端点候选，只作证据）。没有来源的字段、枚举、权限点写进 `gaps`，不发明。
- 与 [project-spec-schema](./project-spec-schema.md) 的分工：项目事实定「哪些模块/实体/字典」，
  契约定「哪些端点、怎么调、返回什么」；`modules` 的键必须与 `project-spec.modules[].moduleId`
  逐字一致（另允许一个保留键 `shared`，见 §3）。
- 路径一律相对当前工作目录或 `outputDir`；本 schema 唯一允许的时间戳是 `source.resolvedAt`。

## 1. 完整示例

```json
{
  "schemaVersion": "1.0",
  "projectName": "智慧园区",
  "source": { "type": "markdown", "ref": "docs/api.md", "resolvedAt": "2026-12-10T00:00:00Z" },
  "shared": { "basePath": "", "auth": { "login": true, "perms": null }, "pagination": { "pageParam": "pageNum", "sizeParam": "pageSize", "defaultSize": 10 }, "errors": [] },
  "modules": {
    "device": {
      "endpoints": [
        {
          "operationId": "devicePage",
          "method": "GET",
          "path": "/system/device/page",
          "summary": "分页查询设备",
          "auth": { "login": true, "perms": null, "suggested": false, "exception": "sys_menu 无 system:device:*，沿用 DeviceController 的 @RequiresLogin 裁定" },
          "request": { "query": ["DeviceQueryDTO"], "body": null },
          "response": { "wrapper": "PageResult<DeviceVO>", "fields": ["DeviceVO"] },
          "errors": [],
          "pagination": { "pageParam": "pageNum", "sizeParam": "pageSize", "defaultSize": 10 },
          "idempotency": "none",
          "confidence": "high",
          "derivedFrom": ["apiDoc", "prd", "code"]
        }
      ],
      "schemas": {},
      "enums": {}
    }
  },
  "unassigned": [],
  "gaps": []
}
```

- 本示例同时是结构校验的输入（Task 5 Step 3 取本文件第一个 `json` 围栏），键集与取值不要改动。
- 示例里 `auth.perms` 为 `null` 且 `auth.exception` 非空，就是权限缺失的合法写法（§4.3）。

## 2. 顶层键

恰好七个键，不增不减：

| 键 | 类型 | 必填 | 规则 |
|---|---|---|---|
| `schemaVersion` | string | 是 | 固定 `"1.0"`；兼容规则见 §11 |
| `projectName` | string \| null | 是 | 原样搬运 `project-spec.projectName`；为 `null` 时这里也写 `null` |
| `source` | object | 是 | 固定三键 `type`、`ref`、`resolvedAt`，见 §2.1 |
| `shared` | object | 是 | 固定四键 `basePath`、`auth`、`pagination`、`errors`，见 §2.2 |
| `modules` | object | 是 | 以 `moduleId` 为键的模块分片集合，另允许保留键 `shared`，见 §3；允许空对象 |
| `unassigned` | array | 是 | 无法归属的端点，见 §7；无则 `[]` |
| `gaps` | array | 是 | 缺口数组，见 §8；无缺口写 `[]` |

- 除上述七键外不得新增顶层键；`modules` 之外的共享信息只放 `shared`，但 `shared.endpoints`
  是 `project-spec` 的字段，契约里的共享端点放 `modules.shared.endpoints`（§3）。
- 不存在 `readiness` 字段：就绪度由 Task 9 按 `confidence` 与 `gaps` 计算，契约只给事实。

### 2.1 `source`

| 键 | 类型 | 规则 |
|---|---|---|
| `type` | string | `openapi` / `markdown` / `draft` / `apifox`（仅当 Apifox MCP 可用；不可用时终止，不落盘） |
| `ref` | string \| null | 相对路径（如 `docs/api.md`）；draft 与 apifox 模式写 `null`，不得写绝对路径 |
| `resolvedAt` | string | ISO-8601 UTC 时间戳（如 `2026-12-10T00:00:00Z`）；这是全文件唯一的时间戳 |

- `type` 由输入推导：`openapi:<path>` → `openapi`，`md:<path>` → `markdown`，无 API 文档 → `draft`。
- `ref` 保留输入侧的原始相对路径；重跑时同一输入必须得到同一 `type`/`ref`。

### 2.2 `shared`（顶层）

| 键 | 类型 | 规则 |
|---|---|---|
| `basePath` | string | 统一前缀（如 `"/api"`）；无前缀写 `""`。端点 `path` 不含 `basePath` |
| `auth` | object | 固定两键 `login`（bool）、`perms`（string \| null）；项目的默认鉴权基线 |
| `pagination` | object \| null | 固定三键 `pageParam`、`sizeParam`、`defaultSize`；项目无统一分页时写 `null` |
| `errors` | array | 通用错误，条目 `{code, message, when}`，规则同 §4.6；无则 `[]` |

- 顶层 `shared.auth` 只有**两个**键，不要与端点 `auth` 的四个键（§4.3）混淆。
- 端点自己的 `auth` 优先于 `shared.auth`；`shared.auth` 只作缺省基线，`perms` 命中不了具体权限点。

## 3. `modules` 与分片

- `modules` 是对象：键为 `project-spec.modules[].moduleId`，每个模块**必须**有一个键（即使端点为空）；
  当存在共享端点时额外允许一个保留键 `"shared"`。
- 每个模块值恰好三个键：`endpoints`（array）、`schemas`（object）、`enums`（object）。
  模块值不得携带 `moduleId`、`shared: true` 之类的额外键。
- `modules.shared` 与顶层 `shared` 是两回事：前者装共享端点/共享 DTO/共享枚举，值同样三个键；
  其每个端点必须带 `"shared": true`（§4.10）。

### 3.1 模块分片文件

| 文件 | 内容 |
|---|---|
| `temp/contract/{moduleId}.json` | `{moduleId, endpoints, schemas, enums}`，四键；三个内容键与 `contract.json` 对应模块**深度相等** |
| `temp/contract/shared.json` | `{moduleId: "shared", endpoints, schemas, enums}`；仅当 `modules.shared` 存在时写 |

分片示例（`temp/contract/device.json` 的骨架，重跑时端点由真实数据填充）：

```json
{
  "moduleId": "device",
  "endpoints": [],
  "schemas": {},
  "enums": {}
}
```

- 共享端点只出现在 `modules.shared.endpoints` 与 `temp/contract/shared.json`，不得复制进任何
  `temp/contract/{moduleId}.json`。
- 模块端点为空时仍写空分片，并记一条 `endpointId: null` 的 `api-missing` gap（§8）。
- 分片是投影，不是第二真相源：`contract.json` 与分片不一致时以 `contract.json` 为准并重写分片。

## 4. 端点对象

每个端点**始终**携带下列 12 个固定键（键名、语义全项目一致）；唯一允许的额外键是
`modules.shared.endpoints` 里的 `"shared": true`（§4.10）：

| # | 键 | 类型 | 规则 |
|---|---|---|---|
| 1 | `operationId` | string | 稳定命名 `{domain}{Action}`，项目内唯一，见 §4.1 |
| 2 | `method` | string | 大写 `GET`/`POST`/`PUT`/`DELETE`/`PATCH`；以 API 为准，见 §4.2 |
| 3 | `path` | string | 以 `/` 开头，不含 query、不含 `basePath`；路径变量写 `{name}` |
| 4 | `summary` | string | 中文一句话，取 API 摘要，缺失时取 PRD 页面/按钮名 |
| 5 | `auth` | object | 固定四键 `login`、`perms`、`suggested`、`exception`，见 §4.3 |
| 6 | `request` | object | 固定两键 `query`、`body`，见 §4.4 |
| 7 | `response` | object | `wrapper`、`fields`，可选 `responseType`，见 §4.5 |
| 8 | `errors` | array | `{code, message, when}`，见 §4.6；允许 `[]` |
| 9 | `pagination` | object \| null | 非列表端点写 `null`，见 §4.7 |
| 10 | `idempotency` | string | `none` / `client-token` / `natural-key` / `unique-key`，见 §4.8 |
| 11 | `confidence` | string | `high` / `medium` / `draft`，见 §4.9 |
| 12 | `derivedFrom` | string[] | 证据来源，非空、去重、定序，见 §4.9 |

### 4.1 `operationId`

- 默认 `{domain}{Action}`：`domain` 取 `moduleId` 的驼峰（`device`、`visitor-access` → `visitorAccess`），
  `Action` 取自下表；同一模块内 `domain` 可省略重复。
- `Action` 词表：`Page`（分页）、`List`（不分页多行，仅导出/选项）、`Get`（详情）、`Add`、`Update`、
  `Delete`、`Export`、`Import`、`Enable`/`Disable`、`Options`、`Tree`、`Stats`。
- 全项目唯一（含 shared 与 unassigned）。撞名时用路径末段作限定词（如 `deviceAlarmPage`），
  并记 `conflict` gap；不得靠改大小写或加数字「凑唯一」。

### 4.2 `method` 与 `path`

- 方法**不以路径名推断**：API 文档写 `PUT` 就写 `PUT`，PRD 写「新增」不改变方法。
  API 与 PRD 的方法矛盾时以 API 为准，并记 `conflict` gap。
- `path` 原样保留 API 的路径形态；无 API 文档时按 profile 风格起草（如 `/system/device/page`），
  仍标 `confidence: "draft"`。
- 同 `method + path` 只允许一个端点；重复定义记 `conflict` gap 并保留 API 侧那条。

### 4.3 `auth`

| 键 | 类型 | 规则 |
|---|---|---|
| `login` | boolean | 是否要求登录态；`false` 仅用于 API 明示公开的端点（登录、验证码、健康检查） |
| `perms` | string \| null | 权限点 `{module}:{entity}:{action}`，必须来自 API/PRD/种子；不得发明 |
| `suggested` | boolean | 仅当 `perms` 来自 profile 建议值（API/PRD 未给）时为 `true`，否则 `false` |
| `exception` | string \| null | `perms` 为 `null` 时写依据；`perms` 非空时必须为 `null` |

- 优先级：API 明确权限点 > PRD 明确权限点 > profile 建议值（后者 `suggested: true`）。
- 「profile 建议值」有两道硬门槛：名字符合 profile 约定（`{module}:{entity}:{action}`）**且**
  `sys_menu` 种子里存在同名 `perms`。没有对应种子 → 写 `perms: null` + `exception`（说明缺种子）
  并记 `auth-missing` gap；未落种子的字符串**一律不得** `suggested: true`（RuoYi 对未授权权限点返 403）。
- `perms: null` 的合法写法是同时写 `exception`：
  - 项目种子无对应权限点、按 `DeviceController` 的「仅登录」裁定 → `exception` 写明
    `sys_menu 无 system:device:*，沿用 DeviceController 的 @RequiresLogin 裁定`；
  - API 文档明示不设按钮级授权（平台公共读） → `exception` 写明该依据；
  - 既无种子、也无可引用的代码裁定、文档也未表态 → `exception` 写「待确认」，并记
    `auth-missing` gap（§8）。
- `auth.login: false` 的公开端点可 `exception: null`（无权限可言），但仍要显式写 `login: false`。
- 不得发明不可授权的权限点字符串；需要新权限点时记 `auth-missing` gap，交数据模型阶段出种子。

### 4.4 `request`

固定两键：

| 键 | 类型 | 规则 |
|---|---|---|
| `query` | string[] | 查询/路径参数；元素为 DTO 名（`DeviceQueryDTO`）或 `name:type`（`deviceCode:string`），可混用 |
| `body` | string \| null | 请求体 DTO 名；无请求体（GET/DELETE、无参 POST）写 `null` |

- `pageNum`/`pageSize`（或 API 的等价分页参数）不写进 `query`，只体现在 `pagination`（§4.7）。
- 路径变量在 `path` 里以 `{name}` 出现，参数细节可写进 `query`（`name:string`）。
- 无 API 文档时 `query`/`body` 从 PRD 字段表与 feature-spec 字段起草；缺字段证据时保留 DTO 名并记
  `api-missing` gap。

### 4.5 `response`

| 键 | 类型 | 规则 |
|---|---|---|
| `wrapper` | string | 包装类型串，如 `PageResult<DeviceVO>`、`AjaxResult`、`AjaxResult<DeviceVO>` |
| `fields` | string[] | 响应体引用的 DTO/VO 名，允许 `[]`；每个名字都要在 `schemas` 里有定义或记为缺口 |
| `responseType` | string（可选） | 仅导出端点写 `"blob"`；其余端点不得出现该键 |

- 导出端点：`responseType: "blob"` + `pagination: null` + `request` 保留筛选条件。
- `fields` 里的名字与 `wrapper` 内嵌的名字要和 `schemas` 的键一致，避免 Task 7 找不到类型。

### 4.6 `errors`

条目固定三键：

| 键 | 类型 | 规则 |
|---|---|---|
| `code` | string | HTTP 状态字符串（`"400"`、`"403"`、`"500"`）或业务码（`DEVICE_CODE_DUPLICATE`） |
| `message` | string | 可直接展示的中文提示，取 API/PRD 原文 |
| `when` | string | 触发条件，一句话（如「设备编码重复」「缺少登录态」） |

- 空数组合法；有错误码就必须三键齐全，不允许只写 `code`。

### 4.7 `pagination`

- 非列表端点（详情、新增、修改、删除、导出）写 `null`。
- 列表端点必须有分页：`{pageParam, sizeParam, defaultSize}` 三键，取自 API；API 未给时用
  `shared.pagination` 的默认值（`pageNum` / `pageSize` / `10`）。「列表必须分页」不接受
  `pagination: null` 的列表端点，导出除外（§4.5）。
- 分页对象三键之外不写 max size、排序列等扩展键；分页上限属于 profile/实现阶段。

### 4.8 `idempotency`

四选一，必须显式声明：

| 值 | 含义 |
|---|---|
| `none` | 无幂等保护 |
| `client-token` | 客户端请求令牌（`requestId`/`Idempotency-Key`）去重 |
| `natural-key` | 业务自然键组合唯一 |
| `unique-key` | 单一业务键唯一（如 `deviceCode`） |

- 读端点与导出端点固定 `"none"`。
- 写端点必须显式声明；无幂等证据时写 `"none"` 并在 CK1 说明，不得省略键或写 `null`。

### 4.9 `confidence` 与 `derivedFrom`

`confidence` 三选一：

| 值 | 判定 |
|---|---|
| `high` | API 文档给出方法/路径，且请求/响应/枚举都有 API 来源（必填性可由 PRD 补） |
| `medium` | API 文档给出方法/路径，但请求/响应/枚举/权限至少一项靠 PRD 或 feature-spec 补齐 |
| `draft` | 无 API 文档，端点从 PRD 页面主操作/按钮或 feature-spec `endpoints` 起草 |

- `derivedFrom` 取值词表（定序、去重、至少一项）：`apiDoc`、`prd`、`featureSpec`、`design`、
  `code`、`profile`。`design` 只作展示证据，不影响类型判定。
- **共享平台端点例外（唯一）**：`high` 行要求「有 API 文档」，但 `modules.shared.endpoints` 里的
  平台共享端点（字典、文件、组织树、验证码等，按 [api-sources](./api-sources.md) §5 第 4 步归属）
  在 draft 模式下可由 profile/代码证据支撑 `confidence: "high"`：方法、路径、请求/响应、枚举取自
  profile 记录的既有实现，`derivedFrom` 至少含 `code` 或 `profile`（不含 `apiDoc`），
  不要求 API 文档，也**不产** `api-missing` gap。
- 该例外不外溢：draft 模式下除上述共享平台端点外，其余端点一律 `confidence: "draft"`，每个都产一条
  `api-missing` gap；普通模块端点不得套用该例外提级，已提级的共享端点也不得再挂 `api-missing`。
- CK1 的 draft 比例口径：分子 = `draft` 端点数，分母 = 全部端点数（模块 + `modules.shared`，
  不含 `unassigned`）；`high` 的共享平台端点计入分母但不进分子。
- 每个 `confidence: "draft"` 的端点**必须**对应一条 `api-missing` gap（§8）。
- `draft` 端点不得静默变成 `ready`：只有补充 API 文档并重跑、证据升到 `high`/`medium` 后才允许
  改写 `confidence`；任何阶段不得手工把 `draft` 改成 `high`，也不得把含 `draft` 端点的项目
  标记为 `readiness: ready`。

### 4.10 共享端点的额外键

- 仅 `modules.shared.endpoints` 里的端点携带 `"shared": true`；其余端点不得出现该键。
- 除 `shared` 与 `response.responseType` 外，端点不允许任何额外顶层键。

## 5. `schemas`

- `schemas` 是对象：键为 DTO/VO 名（PascalCase，如 `DeviceQueryDTO`、`DeviceSaveDTO`）。
- 值是对象，**恰好一个键** `fields`；`fields` 是数组，每个元素**恰好四个键**：

| 键 | 类型 | 规则 |
|---|---|---|
| `name` | string | 字段英文名（API 优先，其次 feature-spec 的 `apiFieldName`） |
| `type` | string | 归一化类型，取值见下表 |
| `required` | boolean | 必填性以 PRD/spec 为准（三源优先级），API 只说「非空」不算必填 |
| `source` | string | 该字段的证据来源，取自 §4.9 的词表 |

类型词表（最小集）：`string`、`integer`、`long`、`decimal`、`boolean`、`date`、`datetime`、
`json`、`array<string>`。无法归一化的复杂类型写 `json` 并在 CK1 列出，不静默改成 `string`。

Task 7 与 Task 9 只依赖这四个键；字段顺序保留 API/PRD 首次出现顺序（不排序）。

```json
{
  "DeviceSaveDTO": {
    "fields": [
      { "name": "deviceCode", "type": "string", "required": true, "source": "apiDoc" },
      { "name": "status", "type": "string", "required": false, "source": "prd" },
      { "name": "areaId", "type": "long", "required": false, "source": "featureSpec" }
    ]
  }
}
```

## 6. `enums`

- `enums` 是对象，键为枚举名：
  - `source: "dict"` 时键 = `dictCode`（如 `device_status`）；
  - `source: "api"` 时键 = OpenAPI 枚举名；没有名字时写 `{Schema}{Field}`（如 `DeviceStatus`）。
- 值是对象，**恰好三个键**：

| 键 | 类型 | 规则 |
|---|---|---|
| `source` | string | `dict` / `api`，二选一 |
| `dictCode` | string \| null | `source: "dict"` 时必填且等于字典类型；`source: "api"` 时必须为 `null` |
| `values` | array | 非空数组；元素**恰好两键** `value`、`label` |

- `values[].value` 一律写字符串（数字枚举写十进制串，如 `"0"`）；`label` 是中文展示名。
- 枚举必须有来源：字典取值来自 `project-spec.dictionaries` 对应字典，API 取值来自 API `enum`；
  两者都没有（或字典只有 `dictCode` 没有取值）时**不写 `enums` 条目**，记 `enum-unresolved` gap。
- 跨模块共用的字典只写一次：出现在 owner 模块的 `enums`，其他模块通过 `request`/`schemas`
  引用同名 `dictCode`，不复制取值。

```json
{
  "device_status": {
    "source": "dict",
    "dictCode": "device_status",
    "values": [
      { "value": "0", "label": "正常" },
      { "value": "1", "label": "停用" }
    ]
  },
  "DeviceLevel": {
    "source": "api",
    "dictCode": null,
    "values": [
      { "value": "A", "label": "一级" },
      { "value": "B", "label": "二级" }
    ]
  }
}
```

## 7. `unassigned`

- 元素**恰好五个键**：

| 键 | 类型 | 规则 |
|---|---|---|
| `operationId` | string | 按 §4.1 命名；与 `modules` 内端点同样唯一 |
| `method` | string | 同 §4.2 |
| `path` | string | 同 §4.2 |
| `summary` | string | 中文一句话 |
| `source` | string | 发现该端点的输入定位（如 `featureSpec:alarm-center`、`apiDoc:tag=告警`） |

- 无法归属的端点只进 `unassigned`，**不进**任何模块分片；每条同时记一条 `unassigned` gap（§8），
  两处 `operationId` 必须一致。

```json
[
  {
    "operationId": "alarmList",
    "method": "GET",
    "path": "/system/alarm/list",
    "summary": "告警列表",
    "source": "featureSpec:alarm-center"
  }
]
```

## 8. `gaps`

元素**恰好五个键**：

| 键 | 类型 | 规则 |
|---|---|---|
| `type` | string | 五选一，见下表 |
| `detail` | string | 可直接展示的中文说明：缺什么、为什么、需要谁确认；不得为空 |
| `moduleId` | string \| null | 关联模块 `moduleId`；共享端点写 `"shared"`；未知写 `null` |
| `endpointId` | string \| null | 关联 `operationId`；模块级或未知写 `null` |
| `source` | string | 输入定位：`apiDoc` / `prd` / `featureSpec` / `code` / `profile` / `design`，可带冒号定位（`prd:5.2`）；不得为 `null` |

`type` 判定：

| 值 | 何时使用 |
|---|---|
| `api-missing` | 端点或字段/响应只能从 PRD/feature-spec 起草，缺 API 定义；每个 `draft` 端点必有一条 |
| `unassigned` | 端点有证据但归属不到任何模块（与 §7 一一对应） |
| `enum-unresolved` | 枚举没有字典取值也没有 API `enum`，无法确定值域 |
| `auth-missing` | 权限点既无种子、无可引用的代码裁定、文档也未表态 |
| `conflict` | 两处证据矛盾（API 与 PRD 的方法/路径/字段冲突、`operationId` 撞名、重复 `method + path`） |

```json
[
  {
    "type": "api-missing",
    "detail": "deviceAdd 由 PRD 页面按钮起草，尚无 API 定义；需补充接口文档后重跑",
    "moduleId": "device",
    "endpointId": "deviceAdd",
    "source": "prd:5.2"
  },
  {
    "type": "unassigned",
    "detail": "告警列表端点无法归属：project-spec 没有告警模块，需在 CK1 指定归属或新增模块",
    "moduleId": null,
    "endpointId": "alarmList",
    "source": "featureSpec:alarm-center"
  },
  {
    "type": "enum-unresolved",
    "detail": "device_type 在 API 与字典中都只有 dictCode 没有取值，无法生成值域",
    "moduleId": "device",
    "endpointId": "devicePage",
    "source": "apiDoc:components.schemas"
  },
  {
    "type": "auth-missing",
    "detail": "deviceExport 无 sys_menu 种子，也没有代码裁定可引用，需确认是否补 C/F 权限点",
    "moduleId": "device",
    "endpointId": "deviceExport",
    "source": "prd:5.3"
  },
  {
    "type": "conflict",
    "detail": "PRD 写 POST /system/device/update，API 定义为 PUT /system/device；按 API 保留",
    "moduleId": "device",
    "endpointId": "deviceUpdate",
    "source": "apiDoc:paths"
  }
]
```

- `temp/contract-gaps.json` **就是** `temp/contract.json` 的 `gaps` 数组原文（数组本身，不是对象），
  只有一个真相源；两者不一致时以 `contract.json` 为准并重写 gap 文件。Task 9/10 只读
  `temp/contract-gaps.json`。
- `gaps` 没有 `gapId`；下游按数组顺序编号引用。

## 9. 第二个完整示例（draft 模式）

无 API 文档时：除 `modules.shared.endpoints` 里的共享平台端点外（这些端点凭 profile/代码证据可到
`high`，见 §4.9），端点一律 `confidence: "draft"`；每个 draft 端点对应一条 `api-missing` gap，
无法归属的端点进 `unassigned` 并配套 `unassigned` gap。

```json
{
  "schemaVersion": "1.0",
  "projectName": "智慧园区",
  "source": { "type": "draft", "ref": null, "resolvedAt": "2026-12-10T00:00:00Z" },
  "shared": {
    "basePath": "",
    "auth": { "login": true, "perms": null },
    "pagination": { "pageParam": "pageNum", "sizeParam": "pageSize", "defaultSize": 10 },
    "errors": []
  },
  "modules": {
    "device": {
      "endpoints": [
        {
          "operationId": "deviceAdd",
          "method": "POST",
          "path": "/system/device",
          "summary": "新增设备",
          "auth": { "login": true, "perms": null, "suggested": false, "exception": "sys_menu 无 system:device:*，沿用 DeviceController 的 @RequiresLogin 裁定" },
          "request": { "query": [], "body": "DeviceSaveDTO" },
          "response": { "wrapper": "AjaxResult", "fields": [] },
          "errors": [
            { "code": "500", "message": "操作失败", "when": "设备编码重复或保存失败" }
          ],
          "pagination": null,
          "idempotency": "unique-key",
          "confidence": "draft",
          "derivedFrom": ["prd", "featureSpec", "code"]
        }
      ],
      "schemas": {
        "DeviceSaveDTO": {
          "fields": [
            { "name": "deviceCode", "type": "string", "required": true, "source": "prd" },
            { "name": "status", "type": "string", "required": false, "source": "featureSpec" }
          ]
        }
      },
      "enums": {
        "device_status": {
          "source": "dict",
          "dictCode": "device_status",
          "values": [
            { "value": "0", "label": "正常" },
            { "value": "1", "label": "停用" }
          ]
        }
      }
    },
    "shared": {
      "endpoints": [
        {
          "operationId": "dictDataByType",
          "method": "GET",
          "path": "/system/dict/data/type/{dictType}",
          "summary": "按字典类型查询字典数据",
          "auth": { "login": true, "perms": null, "suggested": false, "exception": "待确认：无 sys_menu 种子、无 API 文档与代码裁定，暂按平台公共读仅登录态起草" },
          "request": { "query": ["dictType:string"], "body": null },
          "response": { "wrapper": "AjaxResult<List<SysDictData>>", "fields": ["SysDictData"] },
          "errors": [],
          "pagination": null,
          "idempotency": "none",
          "confidence": "draft",
          "derivedFrom": ["prd", "featureSpec"],
          "shared": true
        }
      ],
      "schemas": {},
      "enums": {}
    }
  },
  "unassigned": [
    {
      "operationId": "alarmList",
      "method": "GET",
      "path": "/system/alarm/list",
      "summary": "告警列表",
      "source": "featureSpec:alarm-center"
    }
  ],
  "gaps": [
    {
      "type": "api-missing",
      "detail": "deviceAdd 由 PRD 页面按钮起草，尚无 API 定义；需补充接口文档后重跑",
      "moduleId": "device",
      "endpointId": "deviceAdd",
      "source": "prd:5.2"
    },
    {
      "type": "api-missing",
      "detail": "dictDataByType 为共享平台端点，但本栈 profile 未记录该实现，请求/响应只能由 PRD/spec 起草；需补 API 文档或 profile 实现后重跑",
      "moduleId": "shared",
      "endpointId": "dictDataByType",
      "source": "prd"
    },
    {
      "type": "unassigned",
      "detail": "告警列表端点无法归属：project-spec 没有告警模块，需在 CK1 指定归属或新增模块",
      "moduleId": null,
      "endpointId": "alarmList",
      "source": "featureSpec:alarm-center"
    },
    {
      "type": "auth-missing",
      "detail": "dictDataByType 无 sys_menu 种子、无 API 文档与代码裁定，权限点待确认",
      "moduleId": "shared",
      "endpointId": "dictDataByType",
      "source": "prd"
    }
  ]
}
```

- 上例的 `source.type` 是 `draft`：两个端点都严格 `draft`。`deviceAdd` 由 PRD/feature-spec 起草，
  带一条 `api-missing` gap；`modules.shared` 里的 `dictDataByType` 同样只按 PRD/spec 起草
  （`derivedFrom: ["prd", "featureSpec"]`），因此也是 `draft`，配套 `api-missing` 与 `auth-missing` 两条 gap。
- §4.9 的共享平台端点 `high` 例外只在本栈 profile **记录了该实现**（方法、路径、请求/响应、枚举）时成立；
  `ruoyi-mp` 未记录 `/system/dict/data/type/{dictType}` 这类字典端点，故本例不得凭 `code`/`profile` 提级，
  该例外当前没有 worked example。待 profile 记录具备时，共享端点才可按 §4.9 例外取 `high`、
  不挂 `api-missing`，并在 CK1 计入分母而非 draft 分子。共享端点混入 draft 项目不改变
  「draft 端点不得变 ready」的规则。
- 只要存在 `confidence: "draft"` 的端点，全项目就绪度不得为 `ready`；补充 API 文档重跑后才可升级。

## 10. 写入纪律

- 先整份组装 `temp/contract.json`，成功后一次落盘；分片与 gap 文件在 `contract.json` 落盘后写。
- 确定性排序：
  - `modules` 键按 `project-spec.modules` 顺序，保留键 `shared` 排在最后；
  - 模块内 `endpoints` 按 `path` 码点升序、再按 `method`；`unassigned` 同序；
  - `schemas`/`enums` 键按码点升序；`fields` 保持首次出现顺序；`values` 保持字典排序或 API 顺序；
  - `gaps` 按 `api-missing` → `unassigned` → `enum-unresolved` → `auth-missing` → `conflict`，
    同类按 `moduleId`（`null` 最后）、`endpointId`（`null` 最后）、`detail`。
- UTF-8、LF、末尾换行、两空格缩进；不写生成命令、不写绝对路径、不写 `readiness`。
- 重跑覆盖同名文件。重跑对比按字节进行，只忽略两处时间戳：`index.md` 第 3 行元数据里的
  `generatedAt` 与 `contract.source.resolvedAt`；**其余字节必须一致**。`generatedAt` 是最终文档里
  唯一的时间戳。

## 11. 兼容与演进

- 消费方按 `schemaVersion` **主版本 1** 读取：`1.0`、`1.x` 可直接读；`2.x` 视为不兼容并终止。
- 读取前校验七个顶层键齐全、每个模块值三键齐全、每个端点 12 个固定键齐全；缺任一即终止，
  提示重跑 Contract Resolver，不做猜测补全。
- 新增可选键（例如未来的 `response.responseType` 之外扩展）算 minor；改语义、删键、改键类型算 major。
- 消费方忽略未知键；未知 `gaps[].type` 按 `api-missing` 展示，不静默丢弃。
