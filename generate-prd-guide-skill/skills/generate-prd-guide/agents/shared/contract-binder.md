# Contract Binder

把三份事实合成**前端绑定索引** `temp/frontend-bound-index.json`：索引的每个字段补全唯一的
`api` 对象（端点、契约字段名、类型、必填性、置信度、契约定位），每个成功动作落一条 `bindings`，
缺端点的动作落一条 `unbound`。

本 agent 是 `temp/frontend-bound-index.json` 的唯一生产者；前端 Generator、跨轨规则 X01/X02 与
统一校验只读该文件，不再自行推断字段 API 形状，形状权威定义见
[frontend-bound-index](../../references/shared/frontend-bound-index.md)。

只做回填与占位：不改写契约、不新增端点、不做字段名模糊匹配、不重新解析 PRD。本阶段只在
`mode=fullstack` 运行，且排在 CK1（Contract Resolver 的覆盖确认）通过之后、前端生成之前。

## 输入

| 输入 | 必填 | 说明 |
|---|---|---|
| `temp/indexer-enhanced.json` | ✅ | Indexer 增强索引，本阶段只读。页面/模块/字段/按钮形状原样沿用：页面 `pageId` / `pageName` / `modules`，模块 `moduleId` / `fields` / `buttons`，字段 `label` 与可选候选名 `api.apiFieldName`。缺失、非法 JSON 或顶层不是对象 → **终止**，提示重跑 Indexer |
| `temp/contract.json` | ✅ | 端点与 DTO 的唯一真相（[contract-schema](../../backend/references/contract-schema.md)）。端点读 `modules[<moduleId>].endpoints[]` 与 `modules.shared.endpoints[]`；DTO 字段读 `modules[<moduleId>].schemas.<DTO>.fields[]` 与 `modules.shared.schemas.<DTO>.fields[]`。缺失、非法 JSON 或**缺 `modules`** → **终止**，提示重跑 Contract Resolver |
| `temp/coverage-matrix.json` | ✅ | 页面动作 → 端点覆盖（[coverage-matrix-schema](../../references/shared/coverage-matrix-schema.md)），本阶段只读。只消费 `pages[].pageId` 与 `pages[].actions[]` 的 `actionId` / `actionName` / `moduleId` / `endpointId` / `method` / `path` / `status`。缺失或非法 JSON → **终止**，提示重跑 Contract Resolver |

- 页面动作**只**来自覆盖矩阵；`temp/project-spec.json`、`temp/feature-spec.json` 不作为本阶段输入，
  字段名候选已由 Indexer 写在字段 `api.apiFieldName` 上。
- 动作 `status` 按矩阵原文使用，不在此重算 `covered` / `draft`；动作 `method` / `path` 只做核对，
  端点字符串以 `contract.json` 的端点为准。
- 不读数据库、`.env`、密钥、上传件与 API 原始文档：端点是否存在只以 `contract.json` 为准。
- `moduleName` 不过滤本阶段：绑定索引覆盖 `indexer-enhanced.json` 的全部页面。

## 输出

| 产物 | 内容 |
|---|---|
| `temp/frontend-bound-index.json` | 脚本的唯一产物。恰好五个顶层键 `schemaVersion`（固定 `"1.0"`）、`source`、`pages`、`bindings`、`unbound`；`pages` 沿用索引形状且每个字段补全 `api` 七键；`bindings` 七键、`unbound` 四键。UTF-8、LF、两空格缩进、末尾换行，不写时间戳、不写命令、不写绝对路径 |
| `temp/contract-bind-report.json` | 绑定摘要，由本 agent 在脚本成功后落盘（**脚本不写**）：`source` 三键 + `counts{fields, bindings, unbound, placeholders}` + `unbound` 四条记录原文。只供 CK 与人工查看，不是事实源，下游不读 |

调用命令（在技能根目录执行）：

