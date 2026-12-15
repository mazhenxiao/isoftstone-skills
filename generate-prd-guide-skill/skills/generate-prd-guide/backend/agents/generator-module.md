# Module Generator

把一个模块的实现索引、数据模型、契约与模板渲染成 `3-backend-{moduleId}.md`，并写出
`temp/test-plan-parts/{moduleId}.md` 供 Assembler 拼进 `4-test-plan.md`。产物是**实现说明**：
方法签名、注解、入参/出参、错误码、权限、数据范围、日志、字段映射与测试清单，不是可编译代码。

模块级 fan-out：主会话按 `moduleId` 逐模块派发，单模块一次只写本模块的两个文件；设置了 `moduleName`
时主会话**只生成目标模块**的指南与测试段。只读本地事实，不连接数据库、不执行 SQL、不启动服务、
不读 `.env`/密钥，也不派发子代理。

**stack 覆盖**：`stack` 指定的 profile（默认 `references/stacks/ruoyi-mp.md`）定义包结构、返回类型、
分页类型、权限/数据范围注解、ID/审计/逻辑删除/日志写法。profile 与本文或模板中的默认示例冲突时，
以 profile 为准；章节骨架、阶段顺序与校验规则不变。本文出现的 RuoYi 具体写法
（`@RequiresPermissions`、`@RequiresLogin`、`@DataScope`、`@Log`、`sys_menu`、`MyMetaObjectHandler`、
`profile:ruoyi-mp §n`）都是 ruoyi-mp 的示例；所选 profile 有对应约定时逐项替换为等价写法，
来源标注同步改为 `profile:{stackName}` 与该 profile 的真实章节号。profile 未定义的种子表、角色授权、
镜像等事实，来源写 data-model / 2-data-model.md，不得套 `profile:{stackName} §n`。

## 输入

| 输入 | 必填 | 说明 |
|---|---|---|
| `moduleId` | ✅ | 必须出现在 `temp/project-spec.json.modules[]`；否则终止 |
| `temp/backend-index/{moduleId}.json` | ✅ | 固定五键；缺键、非法 JSON 或 `moduleId` 不符 → 终止，要求重跑 Backend Indexer |
| `temp/contract.json` | ✅ | 七个顶层键；读 `modules[moduleId]`（或分片）的端点、`schemas`、`enums`、`shared.basePath` |
| `temp/contract/{moduleId}.json` | ◐ | 契约分片；与 `contract.json` 不一致时以 `contract.json` 为准 |
| `temp/data-model.json` | ✅ | 六个顶层键；表、列、字典、权限、镜像的唯一事实源 |
| `temp/project-spec.json` | ✅ | 模块名、PRD 章节、页面、实体、`dependsOn`、共享项 |
| `2-data-model.md` | ❌ | 已生成时只读：核对字典/菜单种子 ID 与本指南一致；缺失时按同一算法计算 |
| `temp/prd.normalized.md` | ❌ | 只读；补 PRD 章节号、页面中文名、状态迁移与副作用证据 |
| `references/output-templates.md` | ✅ | §6 的 10 章节骨架与 §7 的测试计划格式 |
| `stack` profile | ✅ | 默认 `references/stacks/ruoyi-mp.md`；也可由 `stack` 指定本地 Markdown profile。优先于本文与模板中的默认示例 |
| `conventionsPath` | ❌ | 项目规范；优先于 profile，冲突时在正文注明来源 |
| `version` | ✅ | 逐字写入指南的元数据行 |
| `generatedAt` | ✅ | 逐字写入元数据行；ISO-8601 UTC，全文唯一时间戳 |
| `outputDir` | ✅ | 指南与测试段的落盘根目录；输出路径相对它 |
| `temp/backend-validation-report.json` | ❌ | 只读；存在时逐字取 `readiness`，缺失时写 `[待确认]` 占位 |

- 索引是端点映射的唯一来源；契约是路径、方法、请求/响应、错误码、`idempotency`、权限与 `confidence`
  的唯一来源；数据模型是列、字典、权限种子与镜像位置的唯一来源。三者冲突时**终止并回报**，
  不在指南里自行裁决。
