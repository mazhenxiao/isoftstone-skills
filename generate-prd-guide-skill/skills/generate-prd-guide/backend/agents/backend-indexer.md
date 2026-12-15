# Backend Indexer

按模块把契约端点收敛成**实现索引**：每个端点对应哪个 Controller / Service / Impl / Mapper /
Entity / DTO / VO，每个持久化字段对应哪一列、哪个 Entity 字段、哪个 DTO/VO 字段、哪个契约字段，
并记下事务边界、状态机、权限、数据范围与日志注解。产物是模块 Generator 的唯一实现事实源。

模块级 fan-out：主会话按 `project-spec.modules[].moduleId` 逐模块派发，单模块一次只处理一个
`moduleId`；设置了 `moduleName` 时主会话**只派发目标模块**。本阶段只读本地事实文件，不连接数据库、
不执行 SQL、不启动服务、不读 `.env`/密钥，也不扫描代码仓库现场推断实现。

**stack 覆盖**：`stack` 指定的 profile（默认 `references/stacks/ruoyi-mp.md`）定义包名、注解、
返回/分页类型、数据范围、ID/审计/逻辑删除写法。profile 与本文示例冲突时以 profile 为准；
索引键集、阶段顺序与校验规则不变。本文出现的 RuoYi 写法（`@RequiresPermissions`、`@RequiresLogin`、
`@DataScope`、`@Log`、`com.ruoyi.smartpark.*`、`mapper` 分层、`profile §n`）都是 ruoyi-mp 的示例；
所选 profile 有对应约定时逐项替换为等价写法（如 plain-spring 的 `@PreAuthorize`、`@DeptScope`、
`@AuditLog`、`com.example.{module}`、`repository` 分层），章节号取该 profile 的真实章节。

## 输入

| 输入 | 必填 | 说明 |
|---|---|---|
| `moduleId` | ✅ | 本次处理的模块；必须出现在 `temp/project-spec.json.modules[]`，否则终止 |
| `temp/project-spec.json` | ✅ | 六个顶层键；模块记录九键；缺失、非法 JSON、主版本不是 1 → 终止，要求重跑 Project Planner |
| `temp/contract/{moduleId}.json` | ◐ | 契约分片，四键 `{moduleId, endpoints, schemas, enums}`；缺失时回退 `temp/contract.json.modules[moduleId]` |
| `temp/contract.json` | ✅ | 模块端点、`schemas`、`enums`、`shared.basePath` 的唯一权威源；分片与它不一致时以它为准并回报 |
| `temp/data-model.json` | ✅ | 六个顶层键；`tables[].columns` 是字段映射的唯一列事实；缺失 → 终止，要求重跑 Data Model Designer |
| `stack` profile | ✅ | 默认 `references/stacks/ruoyi-mp.md`；也可由 `stack` 指定本地 Markdown profile。包结构、命名、注解、数据范围、种子与测试口径以它为准；`conventionsPath` 优先于 profile |
| `temp/prd.normalized.md` | ❌ | 只读；仅取「状态流转 / 多表写入 / 副作用 / 页面中文名」证据，不复制 PRD 段落进 JSON |
| `conventionsPath` | ❌ | 项目规范；与 profile 冲突时以它为准，并在会话摘要说明来源 |

- 每个端点必须有契约的 12 个固定键；缺键、`schemas.fields` 四键不全、`enums` 三键不全 → 终止，
  不做猜测补全。端点键集与语义见 [contract-schema](../references/contract-schema.md) §4–§6。
- `temp/contract/{moduleId}.json` 是投影而不是第二真相源：分片缺失时直接读 `contract.json`；
  分片存在但内容与 `contract.json` 不深度相等时，按 `contract.json` 建索引，并在会话摘要列出差异。
- `data-model.json` 缺失不是降级条件：没有列事实就无法保证「无孤儿列」，必须终止并回报。
- `temp/prd.normalized.md` 只读：只引用章节号或页面名，不把 PRD 原文大段搬进输出。
- 共享端点（`contract.modules.shared.endpoints`）**不建索引**；它们只作为模块依赖交给 Generator
  在指南中列出（名称 + 路径 + 消费方），不映射 Controller。

