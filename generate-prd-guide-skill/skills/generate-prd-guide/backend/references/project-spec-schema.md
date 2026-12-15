# 项目事实 schema（project-spec）

`temp/project-spec.json` 的权威定义，也是全技能唯一的**项目级需求事实**：模块边界、实体归属、
共享项、缺口都在这里定稿。生产者是 Project Planner（[project-planner](../agents/project-planner.md)），
它覆写 Spec Loader（[spec-loader](../agents/spec-loader.md)）写下的候选初稿；从 `projectSpecPath`
启动时输入已是最终文件，Project Planner 只复核、不重算 `source`（见 §2.1.2）。消费者是后续所有阶段
（契约、数据模型、模块索引、校验）。

- 事实只能来自 `temp/prd.normalized.md`（抽取口径见 [spec-extraction](./spec-extraction.md)）、
  显式输入的 `moduleMapPath` / `featureSpecDir`，或从 `projectSpecPath` 启动时已定稿的本文件
  （原样保留，不重算）；没有来源的事实写进 `gaps`，不发明。
- 路径一律相对当前工作目录或 `outputDir`；不得出现机器绝对路径。
- 本文件不含时间戳字段；重跑结果只由输入决定。

## 1. 完整示例

```json
{
  "schemaVersion": "1.0",
  "projectName": "智慧园区",
  "source": { "prdPath": "docs/prd.md", "normalizedPath": "temp/prd.normalized.md", "conversionReport": "temp/prd-conversion-report.json" },
  "modules": [
    {
      "moduleId": "device",
      "moduleName": "设备管理",
      "prdChapters": ["2"],
      "discovery": { "method": "heading", "confidence": "high" },
      "pages": ["园区设备列表页"],
      "entities": ["Device"],
      "dictionaries": ["device_status"],
      "permissions": [],
      "dependsOn": ["system"]
    }
  ],
  "shared": { "entities": ["SysUser", "SysDept"], "dictionaries": [], "permissions": ["system:dict:list"], "endpoints": [] },
  "gaps": []
}
```

## 2. 顶层键

| 键 | 类型 | 必填 | 规则 |
|---|---|---|---|
| `schemaVersion` | string | 是 | 固定 `"1.0"`；兼容规则见 §7 |
| `projectName` | string \| null | 是 | 取参数 `projectName`，缺省取 PRD 一级标题；两者都缺时写 `null` 并记一条 `low-confidence` gap，不猜测 |
| `source` | object | 是 | 固定三键 `prdPath`、`normalizedPath`、`conversionReport`（值可为 `null`），见 §2.1 |
| `modules` | array | 是 | 模块记录数组，键集固定，见 §3；允许空数组（此时必须有 `empty-module` gap） |
| `shared` | object | 是 | 固定四键 `entities`、`dictionaries`、`permissions`、`endpoints`，见 §4 |
| `gaps` | array | 是 | 缺口数组，键集固定，见 §5；无缺口写 `[]` |

- 除上述六键外不得新增顶层键；消费方忽略未知键，但生产方不靠「多写键」表达状态。
- 每个模块的可核对性：`prdChapters`、`pages`、`entities` 至少要有一项能指回 PRD 章节；
  否则该模块降级为 `gaps`（见 §3 的置信度规则）。projectSpec 启动且没有 PRD 证据时，按 §2.1.2
  处理：`pages` / `entities` 至少有一项即视为可核对，缺的是 PRD 章节号而不是模块本身。

### 2.1 `source`：两种启动形状与映射

项目有两种启动形状，Project Planner 按输入判断走哪一种，不混用：

| 启动形状 | 触发条件 | `source` 的处理 |
|---|---|---|
| PRD 形状 | 使用了 `prdPath`，Spec Loader 写事实初稿 | 由初稿映射为三键（§2.1.1） |
| projectSpec 形状 | 只给 `projectSpecPath`，输入已是最终 project-spec | 原样保留，不重新映射（§2.1.2） |

#### 2.1.1 PRD 形状的映射