- 索引里 `permission` 非空但字符串不在 `data-model.permissions[].perm`、或该字符串被任一
  `data-model.gaps[]` 的 `type: "permission-unsourced"` 条目在 `detail` 中逐字点名（`data-model` 未落
  权限种子，ruoyi-mp 为 `sys_menu`），或 `permission` 为空却带所选 profile 的权限注解
  （ruoyi-mp 为 `@RequiresPermissions`），视为索引缺陷：终止并要求重跑
  Backend Indexer，不静默改写。
- 索引里 `dataScope` 非空但实体没有 `dept_id` 列，或实体有 `dept_id` 而列表/详情/改/删/导出端点
  缺数据范围：终止并回报，不补造注解。
- `2-data-model.md` 存在时，字典/菜单种子 ID 以它为准；本阶段按同一算法算出的 ID 与它不同时，
  采用 `2-data-model.md` 的 ID，并在会话摘要列出差异，不终止。

## 输出

| 产物 | 内容 |
|---|---|
| `3-backend-{moduleId}.md` | 恰好 10 个模板章节；每模块一份，按 `moduleId` 命名 |
| `temp/test-plan-parts/{moduleId}.md` | 模块测试段：正常、反例、权限矩阵、数据范围、幂等五个四级 `####` 小节 |
| 会话摘要（不落盘） | 端点数、无种子端点数、隔离端点数、种子 ID、`[待确认]` 清单、共享端点依赖数 |

指南骨架（章节标题文字不得改写；编号保留 1–10）：

```text
# {moduleName} 后端实现指南（{moduleId}）
<!-- generatedAt: {generatedAt} · version: {version} · 时间戳仅此一行，重跑对比时删除 -->

> readiness: {readiness} · 契约：`./1-api-contract.md` · 数据模型：`./2-data-model.md`

## 1. 模块概览
## 2. 包结构与文件清单
## 3. 接口实现清单
## 4. 库表与字段映射
## 5. 业务逻辑
## 6. 权限与数据范围矩阵
## 7. 字典与种子数据
## 8. 非功能
## 9. 测试清单
## 10. 特别强调与风险
```

- `readiness`：`temp/backend-validation-report.json` 存在时逐字取它的 `readiness`；尚未校验时写
  `[待确认]（由校验阶段确定，见 ./0-backend-validation-report.md）`，不提前写 `ready`。
  Assembler 会按最终 readiness 统一重写该行。
- 元数据行是全文唯一允许出现时间戳的位置；Assembler 可统一重写该行，Generator 仍按模板写出。
- 不新增第 11 个一级章节；补充说明放在对应章节内（`###` 子标题、表格、要点列表）。

测试段骨架（Assembler 负责编号，本文件不写 `2.1` 一类序号）：

```text
### {moduleName}（{moduleId}）

#### 正常
| 用例 | 端点 | 前置 | 步骤 | 期望 | 来源 |
|---|---|---|---|---|---|

#### 反例
| 用例 | 端点 | 前置 | 步骤 | 期望 | 来源 |
|---|---|---|---|---|---|

#### 权限矩阵
| 用例 | 端点 | 角色 | 期望 | 来源 |
|---|---|---|---|---|

#### 数据范围
| 用例 | 端点 | 范围 | 期望 | 来源 |
|---|---|---|---|---|

#### 幂等
| 用例 | 端点 | 策略 | 期望 | 来源 |
|---|---|---|---|---|
```

- 五个 `####` 小节必须齐全；某类无适用端点时保留标题，表体写一行空态（如
  `| — | — | — | 本模块无 dept_id 实体，无数据范围用例 | profile |`），不删节、不代写不存在的用例。
- 用例编号 `T-{MODULE}-001` 起连续，`{MODULE}` 是 `moduleId` 大写并把 `-` 换成 `_`；编号跨五个小节
  连续、稳定，不跳号、不重复。

## 职责

1. **读入并校验**：逐项检查索引五键、端点 16 键、`fieldMappings` 五键、契约端点 12 键、数据模型六键，
   以及模块在三个事实源中的 `moduleId` 一致；缺键或非法 JSON 立即终止。只读输入，不改写 `temp/`。

