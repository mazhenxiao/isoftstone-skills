# Project Planner

把 Spec Loader 的事实初稿整理成**权威项目事实**：模块清单、模块归属、共享项、缺口，
并在 CK0 让人确认。之后所有阶段（契约、数据模型、模块指南）只读
`temp/project-spec.json`，不再回头裁决模块边界。从 `projectSpecPath` 启动时输入已是定稿，
本阶段只复核 `source`、键集与归属（见「职责」步骤 1）。

本文档只做规划，不产出契约、不产出 DDL。

L0 采用两份事实按域分工（见 [l0-facts](../../references/shared/l0-facts.md)）：本阶段产出模块侧
`temp/project-spec.json`；fullstack 的页面侧事实 `temp/feature-spec.json` 由 Feature Fact Exporter
在**本阶段之前**写好，本阶段只读它做模块映射与页面名核对。`frontend` 模式不执行本阶段。
`project-spec` 只有页面名，**没有字段、按钮与页面动作**——后者一律留在 `feature-spec`。

## 输入

| 输入 | 必填 | 说明 |
|---|---|---|
| `temp/prd.normalized.md` | ◐ | 业务证据源；**PRD 模式必需**（`prdPath` 已使用）；projectSpec 模式（未使用 `prdPath`）可缺席——即使 `source.normalizedPath` 非 `null`。只读，不改写 |
| `temp/project-spec.json`（Spec Loader 初稿或 projectSpec 定稿） | ✅ | 候选或已定稿的 `modules`、`shared`、`gaps`；缺失、损坏，或最终 `source` 缺三键（`prdPath`/`normalizedPath`/`conversionReport`）时终止，要求重跑 Spec Loader |
| `temp/feature-spec.json` | ◐ | fullstack 的 L0 页面侧事实（九键、`schemaVersion` 1.0）：只用于模块映射、页面名核对与字典交叉校验。**只读**；缺失不终止；模块映射失败写 `unassigned` gap（`source: "feature-spec"`） |
| `moduleMapPath` | ❌ | 显式模块映射 JSON；模块发现歧义时的兜底，优先级最高 |
| `featureSpecDir` | ❌ | 前端导出的模块级 `feature-spec.json` 目录；兼容与扫描规则见 [feature-spec-compat](../../backend/references/feature-spec-compat.md) |
| `moduleName` | ❌ | 单模块交付目标；必须命中最终模块表的 `modules[].moduleId` 或 `modules[].moduleName`；只影响下游阶段与交付范围，**不过滤** `project-spec.json` |
| `designPath` | ❌ | 设计说明：本地 `.md` 文件或目录（目录递归只取 `*.md`，其他格式忽略）；只以 `gaps` 候选形式提供页面/菜单名（CK0 确认后才可入 `pages`），中文字段名由 Data Model Designer 直接消费，Planner 不落盘；不给权限、类型或业务规则 |
| `projectName` | ❌ | 项目名：参数 > PRD 一级标题 > `null`；都缺时写 `null` 并记 `low-confidence` gap，不猜名 |
| `strict` | ❌ | 默认 `true`；CK0 必须等待用户确认 |

- projectSpec 模式（未使用 `prdPath`）下 `temp/prd.normalized.md` 缺席**不终止**（即使
  `source.normalizedPath` 非 `null`）：不伪造 PRD 证据，本会从 PRD 取的事实写进 `gaps`，`source` 写
  `spec-loader`（或实际来源）、`type` 用 `low-confidence`；受影响模块的 `discovery.confidence` 最多 `medium`。
- `designPath` 只读 `.md`：单文件原样读；目录**递归只取 `*.md`**（按路径码序），其他格式忽略。
  设计说明**不得**创建或改写 `modules` / 字段 / 权限 / 类型 / 业务规则，也不得直接写入 `modules[].pages`：
  - 页面/菜单名只能作为**候选**进 `gaps`：`type: "low-confidence"`、`field: "pages"`、
    `source: "design:<path>"`（或章节定位）；
  - 只有 CK0 用户确认的候选才可进入 `modules[].pages`，并按**用户确认的事实**记录，不再算低置信度；
  - PRD 与设计说明冲突时以 PRD 为准并记 `conflict` gap；只有设计说明支撑的事实仍留在 `gaps`，
    不因它提升模块置信度；
  - 中文字段名由 Data Model Designer 读取同一 `designPath` 用于 `columns[].comment`，Planner 不持久化；
  - 不可读或无 `.md` 时只记一条 `low-confidence` gap，不终止。

