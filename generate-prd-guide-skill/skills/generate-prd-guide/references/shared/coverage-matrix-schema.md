# 覆盖矩阵 schema（coverage-matrix）

`temp/coverage-matrix.json` 的权威定义，最终复制为 `shared/coverage-matrix.json`。它记录
**页面动作 → 端点**的覆盖关系，是 CK1 的展示材料、Contract Binder 的输入，也是 X01 可选矩阵复检
（`covered` 动作的 `endpointId`）的证据来源——跨轨脚本本身不接收本文件，见 §4 的 `moduleId` 行。

- 唯一生产者：Contract Resolver（读取 `feature-spec.pages[].modules[].buttons[]` / `fields[]`
  与 `project-spec.modules[]`）。
- 读者：CK1、Contract Binder、X01 的可选矩阵复检、全栈组装。
- 端点真相在 [contract-schema](../../backend/references/contract-schema.md)；矩阵只记录引用与状态，
  不复制端点详情，不成为第二份接口事实。
- 只在 `mode=fullstack` 产出；`frontend` / `backend` 单轨模式不产出本文件。

## 1. 完整示例

```json
{
  "schemaVersion": "1.0",
  "pages": [
    {
      "pageId": "device-list",
      "pageName": "设备列表页",
      "actions": [
        {
          "actionId": "device-list-query",
          "actionName": "查询",
          "moduleId": "device",
          "endpointId": "devicePage",
          "method": "GET",
          "path": "/system/device/page",
          "status": "covered",
          "source": "api"
        }
      ]
    }
  ],
  "gaps": []
}
```

## 2. 顶层键

恰好三个键：

| 键 | 类型 | 必填 | 规则 |
|---|---|---|---|
| `schemaVersion` | string | 是 | 固定 `"1.0"` |
| `pages` | array | 是 | 页面动作数组；允许 `[]` |
| `gaps` | array | 是 | 缺口数组；无缺口写 `[]` |

- 除上述三键外不得新增顶层键；不写时间戳、不写 `generatedAt`、不写绝对路径。
- 端点是否存在只以 `contract.json` 为准；矩阵不缓存端点正文。

## 3. 页面对象

每个页面对象恰好三个键：

| 键 | 类型 | 规则 |
|---|---|---|
| `pageId` | string | 页面稳定标识，取自 `feature-spec.pages[].pageId`；不得为空 |
| `pageName` | string | 页面名，取 `feature-spec.pages[].pageName` 原文 |
| `actions` | array | 页面动作数组；允许 `[]`，但页面内每个按钮/主操作都应有一条动作 |

## 4. 动作对象

每个动作对象恰好八个键：

| # | 键 | 类型 | 规则 |
|---|---|---|---|
| 1 | `actionId` | string | 项目内稳定唯一，生成规则见 §4.1 |
| 2 | `actionName` | string | PRD/按钮原文（如「查询」「导出」）；不得用英文动作名替代 |
| 3 | `moduleId` | string | 动作所属模块；**期望值**取 `project-spec.modules[].moduleId`。映射不上时仍写 `feature-spec` 的模块原值供追溯——该原值不在 `project-spec` 内属预期降级，不是 schema 违规，**也不由跨轨规则判定**：`scripts/fullstack/validate_cross_track.py` 不接收 `coverage-matrix.json`（入参只有 project-spec / feature-spec / bound-index / contract / data-model），X04（P1）的证据是 `feature-spec.pages[].modules[].moduleId`；脚本里「缺 `moduleId` 键时退化为全模块并集」的兜底说的是 `frontend-bound-index.bindings[].moduleId`，与本键无关（X01 可选的矩阵复检只看 `covered` 动作的 `endpointId`）。本键是 **schema 级约束**：真实消费者是 `scripts/fullstack/bind_contract.py`（按 `(pageId, moduleId, actionId)` 归组动作并定位 `contract.modules[<moduleId>]`），归属是否成立由 CK1 展示把关；映射失败**只由** Project Planner 在 `project-spec.gaps` 记一条 `unassigned`，本矩阵**不重复**记 gap，CK1 引用该 gap（见 [project-planner](../../agents/shared/project-planner.md)）；本文件仍要求八个键齐全 |
| 4 | `endpointId` | string \| null | 命中的 `contract.modules[].endpoints[].operationId`；`uncovered` 时为 `null` |
| 5 | `method` | string \| null | 大写 HTTP 方法；`uncovered` 时为 `null` |
| 6 | `path` | string \| null | 契约端点路径（不含 `basePath`）；`uncovered` 时为 `null` |
| 7 | `status` | string | 只取 `covered` / `draft` / `uncovered`，见 §5 |
| 8 | `source` | string | 只取 `api` / `prd` / `inference`，见 §5 |

### 4.1 `actionId` 生成规则

- 基本形式：`{pageId}-{action}`，`action` 取 `feature-spec` 按钮的归一化动作（`query` / `create` /
  `update` / `delete` / `export` / `import` / `enable` / `disable` / `options` / `tree` / `stats`）。
  例：`device-list` + `query` → `device-list-query`。
- 按钮没有可识别 `action` 时用 `action` 占位：`{pageId}-action-{n}`，`n` 为该页面内此类按钮的
  1 起序号，按按钮出现顺序编号。
- 同一页面出现重复动作时，保留首个无后缀 ID，后续按出现顺序追加 `-2`、`-3`；不得用大小写或
  随机数「凑唯一」。