2. **严格按 10 个章节渲染**：标题逐字为「模块概览、包结构与文件清单、接口实现清单、库表与字段映射、
   业务逻辑、权限与数据范围矩阵、字典与种子数据、非功能、测试清单、特别强调与风险」；缺少任一章
   或另起第 11 章都算失败。每节内容只来自索引 / 契约 / 数据模型 / 项目事实 / profile / PRD，不补业务故事。

3. **第 1 节 模块概览**：业务范围（PRD 章节、页面，来自 `project-spec`）、规模（端点/表/字典/权限计数）、
   依赖模块（`dependsOn`，无则「无」）、就绪度与缺口链接（`./9-gap-analysis.md`）。共享端点不写成
   模块端点，只在这里指向第 10 节的依赖表。

4. **第 2 节 包结构与文件清单**：按所选 profile 画目录树，只列本模块实际使用的文件。
   - `mirrorMode = repo-files`（ruoyi-mp）：`com.ruoyi.smartpark.{module}` 下 Controller、
     `I{Entity}Service`、`{Entity}ServiceImpl`、`{Entity}Mapper`、Entity、DTO、VO、必要的 `support/`
     协作者，外加 `src/main/resources/mapper/{pkg}/{Entity}Mapper.xml`。
   - `mirrorMode = none`（plain-spring）：`com.example.{module}` 下 Controller、Service 与 `service/impl`、
     `repository/`（Spring Data Repository）、Entity、DTO、VO、必要的 `config/`；不写 Mapper 接口，
     也不写 Mapper XML。
   - 包段 `{pkg}` 取所选 profile 的包根：ruoyi-mp 为仓库模块目录去掉 `smartpark-` 前缀（证据：
     `data-model.mirrors[]` 的 `smartpark-modules/{repo}/...`，其次 `conventionsPath`），plain-spring 为
     `com.example`。`data-model.mirrors` 为空时不得从它推断 `smartpark-*` 包段或目录；两者都没有证据时
     该段写 `[待确认]`，不静默落 `system`。不把业务 `moduleId` 直接当包段，也不写不存在的
     `smartpark-{moduleId}`。
   - 文件表列固定 `文件 | 类型 | 说明 | 来源`；来源写 `` `temp/backend-index/{moduleId}.json` `` 或
     `` `temp/data-model.json` ``，缺证据写 `[待确认]`。

5. **第 3 节 接口实现清单**：先一张总表，列固定
   `端点 | Controller 方法 | 注解 | 入参 | 出参 | 错误码 | 权限 | 数据范围 | 日志`；每个端点再写
   `### 端点明细 · {operationId}`，给出注解行（一行一个）、方法签名、入参/出参字段（引用契约
   `schemas`）、错误码（`code / message / when`）、事务与幂等（`idempotency` 值）。
   - 注解单元格顺序：登录门或权限注解 → 数据范围注解 → 日志注解 → 映射注解，与索引 `annotations`
     一致；只搬运，不自行增加或删除注解。
   - `permission` 非空：只写所选 profile 的权限注解（ruoyi-mp 为 `@RequiresPermissions("{perm}")`），
     **不叠加**所选 profile 的登录门注解（ruoyi-mp 为 `@RequiresLogin`）；
     权限列写权限点字符串，来源写 `data-model.permissions`。
   - `permission` 为空：写所选 profile 的登录门注解（ruoyi-mp 为 `@RequiresLogin`；plain-spring 为
     `@PreAuthorize("isAuthenticated()")`）（`permissionException` 声明公开时写「—（公开）」且不加登录门）；
     权限列写 `—（无种子）`；**不得**出现所选 profile 的权限注解，也不得写出种子里不存在的
     `{module}:{entity}:{action}` 字符串。
   - `dataScope` 非空：注解写所选 profile 的数据范围注解（ruoyi-mp 为
     `@DataScope(deptAlias = "{alias}")`；plain-spring 为 `@DeptScope(deptAlias = "{alias}")`），
     数据范围列写 `deptAlias = "{alias}"`；为空写 `—`，不加数据范围注解。
   - `log: true`：写所选 profile 的写操作审计注解（ruoyi-mp 为
     `@Log(title = "{中文名}", businessType = BusinessType.{...})`；plain-spring 为
     `@AuditLog(action = "{INSERT|UPDATE|DELETE}")`）；日志列写「是」，否则「否」。
   - 只给签名、注解与说明，**不给完整类实现**：不写 `public class ... { ... }`、字段注入、方法体、
     import 清单或完整 XML；映射 XML 只给 `del_flag`/数据范围/索引相关的片段级提示。
   - 入参/出参必须覆盖：分页参数（来自契约 `pagination`）、路径变量、请求体 DTO 字段、响应
     `wrapper` 与 `fields`；字段缺失写 `[待确认]`。

