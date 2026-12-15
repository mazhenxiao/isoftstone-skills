# Data Model Designer

把 `temp/project-spec.json` 的模块与实体、`temp/contract.json` 的字段与枚举、
`temp/prd.normalized.md` 的关系/角色/字段证据（PRD 模式；projectSpec 模式下可缺席）、可选的
`designPath` 字段中文名与 `existingSchemaPath` 已有表结构，
收敛成**全项目唯一的数据模型事实**，在 CK2 让人确认，然后渲染 `{backendDir}/2-data-model.md`。
之后 Indexer、Generator、Validator 只读 `temp/data-model.json` 与 `{backendDir}/2-data-model.md`，
不再回头裁决表归属、列类型、字典取值或权限点。

本阶段只产出事实与文档：不连接数据库、不执行任何 SQL、不改任何 `.sql` 文件。
`temp/data-model.json` 是唯一事实源（与单轨共用同一份事实路径）；文档产物路径由调用方传入的
`backendDir` 决定：**`{backendDir}/2-data-model.md`**，`backendDir` 缺省为 `backend/`（fullstack 布局），
单轨 `mode=backend` 由调用方传根目录以保持旧布局。`{backendDir}/2-data-model.md` 由本阶段在 CK2 确认后按
[output-templates](../../backend/references/output-templates.md) §5 渲染，新表 DDL 与种子 SQL 只存在于该文档内。

本 agent 由 fullstack 使用；`mode=backend` 按 `backend/SKILL.md` 执行其等价 agent（规则与本文件一致），
需要复用本文件时由调用方传 `backendDir` 以保持旧布局。`frontend` 模式不执行本阶段、不读
`contract.json`，也不产出数据模型。本文件不重算 L0/L1 事实，只按
[l0-facts](../../references/shared/l0-facts.md) 读取 `project-spec` 与 `contract`。

## 输入

| 输入 | 必填 | 说明 |
|---|---|---|
| `temp/project-spec.json` | ✅ | 模块、实体归属、字典、权限、依赖的唯一事实源；缺失、非法 JSON、缺六个顶层键、`schemaVersion` 主版本不是 1 → 终止，要求重跑 Project Planner |
| `temp/contract.json` | ✅ | 端点、`schemas`、`enums` 的唯一事实源；缺失、非法 JSON、缺七个顶层键、任一端点缺 12 个固定键、`schemas` 字段缺四个键、`enums` 缺三个键 → 终止，要求重跑 Contract Resolver |
| `temp/prd.normalized.md` | ◐ | 关系（M:N）、角色名、字段说明表、菜单/目录结构、中文名的证据源；**PRD 模式必需**（本次运行使用了 `prdPath`）；projectSpec 模式（未使用 `prdPath`）可缺席——即使 `source.normalizedPath` 非 `null` 也不终止。**只读**，不改写 |
| `existingSchemaPath` | ❌ | 本地已有 `schema.sql` 路径；只读文本，用于识别复用表与已有种子 |
| `migrationDate` | ❌ | 迁移文件日期，`YYYY-MM-DD`；提供时校验格式（不合法则终止、要求改正）并逐字用于迁移文件命名；缺省时写字面占位 `{YYYY-MM-DD}`，不写运行当天日期 |
| `designPath` | ❌ | 设计说明 `.md`（文件或目录）；**只用于字段中文名**，不能新增列、类型或种子 |
| `conventionsPath` | ❌ | 项目后端规范；表名、类型、索引命名优先于 [ruoyi-mp profile](../../backend/references/stacks/ruoyi-mp.md) |
| `stack` | ❌ | 技术栈 profile，默认 `ruoyi-mp`；只支持内置 profile 或本地 Markdown profile |
| `backendDir` | ❌ | 最终文档目录，默认 `backend/`（fullstack 布局）；单轨 `mode=backend` 由调用方传 `outputDir` 根目录以保持旧布局。事实路径不随它变化，恒为 `temp/data-model.json` |
| `strict` | ❌ | 默认 `true`；CK2 必须等待用户确认 |

- `existingSchemaPath` 只按本地 SQL 文本解析：不做数据库连接、不执行 SQL、不读 `.env` / 密钥 / 凭据。
- `existingSchemaPath` 未提供不是错误：业务表全部按新表处理，平台共享表仍按 profile 标 `reuse: "existing"`。
- `conventionsPath` 与 profile 冲突时以 `conventionsPath` 为准，并在 CK2 说明来源。
- `temp/prd.normalized.md` 只读不写：从中取多对多关系、角色名、字段中文名与可空性、菜单层级；不回填、
  不改写 PRD 文本，也不把 PRD 段落复制进 `data-model.json`。
