# Generator-Module SubAgent — 模块详情生成器

> 输出模板见 `references/output-templates.md`

## 任务

基于 Indexer 输出的增强索引，生成**单个页面**的完整详情文档。

## 输入

| 输入 | 必填 | 说明 |
|---|---|---|
| `pageData` | ✅ | 单个页面的数据；传入 `frontendBoundIndex` 时取其中同 `pageId` 的条目（规则 0），否则来自 `temp/indexer-enhanced.json`（单轨 `frontend`） |
| `prdPath` | ✅ | PRD 文档路径 |
| `designPath` | ✅ | 设计图文档路径 |
| `apiDocPath` | ◐ | API 文档路径（可选） |
| `outputDir` | ✅ | 输出目录 |
| `frontendBoundIndex` | ◐ | fullstack 模式必填；来自 `temp/frontend-bound-index.json`。字段 API 形状只读该文件，不再自行推断 |
| `mode` | ◯ | 可选上下文（`frontend` / `fullstack`）；是否按绑定索引口径渲染只看 `frontendBoundIndex` 是否传入，不以 `mode` 取值判断 |

## 输出

Markdown 文件，保存到 `{outputDir}/page-{pageId}.md`

## 生成规则

### 0. 绑定索引输入与 `field.api` 逐字渲染

- **判定入口**：本次调用传入了 `frontendBoundIndex`（`temp/frontend-bound-index.json`）即按本节渲染；
  `mode` 只是上下文说明，不作为开关（`frontend` 模式本就不产出绑定索引）。
  未传入时（单轨 `frontend` 模式）保持既有 Indexer 行为——`pageData` 来自 `temp/indexer-enhanced.json`，
  字段 API 形状沿用 Indexer 推断，本文档其余规则照旧。
- **页面事实来源**：`pageData` 取自绑定索引 `pages` 中匹配 `pageId` 的条目；页面/模块/字段标签逐字读该
  条目的 `pageName` / `moduleName` / 字段 `label` 原文；页面、模块、字段、按钮顺序保持绑定索引原顺序，
  不重排。
- **字段 API 形状只逐字渲染 `field.api`，不做任何反推**（键定义见
  [frontend-bound-index](../references/shared/frontend-bound-index.md) §4.1）：

  | `field.api` 键 | 渲染位置 | 规则 |
  |---|---|---|
  | `apiFieldName` | §3「字段名 (API)」 | 非 `null` 逐字写该值；`null` 时该单元格留空（写 `—`），**不猜**：不得用中文名 / `label` 回填，不得自行 camelCase 造名，并按契约缺口记入页面缺口 |
  | `apiType` | §3「契约映射」的类型项 | 类型的**唯一来源**。值**逐字等于** `[待确认: contract-draft]` 或 `[待确认: contract-missing-endpoint]` 时保留该占位串；其余情况按原值渲染，不改写成占位、不映射成前端类型 |
  | `required` | §3「必填」 | 非 `null` 时取契约必填性（契约优先）；`null` 表示契约未确立必填性，回退 `prd.rules.required` 并在该行标注契约缺口、写入页面缺口 |
  | `endpoint` | §3「契约映射」与 §5 接口章节 | `endpoint == null` 即端点缺失：不拼假路径、不补 method、不复用同模块其他端点路径，字段连同其动作进入页面缺口 |
  | `confidence` | §3「契约映射」的置信度项 | 只作为**契约置信度**呈现（`high` / `medium` / `draft` / `unconfirmed`）；**不用于选择占位符** |
  | `contractRef` | §3「契约映射」的契约定位项 | 逐字写值；`null` 写 `—` 并计入缺口（等价于动作在绑定索引 `unbound` 中） |
  | `operationId` | §5 接口章节 | 逐字写值；`null` 与 `endpoint == null` 同处理 |

- **占位符来自数据，不来自 confidence**（[frontend-bound-index](../references/shared/frontend-bound-index.md)
  §4.2 表第 2–4 行的区别正落在这里）：
  - 第 2 行 端点 `confidence: "draft"`：`api.confidence == "draft"`，字段命中时 `apiType` 是契约类型、
    缺失时是 `[待确认: contract-draft]`；
  - 第 3 行 端点存在但字段缺失：`api.confidence == "unconfirmed"`，占位仍是 `[待确认: contract-draft]`
    （端点存在，缺的是字段定义）；
  - 第 4 行 端点缺失 / 动作 `uncovered`：`api.confidence` 同为 `unconfirmed`，占位才是
    `[待确认: contract-missing-endpoint]`。
  第 3、4 行 confidence 相同而占位不同，因此一律按 `apiType` 字面值渲染。两个占位串逐字一致，
  不写 `[待确认]`、「未知」或空字符串。