- 生成规则是确定性的：同一 `feature-spec` 输入必须得到同一组 `actionId`。

## 5. `status` 与 `source`

`status` 判定（自上而下，首个命中）：

| 值 | 判定 | 端点字段 |
|---|---|---|
| `covered` | `contract.json` 中存在该端点，且端点 `confidence` 为 `high` / `medium` | `endpointId` / `method` / `path` 均非空且与契约一致 |
| `draft` | 只有 PRD/feature-spec 候选端点，或命中端点 `confidence` 为 `draft` | `endpointId` 非空；`method` / `path` 可为 `null`（尚未定稿） |
| `uncovered` | 找不到任何端点候选 | `endpointId` / `method` / `path` 均为 `null` |

- 每个 `uncovered` 动作必须有一条 `api-missing` gap；存在 `uncovered` 时 CK1 必须显式确认后才能进入 2.5。
- 每个 `draft` 动作对应的契约端点必须在 `contract.json` 中落为 `confidence: "draft"` 并带
  `api-missing` gap；矩阵不重复记 gap。
- `covered` / `draft` / `uncovered` 之外不得出现其他值；不得用 `partial`、`missing` 等自定义值。

`source` 判定：

| 值 | 含义 |
|---|---|
| `api` | 动作/端点直接来自 API 文档（字段端点或 API 路径） |
| `prd` | 动作来自 PRD 页面/按钮/字段描述，API 未覆盖 |
| `inference` | 由模块类型、页面类型或字段组合推断出的动作，PRD 与 API 都未显式写出 |

- `source` 说明动作证据的输入侧，不改变 `status`。例如「PRD 写了导出按钮、契约也有端点」时
  `status: "covered"`、`source: "prd"`。

## 6. `gaps`

条目恰好五个键：

| 键 | 类型 | 规则 |
|---|---|---|
| `type` | string | 只取 `api-missing` / `conflict` |
| `detail` | string | 可直接展示的中文说明：缺什么、为什么、需要谁确认；不得为空 |
| `pageId` | string \| null | 关联页面 `pageId`；未知写 `null` |
| `actionId` | string \| null | 关联动作 `actionId`；页面级缺口写 `null` |
| `source` | string | 输入定位：`apiDoc` / `prd` / `featureSpec` / `inference`，可带冒号定位（如 `prd:5.2`）；不得为 `null` |

`type` 判定：

| 值 | 何时使用 |
|---|---|
| `api-missing` | 页面动作没有端点：`uncovered`，或 `draft` 端点缺 API 定义 |
| `conflict` | 覆盖关系内部的 PRD/API 矛盾：按钮动作与 API 语义冲突、同一动作命中多个端点 |

- 模块归属映射失败**不属于**本文件的 `conflict`：该事实由 Project Planner 在 `project-spec.gaps`
  记一次 `unassigned`（`source: "feature-spec"`），是唯一登记处（见
  [project-planner](../../agents/shared/project-planner.md)）；本矩阵只让动作保留 `feature-spec`
  的 `moduleId` 原值供追溯，并在 CK1 引用那条 gap。把同一条映射失败再写进
  `coverage-matrix.gaps` 属于重复缺口，禁止。
- `conflict` 仍用于覆盖关系内部的 PRD/API 矛盾；收窄的是「模块映射失败」这一种来源，不得因此
  削弱或删除该 gap 类型。

```json
{
  "schemaVersion": "1.0",
  "pages": [
    {
      "pageId": "device-list",
      "pageName": "设备列表页",
      "actions": [
        {
          "actionId": "device-list-export",
          "actionName": "导出",
          "moduleId": "device",
          "endpointId": null,
          "method": null,
          "path": null,
          "status": "uncovered",
          "source": "prd"
        }
      ]
    }
  ],
  "gaps": [
    {
      "type": "api-missing",
      "detail": "「导出」按钮在 PRD 5.3 中明确，但契约没有导出端点；需补 API 文档或确认砍掉该动作",
      "pageId": "device-list",
      "actionId": "device-list-export",
      "source": "prd:5.3"
    }
  ]
}
```

- `gaps` 没有 `gapId`；下游按数组顺序编号引用。
- 同一动作只允许一条同 `type` 的 gap；同一 `(pageId, actionId, type)` 不重复。

## 7. 排序与格式

- `pages` 按 `pageId` 码点升序。
- 每个页面的 `actions` 按 `actionId` 码点升序。
- `gaps` 按 `type`（`api-missing` → `conflict`）、`pageId`（`null` 最后）、`actionId`（`null` 最后）、
  `detail` 排序。
- UTF-8、LF、两空格缩进、末尾换行；对象键顺序与 §2/§3/§4/§6 的表格顺序一致。
- 不写时间戳、不写生成命令、不写绝对路径。

## 8. 与契约、绑定索引的关系

- 契约端点存在性：`endpointId` 必须能在 `contract.modules[<moduleId>].endpoints[]` 或
  `contract.modules.shared.endpoints[]` 中找到 `operationId`；`covered` 动作由 X01 强校验。
- Binder 只按 `coverage.pages[].actions[]` 的 `(pageId, moduleId, actionId)` 匹配页面/模块/按钮，
  不重新解析 PRD；无端点时写 `unbound`，字段 API 写占位（见
  [frontend-bound-index](./frontend-bound-index.md)）。
- 任一 `uncovered` 动作都不得在 CK1 前被静默丢弃；CK1 展示数量与逐条页面/动作，确认后才可继续。