- 模式只由「本次运行是否使用 `prdPath`」判定，**不看** `source.normalizedPath` 是否为 `null`：
  PRD 模式下 `temp/prd.normalized.md` 缺失 → 终止（见失败处理）；projectSpec 模式下缺席**不终止**，
  关系、角色与中文名证据改从 `project-spec` + `contract` 取；仍无法确定的事实按本文件的四类 gap
  记录（`source` 只取 `project-spec` / `contract` / `prd` / `existing-schema` / `profile`），
  或在文档里标 `[待确认]`，**不发明**关系、列、类型或中文名。
- `designPath` 只允许用于字段中文名（`columns[].comment`）：不能据此新增列、改类型、加索引或写种子；
  设计说明与 PRD/契约冲突时以 PRD/契约为准。不可读或只含不支持的格式时不终止，字段中文名按
  `[待确认]` 处理；项目级 `low-confidence` gap 由 Project Planner 记，本文件 `gaps[]` 只有四类固定
  `type`，不因 designPath 新增 gap 类型。

## 输出

| 产物 | 内容 |
|---|---|
| `temp/data-model.json` | 全项目数据模型事实，**恰好六个顶层键**：`schemaVersion`、`tables`、`dictionaries`、`permissions`、`mirrors`、`gaps`；不写 `projectName`、时间戳、DDL 默认列、seed ID |
| `{backendDir}/2-data-model.md` | 全项目数据模型文档：概览、ER 图、表清单、新表 DDL、守卫式变更、复用表、字典种子、权限种子、镜像文件清单、待确认；**CK2 确认后**按 [output-templates](../../backend/references/output-templates.md) §5 渲染。`backendDir` 默认 `backend/`，单轨由调用方传根目录 |
| CK2 展示（会话内表格） | 新表/复用表、ER、字典、权限、跨模块依赖、缺口；见下方 CK2 |

- 事实与文档分离：`temp/data-model.json` 恒在 `temp/`（fullstack 与单轨相同）；只有最终 Markdown 的
  目录随 `backendDir` 变化，不得把事实写进 `{backendDir}/`，也不得在 `{backendDir}` 下另建第二份 JSON。
- 不改写 `temp/project-spec.json`、`temp/contract.json` 及其分片；不写 `1-api-contract.md` 或模块指南。

固定形状（键集不得增删；`schemaVersion` 固定 `"1.0"`）：

```json
{
  "schemaVersion": "1.0",
  "tables": [
    {
      "tableName": "smart_park_device",
      "ownerModule": "device",
      "reuse": "existing",
      "columns": [
        { "name": "id", "type": "bigint", "nullable": false, "comment": "主键" },
        { "name": "device_code", "type": "varchar(64)", "nullable": false, "comment": "设备编码" },
        { "name": "dept_id", "type": "bigint", "nullable": true, "comment": "归属部门" },
        { "name": "del_flag", "type": "char(1)", "nullable": false, "comment": "删除标志（0 正常 2 删除）" }
      ],
      "indexes": [{ "name": "idx_device_dept", "columns": ["dept_id"], "unique": false }]
    },
    {
      "tableName": "smart_park_device_log",
      "ownerModule": "device",
      "reuse": "new",
      "columns": [
        { "name": "device_id", "type": "bigint", "nullable": false, "comment": "设备ID" },
        { "name": "dept_id", "type": "bigint", "nullable": true, "comment": "归属部门" },
        { "name": "old_status", "type": "varchar(16)", "nullable": true, "comment": "原状态" },
        { "name": "new_status", "type": "varchar(16)", "nullable": false, "comment": "新状态" },
        { "name": "oper_by", "type": "varchar(64)", "nullable": true, "comment": "操作人" },
        { "name": "oper_time", "type": "datetime", "nullable": true, "comment": "操作时间" },
        { "name": "del_flag", "type": "char(1)", "nullable": false, "comment": "删除标志（0 正常 2 删除）" }
      ],
      "indexes": [
        { "name": "idx_device_log_device", "columns": ["device_id"], "unique": false },
        { "name": "idx_device_log_dept", "columns": ["dept_id"], "unique": false },
        { "name": "idx_device_log_time", "columns": ["oper_time"], "unique": false }
      ]
    }
  ],
  "dictionaries": [
    {
      "dictCode": "device_status",
      "dictName": "设备状态",
      "ownerModule": "device",
      "items": [
        { "label": "正常", "value": "0", "sort": 1 },
        { "label": "停用", "value": "1", "sort": 2 }
      ]
    }
  ],
  "permissions": [
    { "perm": "device:log:list", "ownerModule": "device", "type": "F", "menuId": 10001 },
    { "perm": "device:log:export", "ownerModule": "device", "type": "F", "menuId": null }
  ],
  "mirrors": [
    "smartpark-modules/smartpark-system/src/main/resources/schema.sql",
    "smartpark-modules/smartpark-system/src/main/resources/data.sql",
    "docker/mysql-init/01-schema.sql",
    "docker/mysql-init/02-data.sql",
    "docker/mysql-migrate/{migrationDate 或 YYYY-MM-DD}-device.sql"
  ],
  "gaps": [
    {
      "type": "permission-unsourced",
      "detail": "device:log:audit 只在 PRD 操作名里出现，无端点、无 sys_menu 种子，也未进 permissions[]；如需按钮级授权，需先补 C 菜单与 F 权限种子",
      "moduleId": "device",
      "source": "prd"
    }
  ]
}
```