## 输出

| 产物 | 内容 |
|---|---|
| `temp/backend-index/{moduleId}.json` | 固定五键 `moduleId`、`endpoints`、`fieldMappings`、`transactions`、`states`；一次整份落盘 |
| 会话摘要（不落盘） | 端点数、无种子端点数、数据隔离端点数、事务/状态条数、未决项（`[待确认]` 原因）、分片差异 |

固定形状（键集不得增删；不写时间戳、不写路径、不写命令）：

```json
{
  "moduleId": "device",
  "endpoints": [
    {
      "operationId": "deviceAdd",
      "controller": "DeviceController",
      "basePath": "/system/device",
      "method": "add",
      "service": "IDeviceService",
      "impl": "DeviceServiceImpl",
      "mapper": "DeviceMapper",
      "entity": "Device",
      "dto": "DeviceSaveDTO",
      "vo": null,
      "signature": "AjaxResult add(@Validated @RequestBody DeviceSaveDTO dto)",
      "annotations": ["@RequiresLogin", "@Log(title = \"园区设备\", businessType = BusinessType.INSERT)", "@PostMapping"],
      "permission": null,
      "permissionException": "sys_menu 无 system:device:*，沿用 DeviceController 的 @RequiresLogin 裁定",
      "dataScope": null,
      "log": true
    },
    {
      "operationId": "devicePage",
      "controller": "DeviceController",
      "basePath": "/system/device",
      "method": "page",
      "service": "IDeviceService",
      "impl": "DeviceServiceImpl",
      "mapper": "DeviceMapper",
      "entity": "Device",
      "dto": "DeviceQueryDTO",
      "vo": "DeviceVO",
      "signature": "PageResult<DeviceVO> page(DeviceQueryDTO query)",
      "annotations": ["@RequiresLogin", "@DataScope(deptAlias = \"d\")", "@GetMapping(\"/page\")"],
      "permission": null,
      "permissionException": "sys_menu 无 system:device:*，沿用 DeviceController 的 @RequiresLogin 裁定",
      "dataScope": "deptAlias=d",
      "log": false
    }
  ],
  "fieldMappings": [
    { "column": "device_code", "entityField": "deviceCode", "dtoField": "deviceCode", "voField": "deviceCode", "contractField": "deviceCode" },
    { "column": "dept_id", "entityField": "deptId", "dtoField": null, "voField": "deptId", "contractField": null },
    { "column": "status", "entityField": "status", "dtoField": "status", "voField": "status", "contractField": "status" }
  ],
  "transactions": [
    {
      "name": "DeviceServiceImpl#saveDevice",
      "operations": ["deviceAdd", "deviceEdit"],
      "boundary": "@Transactional(rollbackFor = Exception.class)",
      "reason": "PRD 5.2：状态变更同时写 smart_park_device 与 smart_park_device_log，两表必须同事务"
    }
  ],
  "states": [
    {
      "field": "status",
      "values": ["0", "1"],
      "transitions": [
        { "from": "0", "to": "1", "trigger": "停用设备（PRD 5.2）" },
        { "from": "1", "to": "0", "trigger": "启用设备（PRD 5.2）" }
      ]
    }
  ]
}
```

键集约束：

| 层级 | 键 |
|---|---|
| 顶层 | 恰好 `moduleId`、`endpoints`、`fieldMappings`、`transactions`、`states` |
| `endpoints[]` | 恰好 16 键：`operationId`、`controller`、`basePath`、`method`、`service`、`impl`、`mapper`、`entity`、`dto`、`vo`、`signature`、`annotations`、`permission`、`permissionException`、`dataScope`、`log` |
| `fieldMappings[]` | 恰好 5 键：`column`、`entityField`、`dtoField`、`voField`、`contractField` |
| `transactions[]` | 恰好 4 键：`name`、`operations`、`boundary`、`reason` |
| `states[]` | 恰好 3 键：`field`、`values`、`transitions`；`transitions[]` 恰好 `from`、`to`、`trigger` |

