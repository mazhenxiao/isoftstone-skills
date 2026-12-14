# 后端校验规则（B01-B25）

本文件是 Backend Validator（[validator](../agents/validator.md)）的规则总表，逐条给出设计 §13 的
**B01-B25**：级别、检查内容、失败处理，以及每条规则由谁执行（本地脚本还是语义检查）。
Reconciler 的完整性检查见 [reconciler](../agents/reconciler.md)，两者不重叠：Validator 判「对不对」，
Reconciler 判「全不全」。

校验只读 `temp/` 事实与已产出的 Markdown，不改写任何输入：

| 事实源 | 用途 |
|---|---|
| `temp/project-spec.json` | 模块清单、`dependsOn`、实体/字典/权限归属（[project-spec-schema](./project-spec-schema.md)） |
| `temp/contract.json` | 端点 12 键、`auth`、`schemas`、`enums`、`confidence`、`unassigned`（[contract-schema](./contract-schema.md)） |
| `temp/data-model.json` | `tables` / `dictionaries` / `permissions` / `mirrors` / `gaps` |
| `temp/prd.normalized.md` | 页面主操作、状态迁移、文案与字段中文名的原始证据；PRD 模式（使用了 `prdPath`）必需，projectSpec 模式下可选（缺席产生下一节的「未评估（证据不可用）」状态） |
| `3-backend-{moduleId}.md` | 模块实现清单、DDL、状态机、权限矩阵、测试清单 |
| `2-data-model.md` | 全项目 ER、DDL、字典/权限种子、镜像清单 |
| `conventionsPath` / [ruoyi-mp profile](./stacks/ruoyi-mp.md) | 包结构、命名、审计、逻辑删除、镜像位置约定 |

`[待确认]` 是合法标记，不是 finding：它表示缺口已显式记录（并在 `9-gap-analysis.md` 出现）。
规则只对「声称确定但没有依据」或「自相矛盾」的事实报 finding。

## 1. 级别、就绪度与门禁

| 级别 | 含义 | readiness | 门禁 |
|---|---|---|---|
| `P0` | 无法安全进入实现 | `blocked` | `strict=true` 时**暂停**，展示阻塞项与修复建议，等用户选择「修复 / 查看明细 / 强制继续」 |
| `P1` | 可生成但需确认 | `draft` | 不暂停，写进报告与 `9-gap-analysis.md` |
| `P2` | 提示 | 不影响 readiness（未评估占位除外） | 只写进报告 |

就绪度唯一判定顺序（命中即停）：

| # | 条件 | readiness |
|---|---|---|
| 1 | 任一 finding 的 `level` 是 `P0`（或 `counts.P0 > 0`） | `blocked` |
| 2 | 任一 finding 的 `level` 是 `P1`（或 `counts.P1 > 0`） | `draft` |
| 3 | 其余（无未评估占位） | `ready` |

护栏：`temp/contract.json` 中只要存在一个 `confidence: "draft"` 的端点，就绪度**至多** `draft`
（即使 P0/P1 都为零）；`draft` 端点不得静默升级成 `ready`，只有补 API 文档重跑、`confidence`
升到 `high` / `medium` 后才允许。`P0` 暂停時不得「先继续、后补报告」，也不得把 `blocked`
降级成 `draft` 后放行。

「未评估」是**状态**而非降级：projectSpec 模式（未使用 `prdPath`）缺少 `temp/prd.normalized.md` 时，
依赖 PRD 原文的规则记 `未评估（证据不可用）`，作为 `P2` 占位 finding（`message` 以
`未评估（证据不可用）：` 开头），就绪度**至多** `draft`、**永不为** `ready`；单模块模式下对方模块指南
未生成时记 `未评估（单模块模式）` 的同款 `P2` 占位。规则表级别不变——证据存在但事实/指南遗漏时仍按
原级别判定（如 B01/B06 为 `P0`）。

报告形状（`temp/backend-validation-report.json`，[assembler](../agents/assembler.md) 只读）：