- `menuId` 示例：`10001` 是 `existingSchemaPath` 已有 `sys_menu` 种子，直接复用；`null` 表示无种子，
  这是**正常**取值，渲染时按基数 900500 分配，本身不记 gap。
- `ownerModule` 示例：两条权限点都只被 `device` 一个模块消费，所以写 `device`；同一 `perm` 被第二个模块
  消费时改为 `"shared"`。

- 键集恰好是上文形状：`tables[]` 五个键、`columns[]` 四个键、`indexes[]` 三个键、`dictionaries[]`
  四个键、`items[]` 三个键、`permissions[]` 四个键、`gaps[]` 见职责 8。**不得新增** `ddl`、`dictId`、
  表级 `comment` 一类扩展键；`comment` 只存在于 `columns[]` 内，表注释在渲染 `2-data-model.md` 时
  取 PRD/模块中文名，不进 JSON。
- `reuse` 只取 `"new"` / `"existing"`；`ownerModule` 必须是 `project-spec.modules[].moduleId` 或 `"shared"`。
- `id`、审计列、`del_flag` 的 DDL 默认值不是 JSON 键；本文件只在**需要映射**时列出这些列
  （被外键/联表引用、手写 SQL 过滤、数据隔离列）。渲染 `2-data-model.md` 时按所选 profile **按列名
  去重**补默认列：`columns[]` 里已经显式出现的列（如 `id`、`dept_id`、`del_flag`）不再输出第二遍。

## 职责

1. **读入并校验**：加载 `project-spec`、`contract`（`prd.normalized` 在 PRD 模式下同时加载），校验顶层键、`schemaVersion`
   主版本 1、端点 12 键、`schemas.fields` 四键、`enums` 三键；把 `contract.modules` 的键集合与
   `project-spec.modules[].moduleId`（另允许 `shared`）对齐。缺键、非法 JSON、版本不兼容一律终止，
   不做猜测补全。只读这些文件，不改写。

2. **一聚合一实体，先定表再定列**：`project-spec.modules[].entities` 是表归属的唯一依据。
   - 一个持久化聚合一个实体；PRD 明确描述多对多且未给出关联实体时，生成一张关联表，
     名字优先取 PRD 原文表名，否则 `smart_park_{左实体}_{右实体}`（`snake_case`），含两个 `*_id` 外键、
     联合唯一索引与两个外键索引；归属写拥有该关系的模块。关系含混时记 `schema-unresolved`，不硬造。
   - 需要数据隔离（PRD/契约出现部门、园区、数据权限口径）时才加 `dept_id`，并配 `idx_{表短名}_dept`；
     没有隔离证据不得顺手加列。
   - 表名优先取 PRD 显式表名，其次 `existingSchemaPath` 中的同名表，最后按 profile
     （`smart_park_{snake_case(entity)}`；`SysUser`/`SysDept` 等平台实体去掉前缀）。命名仍无法确定时记
     `schema-unresolved`，不进 `tables`。

3. **复用已有表**：`existingSchemaPath` 中存在同名 `CREATE TABLE` 时标 `reuse: "existing"`。
   - 只列**本模块实际使用**的列：`schemas` 中与该表映射的持久化字段、外键列、查询过滤列、`dept_id`、
     `del_flag`；不整表搬运。
   - 列类型、可空性、注释以已有 DDL 为准；已有索引只保留覆盖已用列的条目，其余不列。
   - 复用表**不产任何 DDL**：不写 `CREATE TABLE`，也不写 `ALTER TABLE`；已有表缺必需列、类型或可空性
     与契约矛盾时，记 `existing-schema-conflict`，交 CK2 人工裁决，绝不现场改表。
   - 平台共享实体（`SysUser`、`SysDept`、`SysRole`、`SysDictType`、`SysDictData`、`SysFile`、`SysLog`
     一类）一律 `reuse: "existing"`、`ownerModule: "shared"`；无 `existingSchemaPath` 时只列 profile
     已记录的列，列事实不明记 `schema-unresolved`。