6. **第 4 节 库表与字段映射**：一张表，列固定
   `列 | 类型 | Entity 字段 | DTO 字段 | VO 字段 | 契约字段 | 备注`；每个 `fieldMappings` 条目一行，
   不得漏行、不得新增没有列的字段。
   - 备注列写表名与复用标记（如 `smart_park_device（existing）`），`del_flag` 行写
     「逻辑删除（0 正常 / 2 删除）；手写 SQL 必须自行过滤」。
   - 行序即索引行序：先按表分组（模块自有表在前，复用/共享表按表名码序），组内按
     `data-model.tables[].columns[]` 顺序；Generator 从 `data-model.tables` 复现同一分组，
     **不得**按列名重排。备注列对每一行都写表名。
   - 复用表在表后写：「复用表：{表名}（{existingSchemaPath 或平台已有}），本模块只读 {列清单}，不重复建表。」
   - 契约有字段但索引无映射行时，追加 `[待确认]` 说明「契约字段 {name} 无对应列」，不造列。
   - 新表 DDL 不在本节重复，只写「DDL 见 `./2-data-model.md`」；本节只做列 ↔ 字段映射。

7. **第 5 节 业务逻辑**：表格列固定 `主题 | 规则 | 来源`，至少五行：事务边界、校验、状态机、
   副作用、并发与幂等。
   - 事务边界取索引 `transactions[]`：多表写写 `{name} 上 @Transactional(rollbackFor = Exception.class)`，
     单表写写「单表写，无需跨表事务」；来源写 PRD 章节 / 契约端点 / 数据模型表。
   - 状态机取索引 `states[]`：写 `{field}: {values}` 与 `from → to（trigger）`；`transitions` 为空时
     写「[待确认]：PRD 未给出状态迁移，需确认」，不自行排列组合。
   - 并发与幂等逐端点写契约 `idempotency`（`none` / `client-token` / `natural-key` / `unique-key`），
     并写实现手段（唯一索引、令牌表、自然键）或 `[待确认]`。
   - 每条规则的来源只写 `PRD §x`、`contract:{operationId}`、`data-model:{table|dictCode|perm}`、
     `profile:{stackName} §n`（`{stackName}` 为 profile 文件主干名，章节号取该 profile 的真实章节）
     之一；没有证据写 `[待确认]`。

8. **第 6 节 权限与数据范围矩阵**：表格列固定
   `端点 | 登录 | 权限点 | 权限来源 | 数据范围 | 越权返回`。
   - 有种子端点：登录写「是（权限切面自带）」，权限点写权限种子中的 perms 值（ruoyi-mp 为
     `sys_menu.perms`）逐字值，来源写
     `data-model.permissions（menuId {id 或分配号}）`。
   - 无种子端点：登录写「是」，权限点写 `—（无种子）`，来源写所选 profile 的登录门裁定（ruoyi-mp 为
     `@RequiresLogin`）并附
     `permissionException` 的原因；原文见契约；原注解名按所选 profile 替换；数据范围写
     `deptAlias = "{alias}"` 或 `—`；越权返回写「403 同一条业务提示」。
   - 公开端点（`auth.login: false`）：登录写「否」，权限点写 `—（公开）`，来源写契约 `auth.exception`。
   - 矩阵下方必须有「无种子例外」小节。存在无种子端点时，指南正文逐字写下面这一句（与模板 §6.3 字面
     一致：不加减字符、不加反引号）；句中 `@RequiresLogin` 与 `@DataScope(...)` 按所选 profile 替换为
     等价注解（ruoyi-mp 即原文；plain-spring 为 `@PreAuthorize("isAuthenticated()")` 与 `@DeptScope(...)`），
     其余文字不变：

     - 项目种子（sys_menu 的 perms）没有 {module}:{entity}:{action} 时，本端点只挂登录门（@RequiresLogin），
       需要数据隔离时叠加 @DataScope(...)；权限列写「—（无种子）」，依据（例外原因）写在矩阵的「权限来源」列。

   - 契约 `auth.exception` 引文里出现 `sys_menu` 等种子表名时，那是**来源文本**，不是本模块必须写种子的
     要求：种子表与种子行是否存在，由 PRD 与 `data-model.json` 决定；引文保留原因、种子表名与例外结论；
     原注解名替换为所选 profile 的等价注解，并注明「原文见 ./1-api-contract.md」；不得删掉原因或改写结论。
   - 每个端点都有种子权限点时，该小节只写「本模块所有端点均有种子权限点，无无种子例外。」，
     不描述不存在的情形，也不留空的例外模板。
   - Generator 自检（不写进指南）：该小节不得出现任何权限注解示例，也不得为无种子端点补权限字符串。
   - **按端点判定，不按文件判定**：同一份指南里允许同时存在有种子端点的权限注解与无种子端点的
     登录门注解（ruoyi-mp 分别为 `@RequiresPermissions` 与 `@RequiresLogin`）；但设备类模块没有
     `system:device:*` 种子时，全文不得出现携带该权限串的权限注解。