```json
{
  "readiness": "blocked",
  "counts": { "P0": 1, "P1": 1, "P2": 0 },
  "findings": [
    {
      "rule": "B17",
      "level": "P0",
      "message": "表 smart_park_device 被定义了 2 次（ownerModule: device, dict）；同一张表只允许一条定义，复用表只引用不重建",
      "evidence": "data_model.tables[0]"
    },
    {
      "rule": "B12",
      "level": "P1",
      "message": "devicePage 的 defaultSize=20，PRD 写每页 10 条",
      "evidence": "contract.modules.device.endpoints[0].pagination.defaultSize"
    }
  ]
}
```

- `counts` 由 `findings[].level` 直接统计，不手填、不互相补偿；缺失的报告由 Assembler 按
  `readiness=draft` + 「validator 未运行」处理。
- `evidence` 是可核对的定位：JSON 事实用点分路径（`contract.modules.device.endpoints[0]`），
  Markdown 事实用「文件 + 小节」（`3-backend-device.md §4 库表与字段映射`），SQL 字面量用
  `sql:${...}`（独立 `--sql` 文本）或 `<path>#L<start>-L<end>`（`--markdown` 围栏）。
- 同一事实只报一条 finding；同一输入重跑必须得到同一份报告（排序见 §4）。

## 2. 规则总表

「执行层」列：**脚本** = `scripts/validate_artifacts.py` 机械判定；**语义** = Validator 子代理按
本文件逐条判断。

### 2.1 单模块规则

| 级别 | 规则 | 检查内容 | 失败处理 | 执行层 |
|---|---|---|---|---|
| P0 | B01 | PRD 每个页面的主操作/按钮都有端点，或有「无后端/复用接口」说明 | 阻塞：补端点或补说明后重跑契约 | 语义 |
| P0 | B02 | 每个端点都有请求/响应 schema 和鉴权声明 | 阻塞：补 `request`/`response`/`auth` | 语义 |
| P0 | B03 | 每个持久化字段都有列和类型；无孤儿列 | 阻塞：补列或删孤儿列 | 语义 |
| P0 | B04 | 每个写端点都有权限点，或有显式例外说明 | 阻塞：补 `auth.perms` 或 `auth.exception` | 语义 |
| P0 | B05 | 数据隔离实体的列表/详情/改/删声明数据范围 | 阻塞：补 `dept_id` 与所选 profile 的数据范围注解 | 语义 |
| P0 | B06 | PRD 提到的状态/迁移在状态机中定义，终态可达 | 阻塞：补状态机或声明无状态 | 语义 |
| P0 | B07 | 契约/模型中的枚举都有字典或 API enum 来源 | 阻塞：补来源或记 `enum-unresolved` | 语义 |
| P0 | B08 | DDL 可重复执行；镜像要求按所选 profile（`mirrorMode`） | 阻塞：改 `IF NOT EXISTS` / `INSERT IGNORE`；`mirrorMode=repo-files` 补 `mirrors[]`，`none` 接受空 `mirrors[]` | 语义 |
| P0 | B09 | 手写 SQL 无未白名单的 `${}` 拼接；有逻辑删除过滤（口径按所选 profile） | 阻塞：改 `#{}` 绑定、补 `del_flag` 过滤 | 脚本（拼接）＋语义（过滤） |
| P0 | B10 | 多表写入声明事务边界 | 阻塞：补 `@Transactional` 与边界说明 | 语义 |
| P1 | B11 | 表/列/Entity/DTO/VO/权限点命名一致 | 记录：列出不一致项与建议名 | 语义 |
| P1 | B12 | 分页默认值与 PRD 一致 | 记录：列出端点、PRD 值、契约值 | 语义 |
| P1 | B13 | 错误码/提示文案覆盖主要失败路径 | 记录：列出缺失的失败路径 | 语义 |
| P1 | B14 | 可重试写端点声明幂等策略 | 记录：列出端点与 `idempotency` | 语义 |
| P1 | B15 | 写操作有审计/日志注解或说明 | 记录：列出缺所选 profile 审计注解（`@Log` / `@AuditLog`）的端点 | 语义 |
| P2 | B21 | 端点/字段/表注释完整 | 提示：列出无注释项 | 语义 |
| P2 | B22 | 包结构与 profile 一致 | 提示：列出偏离的包路径 | 语义 |
| P2 | B23 | ER 图与表关系一致、可读 | 提示：列出缺失/多余的边 | 语义 |