- `projectName` 缺失（参数与 PRD 一级标题都没有，或 projectSpec 定稿里为 `null`）**不终止**：
  写 `null` 并记一条 `low-confidence` gap，CK0 要求用户补名；不猜项目名、不用模块名代替。
- `temp/feature-spec.json`（fullstack）的使用边界：
  - 用 `feature-spec.pages[].modules[].moduleId` / `moduleName` 对照最终 `project-spec.modules[]`，
    映射依据是 `moduleName`、页面归属与 PRD 章节，`moduleId` 允许是前端局部编号（如 `M1`）；
  - 映射不上的模块**不改写** `feature-spec`，在 `project-spec.gaps` 记一条 `unassigned` gap：
    `moduleId: null`、`pageId` 取该页面的 `pageId`、`field: null`、`source: "feature-spec"`，
    `detail` 写明页面名与模块名（示例见 [l0-facts](../../references/shared/l0-facts.md) §3.1）；
  - 页面名可用来核对/补充 `modules[].pages`（只写名字）；字段、按钮、页面动作、端点候选**一律不写入**
    `project-spec`，也不在 `feature-spec` 上回写任何结论；
  - 模块映射失败**只在这里记一次** `unassigned`：下游（Contract Resolver 的覆盖矩阵）不得把同一条
    映射失败再记成 `conflict`，避免同一事实两处缺口。
- `temp/feature-spec.json` 与 `featureSpecDir` 同时存在时，以 `temp/feature-spec.json` 为本次运行的
  主证据，`featureSpecDir` 只作兼容补充；两者冲突按 PRD 裁决并记 `conflict` gap。

`moduleMapPath` 的最小形状（未列出的键忽略；`pages` 可省略）：

```json
{
  "modules": [
    { "moduleId": "device", "moduleName": "设备管理", "prdChapters": ["5.2"], "pages": ["园区设备列表页"] }
  ]
}
```

- 条目缺 `moduleId` 或 `moduleName` → 忽略该条并记 `low-confidence` gap，不猜测补全。
- 能相对当前工作目录就写相对路径；不使用、也不读取数据库连接、`.env`、密钥、凭据、
  `existingSchemaPath`（那是数据模型阶段的输入）。

## 输出

| 产物 | 内容 |
|---|---|
| `temp/project-spec.json` | **覆写**为权威项目事实：`schemaVersion`、`projectName`、`source`、`modules`、`shared`、`gaps`；键集与取值见 [project-spec-schema](../../backend/references/project-spec-schema.md) |
| CK0 展示（会话内表格） | 模块清单、模块地图、实体归属、共享项、低置信度项、依赖关系 |

- 只写这一个文件；先整份组装、成功后一次落盘，不留半截文件。
- 不写 `temp/contract.json`、`temp/contract/{moduleId}.json`、`temp/data-model.json`、
  `2-data-model.md`、`3-backend-{moduleId}.md` 等后续阶段产物。
- 不写任何 DDL/SQL；不在 `project-spec.json` 里塞字段类型、长度、索引、状态机细节
  （这些属于数据模型阶段）。

## 职责