Project Planner 读到的初稿 `source` 形状是 `{type, ref, normalized, conversionReport, chars}`，
写出的最终 `source` 只保留三个键：

| 初稿键 | 最终键 | 处理 |
|---|---|---|
| `ref` | `prdPath` | 原样搬运；初稿写的是 PRD 路径或文件名 |
| `normalized` | `normalizedPath` | 原样搬运；恒指向 `temp/prd.normalized.md` |
| `conversionReport` | `conversionReport` | 原样搬运；恒指向 `temp/prd-conversion-report.json` |
| `type` | — | 丢弃：最终 schema 不区分 `prd` / `spec`，来源只在 CK0 说明 |
| `chars` | — | 丢弃：体积与转换质量属于转换报告，不属于项目事实 |

- `source` 缺失或三键任一缺失 → 终止，要求重跑 Spec Loader；不靠路径猜来源。
- 值保持相对路径；初稿若给出的是绝对路径（脚本兜底时只写文件名），只保留文件名部分。

#### 2.1.2 projectSpec 形状：已定稿，不重新映射

Project Planner 收到的是已经定稿的 `source`，对象已含 `prdPath` / `normalizedPath` /
`conversionReport` 三键时**原样复制**：不改键名、不补 `type`/`chars`、不把 `null` 改成路径、
不按 PRD 形状重算。Spec Loader 已把该文件逐字节落到 `temp/project-spec.json`，本阶段只复核。

- `source.normalizedPath` 与 `source.conversionReport` 可以为 `null`：项目从 `projectSpecPath`
  启动且没有 PRD 时就是这样；`prdPath` 未知时同样可以为 `null`。
- `null` 的含义是「没有 PRD 证据可用」，**不是**「尚未生成」。
- 消费方规则（按启动模式区分，判定依据**只有**「本次运行是否使用了 `prdPath`」，不看
  `source.normalizedPath` 是否为 `null`）：
  - **projectSpec 模式**（未使用 `prdPath`）：`normalizedPath` 为 `null` 或指向的文件不存在时，
    下游阶段（Project Planner、Data Model Designer、Validator 等）**不得终止**；本来会从 PRD
    取的事实改记 `low-confidence` gap 或 `[待确认]`，受影响模块的 `discovery.confidence` 最多
    `medium`。**Validator 例外**：依赖 PRD 原文的校验规则不写进 `gaps`，而是记
    `未评估（证据不可用）` 的 `P2` 占位 finding，并把 readiness 至多压到 `draft`
    （见 [validator](../agents/validator.md) 的「就绪度」）。
  - **PRD 模式**（使用了 `prdPath`）：`temp/prd.normalized.md` 缺失或不可读 → **终止**，提示检查
    `outputDir/temp` 或重跑 Spec Loader；不得降级为 `low-confidence`/`[待确认]` 继续。
  与 `agents/project-planner.md`、`agents/data-model-designer.md`、`agents/validator.md` 的同一规则一致。
- `source` 仍必须包含全部三个键（值为 `null` 也算齐全）；缺键才终止。

```json
{
  "prdPath": null,
  "normalizedPath": null,
  "conversionReport": null
}
```

## 3. 模块记录

每条记录**恰好**这九个键，不多不少：

| 键 | 类型 | 规则 |
|---|---|---|
| `moduleId` | string | 小写英文短横线（如 `device`、`visitor-access`），项目内唯一；由业务域标题翻译或 profile 术语表得出；冲突时加后缀并在 CK0 说明，同时记 `conflict` gap |
| `moduleName` | string | PRD 原文模块名，不翻译、不缩写 |
| `prdChapters` | string[] | 章节号字符串（如 `"2"`、`"5.2"`、`"5.2.1"`），去重后按出现顺序；允许空数组，但必须在 CK0 标注「章节缺失」，不编造章节号 |
| `discovery` | object | 固定两键 `method`、`confidence`，取值见下表 |
| `pages` | string[] | 页面/菜单/弹窗名，去重。**PRD 原文优先**并保持 PRD 出现顺序；CK0 用户确认的设计说明候选**追加在 PRD 页面之后**，按 CK0 展示顺序排列（保持确定性），且必须在 CK0 注明来源（如 `designPath` 或章节定位），不得把设计候选说成 PRD 原文 |
| `entities` | string[] | **本模块拥有**的表/实体名（PascalCase，如 `Device`）；归属规则见 §4.1 |
| `dictionaries` | string[] | 本模块使用的 `dictCode`；跨模块共用的同时出现在 `shared.dictionaries` |
| `permissions` | string[] | 权限点字符串，形如 `{module}:{entity}:{action}`（与 profile 一致，见 [ruoyi-mp profile](./stacks/ruoyi-mp.md)） |
| `dependsOn` | string[] | 依赖的模块 `moduleId`；只写模块，不写 `shared`，不含自身 |