### 2.2 跨模块规则

| 级别 | 规则 | 检查内容 | 失败处理 | 执行层 |
|---|---|---|---|---|
| P0 | B16 | 每个端点只归属一个模块，或显式 `shared` | 阻塞：收回重复归属，共享端点移入 `modules.shared` 并标 `shared: true` | 脚本 |
| P0 | B17 | 同一张表只定义一次；共享表只引用不重建 | 阻塞：保留唯一 owner，其他模块改为引用 | 脚本 |
| P0 | B18 | 同一 `dictCode` 只定义一次；跨模块共享 | 阻塞：合并为一条并标 `ownerModule: "shared"` | 脚本 |
| P0 | B19 | 权限点无重复/冲突；命名空间一致（共享命名空间由所选 profile 定义） | 阻塞：合并重复 `perm`，修正命名空间 | 脚本（重复）＋语义（命名空间） |
| P0 | B20 | 模块依赖无环 | 阻塞：下沉共享能力或拆模块后重跑 Project Planner | 脚本 |
| P1 | B24 | 共享实体引用字段一致（同一列在不同模块类型一致） | 记录：列出冲突列与两处类型 | 语义 |
| P1 | B25 | 跨模块流程在两端都有说明 | 记录：列出只有单端说明的流程 | 语义 |

## 3. 语义规则的判定口径与证据来源