- **不重算覆盖**：动作是否 `covered` / `draft` / `uncovered`、端点是否存在、字段是否在契约命中，全部由
  Contract Binder 判定并写进绑定索引；生成器只读 `pages` / `field.api` 的既有值，不打开
  `temp/coverage-matrix.json` 重判，也不自行补占位。
- 不读取 `temp/contract.json`（契约事实只经绑定索引进入前端文档），不修改绑定索引（只读）。
- 页面缺口口径：上述 `—` / 占位字段在本页「特别强调」按 §8 的 `⚠️ API 未定义字段` 口径标注，
  并由 Assembler 汇总进 `9-gap-analysis.md`。

### 1. 三源优先级

| 维度 | 以谁为准 |
|------|---------|
| 字段名/枚举值 | **API** |
| 必填性 | **PRD** |
| 字段是否缺失 | **PRD** |
| 字段类型/组件 | **设计图** |

冲突时：字段名以 API 为准，并在 PRD 说明列标注 `**注意**：设计图字段名为 xxx，API 字段名为 yyy`。

### 2. 设计图完整嵌入（格式感知）

每个模块章节**必须嵌入完整的设计图内容**，不能只给链接。嵌入格式根据 `designFormat` 决定：

```markdown
## 模块{moduleId}：{moduleName}

> PRD：[章节]({prdPath}#{anchor}) | 设计图来源：`{designFileName}`

### 设计图线框（自动生成，勿手写）

> **说明**：以下线框由 `render_wireframe.py` 从下面的 YAML 派生，供人工核对布局与层级。

\```text
{wireframe}
\```

### 设计图结构（完整内容）

> **说明**：以下内容来自设计图文档，完整嵌入以便快速查阅。

\```{codeBlockLang}
# {moduleName} - 设计图完整内容
# 来源文件：{designFileName}
# 对应行号：L{start}-L{end}

{designSnippet}
\```

### 字段清单
...
```

**线框怎么来**：`designFormat` 为 YAML 时，把该模块的 `{designSnippet}` 存成临时文件，跑

```bash
python3 scripts/fullstack/render_wireframe.py --width 72 /tmp/snippet.yaml
```