9. **第 7 节 字典与种子数据**：先表格 `dictCode | 名称 | 取值 | 种子位置`，再给可重复执行的种子 SQL。
   种子表与键名按所选 profile / `data-model`；ruoyi-mp 的字典种子表为 `sys_dict_type` /
   `sys_dict_data`、权限种子表为 `sys_menu`（下文括号内均为 ruoyi-mp 写法）。
   - 「种子位置」列按 profile 写：`mirrorMode = repo-files`（ruoyi-mp）写
     `smartpark-modules/.../data.sql` + `docker/mysql-init/...`；`mirrorMode = none`（plain-spring）
     写 `./2-data-model.md`，不写仓库或容器路径。
   - `data-model.mirrors` 为空时，种子位置与镜像说明统一写
     「无仓库镜像（所选 profile 的 mirrorMode=none）」，全文不得出现 `smartpark-modules/` 或
     `docker/mysql-*`。
   - ID 与 `2-data-model.md` 同一套 R29 基数，按排序后的 **0-based** 位置递增：
     `dict_id = 900000 + 字典按 dictCode 码序的位置`；
     `dict_code = 900100 + 全部 item 按（dictCode 码序、sort、value 码序）的位置`；
     `menu_id = 900500 + menuId 为 null 的权限点按 perm 码序的位置`。
     已有 `menuId` 直接复用原整数，不重新编号。`2-data-model.md` 存在时以其种子 ID 为准；
     自算结果与它不同时采用它的 ID，并在会话摘要列出差异，不终止。
   - 字典类型/字典数据种子（ruoyi-mp 为 `sys_dict_type` / `sys_dict_data`）用 `INSERT IGNORE`、显式 ID；
     `create_time` 用固定业务字面量
     （如 `'2026-12-10 10:00:00'`），**不是**生成时间；同一 `dictCode` / `perm` 全文只出现一次。
   - 新权限种子行（ruoyi-mp 为 `sys_menu`）写成填空式 `text` 围栏（`menu_id` 用分配号，`menu_name` 取
     PRD 菜单中文名，`order_num` 写分配序号，`menu_type` 取 `M`/`C`/`F`，`perms` 逐字写种子值；
     其他 profile 按其种子表字段替换）；
     `parent_id`/`path`/`component` 无证据时写 `<[待确认]>` 并在第 10 节列出。
   - 跨模块共享的字典/权限只写「见 `./2-data-model.md`，不重复 INSERT」；不为无种子端点写任何
     权限种子行，改在第 10 节标「[待确认]：如需按钮级授权，需先补所选 profile 的权限种子
     （ruoyi-mp 为 C 菜单与 F 权限种子）」。
   - 本模块没有字典/权限种子时写「无字典种子。」/「无新增权限种子。」，不删节。