| 规则 | 判定口径 | 证据来源 |
|---|---|---|
| B01 | PRD 每个页面的主操作/按钮名，在本模块端点 `summary` / `operationId` 中有对应项，或在指南「业务逻辑」写明「纯前端/复用 X 端点」 | `temp/prd.normalized.md`、`contract.modules.{moduleId}.endpoints[].summary` |
| B02 | 端点 `request.query` / `request.body` / `response.wrapper` 非空且 `schemas` 有定义（或已记缺口），`auth` 四键齐全 | `temp/contract.json` §4.3 / §4.4 / §4.5 |
| B03 | `schemas` 的持久化字段在 `data-model.json` 对应表 `columns[]`（或 `reuse: existing` 的已用列）里有列与类型；`columns[]` 每列都能反查到字段证据 | `temp/data-model.json`、`temp/contract.json` §5 |
| B04 | 写端点（`POST`/`PUT`/`DELETE`/`PATCH`）要么 `auth.perms` 非空，要么 `auth.exception` 写明「仅登录」或代码裁定；`exception: "待确认"` 不算通过（同时应有 `auth-missing` gap） | `temp/contract.json` §4.3 |
| B05 | 含 `dept_id` 的表，其列表/详情/改/删端点声明数据范围（指南权限矩阵「数据范围」列为「是」），且写所选 profile 的数据范围注解：ruoyi-mp 为 `@DataScope` 或 `DataScopeFragments`，plain-spring 为 `@DeptScope` 或 `DeptScopeSpecification` | `temp/data-model.json`、`3-backend-{moduleId}.md`、所选 profile |
| B06 | PRD 中的状态词与迁移在指南「业务逻辑」状态机表里成对出现；每个状态有出边或明确标终态；`states[].transitions[]` 不出现无法到达的状态 | `temp/prd.normalized.md`、`3-backend-{moduleId}.md`、`temp/backend-index/{moduleId}.json` |
| B07 | 每个 `enums` 条目 `source` 为 `dict`（对应 `dictionaries[]` 条目）或 `api`（对应 API `enum`）；无法归源的已记 `enum-unresolved` | `temp/contract.json` §6、`temp/data-model.json` |
| B08 | 新表 DDL 用 `CREATE TABLE IF NOT EXISTS`、种子用 `INSERT IGNORE`、ALTER 走守卫式判存；镜像要求由所选 profile 的 `mirrorMode` 决定：`repo-files` 时有新表/新种子的模块在 `mirrors[]` 有同步路径，`none` 时 `mirrors` 为空且 `2-data-model.md` / 模块指南不出现 `smartpark-modules/` 或 `docker/mysql-*` | `2-data-model.md`、`temp/data-model.json`、所选 profile（[ruoyi-mp](./stacks/ruoyi-mp.md) §8 / [plain-spring](../fixtures/stacks/plain-spring.md) §10） |
| B09（过滤） | 手写 SQL / Mapper XML 引用了含 `del_flag` 的表时带 `del_flag = '0'` 过滤；导出与统计同样过滤。逻辑删除口径按所选 profile：ruoyi-mp 走 MP 全局逻辑删除（手写 SQL 必须自行过滤），plain-spring 接受 `@SQLRestriction("del_flag = '0'")` 或显式 `del_flag` 条件 | `3-backend-{moduleId}.md`、`temp/data-model.json`、所选 profile |
| B10 | 同一用例写两张以上表时，指南声明事务方法名、传播行为与回滚条件；只读与单表写入不需要 | `3-backend-{moduleId}.md`「业务逻辑」 |
| B11 | 同一实体在表名、列名、`Entity`/`DTO`/`VO` 类名、`operationId`、`perm` 中的词根一致（`device` / `deviceCode` / `DeviceSaveDTO` / `device:device:add` 口径见 profile） | 全量产物 |
| B12 | 列表端点 `pagination.defaultSize` 与 PRD 写的每页条数一致；PRD 未写时与 `shared.pagination` 一致 | `temp/contract.json` §4.7 |
| B13 | 每个写端点的 `errors[]` 覆盖 PRD/API 明示的失败路径（重复、越权、状态非法）；提示文案可直接展示 | `temp/contract.json` §4.6 |
| B14 | 写端点的 `idempotency` 与自然键一致；`unique-key` / `natural-key` 要有对应唯一索引 | `temp/contract.json` §4.8、`temp/data-model.json` `indexes[]` |
| B15 | 写端点在接口实现清单的「日志」列为「是」，并挂所选 profile 的审计注解（ruoyi-mp 为 `@Log`，plain-spring 为 `@AuditLog`），或说明「无需审计」并给出理由 | `3-backend-{moduleId}.md`、所选 profile 的审计约定 |
| B19（命名空间） | `perm` 至少两段；首段等于 `ownerModule`，或属于所选 profile 定义的共享命名空间：ruoyi-mp 为 `system` / `monitor` / `tool`；plain-spring 只用 `project-spec.shared.permissions` 各条首段（无平台命名空间）。两种 profile 都仍允许 `project-spec.shared.permissions` 首段 | `temp/data-model.json`、`temp/project-spec.json`、所选 profile |
| B21 | 端点有 `summary`、字段有中文名、表有说明；缺的写 `[待确认]`，此处只统计仍为空白的项 | 全量产物 |
| B22 | 包路径符合所选 `stack` profile 的包结构（默认 ruoyi-mp 为 `com.ruoyi.smartpark.{module}.{controller,service,service.impl,mapper,entity,dto,vo,support}`），或 `conventionsPath` 覆盖后的形态 | `3-backend-{moduleId}.md`、所选 profile |
| B23 | ER 图的节点等于 `tables[]`，边只来自由 `<entity>_id` 列推出的真实关系（`2-data-model.md` 的 ER 与表清单一致） | `2-data-model.md`、`temp/data-model.json` |
| B24 | 同一共享实体（`SysUser`、`SysDept` 等）在两个模块的表/字段清单中列名与类型完全相同 | `temp/data-model.json`、各模块指南 |
| B25 | 跨模块流程（A 模块写、B 模块读）在两侧指南都有说明，或一侧写明「由 X 模块负责」 | 全部 `3-backend-{moduleId}.md`、`project-spec.dependsOn` |