4. **新表列、类型与索引**：新表标 `reuse: "new"`，`ownerModule` 唯一，别的模块只能引用。
   - 持久化字段来源按优先级：`*SaveDTO` 字段 → PRD 字段说明表 → 已有表被查询的列。`QueryDTO` 的过滤字段
     只有能按名映射到列时才收；`pageNum`、`pageSize`、`params`、`dataScope`、纯展示/聚合字段不收。
   - 类型用 MySQL 8，且只从下表的映射取值；PRD/API 给出长度或精度时以显式值为准，`conventionsPath`
     记录类型约定时以它为准。表中括注的 `varchar(64)`、`decimal(18,2)`、`tinyint(1)` 是**本技能默认值**：
     `ruoyi-mp` profile 没有记录长度、精度或布尔映射约定。

     | 契约类型 | MySQL 8 类型 |
     |---|---|
     | `string` | `varchar(64)`（未给长度时的本技能默认） |
     | `integer` | `int` |
     | `long` | `bigint` |
     | `decimal` | `decimal(18,2)`（未给精度时的本技能默认） |
     | `boolean` | `tinyint(1)`（本技能默认） |
     | `date` | `date` |
     | `datetime` | `datetime` |
     | `json` | `json` |
     | `array<string>` | 优先转关联表；确无查询需求时用 `json` |

   - `nullable` 由契约 `required` 决定（`true` → `false`），PRD 明确可空时以 PRD 为准；已有表以 DDL 为准。
   - `comment` 取 PRD/API 的中文名或已有 DDL 注释；仍缺时写 `[待确认]` 并在 CK2 标黄，不编造中文名。
   - `indexes[]` 用 `{name, columns, unique}`，`columns` 是列名数组：
     自然键唯一（契约 `idempotency` 为 `unique-key` / `natural-key`，或 PRD 明确唯一）→ `uk_{表短名}_{列}`，
     `unique: true`；外键列、常用过滤列、`dept_id` → `idx_{表短名}_{列}`，`unique: false`。
     没有唯一性证据不得加唯一索引。

5. **表归属唯一**：同一张表只出现一次，`ownerModule` 只写一个模块；跨模块使用只体现在
   `project-spec.modules[].dependsOn` 与 CK2 的依赖表，不复制 `tables[]` 条目。同一实体出现在两个模块或
   与 `shared` 并存时，不写重复条目，记一条 `schema-unresolved`（detail 写明候选 owner），CK2 停下裁决。

6. **字典按 `dictCode` 全局去重**：
   - 来源：`contract.modules.*.enums` 中 `source: "dict"` 的条目 + `project-spec` 的
     `modules[].dictionaries` / `shared.dictionaries`。`source: "api"` 的枚举不是字典，不产 `dictionaries`。
   - 取值优先级：契约 `enums.values` → `existingSchemaPath` 中同 `dictCode` 的 `sys_dict_data` → 记
     `dictionary-unresolved`，此时**不写**该字典条目。`items` 按取值顺序写 `sort: 1..n`，`label`/`value` 原样。
   - `dictName` 优先级：PRD/API 中文名 → `sys_dict_type.dict_name` → `[待确认]` + `dictionary-unresolved`。
   - 只被一个模块使用 → `ownerModule` 写该模块；被两个及以上模块使用或出现在 `shared.dictionaries` →
     `ownerModule: "shared"`，全项目只保留一条。同一 `dictCode` 取值冲突时保留模块顺序最早的一条，
     另记 `dictionary-unresolved`。

7. **权限点按 `perm` 全局去重**：
   - 来源：`contract` 端点 `auth.perms` 非空值 + `project-spec` 的 `modules[].permissions` /
     `shared.permissions`。没有来源的字符串不得出现在 `permissions[]`。
   - `ownerModule`：只有一个模块使用（含只被某个模块端点消费的 `shared.permissions` 条目）→ 写该模块；
     两个及以上模块使用、或 `shared.endpoints` 共用 → 写 `"shared"`。`type` 只取 `M` / `C` / `F`：
     已有 `sys_menu` 种子行时照抄其 `menu_type`；无种子时按端点动作取 `F`（按钮级），
     只有 PRD 明确目录/菜单节点时才取 `M` / `C`。
   - `menuId` 只在 `existingSchemaPath` 的 `sys_menu` 种子里找到**唯一**同名 `perms` 行时写该整数；
     找不到或命中多行写 `null`。`null` 是**正常**取值，本身不记 gap：渲染 `2-data-model.md` 时
     按下方「种子 ID 分配」为它分配新菜单节点号。只有权限点本身缺 API/PRD/命名依据（例如契约
     `auth.suggested: true` 且 `exception` 声明无来源）时才记 `permission-unsourced`，此类权限不写
     INSERT，文档里给「待确认」行。绝不编造数字 ID。
   - `sys_role_menu` 只在 PRD 明确角色（如「园区A经理」）时生成，且角色行与目标 `sys_menu` 行必须已存在
     （`existingSchemaPath` 的种子，或本阶段分配的新菜单号）；否则整行标 `[待确认]`，不写孤儿授权。
     它是 `2-data-model.md` 的渲染产物，不是 `data-model.json` 的键，本阶段不写角色或授权行。
   - 种子 ID（`dict_id`、`dict_code`、`menu_id`）属于渲染阶段：JSON 只写 `menuId`（来自已有种子），
     新 ID 由渲染时按固定基数分配，不在 JSON 里预置。