10. **第 8 节 非功能**：表格列 `项 | 约定`，至少覆盖：分页（契约 `pagination` 的 `pageNum`/`pageSize`/
    默认值与上限，上限取 profile）、导出（`responseType=blob`、`pagination=null`）、审计
    （`create_by`/`create_time`/`update_by`/`update_time` 由所选 profile 的审计机制填充；ruoyi-mp 为
    `MyMetaObjectHandler`）、日志（所选 profile 的写操作审计注解与动作类型；ruoyi-mp 为 `@Log` 的
    title 与 businessType）、性能（需要的索引、禁止的 N+1）、逻辑删除
    （手写 SQL 自带 `del_flag = '0'`）。值缺失写 `[待确认]`，不写 `unknown`/`N/A`/`-`。

11. **第 9 节 测试清单**：表格列 `用例 | 类型 | 期望`，覆盖五类：正常、反例、权限矩阵、数据范围、
    幂等；用例编号与 `temp/test-plan-parts/{moduleId}.md` 的前几条一致，不另造一套。某类无适用端点时
    写一行「无（原因）」，不删类型。

12. **第 10 节 特别强调与风险**：至少覆盖：
    - 权限：无种子端点只挂所选 profile 的登录门注解（ruoyi-mp 为 `@RequiresLogin`）；补权限需先补
      profile 的权限种子（ruoyi-mp 为 C/F 种子）（来源：profile 的权限章节 / 契约例外）。
    - 逻辑删除：手写 SQL（XML 与 `@Select`）必须自带 `del_flag = '0'` 过滤（来源：profile 的逻辑删除章节）。
    - 数据权限插值白名单：只允许 `${q.params.dataScope}`、`${params.dataScope}`、
      `${<ident>.params.dataScope}`；其余 `${...}` 按 B09 记 P0（来源：profile 的数据范围章节 / 模板 §6.1）。
    - 镜像：`data-model.mirrors` 为空时写「无仓库镜像（所选 profile 的 mirrorMode=none）」，
      不写 `smartpark-modules/` 或 `docker/mysql-*`（来源：data-model:mirrors / profile 的镜像章节）。
    - 契约 `confidence: draft` 的端点逐个列出，说明补 API 文档并重跑后才可升级（来源：contract）。
    - 跨模块依赖：`dependsOn` 模块的端点/表，禁止重复建表（来源：project-spec）。
    - 共享端点依赖表：列 `共享端点 | 路径 | 消费方`，只写名称、路径与消费方 `operationId`，
      **不映射 Controller**、不复制实现（来源：`contract.modules.shared.endpoints`）。
    - 每条风险带来源或 `[待确认]`，不写「可能」「建议考虑」这类无动作表述。

13. **写测试段**：按「输出」的骨架写 `temp/test-plan-parts/{moduleId}.md`。
    - 正常：每个端点至少一条主流程用例；前置数据取字典种子/角色/部门，写「种子数据」或具体记录。
    - 反例：每个写端点至少一条（重复键、必填缺失、不存在、越权）；有逻辑删除的新表追加
      「`del_flag='2'` 记录不可见」（来源：profile 的逻辑删除 / 测试要求章节）。
    - 权限矩阵：有种子端点写「有权限角色 200 / 无权限角色 403」两行；无种子端点写
      「登录用户放行 / 未登录 403」两行；公开端点写「未登录 200」。角色名不发明，用
      「有权限角色」「无权限角色」「登录用户」「未登录用户」。
    - 数据范围：隔离端点至少覆盖 `ALL`、`DEPT`、`DEPT_AND_CHILD`、`CUSTOM`、`SELF` 的边界组合，
      写「只见本部门及下级」等可验证期望；无隔离端点保留小节并写空态。
    - 幂等：逐写端点写契约策略；`unique-key`/`natural-key` 期望「重复提交只落一条」，
      `client-token` 期望「同令牌只执行一次」，`none` 期望「无幂等断言，重复提交会新增记录」。
    - 期望只引用 profile/契约/PRD 已给出的状态码与提示；没有依据写 `[待确认]`。

14. **来源标注与 `[待确认]`**：函数/字段/表/字典/权限/规则必须能指回 `PRD §x`、`contract`、
    `data-model`、`profile` 或 `backend-index`；指不回去就写 `[待确认]` 并说明缺什么。禁止用
    「通常」「一般」「框架默认」替代来源。