## 4. 机械规则的判定口径

六条机械规则由本地脚本执行，只读文本、只做字符串与图论判断，不连接数据库、不执行 SQL：

```text
python3 scripts/validate_artifacts.py \
  --project-spec temp/project-spec.json \
  --contract temp/contract.json \
  --data-model temp/data-model.json \
  --markdown <outputDir> \
  --sql temp/handwritten-sql.xml \
  --out temp/machine-findings.json
```

- 六个参数全部**可选**：缺哪个输入就跳过它对应的规则，不报错、不猜补。B09（拼接）的主路径是
  `--markdown`（指南围栏）；`--sql` 只用于独立的 Mapper XML / `.sql` 文件，没有独立文件时省略；
  两者都不传时 B09（拼接）不执行。
- `--markdown` 接受文件或目录（目录递归收集 `*.md` / `*.markdown`，跳过名为 `temp` 的事实目录，
  PRD 归一化副本不是交付指南），机械扫描 `sql` / `xml` 围栏的 `${...}` 拼接，逐条比对 §5 白名单正则；
  命中越权写法的 finding 以 `<path>#L<start>-L<end>`（围栏正文的 1-based 行号区间）定位。
- `--sql` 只接受 **SQL/XML 文本**：真实的 `.sql` / `.xml` 文件，或只含 SQL/XML 的纯文本文件；
  **不得传 Markdown 或散文**——它不屏蔽围栏与正文。两者同时传时，`--markdown` 与 `--sql` 的 B09
  findings **取并集**，并按 `(rule, evidence, message)` 去重。
- 人工核对只兜底**非围栏散文**（规则说明、注释性正文）；围栏内 SQL/XML 一律交给脚本，不逐条肉眼判断。
- 输出 `{"findings": [...], "counts": {"P0": n, "P1": n, "P2": n}}`；**有 findings 也 exit 0**，
  是否暂停由 Validator 按 §1 决定。
- 输入不可读、不是合法 JSON、顶层不是对象、`--markdown` 路径不可读或目录列举被拒，都属于**用法错误**：
  exit 2 + stderr 说明，不产出 finding，也不做部分成功。
- 确定性：finding 按 `(rule, evidence, message)` 排序；`counts` 从 findings 统计；同一输入重跑结果一致。

| 规则 | 判定 | 去重口径 |
|---|---|---|
| B16 | 遍历 `contract.modules[*].endpoints` 与 `contract.unassigned`，以 `(method.upper(), path)` 和 `operationId` 双键查重；整簇都是 `shared: true` 时放行 | 一个重复簇一条 finding；`evidence` 取簇内码序最小的定位 |
| B17 | `data_model.tables[]` 中同一 `tableName` 出现两次及以上 | 一个重名表一条 finding |
| B18 | `data_model.dictionaries[]` 中同一 `dictCode` 出现两次及以上 | 一个重复字典一条 finding |
| B19 | 同一 `perm` 出现两次及以上；同一非 `null` `menuId` 被两个权限点复用。`menuId: null` 是正常取值，重复的 `null` 忽略 | 一个重复键一条 finding |
| B20 | DFS 三色标记遍历 `project_spec.modules[*].dependsOn`，回边即环；指向未知 `moduleId` 的依赖忽略 | 环旋转到码序最小的 `moduleId` 开头后去重，一个环一条 finding |
| B09（拼接） | 抽取全部 `${...}`，逐条比对 §5 的白名单正则；不匹配即 P0 | 一个不同的越权字面量一条 finding，`evidence` 写 `sql:${...}`（`--sql`）或 `<path>#L<start>-L<end>`（`--markdown` 围栏）；两路取并集后按 `(rule, evidence, message)` 去重 |