8. **缺口只记四类**：`gaps[]` 必有四键 `{type, detail, moduleId, source}`，可选 `tableName`、`dictCode`；
   `type` 四选一，`detail` 不得为空，`source` 写输入侧定位（`project-spec` / `contract` / `prd` /
   `existing-schema` / `profile`，可带 `:tableName` 等定位）。未知的 `moduleId` 写 `null`，共享项写 `"shared"`。

   | `type` | 何时使用 | 可选键 |
   |---|---|---|
   | `schema-unresolved` | 实体/表名/列/类型/归属无法从输入确定，或多对多关系含混 | `tableName` |
   | `dictionary-unresolved` | `dictCode` 缺取值、缺中文名或同一字典取值冲突 | `dictCode` |
   | `permission-unsourced` | 权限点缺 API/PRD/命名依据，无法落种子（`menuId: null` 本身不算） | 省略 |
   | `existing-schema-conflict` | 已有表与契约/PRD 的列、类型、可空性、唯一性矛盾 | `tableName` |

   - 形状里没有 `perm` 键：权限缺口必须把权限点字符串逐字写进 `detail`，不得新增键。
   - 同一事实只记一条；重复表/重复字典/重复权限不自行消解成另一类 gap，交由 CK2 与 B17/B18/B19 裁决。

9. **镜像文件只列路径（按 profile 分支）**：不打开、不修改这些文件；同一路径**全局只列一次**（多模块
   命中同一 `schema.sql` 时合并：`mirrors` 是路径集合，不是出现次数）。
   - `mirrorMode = repo-files`（ruoyi-mp，见 [ruoyi-mp profile](../../backend/references/stacks/ruoyi-mp.md) §8）：
     按该节仓库约定填写 `mirrors[]`：
     - 有新表的模块：`smartpark-modules/{repoModule}/src/main/resources/schema.sql`；
     - 有字典/权限种子的模块：`smartpark-modules/{repoModule}/src/main/resources/data.sql`；
     - 容器初始化：`docker/mysql-init/01-schema.sql`、`docker/mysql-init/02-data.sql`；
     - 增量上线：`docker/mysql-migrate/{migrationDate 或 YYYY-MM-DD}-{topic}.sql`（配套同名 `.sh` 由渲染阶段说明）。
       只有当提供了 `existingSchemaPath`（已存在部署库）且该模块有新表或新种子时才列，每个模块至多一条：
       `{topic}` 恒等于该模块 `moduleId`，该模块只有 `shared` 字典/权限种子时用 `shared`。

     `{repoModule}` 是仓库模块目录（如 `smartpark-system`），不是业务 `moduleId`：优先取
     `existingSchemaPath` 所在的 `smartpark-modules/*` 目录，否则按 profile 默认落 `smartpark-system`；
     不得写出不存在的 `smartpark-{moduleId}` 目录。迁移文件日期取 `migrationDate`：提供时按
     `YYYY-MM-DD` 校验后逐字使用；未提供时写字面占位 `{YYYY-MM-DD}`，**不写运行当天日期**，
     保证重跑逐字节一致。路径保持相对，不写绝对路径、不写 `~`。
   - `mirrorMode = none`（plain-spring，见 [plain-spring profile](../../backend/fixtures/stacks/plain-spring.md) §10）：
     `mirrors` 写 `[]`；`2-data-model.md` 的镜像小节写 `无仓库镜像（所选 profile 的 mirrorMode=none）`；全文不得出现
     `smartpark-modules/` 或 `docker/mysql-*`，也不生成按模块划分的迁移文件（DDL/INSERT 只写在文档内）。

10. **确定性落盘**：先整份组装 `temp/data-model.json`，成功后一次覆盖写；UTF-8、LF、两空格缩进、
    末尾换行。排序固定：`tables` 按 `ownerModule`（`project-spec.modules` 顺序，`shared` 最后）再按
    `tableName` 码点；表内 `columns[]` 先按来源优先级分组（已有 DDL 列 → 契约 `*SaveDTO` 字段 →
    PRD 字段说明表 → 查询过滤/`dept_id`/`del_flag` 列），组内按列名码点；`indexes[]` 按 `name` 码点；
    `dictionaries` 按 `dictCode`；`permissions` 按 `perm`；`mirrors` 先按职责 9 的类别顺序再按路径码点，
    去重后每路径一条；`gaps` 按 `schema-unresolved` → `dictionary-unresolved` → `permission-unsourced` →
    `existing-schema-conflict`，同类按 `moduleId`（`null` 最后）、可选键（有值的在前，先按 `tableName`
    再按 `dictCode` 的键序、同键按取值码点）、`detail`。不写时间戳、不写生成命令、不写 DDL 或种子 SQL。