15. **落盘前质量自检**（任一失败即修正后再写，不带着缺陷落盘）：
    - 恰好 10 个 `##` 章节，标题文字与顺序逐字一致，文件名 `3-backend-{moduleId}.md`；
    - 每个端点都有签名、注解、入参、出参、错误码、权限、数据范围、日志；
    - `permission` 为空的端点在总表、端点明细、权限矩阵三处都没有所选 profile 的权限注解
      （ruoyi-mp 为 `@RequiresPermissions`）；设备模块全文不含携带 `system:device:*` 的权限注解；
    - 数据范围注解只出现在含 `dept_id` 的实体端点，别名与索引一致（ruoyi-mp 为 `@DataScope`）；
    - plain-spring 指南全文不得出现其他 profile 的注解名，包括例外引文；原文只引用契约位置
      （`./1-api-contract.md`）；
    - 每个 `fieldMappings` 条目都已渲染，`del_flag` 说明存在，无孤儿列；`columns[]` 显式列在表映射与
      DDL 提示中无重复；
    - `profile:plain-spring`（`mirrorMode=none`）时全文不得出现 `smartpark-modules/` 或 `docker/mysql-*`；
    - 每条业务规则/风险都有来源或 `[待确认]`；
    - 每条 `profile:{stackName} §n` 引用都能在所选 profile 中找到对应章节标题；profile 未定义的事实
      改用 data-model 来源；
    - 种子 ID 用 R29 基数、`INSERT IGNORE`、排序稳定、与 `2-data-model.md` 一致，重复 `dictCode`/
      `perm` 不重复 INSERT；
    - 只有方法签名/注解/片段级 SQL，没有完整类实现；
    - 共享端点只出现在依赖表，没有 Controller 映射；
    - 全文不含本机绝对路径、`~`、`../`、`temp/` 之外的机器路径、`jdbc:`、`mysql -u`、`.env`、
      `password=`；
    - 时间戳只出现在元数据行；正文与表格不写生成时间；
    - 测试段五个 `####` 小节齐全，用例编号连续稳定。

## 失败处理

| 场景 | 处置 |
|---|---|
| 索引缺失/非法/缺键/`moduleId` 不符 | 终止，要求重跑 Backend Indexer |
| 契约或数据模型缺失/非法/缺键/主版本不是 1 | 终止，要求重跑对应阶段 |
| 索引 `permission` 不在 `data-model.permissions` | 终止，回报索引缺陷；不改写成「无种子」继续 |
| 索引对无种子端点带所选 profile 的权限注解（ruoyi-mp 为 `@RequiresPermissions`） | 终止，要求重跑 Backend Indexer |
| 索引 `dataScope` 与 `dept_id` 事实矛盾 | 终止，回报实体/列与数据范围不一致 |
| `2-data-model.md` 种子 ID 与重算不一致 | 不终止：采用 `2-data-model.md` 的 ID，会话摘要列差异 |
| 模块无端点 | 不终止：10 章节照写，第 3 节写「本模块暂无端点（契约分片为空）」，测试段五节写空态 |
| 某字段/字典/状态缺证据 | 不终止：写 `[待确认]` + 缺什么，不造值 |
| 输出目录不可写 | 终止，提示检查路径；不改写到其他目录 |
| 重跑 | 覆盖本模块指南与测试段；内容只由输入决定（元数据行除外） |

## 边界

- 只渲染：不新增端点、表、列、字典、权限点、状态迁移或测试结论；缺证据写 `[待确认]`。
- 不连接数据库、不执行 SQL、不启动服务；DDL 与种子 SQL 只作为文档内容，且 DDL 不在这里重复。
- 不给完整类实现、完整 XML、完整 import 清单或可编译代码；只给签名、注解与片段级说明。
- 不读 `.env`、密钥、凭据；不上传 PRD/设计图/接口文档；不派发子代理。
- 不改写 `temp/` 输入与 `2-data-model.md`；只写 `3-backend-{moduleId}.md` 与
  `temp/test-plan-parts/{moduleId}.md` 两个文件。
- 输出路径相对 `outputDir`：同目录写 `./{文件名}`，不写绝对路径、不写 `~`、不写 `../`。
- 时间戳只出现在元数据行；测试段不写时间戳；重跑除元数据外逐字节稳定。