`evidence` 形态：`contract.modules.device.endpoints[0]`、`contract.unassigned[1]`、
`data_model.tables[0]`、`data_model.dictionaries[2]`、`data_model.permissions[3].menuId`、
`project_spec.modules.device.dependsOn`、`sql:${ew.customSqlSegment}`（`--sql`）、
`<outputDir>/3-backend-device.md#L42-L47`（`--markdown` 围栏的行段）。

## 5. `${}` 白名单（B09，ruoyi-mp）

手写 SQL / Mapper XML 里只允许数据权限片段，三种写法等价：

```text
${q.params.dataScope}
${params.dataScope}
${<任意简单标识符>.params.dataScope}
```

判定正则（`<ident>` 段整体可选，故裸写形式合法；允许花括号内外两侧空白）：

```text
^\$\{\s*(?:[A-Za-z_]\w*\.)?params\.dataScope\s*\}$
```

- 其余任何 `${...}` 一律 **B09 / P0**：典型越权写法是 `${ew.customSqlSegment}`、
  `${ew.sqlSegment}`、`${q.params.other}`、`${column}`。
- 该白名单覆盖 `DeviceMapper.xml` 与 `DeviceController` 的数据权限用法；需要动态列/动态表名时改用
  `#{}` 绑定或固定白名单枚举，不得放宽正则。
- 匹配前不做语义推断：`${params.dataScope}` 通过，`${params.dataScope} ${ew.and}` 里的
  `${ew.and}` 仍然报 P0。
- **plain-spring 白名单为空**：该 profile 没有 MyBatis 插值（`${}`），数据范围由
  `DeptScopeSpecification` 在编译期追加条件、逻辑删除由 `@SQLRestriction` 或显式 `del_flag` 承担，
  因此手写 SQL/JPQL 里出现任何 `${...}` 一律按 B09 / P0 处理；本节的三种形式只是 ruoyi-mp 口径。

## 6. 失败处理

| 场景 | 处置 |
|---|---|
| 任一 P0 | `readiness=blocked`，CK3 暂停，按规则给出「改哪个文件、改什么、重跑哪个阶段」 |
| 只有 P1 | `readiness=draft`，写进报告与 `9-gap-analysis.md`，不暂停 |
| 只有 P2 | `readiness=ready`（无 draft 端点且无未评估占位时），P2 只做提示 |
| 存在 `未评估（证据不可用）` / `未评估（单模块模式）` P2 占位 | `readiness=draft`；占位仍计入 `counts.P2`，但不得判 `ready`（见 §7 边界） |
| 存在 `confidence: "draft"` 端点 | 至多 `draft`，即使无 P0/P1；报告写明「契约存在 draft 端点」 |
| 机械脚本报 usage error（exit 2） | 终止本阶段：修正路径或重新生成对应 `temp/` 事实后重跑，不跳过规则 |
| `temp/` 事实缺失 | 终止，要求重跑对应阶段；不基于缺键事实做语义判断 |
| 用户选择「强制继续」 | `readiness` 保持 `blocked` 不动，只在 `9-gap-analysis.md` 记录用户决定与影响面 |
| 重跑 | 覆盖 `temp/backend-validation-report.json`；同一输入同一份报告（排序稳定） |

## 7. 边界

- 不连接数据库、不执行任何 SQL、不启动服务；DDL / SQL / Mapper XML 只作为文本判断。
- 不读 `.env`、密钥、凭据；不把 PRD、设计图、接口文档上传到任何第三方。
- 不改写 `temp/` 事实、不改写模块指南正文；修复建议只写进报告与会话，由对应阶段重跑生效。
- 不发明规则、不升降级 finding、不把 P0 折算成 P1；未在 B01-B25 内的观察写进报告附注，不占规则号。
  唯一显式例外是「未评估」：`未评估（证据不可用）` / `未评估（单模块模式）` 记 `P2` 占位并压 readiness 至
  `draft`，这不是把规则降级，而是证据不足、规则未被评估。
- 输出路径相对 `outputDir`；报告中不出现机器绝对路径；除元数据外不写时间戳。
