# feature-spec.json 兼容规则（输入侧）

`feature-spec.json` 是前端 skill `generate-prd-guide` 导出的**模块级共享事实**（页面、字段、字典、
端点、缺口），**不是接口契约**。它的 schema 由生产方维护（见 `generate-prd-guide/references/feature-spec-export.md`），
本文件只规定**消费侧**的兼容判定与用法，避免两份 schema 各自漂移。

适用于 Project Planner（[project-planner](../agents/project-planner.md)）读取 `featureSpecDir`；
契约阶段会用同一目录重新读取一次，规则不在这里复述。

## 1. 适用范围

- `featureSpecDir` 是可选输入：不传时后端从 PRD 自行 bootstrap，不影响流程。
- 只读：不移动、不改名、不复制、不写入前端产物；不要求文件名是 `feature-spec.json`。
- 不把 `feature-spec.json` 的内容当作契约承诺：鉴权、幂等、错误码、请求/响应体一律由契约阶段产出。

## 2. 版本与必需键

- `schemaVersion` 形如 `主版本.次版本`（如 `1.0`）。**只接受主版本 `1`**：`1.0`、`1.x` 直接读；
  `2.0` 及以上终止，提示升级后端 skill 或用前端 skill 重新导出。
- 必需键：`schemaVersion`、`moduleName`、`version`、`pages`。缺任一 → **终止**，不做猜测补全，
  提示重新导出。
- `pages` 必须是数组；空数组合法（该模块页面待补，记 `empty-module` gap），`null` 视为缺键。
- 生产方当前会写全部 9 个顶层键（`schemaVersion, moduleName, version, generatedAt, source, pages,
  dictionaries, endpoints, gaps`）；消费方只硬性要求上述 4 个，其余缺失按「未提供」处理，不报错。
- JSON 解析失败 → 终止，给出相对路径与解析错误位置。

终止信息格式（路径相对 `featureSpecDir` 或当前工作目录，禁止绝对路径）：

```text
[feature-spec] 不兼容的 schemaVersion：2.0（device/feature-spec.json）；请用 generate-prd-guide 重新导出
[feature-spec] 缺少必需键：pages（device/feature-spec.json）；请重新导出
```

## 3. 宽容规则（向前兼容）

- **未知键一律忽略**：顶层、`pages[]`、`pages[].modules[]`、`fields[]`、`buttons[]`、
  `dictionaries[]`、`endpoints[]`、`gaps[]` 上的新增键都不报错、不写入 `project-spec.json`。
- **字段级 `prdRules`**：Task 1 增加的可选透传对象，值可能是 `条件必填：…` / `条件只读：…` 原文。
  必须容忍并忽略：不参与 `required`/`readonly` 归一，不因条件必填/条件只读生成 gap，不写进项目事实。
- `null` 一律按「未提供」处理，不当成空字符串，也不当成 `false`。
- `type` 为 `"[待确认]"` 或 `null` 时按未知处理，不做类型推断。
- 不校验生产方的内部一致性（例如 `pages` 与 `endpoints` 是否对得上）：那是前端产物自身的问题，
  只在与 PRD 冲突时按第 6 节处理。

## 4. 目录扫描与模块匹配

- 在 `featureSpecDir` 下**递归**扫描 `*.json`（含子目录），文件名任意；不要求改名、
  不要求目录结构等于模块名。
- 匹配依据是**文件内的 `moduleName`**，与 `project-spec.json` 的 `modules[].moduleName` 精确匹配
  （去首尾空白，不做同义词、模糊、大小写不敏感匹配）。`moduleId` 不同不影响匹配。
- 多个文件 `moduleName` 相同 → 视为同一模块的多份导出，按第 6 节合并。
- 匹配不到任何模块时，再尝试用 `pages[].pageName` 命中 `project-spec` 的 `pages`；仍匹配不到 →
  这些事实不进入任何模块，记一条 `unassigned` gap（`source: "feature-spec"`）。
  **不得仅凭 feature-spec 新建模块**：模块必须能回溯到 PRD 章节。
- 扫描到的 `.json` 若**没有** `schemaVersion` 键（例如前端目录里混入别的配置文件），跳过并警告
  `[feature-spec] 跳过非 feature-spec 文件：<相对路径>`；有 `schemaVersion` 但其余必需键缺失 → 终止。
- 不读取 `featureSpecDir` 以外的任何前端文件（`index.md`、`page-*.md` 等都不读）。

## 5. Project Planner 的用法（只用于发现与校验）