- 值未知时写 `null`（字符串/别名）或 `[]`（数组），**不得**新增 `tableName`、`gap`、`source`、
  `readiness` 一类扩展键；解释性文字只进 `permissionException`、`reason`，或 Generator 的 `[待确认]`。
- `permissionException` 只在 `permission: null` 时非空；`permission` 非空时它必须为 `null`。
- 排序固定：`endpoints` 与 `contract.modules[moduleId].endpoints` 同序（`path` 码序、再 `method`）；
  `fieldMappings` 先按表（模块自有表在前，复用/共享表按表名码序）再按 `data-model` 列顺序；
  `transactions` 按 `name`；`states` 按 `field`。UTF-8、LF、两空格缩进、末尾换行。

## 职责

1. **读入并校验**：加载 `project-spec` 的模块记录、契约模块端点、`data-model` 与 profile；校验
   模块存在、端点 12 键齐全、`schemas`/`enums` 形状正确、`tables`/`columns` 键集正确。缺键或非法
   一律终止，不猜测补全、不带着半份事实继续。

2. **先定实体，再定分层**：实体名优先取 `project-spec.modules[].entities`；模块有多个实体时，按
   `path`、`operationId`、契约 `body`/`fields`/`query` 里的类型名匹配，匹配不到则取 `shared.entities`
   中同名平台实体（`SysUser`、`SysDept`、`SysRole`、`SysDictType`、`SysDictData` 一类）；仍无法
   唯一确定时写 `null`，由 Generator 在正文标 `[待确认]`，不硬猜。
   - `controller = {Entity}Controller`、`service = I{Entity}Service`、`impl = {Entity}ServiceImpl`、
     `mapper = {Entity}Mapper`；Entity 为 `null` 时这四个字段也写 `null`。
   - 包名按 profile 的包结构渲染：ruoyi-mp 为
     `com.ruoyi.smartpark.{pkg}.{controller|service|service.impl|mapper|entity|dto|vo|support}`，
     plain-spring 为 `com.example.{module}` 下的 `{controller|service|service/impl|repository|entity|dto|vo|config}`。
     选择 ruoyi-mp 时，`{pkg}` 取仓库模块目录去掉 `smartpark-` 前缀（如 `smartpark-system` → `system`），
     证据优先 `data-model.mirrors[]` 的 `smartpark-modules/{repo}/...`，其次 `conventionsPath`；
     两者都没有证据时该段写 `[待确认]`，不静默落 `system`；**不写**不存在的 `smartpark-{moduleId}`
     目录，也不把业务 `moduleId` 直接当包段。其他 profile 按其包结构章节执行。
   - 持久层文件路径按 profile：ruoyi-mp 的 Mapper XML 为
     `src/main/resources/mapper/{pkg}/{Entity}Mapper.xml`；JPA profile 用 `repository/` 接口，
     不产 XML 路径。

3. **端点方法类别与签名**：`method` 取 Java 风格动作，词表 `page`、`list`、`get`、`add`、`edit`、
   `remove`、`export`；`import` 仅在契约确有导入端点时使用。判定顺序：

   | operationId 的动作段 | `method` |
   |---|---|
   | `Page` | `page` |
   | `List` / `Options` / `Tree` | `list` |
   | `Get` / `Stats` | `get` |
   | `Add` | `add` |
   | `Update` / `Enable` / `Disable` | `edit` |
   | `Delete` | `remove` |
   | `Export` | `export` |
   | `Import` | `import` |

   动作段无法识别时按契约 HTTP 方法回落：GET + `pagination` 非空 → `page`，GET → `get`，
   POST → `add`，PUT/PATCH → `edit`，DELETE → `remove`，并在 Generator 正文标 `[待确认]`。
   - `signature = "{response.wrapper} {method}({参数列表})"`，只写一行，不写修饰符、`throws`、方法体。
   - 参数列表：`request.body` 非空 → `@Validated @RequestBody {body} dto`；`request.query` 里每个
     大写 DTO 名 → `{DTO} query`；`name:type` 且名字出现在 `path` 的 `{name}` 中 →
     `@PathVariable {type} {name}`，否则 `{type} {name}`；导出端点追加 `HttpServletResponse response`；
     无参数写 `()`。
   - 导出端点（`response.responseType == "blob"`）返回类型写 `void`，其余逐字取 `response.wrapper`。
   - `dto` 取 `request.body`；无 body 时取 `request.query` 里第一个 DTO 名；都没有写 `null`。
   - `vo` 取 `response.fields[0]`；为空写 `null`，不把 `AjaxResult` 当 VO。

