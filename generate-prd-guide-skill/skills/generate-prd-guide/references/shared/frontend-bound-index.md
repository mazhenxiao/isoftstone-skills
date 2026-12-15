# 前端绑定索引（frontend-bound-index）

`temp/frontend-bound-index.json` 的权威定义。它是 Contract Binder 的唯一产物，也是前端生成器
读取 API 形状的唯一入口：前端不再自行推断字段 API 形状，只读本文件。

- 唯一生产者：Contract Binder（脚本 `scripts/fullstack/bind_contract.py`）。
- 读者：前端 Generator、跨轨规则 X01/X02、统一校验。
- 输入：`temp/indexer-enhanced.json`、`temp/contract.json`、`temp/coverage-matrix.json`。
- 本文件只存在于 `temp/`，不复制进最终 `shared/`；最终产物只保留 `shared/contract.json` 与
  `shared/coverage-matrix.json`。
- 端点与字段真相在 [contract-schema](../../backend/references/contract-schema.md)；本文件只做回填与占位。

## 1. 完整示例

```json
{
  "schemaVersion": "1.0",
  "source": {
    "index": "temp/indexer-enhanced.json",
    "contract": "temp/contract.json",
    "coverageMatrix": "temp/coverage-matrix.json"
  },
  "pages": [],
  "bindings": [
    {
      "pageId": "device-list",
      "moduleId": "device",
      "fieldLabel": "设备名称",
      "actionId": "device-list-query",
      "operationId": "devicePage",
      "contractRef": "contract.modules.device.endpoints[0]",
      "status": "bound"
    }
  ],
  "unbound": [
    {
      "pageId": "device-list",
      "moduleId": "device",
      "actionId": "device-export",
      "reason": "contract-missing-endpoint"
    }
  ]
}
```

## 2. 顶层键

恰好五个键：

| 键 | 类型 | 必填 | 规则 |
|---|---|---|---|
| `schemaVersion` | string | 是 | 固定 `"1.0"` |
| `source` | object | 是 | 固定三键，见 §3；值为输入相对路径 |
| `pages` | array | 是 | 延续 `indexer-enhanced.json` 形状，字段 `api` 被补全，见 §4 |
| `bindings` | array | 是 | 成功绑定记录，见 §5；允许 `[]` |
| `unbound` | array | 是 | 未绑定记录，见 §6；允许 `[]` |

- 除上述五键外不得新增顶层键；不写时间戳、不写 `generatedAt`、不写绝对路径。
- `source` 三键只记录输入位置，实际路径字符串必须相对工作目录或 `outputDir`。

## 3. `source`

| 键 | 类型 | 规则 |
|---|---|---|
| `index` | string | 恒为 `temp/indexer-enhanced.json` |
| `contract` | string | 恒为 `temp/contract.json` |
| `coverageMatrix` | string | 恒为 `temp/coverage-matrix.json` |

## 4. `pages`

- `pages` 延续 `indexer-enhanced.json` 的页面/模块/字段/按钮形状（页面键 `pageId` / `pageName` /
  `route` / `pageType` / `modules`；模块键 `moduleId` / `moduleName` / `moduleType` / `fields` /
  `buttons`；字段键沿用索引字段，见 [indexer-rules](../indexer-rules.md)）。
- 每个字段的 `api` 对象由绑定脚本补全；字段原有键不改名、不删除。
- 页面顺序保持 `indexer-enhanced.json` 原顺序，不重排；字段/按钮顺序同样保持输入顺序。

### 4.1 字段 `api` 的固定七个键

| # | 键 | 类型 | 规则 |
|---|---|---|---|
| 1 | `operationId` | string \| null | 命中端点的 `operationId`；缺端点写 `null` |
| 2 | `endpoint` | string \| null | `"<METHOD> <path>"`（如 `GET /system/device/page`），路径不含 `basePath`；缺端点写 `null` |
| 3 | `apiFieldName` | string \| null | 契约 DTO 字段名；字段未确认时可为 `null` |
| 4 | `apiType` | string | 契约归一化类型；占位见 §4.2 |
| 5 | `required` | boolean \| null | 契约字段必填性；无法确认写 `null` |
| 6 | `confidence` | string | 只取 `high` / `medium` / `draft` / `unconfirmed` |
| 7 | `contractRef` | string \| null | 契约内定位，格式见 §4.3；缺端点写 `null` |

### 4.2 占位规则