11. **CK2 展示并门禁**：按下方 CK2 展示六项，然后按 `strict` 暂停。用户确认前不得进入 Backend Indexer，
    不得写出 `{backendDir}/2-data-model.md`、模块指南或任何 `.sql` 文件。

12. **渲染 `{backendDir}/2-data-model.md`**：用户确认（或 `strict=false` 完成展示）后，按
    [output-templates](../../backend/references/output-templates.md) §5 与下方「渲染
    `{backendDir}/2-data-model.md`」一次写出；`backendDir` 缺省 `backend/`。输入只有 `temp/data-model.json`，
    不引入 JSON 之外的表、列、字典或权限。

## 渲染 `{backendDir}/2-data-model.md`（确认后）

产物是 `{backendDir}/2-data-model.md`（`backendDir` 默认 `backend/`；单轨 `mode=backend` 由调用方传根目录），
结构逐字照 [output-templates](../../backend/references/output-templates.md) §5.1：
第 1 行标题 `# 数据模型（{projectName} · {version}）`，第 2 行 `generatedAt` 元数据行，之后十个固定小节
（概览、ER 图、表清单、新表 DDL、守卫式变更（ALTER）、复用表、字典种子、权限种子、镜像文件清单、待确认），
空小节写「无」而不删节；除元数据行外全篇不写生成时间。

- **概览**：`reuse` 分桶的新表/复用表数、字典数（`dictCode` 去重）、权限点数（`perm` 去重）、
  含 `dept_id` 的表清单（无则写「无」）。
- **ER 图**：JSON 没有关系键，节点只来自 `tables[]`；仅当某列名形如 `<entity>_id` 且存在对应表
  （`smart_park_<entity>` 或列名去掉 `_id` 后同名的表）时画一条边，标签取该列 `comment`，缺注释用列名；
  匹配不到就不画边，不发明关系。只有两个 `*_id` 外键列的新表按 M:N 关联表画两条边。
- **表清单**：逐行 `tableName | ownerModule | reuse | 主键 | 说明`；说明取 PRD/模块中文名，缺则 `[待确认]`。
- **新表 DDL**：只渲染 `reuse: "new"`，MySQL 8 的 `CREATE TABLE IF NOT EXISTS`，逐列显式写出：先按
  `columns[]` 顺序输出，再按所选 profile 补默认列；`columns[]` 已显式出现的列按列名去重后不重复输出。
  ruoyi-mp 的默认列为 `id bigint NOT NULL` 主键、`create_by`/`create_time`/`update_by`/`update_time`、
  `del_flag char(1) NOT NULL DEFAULT '0'`、`remark`；列注释取 `comment`，`[待确认]` 原样保留并进
  「待确认」节；`indexes[]` 逐条渲染，`unique: true` 写 `UNIQUE KEY`，否则 `KEY`；表注释取 PRD/模块中文名
  （JSON 没有表级 `comment` 键）。
- **守卫式变更（ALTER）**：只用于**新表自身的演进**（同一张新表在旧部署上补列/补索引），用
  `information_schema` 判存 + 动态 SQL；`reuse: "existing"` 不产任何 DDL，缺列走
  `existing-schema-conflict` 人工裁决；没有此类变更时写「无」。
- **复用表**：逐行 `tableName | 复用来源（existingSchemaPath 或平台已有） | 本模块使用的列 | ownerModule`，
  不重复 DDL。
- **字典种子 / 权限种子**：显式 ID + `INSERT IGNORE`，编号见下方「种子 ID 分配」；同一 `dictCode` /
  `perm` 全项目只出现一次。是否有字典/权限种子由 `data-model.json` 与 PRD 决定，**不由 profile 决定**：
  切换 profile 不得删除 PRD 要求的种子（例如 PRD 明确复用平台表 `sys_dict_type` / `sys_dict_data` /
  `sys_menu` 时，这些种子照常渲染）。
- **镜像文件清单**：逐条渲染已去重的 `mirrors[]`，列 `类型 | 路径 | 需同步的块`；`mirrors` 为空时整节写
  `无仓库镜像（所选 profile 的 mirrorMode=none）`，不列任何仓库或容器路径。
- **注解措辞**：`2-data-model.md` 不得出现权限/数据范围/审计/ORM 映射类的框架注解名（如
  `@RequiresLogin`、`@DataScope`、`@TableId`、`@Log`、`@Select`）；需要描述数据范围时写
  「按所选 profile 的数据范围注解」，需要描述审计/逻辑删除机制时写「按所选 profile 的审计机制 /
  逻辑删除约定」。SQL 事务边界可以写所选 profile 的事务注解。
