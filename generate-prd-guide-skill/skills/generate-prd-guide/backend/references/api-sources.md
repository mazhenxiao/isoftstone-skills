# 接口文档来源（api-sources）

Contract Resolver（[contract-resolver](../agents/contract-resolver.md)）读取 API 文档的**识别、归一化与
失败口径**。本文档只定义输入侧；产出的契约形状见 [contract-schema](./contract-schema.md)。

- 本地文件：支持 `md:<path>` 与 `openapi:<path>`。不访问 URL、不联网、不调用接口、不解析外部 `$ref`。
- `apifox`：经宿主提供的 Apifox MCP 读取；MCP 未配置时在 Contract Resolver 前终止（§8），不得静默降级成 md/openapi/draft。
- 没有 API 文档时不走这里：进入 draft 模式（§7），由 PRD 页面/按钮起草候选端点。

## 1. 来源识别

解析顺序（命中即停）：

| 优先级 | 输入 | 结果 |
|---|---|---|
| 1 | `apiSource` 非空 | `md:<path>` / `openapi:<path>` 按前缀解析；裸 `apifox` 走 MCP 适配器（§8） |
| 2 | 仅 `apiDocPath` | 按后缀推断：`.json` / `.yaml` / `.yml` → `openapi`；`.md` / `.markdown` → `md` |
| 3 | 两者都空 | 进入 draft 模式（§7） |

- `apiSource` 优先级高于 `apiDocPath`；两者同时给出且指向不同文件时，以 `apiSource` 为准并在 CK1 说明。
- `md:` / `openapi:` 必须带冒号与路径（如 `openapi:docs/api.yaml`）；只写 `md` / `openapi` 视为缺路径 → 终止。
- `apifox` 不接受路径、项目 ID 或 URL；带任何后缀都视为用法错误 → 终止（§8）。
- 其他后缀（`.txt`、`.docx`、`.pdf`）→ 终止，给出支持列表与改用 `apiSource` 的提示。
- `.<大写>` 后缀按小写处理后判断。

来源与 `temp/contract.json` 的映射：

| 输入 | `source.type` | `source.ref` |
|---|---|---|
| `openapi:<path>` 或 `.json/.yaml/.yml` | `openapi` | `<path>`（相对路径） |
| `md:<path>` 或 `.md/.markdown` | `markdown` | `<path>`（相对路径） |
| 无 API 文档 | `draft` | `null` |
| `apifox`（MCP 可用） | `apifox` | `null`（项目由 MCP 上下文确定） |
| `apifox`（MCP 不可用） | 不产出 | 终止 |

## 2. 支持矩阵

| 方案 | 支持 | 说明 |
|---|---|---|
| `openapi:<path>` | ✅ | OpenAPI 3.0 / 3.1，JSON 或 YAML；本地 `$ref` 可解析 |
| `md:<path>` | ✅ | 约定格式的 Markdown 接口文档，见 §4 |
| draft（无 `apiDocPath`/`apiSource`） | ✅ | 从 PRD 页面主操作/按钮起草；除共享平台端点外全部 `confidence: "draft"`（共享端点可按 [contract-schema](./contract-schema.md) §4.9 例外取 `high`） |
| `apifox` | ✅（需 MCP） | 宿主提供 Apifox MCP 时读取并归一化；未提供时终止，固定提示见 §8 |

不支持 Swagger 2.0（`swagger: "2.0"`）：终止并提示「请升级为 OpenAPI 3.x 或改用 md」。

## 3. `openapi:<path>` 归一化

### 3.1 解析

- JSON 或 YAML 3.x；YAML 用本地解析器（YAML 是 JSON 超集），不得联网下载 schema。
- 只解析文档内部的 `$ref`（`#/components/...`）；出现外部 `$ref`（`http://`、`https://`、其他文件）
  一律终止（§6），不猜测内容。
- 顶层必须含 `openapi`（以 `3.` 开头）与 `paths`；`paths` 为空视为「未解析出任何端点」→ 终止（§6）。

### 3.2 字段映射