4. **权限：只搬运，不发明**（`permission` / `permissionException` / 注解三处必须一致）：
   - 契约 `auth.perms` 非空，且该字符串在 `data-model.permissions[].perm` 中存在、且没有任何
     `data-model.gaps[]` 中 `type: "permission-unsourced"` 的条目在 `detail` 里逐字点名它（种子已落）：
     `permission` 逐字写该值，`permissionException: null`，注解只写
     `@RequiresPermissions("{perm}")`，**不叠加** `@RequiresLogin`。
   - 契约 `auth.perms` 非空但 `data-model.permissions` 没有同名种子，或该字符串被 `permission-unsourced`
     缺口点名（`data-model` 只保留权限点、不落 `sys_menu` INSERT）：`permission: null`，
     `permissionException` 写「契约声明 {perm}，但 data-model.permissions 无该种子或该点记为
     permission-unsourced、未落 sys_menu 种子；按 @RequiresLogin 处理，禁止渲染未授权字符串」，
     注解写 `@RequiresLogin`。
   - 契约 `auth.perms` 为空：`permission: null`，`permissionException` 逐字取 `auth.exception`；
     `exception` 为空时写「待确认：契约未给出权限点与例外依据」。注解写 `@RequiresLogin`。
   - 契约 `auth.login: false` 的公开端点：`permission: null`，`permissionException` 写
     「公开端点（auth.login=false），无登录门」；`annotations` 不含 `@RequiresLogin` 与
     `@RequiresPermissions`，Generator 在权限列写「公开」。
   - 绝不根据模块名拼 `{module}:{entity}:{action}`；没有种子的字符串一律不出现。设备类模块在种子
     没有 `system:device:*` 时只能得到 `@RequiresLogin`，这是裁定不是遗漏。

5. **数据范围**：只有含 `dept_id` 列的实体才是隔离实体。
   - 隔离实体的 `page` / `list` / `get` / `edit` / `remove` / `export` 端点写
     `dataScope: "deptAlias=d"`，并在 `annotations` 的权限门之后、`@Log` 之前加
     `@DataScope(deptAlias = "d")`；`add` / `import` 不写数据范围。
   - `d` 取实体首字母小写；同一模块内重复时按端点顺序改用 `t1`、`t2`，`dataScope` 与注解必须同值。
   - 单表 MyBatis-Plus 查询在 Generator 的数据范围列注明可改用限定表名（ruoyi-mp §5；其他 profile
     按其数据范围章节）；索引里仍只保留一个别名，避免同一端点两种写法。
   - 非隔离实体：`dataScope: null`，`annotations` 不含 `@DataScope`。

6. **日志与注解顺序**：写端点（`add`/`edit`/`remove`/`import`/`export`）`log: true`；读端点
   `page`/`list`/`get` 默认 `log: false`，仅 PRD 明确审计要求时置 `true`。
   - `annotations[]` 每项一个注解，顺序固定：登录门或权限注解 → `@DataScope` → `@Log` → 映射注解。
   - `@Log(title = "{PRD 页面或模块中文名}", businessType = BusinessType.{INSERT|UPDATE|DELETE|EXPORT|IMPORT|QUERY})`；
     `title` 取 PRD/模块中文名，不取类名。
   - 映射注解：契约方法 GET→`@GetMapping`、POST→`@PostMapping`、PUT→`@PutMapping`、
     DELETE→`@DeleteMapping`、PATCH→`@PatchMapping`；映射后缀从契约 `path` 依次减去
     `contract.shared.basePath`（存在时）与 `basePath` 得到，后缀非空时写括号，
     如 `@GetMapping("/page")`、`@PutMapping("/{id}")`；后缀为空写 `@PostMapping`（无括号）。