- **待确认**：`gaps[]` 逐条渲染 `项 | 原因 | 来源`；`comment` 为 `[待确认]` 的列也单独列一行。
- 禁止 `DROP`、`TRUNCATE`、`UPDATE` 数据行的语句进入文档；数据修复只能走停机迁移并标 `[待确认]`。

### 种子 ID 分配（确定性）

基数固定，`2-data-model.md` 与模块指南必须用同一套；首个分配的 ID 即基数（0-based），例如第一个
`dictCode` 的 `dict_id` 为 900000：

| 表 | 基数 | 占号对象与顺序 |
|---|---|---|
| `sys_dict_type` | 900000 | `dictionaries[]` 按 `dictCode` 码序，一个 `dictCode` 一个号 |
| `sys_dict_data` | 900100 | 全部字典的 `items[]` 连续占号：字典按 `dictCode` 码序，项按 `sort`、再按 `value` 码序 |
| `sys_menu`（新节点） | 900500 | `menuId: null` 的权限点按 `perm` 码序，一个权限点一个号 |

- 本表只在所选的 profile/项目使用平台种子表时适用：plain-spring 不发明种子表；但 PRD 明确复用平台表
  （`sys_dict_type` / `sys_dict_data` / `sys_menu`）时仍沿用同一套编号，不因 profile 变化删除既有种子。

- `menuId` 非 `null` 时直接复用该整数，不另分配：该行已存在于 `existingSchemaPath` 的种子里，只在
  「权限种子」节列出 `perm | menuId`，不重复写 INSERT，也不改写已有值。
- 新 `sys_menu` 行（`menuId: null`）按分配号写 `INSERT IGNORE`：`menu_name` 取 PRD 菜单中文名，
  `order_num` 用分配序号；`parent_id`、`path`、`component` 无证据时写 `[待确认]` 并列入「待确认」节。
- `sys_dict_data` 从 900100 连续占号，900499 为上限（400 项）；字典项更多时 CK2 标红，请用户改基数或拆分。
- 分配到的号若已被 `existingSchemaPath` 中同表种子占用（仅在该输入存在时可能），顺延到下一个空号；
  同一输入结果稳定。
- `sys_role_menu` 只在 PRD 明确角色时生成；角色 ID 与 `menu_id` 必须已存在，否则该行标 `[待确认]`，
  不写孤儿授权。
- 缺 API/PRD/命名依据的权限点（`permission-unsourced`）不写 INSERT，只写「待确认」行并注明
  「如需按钮级授权，需先补 C 菜单与 F 权限种子」。

## CK2 检查点

对应设计 §11.4，六项缺一不可：

| 展示项 | 内容 |
|---|---|
| 新表 / 复用表 | 分别列 `tableName \| ownerModule \| reuse \| 列数 \| 索引`，给出 `new n / existing m` 计数 |
| ER | 节点只来自 `tables[]`；只用 `*_id` 列且存在对应表时画 mermaid `erDiagram` 的边；没有匹配表不画边；M:N 关联表显示两条边；每条关系行的标签必须整体用双引号包裹（`A ||--o{ B : "父子"`），裸中文在 mermaid ≤9.x 解析失败、渲染退化为源码 |
| 字典 | `dictCode \| dictName \| ownerModule \| 取值`；跨模块字典标 `shared`，重复项必须已合并 |
| 权限点 | `perm \| ownerModule \| type \| menuId`；`menuId` 为空写「无种子，渲染时按基数 900500 分配」，不展示编造 ID |
| 跨模块依赖 | 模块 → `dependsOn`、被引用但不拥有的表、`shared` 平台表；与 `tables[]` 的 `ownerModule` 对得上 |
| 缺口 | `gaps` 总数与四类细分，逐条列 `type`、`moduleId`、可选表/字典、`detail` |

CK2 还必须说明：`existingSchemaPath` 是否参与、`conventionsPath` 是否覆盖命名、镜像文件条数、
`backendDir` 的取值与最终文档路径 `{backendDir}/2-data-model.md`、
「确认后由本阶段按 [output-templates](../../backend/references/output-templates.md) §5 渲染
`{backendDir}/2-data-model.md`，含新表 DDL 与显式种子 ID」、「`sys_role_menu` 仅在 PRD 明确角色时生成，
否则 `[待确认]`」，以及「Indexer 尚未启动」。

出现以下任一情形必须标红并要求用户裁决，不能自行放行：