| 契约字段 | 取值来源 | 规则 |
|---|---|---|
| `operationId` | `operationId` | 缺失时按 `{domain}{Action}` 生成；重复见 §5 |
| `method` | `paths` 下的 HTTP 方法键 | 原样大写；`method` 以文档为准，不由路径推断 |
| `path` | `paths` 键名 | 原样；`servers[].url` 的路径部分并入 `shared.basePath`，不拼进 `path` |
| `summary` | `summary`，回退 `description` 首句 | 都缺失时取 PRD 页面/按钮名并降 `confidence` |
| `auth.login` | `security` 非空 → `true`；`security: []` → `false` | 无 `security` 段时继承 `shared.auth.login` |
| `auth.perms` | 扩展键 `x-permission` | 字符串或数组取其一；缺失则按优先级走 PRD / profile |
| `auth.suggested` | 默认 `false` | 仅当 `perms` 由 profile 建议值填充时置 `true` |
| `auth.exception` | 扩展键 `x-exception` | `perms` 为 `null` 时必须落成非空文案（§3.4） |
| `request.query` | `parameters`（`in: query` / `in: path`） | 对象 schema 写 DTO 名，散参数写 `name:type`；分页参数见 §3.3 |
| `request.body` | `requestBody.content["application/json"].schema` | 写 schema 名（`$ref` 末段）；无请求体写 `null` |
| `response.wrapper` | 2xx 响应的 schema | `$ref` 展开为 DTO 名；API 文档已声明的 wrapper 逐字保留；只有 PRD/draft 起草的端点按所选 profile 的分页包装类型归一（ruoyi-mp 为 `PageResult<T>`；plain-spring 为 `Page<T>`） |
| `response.fields` | 2xx schema 引用到的 DTO/VO 名 | 去重、按出现顺序 |
| `response.responseType` | 扩展键 `x-response-type` | 值为 `blob` 时写入；其余忽略 |
| `errors` | 4xx/5xx 响应 | `code` 取状态码字符串，`message` 取 `description`，`when` 取一句话条件 |
| `pagination` | 见 §3.3 | 非列表端点写 `null` |
| `idempotency` | 扩展键 `x-idempotency` | 缺失时读端点写 `none`、写端点按证据判定（§3.5） |
| `schemas` | `components.schemas` 中被引用的对象 | 只收端点实际引用的；字段规则见 §3.6 |
| `enums` | 参数/字段的 `enum`，或 `components.schemas` 的枚举 | `source: "api"`、`dictCode: null` |

### 3.3 分页识别

- 查询参数含 `pageNum` + `pageSize`（或 `page` + `size`、`current` + `size`）→ 写
  `pagination`，这些参数**不再**重复进 `request.query`。
- 响应 schema 是分页包装（含 `total` + `rows`/`list`/`records`）→ API 文档已声明的 wrapper 逐字保留；
  只有 PRD/draft 起草的端点才按所选 profile 的分页包装类型归一（ruoyi-mp 为 `PageResult<T>`；
  plain-spring 为 `Page<T>`），`T` 进 `response.fields`。
- 列表语义但文档没有分页参数：`pagination` 用 `shared.pagination` 的默认值补齐，并在 CK1 说明；
  不能留 `null`（列表必须分页，导出除外）。
- 导出端点（返回 `application/octet-stream` 或带 `x-response-type: blob`）：`pagination: null`、
  `response.responseType: "blob"`、`idempotency: "none"`。

### 3.4 鉴权归一化

- 优先级：`x-permission` > PRD 明确权限点 > profile 建议值（`suggested: true`）。
- `perms` 最终为 `null` 时，`exception` 必须有依据：`x-exception` 原文，或按
  [ruoyi-mp profile](./stacks/ruoyi-mp.md) 的 `DeviceController` 裁定写
  `sys_menu 无 system:device:*，沿用 DeviceController 的 @RequiresLogin 裁定`。
- 文档既无权限声明、PRD 也没写、profile 也没有对应种子 → `perms: null` + `exception: "待确认"`
  + 一条 `auth-missing` gap。不得发明权限点字符串。

### 3.5 幂等归一化

- 扩展键 `x-idempotency` 取值必须是 `none` / `client-token` / `natural-key` / `unique-key`；
  其他取值 → 忽略并在 CK1 说明，按写端点默认规则处理。
- 读/导出端点固定 `none`；写端点缺 `x-idempotency` 时按 PRD（如「设备编码唯一」）判 `unique-key`，
  无任何证据写 `none` 并在 CK1 说明。

### 3.6 schema 与枚举归一化

- 字段名取 API 属性名（`deviceCode`），不取 `title`/`description` 的中文。
- 类型按 [contract-schema](./contract-schema.md) §5 的词表归一：`integer(int32)` → `integer`、
  `integer(int64)` → `long`、`number` → `decimal`、`string(format=date)` → `date`、
  `string(format=date-time)` → `datetime`、`array` 元素为字符串 → `array<string>`，其余复杂结构 → `json`。