| feature-spec 内容 | Planner 用法 | 是否写入 `project-spec.json` |
|---|---|---|
| `moduleName` | 模块匹配与边界确认；可把 `low` 候选抬到 `medium`（有 PRD 章节支撑时） | 否 |
| `pages[].pageName` / `pageType` / `route` | 页面存在性校验；补 PRD 未列表但可归属的页面 | 只写页面名进 `pages` |
| `pages[].modules[].fields[]`（`label`/`dictCode`/`prdSection`） | 字段与字典交叉校验、冲突取证 | 字段清单不写；`dictCode` 有 PRD 依据时并入 `dictionaries` |
| `dictionaries[]` | 字典取值交叉校验 | 只写 `dictCode` 进模块或 `shared.dictionaries` |
| `endpoints[]` | **仅**用于模块发现与页面/操作存在性判断 | **不写入**（见下） |
| `gaps[]` | 冲突排查线索 | 不逐条搬运（见第 6 节） |
| `source` / `generatedAt` / `version` | 无 | 否 |

**`endpoints` 不进 `project-spec.json` 的模块记录**：模块记录形状固定为九个键，没有端点槽位。
这不是数据丢失——Contract Resolver（Task 5）会重新读取 `featureSpecDir`，把端点候选并进
`temp/contract.json` 与 `temp/contract/{moduleId}.json`；端点事实的真相源在契约阶段，不在项目事实。

## 6. 合并与冲突

| 情形 | 处理 |
|---|---|
| 同名页面（`pageName` 去空白相同） | 合并，保留 PRD 页面名与 PRD 顺序 |
| 同 `label` 字段 | 合并；`type`/`required` 与 PRD 冲突时以 PRD 为准，`prdRules` 只作证据 |
| 同 `dictCode` 但取值/含义不同 | 模块事实按 PRD 写；差异记 `conflict` gap（`source: "feature-spec"`） |
| 同一模块多份导出 | 页面并集去重；字段并集；`version` 只用于提示，不参与取舍 |
| feature-spec 与 PRD 的模块划分不同 | 以 PRD 为准；差异记 `conflict` gap，不改 `moduleId`、不改 `moduleName`、不新建模块 |
| feature-spec 的 gap | **不逐条搬运**：`project-spec.gaps` 只有四种 `type`，且没有 `api-missing` 这类取值；只有能落成四类之一的（模块/页面级冲突、无法归属的页面）才写一条，`source` 用 `"feature-spec"`，其余留在前端产物由后续阶段处理。这是口径差异，不是数据丢失 |

断言边界：feature-spec 只能**补强**PRD 事实（页面存在、字典存在、字段标签一致），
不能推翻 PRD 的模块边界、字段必填性或枚举取值。

## 7. 失败处理

| 场景 | 处置 |
|---|---|
| `featureSpecDir` 不存在或不是目录 | 终止，提示检查路径或去掉该参数 |
| 目录下没有任何 `*.json` | 警告后继续（等价于没传） |
| JSON 解析失败 | 终止；给出相对路径与解析错误 |
| `schemaVersion` 主版本不是 `1` | 终止；提示重新导出或升级后端 skill |
| 缺必需键（`schemaVersion` 除外） | 终止；列出缺失键与相对路径 |
| `moduleName` 匹配不到任何模块 | 不终止；写 `unassigned` gap，交 CK0 确认 |
| 多份导出互相矛盾 | 不终止；以 PRD 为准并记 `conflict` gap |
| 文件里有绝对路径 | 原样忽略，不搬运进 `project-spec.json`（路径字段本来就不写入） |

## 8. 被接受的最小导出（仅示意键与 `prdRules` 容错）

```json
{
  "schemaVersion": "1.0",
  "moduleName": "设备管理",
  "version": "v1.0",
  "pages": [
    {
      "pageId": "device-list",
      "pageName": "园区设备列表页",
      "modules": [
        {
          "moduleId": "M1",
          "moduleName": "筛选查询区",
          "fields": [
            {
              "label": "设备编码",
              "apiFieldName": "deviceCode",
              "type": "string",
              "dictCode": null,
              "prdSection": "2.1",
              "prdRules": { "required": "条件必填：[设备已启用]" }
            }
          ]
        }
      ]
    }
  ]
}
```

上例缺 `generatedAt`、`source`、`dictionaries`、`endpoints`、`gaps` 也合法（只硬性要求第 2 节的
四个键）；`prdRules`、`apiFieldName`、`moduleType` 等键被读取方忽略。