| 情形 | `operationId` | `endpoint` | `apiFieldName` | `apiType` | `required` | `confidence` | `contractRef` |
|---|---|---|---|---|---|---|---|
| 端点存在且字段命中 | 端点 ID | `METHOD path` | 契约字段名 | 契约类型 | 契约必填性 | 端点 `confidence` | 字段定位 |
| 端点 `confidence: "draft"` | 端点 ID | `METHOD path` | 契约字段名或 `null` | 契约类型；缺失写 `"[待确认: contract-draft]"` | 契约值或 `null` | `draft` | 字段或端点定位 |
| 端点存在但字段缺失 | 端点 ID | `METHOD path` | `feature-spec` 候选名或 `null` | `"[待确认: contract-draft]"` | `null` | `unconfirmed` | 端点定位 |
| 端点缺失 / 动作 `uncovered` | `null` | `null` | `null` | `"[待确认: contract-missing-endpoint]"` | `null` | `unconfirmed` | `null` |

- 占位字符串必须逐字一致：`[待确认: contract-missing-endpoint]`、`[待确认: contract-draft]`。
- 不得把占位符写成 `[待确认]`、「未知」或空字符串；`[待确认: ...]` 只在 fullstack 使用。
- 缺端点时字段同时进入 `unbound`（§6），两者一一对应。

### 4.3 `contractRef` 格式

- 端点：`contract.modules.<moduleId>.endpoints[<i>]`；
- 字段：`contract.modules.<moduleId>.schemas.<DTO>.fields[<j>]`；
- 共享端点/共享 DTO：`contract.modules.shared.endpoints[<i>]` /
  `contract.modules.shared.schemas.<DTO>.fields[<j>]`。
- 下标 `i` / `j` 是在对应数组中的 0 起序号；`contract.json` 重排后必须重新绑定，不得沿用旧下标。

## 5. `bindings`

每条记录恰好七个键：

| 键 | 类型 | 规则 |
|---|---|---|
| `pageId` | string | 页面 `pageId` |
| `moduleId` | string | 模块 `moduleId`（`project-spec` 归属值） |
| `fieldLabel` | string | 字段中文名 `label` 原文 |
| `actionId` | string | 命中的覆盖矩阵动作 `actionId` |
| `operationId` | string | 命中的契约端点 `operationId`；不得为 `null` |
| `contractRef` | string | 端点或字段定位，格式同 §4.3 |
| `status` | string | 只取 `bound` / `draft` |

`status` 判定：

| 值 | 何时使用 |
|---|---|
| `bound` | 端点 `confidence` 为 `high` / `medium`，且字段在契约 `schemas` 中命中 |
| `draft` | 端点 `confidence` 为 `draft`，或字段只能写 `[待确认: contract-draft]` |

- 一个字段可以因多个动作产生多条 binding；`(pageId, moduleId, fieldLabel, actionId)` 相同只保留一条。
- `bindings` 按 `(pageId, moduleId, fieldLabel, actionId)` 码点升序。
- 只记录端点成功的绑定；端点缺失的动作进 `unbound`，不写 `bindings`。

## 6. `unbound`

每条记录恰好四个键：

| 键 | 类型 | 规则 |
|---|---|---|
| `pageId` | string | 页面 `pageId` |
| `moduleId` | string | 模块 `moduleId` |
| `actionId` | string | 未绑定的动作 `actionId` |
| `reason` | string | 固定 `contract-missing-endpoint` |

- `reason` 只有一个取值：动作 `status` 为 `uncovered`，或 `endpointId` 在 `contract.json` 中找不到。
- 同一 `(pageId, moduleId, actionId)` 只写一条；动作内多个字段共享同一条 `unbound`。
- `unbound` 按 `(pageId, moduleId, actionId)` 码点升序。
- 出现任何 `unbound` 时 readiness 封顶 `draft`，不终止流水线。

## 7. 失败分级

| 情形 | 处置 |
|---|---|
| `contract.json` 缺失、无法解析或结构非法（缺 `modules`） | **终止**；提示重跑 Contract Resolver |
| `indexer-enhanced.json` / `coverage-matrix.json` 缺失或非法 | **终止**；提示重跑对应阶段 |
| 页面动作缺端点、字段缺契约定义 | **降级继续**：写占位与 `unbound`，readiness 封顶 `draft` |

- Binder 不得修改 `indexer-enhanced.json`、`contract.json`、`coverage-matrix.json`、
  `project-spec.json`、`feature-spec.json`。
- 写入前先在 `temp/` 组装完整 JSON，成功后一次落盘；重跑覆盖同名文件。
- UTF-8、LF、两空格缩进、末尾换行；不写生成命令、不写绝对路径。