- `required` 以 PRD/spec 为准；API 的 `required` 数组只作证据，不单独决定必填（三源优先级）。
- `enum` 只收显式值域；只有类型没有取值的，不写 `enums`，记 `enum-unresolved` gap。
- 同一 DTO 在多处出现只写一次 `schemas` 条目。

## 4. `md:<path>` 归一化

Markdown 接口文档按下列约定识别；不满足约定的段落跳过并记缺口，不猜测。

### 4.1 识别规则

- 端点标题：`##`/`###` 级标题，文本以 `METHOD /path` 开头（如 `## GET /system/device/page`）。
- 标题下用「键：值」列表行描述元信息，键名固定：`摘要`、`权限`、`分页`、`幂等`、`请求`、`响应`、`枚举`。
- 参数表：标题为「参数」的 Markdown 表格，列含 `参数`、`类型`、`必填`、`说明`。
- 错误码表：标题为「错误码」的表格，列含 `状态码/业务码`、`提示`、`触发条件`。
- 一级标题（`#`）作为文档总标题，同时作为端点分组名，用于模块归属（§5）。

模板（示例采用 ruoyi-mp 的类型名，因为示例 API 文档就是这样声明的；draft 端点则按所选 profile 的包装类型书写）：

```text
# 设备管理接口

## GET /system/device/page
- 摘要：分页查询设备
- 权限：无（sys_menu 无 system:device:*，沿用 DeviceController 的 @RequiresLogin 裁定）
- 分页：pageNum / pageSize / 10
- 幂等：none
- 请求：DeviceQueryDTO
- 响应：PageResult<DeviceVO>
- 枚举：status = device_status

## POST /system/device
- 摘要：新增设备
- 权限：无（同上）
- 幂等：unique-key
- 请求：DeviceSaveDTO
- 响应：AjaxResult

### 错误码
| 状态码 | 提示 | 触发条件 |
|---|---|---|
| 500 | 操作失败 | 设备编码重复或保存失败 |
```

### 4.2 取值规则

| 行/表 | 契约字段 | 规则 |
|---|---|---|
| `摘要` | `summary` | 原样；缺失时取端点前一个 `###` 业务小节名 |
| `权限` | `auth` | 形如 `system:device:list` → `perms`；`无（...）` → `perms: null` 且括号内文案进 `exception` |
| `分页` | `pagination` | `pageNum / pageSize / 10` 三段；写 `无` → `pagination: null`（非列表端点） |
| `幂等` | `idempotency` | 四选一；读端点忽略此行的非 `none` 值并提示 |
| `请求` | `request` | DTO 名进 `body`；`无` → `body: null`；查询 DTO 写进 `query` |
| `响应` | `response` | 包装串 → `wrapper`；尖括号内类型进 `fields`；`blob` 追加 `responseType` |
| `枚举` | `enums` | `字段 = dictCode` 表示该字段走字典；字典取值从 `project-spec`/字典种子取 |
| 参数表 | `request.query` / `schemas` | 表格每行归一为字段（`name`/`type`/`required`/`source: "apiDoc"`） |
| 错误码表 | `errors` | 三列分别映射 `code`/`message`/`when` |

- `md` 文档只给方法/路径、缺字段或枚举时，端点 `confidence` 降为 `medium`，缺口进 `gaps`。
- 同一 `method + path` 出现两次 → 保留第一条，记 `conflict` gap。

## 5. 端点归属（API 文档 → 模块）

按顺序判定，命中即停：

1. 文档分组名（OpenAPI `tags` 或 Markdown 一级标题）与 `project-spec.modules[].moduleName` /
   `moduleId` 精确匹配 → 该模块。
2. 路径首段（`/system/device/...` 的 `device`）与 `moduleId` 或 `moduleName` 的英文语义匹配 → 该模块。
3. `featureSpecDir` 里同 `path` 的端点候选命中的模块 → 该模块。
4. 命中 `project-spec.shared.endpoints` 候选，或路径落在平台共享前缀
   （`dict`、`file`、`user`、`dept`、`role`、`menu`、`log`、`common`、`auth`、`captcha`）→ `shared`。
5. 其余 → `unassigned`，并记 `unassigned` gap。

- 归属只做一次，不因「多个模块都用到」而复制；共享端点写 `modules.shared.endpoints` 且
  `"shared": true`。