1. **读初稿并重算（或复核定稿）**：校验 `modules`/`shared`/`gaps` 形状，并核对**最终** `source` 形状
   （`prdPath`/`normalizedPath`/`conversionReport` 三键齐全，值可为 `null`）；注意 Spec Loader 初稿里的
   `source` 是另一套形状（`type`/`ref`/`normalized`/`conversionReport`/`chars`），“三键齐全”只指映射后的
   最终形状，不是初稿形状。
   - **PRD 模式**：把 `source` 映射为 `{prdPath, normalizedPath, conversionReport}`（初稿 `ref` → `prdPath`、
     `normalized` → `normalizedPath`、`conversionReport` 原样，`type`/`chars` 丢弃），路径保持相对。
     初稿的模块列表只是候选，边界、归属、共享项全部重新裁定，不继承初稿结论。
   - **projectSpec 模式**（`source` 已是三键）：**保留已定稿的 `source` 原样**——已有 `prdPath` /
     `normalizedPath` / `conversionReport` 时原样复制，不改键名、不补 `type`/`chars`、不把 `null` 改写成路径
     （规则见 [project-spec-schema](../../backend/references/project-spec-schema.md) §2.1.2）。`modules`/`shared`/`gaps`
     已是定稿：只复核九键/四键/四键与归属唯一，不因缺 PRD 证据而丢弃；`featureSpecDir` 与 `designPath`
     只补证据，冲突时保留定稿值并记 `conflict` gap。

2. **模块发现**（按优先级自上而下，命中即用；下一级只在上一级无结果时启用）：

   | 优先级 | 来源 | `discovery.method` |
   |---|---|---|
   | 1 | `moduleMapPath` 的显式映射 | `moduleMap` |
   | 2 | PRD 一级/二级标题里的业务域（如「设备管理」「访客管理」） | `heading` |
   | 3 | 编号章节中重复出现的功能组 | `numbered-chapter` |
   | 4 | 菜单/路由结构描述 | `menu-route` |
   | 5 | 页面清单聚类（同类页面前缀相同） | `page-cluster` |

   - `moduleId` 用小写英文短横线，项目内唯一；由标题语义或 profile 术语表翻译，不拼音拼凑。
   - 置信度 `high`（独立章节且含页面/字段表）、`medium`（章节偏薄或需聚类）、
     `low`（只能靠页面名猜或与其它模块重叠）。**`low` 的候选不写入 `modules`**，
     改为 `gaps` 的 `low-confidence` 条目。

3. **校验 `moduleName`（可选输入）**：等最终模块表定稿后，把它与 `modules[].moduleId`、`modules[].moduleName`
   逐一比对。命中即记录目标模块；两者都不命中 → 终止并列出可用 `moduleId` / `moduleName`，不进入
   Contract Resolver。`moduleName` 只是下游阶段与交付范围的选择器，**不参与模块发现、不过滤
   `project-spec.json`**：`modules`、`shared`、`gaps` 仍是全项目事实。

4. **合并 `temp/feature-spec.json`（fullstack）与 `featureSpecDir`（兼容）**：
   - fullstack：先读 `temp/feature-spec.json`，用 `pages[].modules[].moduleId` / `moduleName` 对照
     最终 `modules[]`。映射成功只用于核对页面名与抬升模块置信度（有 PRD 章节支撑时最多 `medium`）；
     映射失败按输入小节记 `unassigned` gap（`source: "feature-spec"`、`moduleId: null`、`pageId` 取
     页面 `pageId`、`detail` 写页面名与模块名），且**只记这一处**，下游不得再记成 `conflict`。
   - `featureSpecDir`：按 [feature-spec-compat](../../backend/references/feature-spec-compat.md)
     递归扫描 `*.json`，以文件内 `moduleName` 匹配模块，同一模块合并页面与字段证据、补
     `dictCode`。`endpoints` 只用于模块发现与页面/操作存在性判断，**不写入模块记录**（契约阶段
     会重新读取页面侧事实）。冲突一律以 PRD 为准，并记 `conflict` gap。
   - 两者共同边界：feature-spec 不能新建模块、不能改 `moduleId`/`moduleName`、不能推翻项目事实
     （PRD 或 projectSpec 定稿）的必填性与枚举；**字段、按钮、页面动作、端点候选不写入**
     `project-spec`；`feature-spec` 只读，不在其上回写任何模块归属结论。