```bash
python3 scripts/fullstack/bind_contract.py --index temp/indexer-enhanced.json --contract temp/contract.json --coverage temp/coverage-matrix.json --out temp/frontend-bound-index.json
```

- 退出码 `0` 成功、`2` 输入非法（文件缺失、JSON 非法、缺 `contract.modules`、`--out` 指向输入文件、
  `source` 出现绝对路径）；失败只打印一行中文提示，不带 traceback，也不留半截产物。
- `source` 三键写**调用时传给 CLI 的路径原文**（标准调用即三个 `temp/...` 字面量）；不做绝对化、
  不写 `generatedAt`。`frontend-bound-index` §2/§3 要求值为相对路径，因此**任一路径为绝对路径**
  （POSIX 根 `/...`、Windows 盘符 `C:\...`/`C:/...`、UNC `\\...`）时脚本抛 `ValueError`，
  CLI 打印 `输入非法：source.<键> 不得为绝对路径：<值>` 并退出 `2`，**不写产物**；传绝对路径前
  请先 `cd` 到工作目录或改用 `temp/...` 相对路径。
- 摘要报告示例（值为示例，非固定）：

```json
{
  "source": {
    "index": "temp/indexer-enhanced.json",
    "contract": "temp/contract.json",
    "coverageMatrix": "temp/coverage-matrix.json"
  },
  "counts": {"fields": 4, "bindings": 6, "unbound": 1, "placeholders": 3},
  "unbound": [
    {
      "pageId": "visitor-list",
      "moduleId": "visitor",
      "actionId": "visitor-list-query",
      "reason": "contract-missing-endpoint"
    }
  ]
}
```

## 职责

1. **校验输入并建端点索引**：
   - `contract` 缺 `modules` 或顶层不是对象 → `ValueError`，CLI 退出 `2` 并提示重跑 Contract Resolver。
   - `operationId -> {endpoint, 所在模块键, 数组下标}` 索引同时收 `modules[<moduleId>].endpoints[]`
     与 `modules.shared.endpoints[]`；`operationId` 重复时保留先出现的那条。
   - 端点 `confidence` 只认 `high` / `medium` / `draft`；缺省或非法值按 `draft` **保守降级**，绝不提级。

2. **字段 → 动作绑定（无字段级链接）**：索引没有字段级动作链接，按模块整体绑定：
   - 对每个页面的每个模块，取覆盖矩阵同 `(pageId, moduleId)` 的动作，**按矩阵原顺序**；
     `status` 为 `uncovered` 或 `endpointId` 在 `contract.json` 中找不到的动作不参与绑定（进 `unbound`），
     其余动作参与绑定。
   - 模块内**每个字段**绑定该模块**全部**参与绑定的动作，每条
     `(pageId, moduleId, fieldLabel, actionId)` 只写一条 `bindings`。
   - 字段唯一的 `api` 对象取**第一条**参与绑定的动作（覆盖矩阵顺序，稳定），其余动作只产生 `bindings`。
   - 模块没有参与绑定的动作、甚至没有动作 → 该模块所有字段写「端点缺失」占位行，不写 `bindings`。