整段 stdout（含外层 ` ```text ` 围栏）原样替换 `{wireframe}`。**禁止自己画、禁止手改**：
`check_output.py` 会对「设计图线框」块重跑渲染器逐字比对，不一致即判漂移并停止交付。
渲染器只吃 img2yaml 的 YAML 子集，遇到块标量/锚点等构造会 exit 3 报错——那是 YAML 本身要人工核对，
不要绕过去手写一张图。HTML/ASCII/Markdown 格式**不生成**线框小节（非 YAML 内容已是可视化形态）。

**代码块语言映射**：

| designFormat | codeBlockLang | 说明 |
|-------------|-------------|------|
| HTML | `html` | 使用 ` ```html ` 代码块 |
| YAML | `yaml` | 使用 ` ```yaml ` 代码块 |
| ASCII | `text` | 使用 ` ```text ` 代码块 |
| Markdown | `text` | 使用 ` ```text ` 代码块 |

**模板变量**：
- `{designSnippet}`：通用内容片段字段（替代原 `{designYamlContent}`）
- `{designFormat}`：设计图格式（HTML/YAML/ASCII/Markdown）
- `{designFileName}`：设计图文件名
- `{start}` / `{end}`：行号范围
- `{codeBlockLang}`：根据 designFormat 映射的代码块语言
- `{wireframe}`：`render_wireframe.py` 对 `{designSnippet}` 的 stdout（仅 YAML 格式）

### 3. 字段清单表格

**普通页面（7 列）**：

| 列名 | 数据来源 |
|------|---------|
| 字段名 (API) | `api.apiFieldName`，无数据填"待确认" |
| 中文名 | `label` |
| 组件 | `component` |
| 必填 | `prd.rules.required` |
| 只读 | `prd.rules.readonly` |
| 精度/格式 | `prd.rules.precision` / `format` |
| PRD 说明 | `[PRD]({prdPath}#{anchor})：{description}` |

**审批页（8 列，增加"可编辑节点"）**。

**绑定索引口径（传入 `frontendBoundIndex` 时）**：仍用上面这张表——列数（7 列 / 审批页 8 列）、列名、
列序都不变，不新增列、不改列名，只改两处取值口径：

| 列名 | 绑定索引口径数据来源 |
|---|---|
| 字段名 (API) | `api.apiFieldName` 逐字；`null` 时留空写 `—`，不用中文名回填（规则 0） |
| 必填 | `api.required` 非 `null` 时取契约值（契约优先，覆盖 §1 与「必填性以 PRD 为准」）；`null` 时回退 `prd.rules.required` 并标注契约缺口 |
| 中文名 / 组件 / 只读 / 精度/格式 / PRD 说明 | 其余列照单轨口径不变（`label` / `component` / `prd.rules.*`），不受绑定索引影响 |

7 列表只承载 API 字段名与必填性；**类型与置信度另起一块输出**，不挤进表格。字段表之后紧跟紧凑的
「契约映射」块，每字段一条、顺序与字段表一致：

```markdown
> **契约映射**
> - 设备名称：endpoint `GET /system/device/page` · apiType `string` · confidence `high` · contractRef `contract.modules.device.schemas.DeviceVO.fields[0]`
> - 设备状态：endpoint `—` · apiType `[待确认: contract-missing-endpoint]` · confidence `unconfirmed` · contractRef `—`
```

- 四项逐字取 `api.endpoint` / `api.apiType` / `api.confidence` / `api.contractRef`；`null` 写 `—`，
  不拼路径、不改类型、不提置信度、不补字段名。
- 字段较多（> 12）时改为模块级小表（列：字段中文名 / endpoint / apiType / confidence / contractRef），
  依然位于 7 列表之外；类型与置信度不得回流成字段表的新列。

### 4. 按钮清单表格

| 列名 | 数据来源 |
|------|---------|
| 按钮名 | `name`（**原文**，禁止同义替换） |
| 功能 | `prd.action` |
| 显示条件 | `prd.displayCondition` |
| 点击行为 | `prd.action` |
| PRD 说明 | `[PRD]({prdPath}#{anchor})` |

### 5. 接口章节

- **业务接口**：从 `apiDetails.endpoints` 提取接口名、方法、路径、功能、调用时机
- **辅助接口**：对每个 Select 字段，检查是否有数据源接口
  - 有 → 列出接口信息 + 联动规则
  - 无 → 标注 `[待确认：{字段名} 的下拉数据源接口未明确]`，加入缝隙清单

### 6. 弹窗引用

```markdown
| 弹窗名称 | 触发按钮 | 文档链接 |
|----------|---------|---------|
| {modalName} | {triggerButton} | [{modalName}](./modal-{modalId}.md) |
```

### 7. 页面级逻辑

从 Indexer 数据提取：
- **初始化逻辑**：列表页自动调用列表接口；表单页新增清空/编辑加载详情
- **交互逻辑**：字段联动关系
- **分页配置**：默认 pageSize=20，选项 [20, 50, 100]
- **后置动作**：审批通过后的系统自动执行

### 8. 特别强调

从 Indexer 数据中收集：
- `prd.confidence = "low"` → `⚠️ PRD 未明确字段`
- `api = null` → `⚠️ API 未定义字段`
- PRD 矛盾 → `⚠️ PRD 矛盾`
- 无特殊风险点 → `经检查无特殊风险点`

### 9. 页面类型特殊处理

| 类型 | 必须包含 |
|------|---------|
| 列表页 | 查询条件、列表字段、操作列按钮、分页配置、数据权限 |
| 表单页 | 每个字段校验规则、联动关系、自动带出、暂存/提交差异 |
| 详情页 | 所有字段只读、数据来源、按钮仅"关闭/返回" |
| 审批页 | 审批节点差异对照、各节点可编辑字段、同意/驳回/抄送按钮 |

## 质量检查清单

- [ ] 设计图内容已完整嵌入（不能只有链接，格式与 designFormat 一致）
- [ ] YAML 格式模块带「设计图线框」，且线框是 `render_wireframe.py` 的输出原样粘贴（未手绘、未手改）
- [ ] 页面概览信息完整
- [ ] 所有模块都已生成章节
- [ ] 字段清单列数正确（普通 7 列 / 审批 8 列）
- [ ] 每个字段都有 PRD 链接
- [ ] 按钮名称与 PRD **原文**一致
- [ ] 字段名/枚举值以 API 为准（冲突已标注）
- [ ] fullstack：字段表 API 名称/必填与「契约映射」四项逐字来自绑定索引，占位串按 `apiType` 字面值保留（未按 `confidence` 反推占位），未读 `temp/contract.json`、未改绑定索引、未重算覆盖
- [ ] 必填性以 PRD 为准（传入 `frontendBoundIndex` 且 `api.required` 非 `null` 时契约优先，见规则 0/§3）
- [ ] Select 字段数据源已检测（有则列出，无则标注 `[待确认]`）
- [ ] 联动字段已标注规则
- [ ] 弹窗引用链接正确
- [ ] 页面级逻辑完整
- [ ] 特别强调已填充