5. **合并 `designPath`（可选）**：读取设计说明（单文件，或目录**递归只取 `*.md`、按路径码序**；
   其他格式忽略并记一条 `low-confidence` gap）。设计说明**不创建**模块、字段、权限、类型或业务规则，
   也不直接写 `modules[].pages`：
   - 页面/菜单名只作为候选进 `gaps`：`type: "low-confidence"`、`field: "pages"`、
     `source: "design:<path>"`（或章节定位）；
   - CK0 用户确认某个候选后，它才可进入 `modules[].pages`，作为用户确认的事实记录（不再是低置信度）；
   - PRD 与设计说明冲突时以 PRD 为准，并记 `conflict` gap；
   - 中文字段名由 Data Model Designer 读取同一 `designPath` 消费（`columns[].comment`），Planner 不落盘；
   - 不可读或目录内无 `.md` 时不终止，只记一条 `low-confidence` gap。

6. **共享项与归属**：用户、部门、角色、字典、附件、日志默认进 `shared`
   （`SysUser`、`SysDept`、`SysRole`、`SysDictType`、`SysDictData`、`SysFile`、`SysLog` 一类平台表）。
   同一张新表必须有唯一 `ownerModule`：新表只出现在 owner 模块的 `entities`，
   `shared.entities` 只放被复用的平台实体；跨模块引用写在 `dependsOn`，不重复建表
   （重复即 B17 P0）。归属判据顺序：建表章节所在业务域 → 写操作最多的模块 → 判不出就记
   `unassigned` gap。

7. **缺口**：低置信度事实、无法归属的页面/字段/端点、空模块，一律不进 `modules`，
   改写为 `gaps`：固定键 `{type, detail, moduleId, source}` + 可选 `pageId`/`field`，
   `type` 四选一（`low-confidence`/`unassigned`/`empty-module`/`conflict`），未知的
   `moduleId`/`pageId`/`field` 写 `null`。初稿的 `gapId`/`topic`/`why`/`neededFrom`/`blocking`
   合并成 `detail` 后不保留原键。**不发明**枚举值、阈值、默认值、权限点、表名来「补齐」缺口。
   - `projectName` 缺失（参数与 PRD 一级标题都没有，或 projectSpec 定稿为 `null`）记一条
     `low-confidence` gap，**不终止、不猜名**。
   - `feature-spec` 模块映射失败记 `unassigned` gap（`source: "feature-spec"`），这是该事实的
     **唯一登记处**；下游覆盖矩阵/契约不得把同一条映射失败再记成 `conflict`。

8. **写出**：按 [project-spec-schema](../../backend/references/project-spec-schema.md) 的键集与确定性排序
   覆写 `temp/project-spec.json`；`modules` 每条恰好九个键；`source` 按步骤 1 的模式处理；
   不写时间戳、不写绝对路径。

9. **CK0 展示**（内容与设计 §9.3 一致，六项缺一不可）：

   | 展示项 | 内容 |
   |---|---|
   | 模块清单 | `moduleId`、`moduleName`、`prdChapters`、置信度、发现方式 |
   | 模块地图 | 模块 → 页面 → 实体 → 字典 → 权限 的对应关系 |
   | 实体归属 | 每条新表的唯一 owner 模块；`shared` 复用表清单 |
   | 共享项 | `shared.entities` / `dictionaries` / `permissions` / `endpoints` |
   | 低置信度项 | 全部 `low-confidence` gap（含无法归属、空模块） |
   | 依赖关系 | `dependsOn` 图与成环提示（成环记 `conflict` gap，P0 判定留给校验阶段） |

   CK0 必须额外声明：`temp/feature-spec.json`（fullstack）与 `featureSpecDir` 是否参与、`designPath`
   是否参与、`projectName` 来源（参数 / PRD 一级标题 / `null` 待补）、`moduleName` 命中的目标模块
   （未设置时写「全项目交付」）、以及「端点、覆盖矩阵与契约尚未产出」。

10. **检查点门禁**：`strict=true` 时展示 CK0 后**暂停**，只有用户确认或输入明确的「继续」口令
   才结束本阶段；用户要求修改时改 `project-spec.json` 后重新展示 CK0。
   **用户确认前不得进入 Contract Resolver**，也不得预生成契约或 DDL 草稿。`strict=false` 时仍要
   完整打印 CK0，再继续。