`discovery.method` 取值（与设计 §9.1 的发现优先级一一对应）：

| 值 | 含义 |
|---|---|
| `moduleMap` | 来自 `moduleMapPath` 的显式映射 |
| `heading` | 来自 PRD 一级/二级业务域标题 |
| `numbered-chapter` | 来自编号章节中重复出现的功能组 |
| `menu-route` | 来自菜单/路由结构描述 |
| `page-cluster` | 来自页面清单聚类 |

`discovery.confidence` 取值 `high` / `medium` / `low`，但 **`low` 不允许出现在 `modules` 里**：
低置信度候选改为 `gaps` 的 `low-confidence` 条目。该枚举保留 `low` 只为向下游说明这一约束。

- 权限点允许由 profile 推导，但 schema 没有 `suggested` 槽位，所以推导项必须在 CK0 单列声明来源；
  不得把它说成 PRD 原文。
- `dependsOn` 成环不在这里消除：事实照写，另记 `conflict` gap 并在 CK0 提示；成环的 P0 判定
  由校验阶段的 B20 负责。

## 4. 共享项

`shared` 固定四键，全部是字符串数组，语义与模块记录里的同名字段一致：

| 键 | 内容 |
|---|---|
| `entities` | 被复用的**平台已有**实体（如 `SysUser`、`SysDept`、`SysRole`、`SysDictType`、`SysDictData`、`SysFile`、`SysLog`） |
| `dictionaries` | 跨模块共用的 `dictCode` |
| `permissions` | 通用权限点（如 `system:dict:list`、`system:file:upload`） |
| `endpoints` | 公共接口**候选**，字符串形如 `GET /system/dict/data/type/{dictType}`；只是候选，不是契约承诺，最终由契约阶段裁定 |

默认进 `shared` 的是：用户、部门、角色、字典、附件、日志（对应 `sys_user`、`sys_dept`、`sys_role`、
`sys_dict_*`、`sys_file`、`sys_log` 一类平台表）。判断依据是「是否已被平台实现并可被多模块复用」，
而不是「是否被多个模块提到」。

### 4.1 实体归属（重要）

- 一条新表只出现在它**唯一 owner module** 的 `entities` 里；`shared.entities` 只列被复用的平台实体，
  不列任何新业务表。
- 即使一张新表被多个模块读写，也只由 owner module 声明一次；其它模块通过 `dependsOn` 引用该模块，
  不复制表名、不重复建表（重复即 B17 P0）。
- 一个实体名不得同时出现在两个模块的 `entities` 里，也不得同时出现在 `shared.entities` 与某个模块的
  `entities` 里。
- 归属判据顺序：建表章节所在的业务域 → 该表写操作最多的模块 → 无法判定则不进任何 `entities`，
  记 `unassigned` gap 交 CK0 确认。

## 5. `gaps`

`gaps` 条目键集固定：四个必有键 `{type, detail, moduleId, source}`，加两个可选键 `pageId`、`field`。
可选键在未知时省略或写 `null`，不得用 `""`、`"unknown"` 之类的占位值。