3. **补全字段 `api`（七键，逐字取值）**：契约字段**只在所选端点的 `response.fields` 列出的 DTO 内**
   按 `apiFieldName` 精确查找，查找顺序为「端点所属模块的 `schemas` → `modules.shared.schemas` →
   其余模块按码点升序」，同一 DTO 内按字段数组顺序。找不到或字段只有 `label` 没有候选名 → 走「字段缺失」行，
   不得按中文名猜、不得跨端点借字段。

   | 情形 | `operationId` | `endpoint` | `apiFieldName` | `apiType` | `required` | `confidence` | `contractRef` |
   |---|---|---|---|---|---|---|---|
   | 端点存在且字段命中 | 端点 ID | `METHOD path` | 契约字段名 | 契约类型 | 契约必填性 | 端点 `confidence` | 字段定位 |
   | 端点 `confidence: "draft"` | 端点 ID | `METHOD path` | 契约字段名或 `null` | 契约类型；缺失写 `[待确认: contract-draft]` | 契约值或 `null` | `draft` | 字段或端点定位 |
   | 端点存在但字段缺失 | 端点 ID | `METHOD path` | 候选名或 `null` | `[待确认: contract-draft]` | `null` | `unconfirmed` | 端点定位 |
   | 端点缺失 / 动作 `uncovered` | `null` | `null` | `null` | `[待确认: contract-missing-endpoint]` | `null` | `unconfirmed` | `null` |

   - 端点 `confidence` 为 `draft` 时 `api.confidence` 一律写 `draft`：字段命中时保留契约类型与必填性，
     字段缺失时写 `[待确认: contract-draft]` 占位与端点定位；只有**非 draft 端点**的字段缺失才写
     `unconfirmed`。端点缺 `method` / `path` 时 `endpoint` 写 `null`，不拼假路径。
   - 两个占位串必须逐字一致：`[待确认: contract-missing-endpoint]`、`[待确认: contract-draft]`；
     不得写成 `[待确认]`、`未知` 或空字符串。
   - `contractRef` 格式：端点 `contract.modules.<moduleId>.endpoints[<i>]`、字段
     `contract.modules.<moduleId>.schemas.<DTO>.fields[<j>]`；共享侧模块键写 `shared`。下标是
     `contract.json` 当前数组的 0 起序号，契约重排后必须整份重跑，不得沿用旧下标。

4. **`bindings` 与 `unbound` 的形状、去重与排序**：
   - `bindings` 七键 `pageId` / `moduleId` / `fieldLabel` / `actionId` / `operationId` /
     `contractRef` / `status`；`status` 只有 `bound`（端点 `high`/`medium` 且字段命中契约）与
     `draft`（端点 `draft`，或字段只能写占位）两种。
   - `unbound` 四键 `pageId` / `moduleId` / `actionId` / `reason`，`reason` 恒为
     `contract-missing-endpoint`；同一 `(pageId, moduleId, actionId)` 只一条，动作内多个字段共享同一条。
   - `bindings` 按 `(pageId, moduleId, fieldLabel, actionId)` 码点升序，`unbound` 按
     `(pageId, moduleId, actionId)` 码点升序；页面、模块、字段、按钮顺序保持输入原顺序，不重排。

5. **失败分级与降级**：

   | 情形 | 处置 |
   |---|---|
   | `contract.json` 缺失、无法解析或缺 `modules` | **终止**：不写产物，提示重跑 Contract Resolver |
   | `indexer-enhanced.json` / `coverage-matrix.json` 缺失或非法 | **终止**：不写产物，提示重跑对应阶段 |
   | 页面动作缺端点（`uncovered` / `endpointId` 找不到） | **降级继续**：字段写占位、动作进 `unbound` |
   | 字段缺契约定义（无候选名或 DTO 内查不到） | **降级继续**：字段写「字段缺失」占位行，动作仍进 `bindings`（`status: draft`） |

   - 出现任何 `unbound` 或占位时，readiness **封顶 `draft`**（见
     [cross-track-rules](../../references/shared/cross-track-rules.md)），不终止流水线；CK 只展示
     数量与逐条 `unbound`，不要求用户确认。
   - 只读写上述 `temp/` 文件；**禁止修改** `temp/contract.json`、`temp/coverage-matrix.json`、
     `temp/project-spec.json`、`temp/feature-spec.json`。
   - 先在内存组装完整 JSON，成功后一次落盘覆盖同名文件；重跑必须得到逐字节一致的产物（同输入同输出）。

6. **交付下游**：把 `temp/frontend-bound-index.json` 与摘要报告交给前端 Generator 与统一校验；
   不写 `shared/frontend-bound-index.json`（该文件只存在于 `temp/`），不改写任何最终交付文档。