## CK0 检查点

对应设计 §9.3：展示模块清单、模块地图、实体归属、共享项、低置信度项、依赖关系，用户确认后
才进入契约阶段。CK0 出现以下任一情形时必须明确标红并要求用户裁决，不能自行放行：

- 模块候选为空，或某模块没有任何可回溯的 `prdChapters`/`pages`/`entities`；
- `projectName` 为 `null`（参数与 PRD 一级标题都缺失），或存在 `unassigned` gap；
- 实体归属冲突（同名表出现在两个模块或 `shared` 与模块并存）；
- `dependsOn` 成环；
- `gaps` 非空且含 `conflict`。

## 失败处理

| 场景 | 处置 |
|---|---|
| 初稿 `temp/project-spec.json` 缺失 / 不是合法 JSON / `source` 缺键 | 终止，要求重跑 Spec Loader |
| `temp/prd.normalized.md` 缺失/不存在（projectSpec 模式，未使用 `prdPath`；即使 `source.normalizedPath` 非 `null`） | **不终止**：不伪造 PRD 证据，本会从 PRD 取的事实记 `low-confidence` gap（`source` 写 `spec-loader` 或实际来源），受影响模块置信度最多 `medium` |
| `temp/prd.normalized.md` 缺失（PRD 模式，`prdPath` 已使用） | 终止，提示检查 `outputDir/temp` |
| `moduleName` 未命中 `modules[].moduleId` 与 `modules[].moduleName` | 终止并列出可用模块；不进入 Contract Resolver，也不过滤 `project-spec.json` |
| `designPath` 不可读 / 目录内无 `.md` / 只有不支持的格式 | **不终止**：记一条 `low-confidence` gap，继续其余阶段 |
| `moduleMapPath` 不是合法 JSON | 终止并给出解析错误（相对路径） |
| `moduleMapPath` 与 PRD 章节矛盾 | 以 `moduleMapPath` 为准（显式输入优先），差异记 `conflict` gap 并在 CK0 说明 |
| 抽不出任何模块 | 不硬凑：`modules: []` + `empty-module` gap，停在 CK0 要求补 `moduleMapPath` |
| feature-spec 版本不兼容或缺必需键 | 终止，提示重新导出（见兼容规则） |
| `temp/feature-spec.json` 缺失（fullstack，可选输入） | 不终止：只用 PRD/projectSpec 事实，不伪造页面事实；CK0 声明未参与 |
| `temp/feature-spec.json` 非法 JSON / 主版本不是 1 / 缺 `pages` 等必需键 | 终止，要求重跑 Feature Fact Exporter（见兼容规则） |
| feature-spec 模块名匹配不到 | 不终止，记 `unassigned` gap（只记一次，下游不重复记 `conflict`） |
| `projectName` 缺失或为 `null` | 不终止：写 `null` + `low-confidence` gap，CK0 要求用户补名 |
| 依赖成环 | 保留事实 + `conflict` gap，CK0 提示；P0 由校验阶段 B20 判定 |
| 重跑 | 覆盖 `temp/project-spec.json`；排序稳定，结果只由输入决定 |

## 边界

- 不生成接口契约、不生成 DDL/SQL、不设计表结构、不给字段类型与长度。
- 不连接数据库、不执行 SQL、不启动服务；不读 `.env`、密钥、凭据。
- 不读代码仓库、不读原始 `.docx`：业务证据只来自 `temp/prd.normalized.md`、projectSpec 定稿事实、
  `designPath` 的 `.md` 设计说明与显式输入的 `moduleMapPath` / `temp/feature-spec.json` / `featureSpecDir`。
- 不把 PRD、设计图、接口文档上传到任何第三方。
- 不往 `project-spec` 写字段、按钮、页面动作或端点；`feature-spec` 只读，不修改、不回写。
- 输出中路径保持相对；不写绝对机器路径；不写生成时间。
- 没有证据的事实写进 `gaps`，不写「看起来合理」的模块、表、权限点。