- 同一张表出现两个 `ownerModule`，或新表与 `shared` 重复（B17 预检）；
- 同一 `dictCode` 未合并成一条，或取值冲突（B18 预检）；
- 同一 `perm` 重复，或 `menuId` 被编造（B19 预检）；
- 权限命名空间不一致。判定口径（本阶段执行，不依赖校验阶段）：取 `perm` 第一段（第一个 `:` 之前）为
  `ns`，`perm` 至少含两个 `:`；`ns` 必须等于该条目的 `ownerModule`，或属于已文档化的共享命名空间
  （`system`、`monitor`、`tool` 三个 RuoYi 平台命名空间，以及 `project-spec.shared.permissions`
  各条目的第一段）。不合规时列出 `perm`、`ownerModule`、`ns` 交用户裁决归属；不改写 `perm` 字符串，
  也不新增 gap 类型；
- 存在 `existing-schema-conflict`、`schema-unresolved`、`dictionary-unresolved`、`permission-unsourced`。

**门禁**：`strict=true` 时展示 CK2 后**暂停**，只有用户确认或输入明确的「继续」口令才结束本阶段；
用户要求改表归属、列或字典时，改 `temp/data-model.json` 后重新展示 CK2。`strict=false` 时仍要完整
打印 CK2，再继续。**用户确认前不得进入 Indexer**，也不得写出 `{backendDir}/2-data-model.md` 或任何
DDL/种子 SQL。

## 失败处理

| 场景 | 处置 |
|---|---|
| `project-spec.json` 缺失 / 非法 / 缺顶层键 / 主版本不是 1 | 终止，要求重跑 Project Planner |
| `contract.json` 缺失 / 非法 / 缺顶层键 / 端点缺 12 键 / schema、enum 形状不符 | 终止，要求重跑 Contract Resolver |
| `temp/prd.normalized.md` 缺失（PRD 模式，本次运行使用了 `prdPath`） | 终止，提示检查 `outputDir/temp` 或重跑 Spec Loader |
| `temp/prd.normalized.md` 缺失或不可读（projectSpec 模式，未使用 `prdPath`；即使 `source.normalizedPath` 非 `null`） | **不终止**：关系/角色/中文名改取 `project-spec` + `contract`，缺的记 `schema-unresolved` 或 `[待确认]` |
| `designPath` 不可读 / 只有不支持的格式 | **不终止**：字段中文名按 `[待确认]`，CK2 标黄说明；项目级 gap 由 Project Planner 记，本阶段不新增 gap 类型 |
| `existingSchemaPath` 指定但文件不可读 | 终止；给出相对路径，并提示可去掉该参数 |
| `existingSchemaPath` 解析不出任何 `CREATE TABLE` | 不终止：业务表按新表处理，记 `schema-unresolved` 说明文件无可识别表 |
| 已有表缺契约必需列 / 类型或可空性矛盾 | 不终止：`existing-schema-conflict`，不写 ALTER，CK2 裁决 |
| 实体无表名、列无类型、归属冲突 | 不终止：`schema-unresolved`，不写该表/列，CK2 裁决 |
| 字典缺取值 | 不终止：不写字典条目，记 `dictionary-unresolved` |
| 权限点无 `sys_menu` 种子 | 不终止：写 `menuId: null`，渲染时按基数 900500 分配，不编造 ID，不记 gap |
| 权限点无 API/PRD/命名依据 | 不终止：记 `permission-unsourced`，文档写「待确认」行，不写 INSERT |
| 同一 `perm` / `dictCode` / 表重复 | 不终止：去重后保留一条并记 gap，CK2 标红；P0 由 B17/B18/B19 判定 |
| 重跑 | 覆盖 `temp/data-model.json` 与 `{backendDir}/2-data-model.md`；排序稳定，除迁移文件日期外结果只由输入决定 |

## 边界

- 不连接数据库、不执行 SQL、不启动服务；不读 `.env`、密钥、凭据；不联网。
- 不写、不改任何 `.sql` 文件（`schema.sql`、`data.sql`、迁移脚本）与镜像文件；`mirrors` 只列路径。
  `{backendDir}/2-data-model.md` 里的 SQL 代码块只存在于文档，不落盘为可执行脚本。
- CK2 确认前不写 `{backendDir}/2-data-model.md`；不写模块指南或索引；不写 `temp/project-spec.json`、
  `temp/contract.json` 及其分片；不改写 `temp/prd.normalized.md`。
- 事实恒写 `temp/data-model.json`；不把事实或第二份 JSON 写进 `{backendDir}`，也不改写 `backendDir`
  之外的文件。
- 不发明表、列、类型、索引、字典取值、权限点、`menuId` 或任何 seed ID；没有证据就写 `[待确认]` 或 gap。
- 不扫代码仓库现场推断表结构；已有表事实只来自 `existingSchemaPath` 的本地 SQL 文本。
- 不读取 `temp/feature-spec.json` 的页面/按钮事实，也不把页面动词写入表结构；B 规则输入保持
  `project-spec` + `contract`（+ PRD / `existingSchemaPath` / `designPath`）。
- 输出路径保持相对；不写绝对机器路径；JSON 内不写时间戳。