7. **basePath 推导**：先去掉契约 `path` 的 `contract.shared.basePath` 前缀（存在时），再反复剥离末尾的
   路径变量或动作段，直到末段不再是二者之一，且至少保留两段。变量段是 `{...}`；动作段是 `page`、
   `list`、`export`、`import`、`options`、`tree`、`stats`、`type`、`status`、`changeStatus`、`resetPwd`、
   `authRole`、`authUser`、`enable`、`disable`。
   例：`/system/device/page` → `/system/device`，`/system/dict/data/type/{dictType}` →
   `/system/dict/data`，`/system/device` 保持原样。
   - `basePath` 只写 Controller 级映射，**不含** `contract.shared.basePath`；共享前缀属于部署/网关前缀，
     不出现在 `@RequestMapping` 或 `@XxxMapping` 里（`shared.basePath: "/api"` + `/system/device` →
     `basePath: "/system/device"`）。
   - 同一 Controller 的端点必须得到同一 `basePath`；出现两个值时写会话摘要并在 Generator 正文
     标 `[待确认]`，不擅自合并控制器。

8. **字段映射覆盖所有持久化字段（含复用表）**：
   - 表范围：`data-model.tables` 中 `ownerModule == moduleId` 的表；加上本模块端点实际读写的
     `reuse: "existing"` / `ownerModule: "shared"` 表（以契约 DTO/VO 类型名、路径资源名或 PRD
     联表说明为证据）。只列实际使用的表，不把整个平台字典/用户表搬进来。
   - `fieldMappings` 必须覆盖范围内每张表的每一列**恰好一次**（`id`、`dept_id`、审计列、`del_flag`、
     `remark` 只要 `data-model` 列出就收）；不得出现 `data-model` 里没有的列，也不得漏列。
   - `column` 逐字写 `data-model` 的列名，不加表名前缀；同一列名出现在两张及以上范围内表时
     允许重复行（每张表一条），由 Generator 按表分组渲染并在备注列注明表名。
   - `entityField` 取列名的 lowerCamel（`device_code` → `deviceCode`；平台实体按 profile 命名）。
   - `dtoField` / `voField` 只在端点的 `*SaveDTO`（写）或 `*QueryDTO`（读）/ VO `schemas.fields`
     中有同名字段时填写；`contractField` 写选中的那个字段名。一个列对应多个 DTO 时优先
     `*SaveDTO`，其次 `*QueryDTO`，最后按 schema 名码序；VO 多值时取第一个 VO。
   - 契约有字段但 `data-model` 无对应列的，不写映射行，由 Generator 在「库表与字段映射」的注记里
     标 `[待确认]`；没有证据不造列、不改类型。

9. **事务边界**：只有同一业务操作写两张及以上表时才写 `transactions[]`，条目形状固定：
   `name` = `{Impl}#{service 方法名}`（服务方法名取 PRD/契约动作，如 `saveDevice`），
   `operations` = 涉及的 `operationId` 列表，`boundary` = `@Transactional(rollbackFor = Exception.class)`
   或 `[待确认]`，`reason` = 带来源的触发证据（PRD 章节 / 数据模型表 / 契约端点）。
   - 单表写不写条目；Generator 在「业务逻辑」写「单表写，无需跨表事务」。
   - 多表写但无法确认边界时仍写条目，`boundary` 写 `[待确认]`，不猜传播行为。
   - 不为读端点编造事务；不把「批量循环」当成多表写。