| 键 | 类型 | 规则 |
|---|---|---|
| `type` | string | 四选一：`low-confidence` / `unassigned` / `empty-module` / `conflict` |
| `detail` | string | 可直接展示的中文说明：缺什么、为什么缺、需要谁确认；不得为空字符串 |
| `moduleId` | string \| null | 能归属时写模块 `moduleId`；未知写 `null` |
| `source` | string | 发现该缺口的输入侧：`prd` / `feature-spec` / `module-map` / `spec-loader` / `design`；可带冒号定位（如 `prd:5.2`）。不得为 `null` |
| `pageId` | string \| null（可选） | 缺口落在某页面时写页面标识（取自 feature-spec 的 `pageId` 或 CK0 的页面名），否则省略或 `null` |
| `field` | string \| null（可选） | 缺口落在某字段时写字段名或事实槽位名（如 `pages`；设计说明候选缺口也用它），有 PRD `label` 时优先写中文名原文，否则省略或 `null` |

`type` 判定：

| 值 | 何时使用 |
|---|---|
| `low-confidence` | 事实只能低置信度读出（图示、含糊措辞、压平表格），或缺失值需要人确认（枚举、阈值、默认值） |
| `unassigned` | 页面/端点/字段有证据但无法归属到任何模块 |
| `empty-module` | 模块候选成立但内容为空（无页面、无实体、无章节），或整份 PRD 抽不出模块 |
| `conflict` | 两处证据互相矛盾（PRD 内部、PRD 与 feature-spec、模块依赖成环、`moduleId` 撞名） |

```json
[
  {
    "type": "low-confidence",
    "detail": "PRD 5.2 只写「设备有多个状态」，未给枚举值，无法确定 device_status 的取值",
    "moduleId": "device",
    "source": "prd:5.2",
    "pageId": null,
    "field": null
  },
  {
    "type": "unassigned",
    "detail": "「告警中心」页面无对应 PRD 章节，无法归属任何模块",
    "moduleId": null,
    "source": "feature-spec",
    "pageId": "alarm-center",
    "field": null
  }
]
```

- `gaps` **没有** `gapId` 字段：下游（CK0 展示、`9-gap-analysis.md`）按数组顺序编号引用。
  Spec Loader 初稿里的 `gapId`、`topic`、`why`、`neededFrom`、`blocking` 不搬运，
  语义合并进 `detail`（`topic` 与 `why` 合写一句）。
- 低置信度事实**不进** `modules`：只为它记一条 `low-confidence` gap，`source` 写明该事实的来源定位
  （如 `prd:5.2`），交 CK0 由人确认；确认前不写入任何模块记录（含 `entities`，因而也不进下游 DDL）。
- 模块级 `discovery.confidence` 只取 `high` / `medium`（约束见 §3）。达到 `medium` 的事实照常写入
  `modules`，不因「仍需人工确认」而丢弃或降级。

## 6. 写入纪律

- 覆写 `temp/project-spec.json`：先整份组装，成功后一次落盘，避免半截文件。
- 确定性排序：`modules` 按首个 `prdChapters` 分段数值升序，无章节的排最后，再按 `moduleId`；
  `pages` 保留 PRD 顺序；`entities`、`dictionaries`、`permissions`、`dependsOn`、`shared.*`
  按码点升序去重；`gaps` 按 `low-confidence` → `unassigned` → `empty-module` → `conflict`，
  同类按 `moduleId`（`null` 最后）、再按 `detail` 排序。
- UTF-8、LF、末尾换行、两空格缩进；不写时间戳、不写生成命令。
- 重跑覆盖同名文件；不修改 `temp/prd.normalized.md` 与转换报告。

## 7. 兼容与演进

- 消费方按 `schemaVersion` **主版本 1** 读取：`1.0`、`1.x` 可直接读；`2.x` 视为不兼容并终止。
- 消费方读取前校验六个顶层键齐全；缺任一即终止，提示重跑 Project Planner，不做猜测补全。
- `source` 三键齐全、值为 `null` 是**合法**事实（见 §2.1.2）；只有缺键才终止。
- 新增可选键算 minor；改语义、删键、改键类型算 major。
- 消费方忽略未知键与未知 `gaps[].type`（未知类型按 `low-confidence` 展示，不静默丢弃）。