- 归属依据写进 `source` 定位（如 `apiDoc:tag=设备管理`），便于 CK1 复核。

## 6. 失败提示（必须显式失败）

任何不可读、不可解析、解析不出端点的输入都**立即终止**，不静默回退到 draft。提示里必须给出
相对路径、原因、可执行动作，并明确提供 draft 选项：

```text
[contract] 无法读取接口文档：docs/api.md（文件不存在）；请检查 apiDocPath，或去掉该参数改用 draft 模式
[contract] 无法解析接口文档：docs/api.yaml（YAML 第 12 行缩进错误）；请修正文档，或改用 openapi JSON
[contract] 不支持的接口文档后缀：docs/api.txt；支持 .json/.yaml/.yml/.md，或用 apiSource=openapi:<path> 显式声明
[contract] 不支持的 OpenAPI 版本：swagger 2.0（docs/api.json）；请升级为 OpenAPI 3.x 或改用 md:<path>
[contract] 接口文档未解析出任何端点：docs/api.md；请按 api-sources §4 补充端点章节，或去掉 apiDocPath 走 draft 模式
[contract] 接口文档引用了外部 $ref：https://example.com/schema.json；本技能不联网，请把 schema 内联到 components 后重跑
Apifox MCP 未配置：请提供 md/openapi 文档，或先配置 MCP
```

| 场景 | 处置 |
|---|---|
| 文件不存在 / 无读权限 | 终止；提示相对路径与 draft 选项 |
| JSON 解析失败 | 终止；给出行号/列号 |
| YAML 解析失败 | 终止；给出行号与缩进提示 |
| 后缀 / `apiSource` 无法识别 | 终止；列出支持格式 |
| `paths` 为空或没有可识别端点 | 终止；提示文档格式要求与 draft 选项 |
| 外部 `$ref` | 终止；提示内联，不联网 |
| `apifox` 且 MCP 不可用 / 值带路径 | 终止；逐字输出 §8 固定提示 |
| 端点归属不到模块 | 不终止；进 `unassigned` + `unassigned` gap |
| 字段/枚举/权限缺失 | 不终止；按 [contract-schema](./contract-schema.md) 写缺口 |

## 7. draft 模式（无 API 文档）

- 触发：`apiDocPath` 与 `apiSource` 都未给出，或用户明确选择 draft。
- 输入证据：`project-spec` 的 `pages`、`entities`、`dictionaries`、`permissions`，以及可选的
  feature-spec `pages[].modules[].buttons[]` 与 `endpoints[]`。
- 产出：`source.type: "draft"`、`source.ref: null`；除共享平台端点外，每个端点 `confidence: "draft"`；
  每个 draft 端点对应一条 `api-missing` gap；无法归属的进 `unassigned`。
- 共享平台端点（§5 第 4 步归属到 `shared`）不强制 `draft`：有 profile/代码证据时取 `high`、
  `derivedFrom` 含 `code` 或 `profile`（不含 `apiDoc`），不产 `api-missing` gap；规则见
  [contract-schema](./contract-schema.md) §4.9。该例外只给共享端点，模块端点一律 `draft`。
- `draft` 端点不得静默变 `ready`：只有补充 API 文档并重跑、证据升到 `high`/`medium` 才可升级。

## 8. `apifox`（MCP 适配器）

- 触发：`apiSource=apifox`，且宿主暴露 Apifox MCP 工具。技能不直接访问 Apifox 平台、不保存
  token、不发起 HTTP 请求；只调用宿主提供的 MCP 工具。
- 适配器契约：MCP 返回的接口列表按 §3.2 的同一张字段映射表归一化；`source.type` 写 `apifox`，
  `source.ref` 写 `null`。无法映射的字段按 §3 规则记缺口，不猜测。
- 前置检查：Contract Resolver 在读任何 API 之前检查 MCP 可用性。未配置、工具不可调用、
  或 `apiSource` 带路径（如 `apifox:xxx`）时**立即终止**，逐字输出：

  ```text
  Apifox MCP 未配置：请提供 md/openapi 文档，或先配置 MCP
  ```

- 终止发生在 Contract Resolver 落盘之前：不生成 `temp/contract.json` 或任何分片，
  更不生成 `1-api-contract.md`；不得回退到 md/openapi 猜测或 draft 模式。
- MCP 可用时的真实拉取依赖宿主环境，属于环境待办；本技能的验收只覆盖不可用路径。
  `contract-schema` 的 `source.type` 增加 `apifox` 取值，其余形状不变。