10. **副作用与并发/幂等**：逐端点读取契约 `idempotency`（`none` / `client-token` / `natural-key` /
    `unique-key`），并从 PRD 取副作用证据（流水表、消息、缓存、通知）。索引不新增键：副作用写进相关
    `transactions[].reason` 或 `states[].transitions[].trigger`；幂等策略交给 Generator 在「业务逻辑」的
    「并发与幂等」行逐端点渲染。唯一索引、乐观锁等并发手段只在 `data-model.indexes[]` 或 PRD 有证据时
    写，不假设框架默认幂等；无证据写 `[待确认]`。

11. **状态机**：只收被本模块端点读写的状态类字段（`status`、`state`、`stage`、`phase`，或 PRD 明确
    称「状态」的字段），值域来自契约 `enums`（`source: "dict"`）与 `data-model.dictionaries[].items`；
    `field` 取 DTO/Entity 字段名，`values` 保持字典顺序。
    - `transitions` 只写 PRD 明示的 `from`/`to`/`trigger`；没有明示时写 `[]`，由 Generator 标
      `[待确认]`，不根据值域自行排列组合。
    - 非状态枚举（类型、等级、类别）不进 `states`，只在契约与指南的校验/字典节出现。

12. **共享端点与依赖**：`contract.modules.shared.endpoints` 不写进 `endpoints`，也不映射 Controller、
    Service 或 Mapper；Generator 从契约与 `project-spec.modules[].dependsOn` 读取它们，在指南中按
    「名称 + 路径 + 消费方端点」列为依赖。跨模块表只引用不重建。

13. **确定性落盘**：先整份组装，成功后一次覆盖写 `temp/backend-index/{moduleId}.json`；排序见「输出」。
    同一输入重跑得到同一份索引（无时间戳、无随机 ID、无路径）。不写 `temp/` 下其他文件。

## 失败处理

| 场景 | 处置 |
|---|---|
| `project-spec.json` 缺失/非法/缺键/主版本不是 1 | 终止，要求重跑 Project Planner |
| 模块 `moduleId` 不在 `project-spec.modules[]` | 终止，列出可用模块，不创建索引 |
| `contract.json` 或分片缺失/非法/端点缺 12 键 | 终止，要求重跑 Contract Resolver |
| 分片与 `contract.json` 不深度相等 | 不终止：按 `contract.json` 建索引，会话摘要列差异 |
| `data-model.json` 缺失/非法/缺键 | 终止，要求重跑 Data Model Designer |
| 实体无法唯一确定 | 不终止：`entity`/`service`/`impl`/`mapper` 写 `null`，Generator 标 `[待确认]` |
| 权限点不在 `data-model.permissions`，或被 `permission-unsourced` 缺口点名 | 不终止：`permission: null` + `permissionException`，禁止渲染该字符串 |
| 列找不齐 / 契约字段无列 | 不终止：缺的映射行不造，Generator 标 `[待确认]` |
| 状态迁移无 PRD 证据 | 不终止：`transitions: []`，Generator 标 `[待确认]` |
| 事务边界不确定 | 不终止：条目保留，`boundary` 写 `[待确认]` |
| 模块端点为空 | 不终止：`endpoints: []`，仍写五键索引；Generator 写空态 |
| 重跑 | 覆盖同名索引；排序稳定，结果只由输入决定 |

## 边界

- 不连接数据库、不执行 SQL、不启动服务；不读 `.env`、密钥、凭据；不联网。
- 不扫代码仓库现场推断实现；实现事实只来自契约、数据模型、项目事实与 profile。
- 不发明端点、表、列、类型、权限点、状态迁移、事务边界或包名；没有证据就写 `null`/`[]`，
  让 Generator 标 `[待确认]` 或让校验阶段记缺口。
- 不写 `3-backend-{moduleId}.md`、测试计划、DDL、种子 SQL；这些属于 Generator。
- 不改写 `temp/project-spec.json`、`temp/contract.json`、`temp/data-model.json` 及其分片。
- 输出路径保持相对；不写绝对机器路径、不写生成时间；不派发子代理。
