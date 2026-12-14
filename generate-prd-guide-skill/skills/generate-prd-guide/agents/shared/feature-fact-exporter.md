# Feature Fact Exporter

把前端 Indexer 已确认的页面事实**提前导出**成 L0 页面侧事实 `temp/feature-spec.json`，
供 Project Planner（模块映射）、Contract Resolver（页面动作 → 端点覆盖）与跨轨校验 X03/X04 读取。
schema 与字段映射逐字遵循 [feature-spec-export](../../references/feature-spec-export.md)，
L0 两份事实的分工见 [l0-facts](../../references/shared/l0-facts.md)。

本 agent 只做**搬运与投影**：不新增事实、不合成缺口、不产出契约。它在 fullstack 流水线中先于
Project Planner 运行（页面动作/字段/按钮必须先于模块合并与契约解析就绪）；`frontend` / `backend`
单轨模式不调用本 agent。

## 输入

| 输入 | 必填 | 说明 |
|---|---|---|
| `temp/indexer-enhanced.json` | ✅ | 前端 Indexer 的增强索引：`pages[]`（页面 → 模块 → 字段 / 按钮）、`apiDetails.endpoints`、`gapAnalysis`；唯一页面事实来源。形状参考 [indexer-rules](../../references/indexer-rules.md) |
| `temp/validation-report.json` | ❌ | 前端 Validator 报告：只读取 `consistencyIssues`，映射为 `gaps` 中的 `inconsistent` 条目；缺失按「未提供」处理 |
| `moduleName` | ✅ | 本次导出的模块名，写入 `moduleName` 键；全项目运行（未设置模块）时写空字符串 `""`，只用于提示与匹配，不参与取舍 |
| `version` | ✅ | 版本号，原样写入 `version` 键 |
| `prdPath` | ◐ | PRD 路径，写入 `source.prdPath`；PRD 模式必填，projectSpec 模式写 `null` |
| `designPath` | ❌ | 设计说明路径，写入 `source.designPath`；未提供写 `null` |
| `apiDocPath` | ❌ | API 文档路径，写入 `source.apiDocPath`；未提供写 `null` |
| `outputDir` | ✅ | 输出根目录；产物恒为 `<outputDir>/temp/feature-spec.json` |

- 只读输入：不修改 `temp/indexer-enhanced.json`、`temp/validation-report.json`，不读前端最终文档
  （`index.md`、`page-*.md` 等）。
- `source` 三键的路径规则：入参是相对路径原样写入；绝对路径先相对 `outputDir` 计算；无法相对化时只写
  `basename`；任何情况下不写机器绝对路径（规则见 [feature-spec-export](../../references/feature-spec-export.md) §3.2）。
- 不读 `.env`、密钥、凭据、数据库；不联网；不上传任何输入文件。

## 输出

| 产物 | 内容 |
|---|---|
| `temp/feature-spec.json` | L0 页面侧事实：**恰好九个顶层键** `schemaVersion`、`moduleName`、`version`、`generatedAt`、`source`、`pages`、`dictionaries`、`endpoints`、`gaps`；`schemaVersion` 固定 `"1.0"`，`generatedAt` 是 UTC ISO-8601（本文件唯一时间戳） |

- 只写这一个文件；不写 `temp/project-spec.json`、`temp/contract.json`、`temp/coverage-matrix.json`、
  `temp/data-model.json`，也不写 `shared/` 或任何最终交付文档。
- 除九个顶层键外**不得新增**顶层键（设计候选放进现有页面/模块/字段对象）；消费者忽略未知键，
  但生产方不靠「多写键」表达状态。
- 失败时**不写半截文件**、不覆盖上一轮已存在的完整文件，只在控制台警告
  `[feature-spec] 导出失败：<原因>`；已生成的前端文档保持原样，不删除、不回滚。

最小形状（字段值可换，键名与层级固定）：

```json
{
  "schemaVersion": "1.0",
  "moduleName": "设备管理",
  "version": "v1.0",
  "generatedAt": "2026-12-11T00:00:00Z",
  "source": { "prdPath": "docs/prd.md", "designPath": "docs/design.yaml", "apiDocPath": null },
  "pages": [
    {
      "pageId": "device-list",
      "pageName": "设备列表页",
      "route": "/device/list",
      "pageType": "page",
      "modules": [
        {
          "moduleId": "device",
          "moduleName": "设备管理",
          "moduleType": "crud",
          "fields": [
            { "label": "设备名称", "apiFieldName": "deviceName", "type": "[待确认]", "required": true, "readonly": false, "component": "Input", "dictCode": null, "prdSection": "5.2" }
          ],
          "buttons": [{ "name": "查询", "action": "query" }]
        }
      ]
    }
  ],
  "dictionaries": [],
  "endpoints": [],
  "gaps": []
}
```

## 职责

1. **读入并校验上游索引**：加载 `temp/indexer-enhanced.json`，确认 `pages` 是数组；`apiDetails` 与
   `gapAnalysis` 缺失按空处理。`temp/validation-report.json` 存在时只取 `consistencyIssues`。
   任一文件 JSON 解析失败、`indexer-enhanced.json` 缺失或 `pages` 不是数组 → 按「失败处理」警告后退出，
   **不进入组装**。

2. **组装 `pages`**（逐项照 [feature-spec-export](../../references/feature-spec-export.md) §2.1）：
   - 每个 `enhancedIndex.pages[i]` 输出 `pageId`、`pageName`、`route`、`pageType`、`modules`；
     `route` / `pageType` 缺失写 `null`，不改写、不推断；
   - 每个 module 输出 `moduleId`、`moduleName`、`moduleType`、`fields`、`buttons`；
   - 每个按钮输出 `name`（PRD 原文按钮名）与 `action`（归一化动作：`query` / `create` / `update` /
     `delete` / `export` / `import` / `enable` / `disable` / `options` / `tree` / `stats`；未识别写 `null`）。
   - 页面与字段顺序保持与 `indexer-enhanced.json` 一致，便于 diff。

3. **字段映射**（照 §3）：`label` 保留中文原文；`apiFieldName` 取 `field.api.apiFieldName`（无则 `null`）；
   `type` 取 `field.api.apiType`（无则 `"[待确认]"`，**不做类型推断**）；`required` / `readonly` 仅把
   `"Y"`/`"N"` 归一为布尔，条件文本或未识别值写 `null` 并原样放进可选 `prdRules`（`required` / `readonly`
   两个键）；`component` 取 `field.component`；`dictCode` 取 `field.prd.rules.dict`（无则 `null`）；
   `prdSection` 保留 PRD 章节号。无 `prdRules` 时不写该键。

4. **汇总 `dictionaries`**（照 §2.2）：遍历全部 `pages[].modules[].fields[]`，收集非空 `dictCode`，按
   `dictCode` 去重；每项 `dictCode`、`dictName`、`items[{label, value}]`。`dictName` 无来源写 `null`，
   `items` 无来源写 `[]`；解析不完整的字典照常输出，**不合成 gap**。

5. **汇总 `endpoints`**（照 §2.3）：`apiDetails.endpoints` 与各字段 `api.endpoint`（拆成 `method` + `path`）
   取并集；去重键 `method + path`（方法大写、路径原样），同一键合并、`operationId` 取首个非空值；
   每项只输出 `operationId`、`method`、`path`、`summary`，缺失写 `null`。

6. **搬运 `gaps`**（照 §2.4）：来源只有 `gapAnalysis.prdUnmatched`、`gapAnalysis.apiUnmatched` 与
   `validationReport.consistencyIssues`。按下表把上游**名称**映射为 ID，输出
   `pageId`、`moduleId`、`field`、`detail`、`source`、`type`：

   | 输出字段 | 取值规则 |
   |---|---|
   | `pageId` | 用条目的 `page` 在已输出 `pages[].pageName` 中查找，命中取其 `pageId`，否则 `null` |
   | `moduleId` | 用条目的 `module` 在已输出 modules 中查找，命中取其 `moduleId`，否则 `null` |
   | `field` | 取条目的 `label`，无则 `null` |
   | `detail` | 依次取 `reason` / `conflictDesc` / `missingDataSource`；`consistencyIssues` 取 `desc` / `description` / `detail`；均无则 `null` |
   | `source` | `gapAnalysis.*` 写 `"gapAnalysis"`；`consistencyIssues` 写 `"validationReport.consistencyIssues"` |
   | `type` | 按 §2.4 判定表：`api-missing` → `missing-datasource` → `inconsistent` → `prd-unclear` |

   - **不新增、不合成、不合并** gap；上游没有的缺口不补，同名多条不合并；`detail` 文案不改写。
   - `type` 只取 `api-missing` / `missing-datasource` / `inconsistent` / `prd-unclear` 四值。

7. **原子落盘**：先在内存组装完整对象并 `json` 序列化（UTF-8、两空格缩进、末尾换行），写入同目录
   临时文件后原子替换 `temp/feature-spec.json`；序列化或写盘异常时删除临时文件、保留上一轮完整文件，
   按「失败处理」警告后返回。重跑覆盖同名文件并更新 `generatedAt`（幂等）。

8. **只警告、不阻塞**：任何失败都只输出 `[feature-spec] 导出失败：<原因>`，不终止流水线、不回滚前端
   文档；调用方继续 CK0。缺少本文件时，Project Planner 把 `temp/feature-spec.json` 当「未提供」，
   Contract Resolver 按自己的输入校验决定是否终止（本 agent 不为下游伪造页面动作）。

## 失败处理

| 场景 | 处置 |
|---|---|
| `temp/indexer-enhanced.json` 不存在 / 不可读 | 警告 `[feature-spec] 导出失败：indexer-enhanced.json 缺失`，不写文件，返回 |
| `temp/indexer-enhanced.json` 不是合法 JSON | 警告 `[feature-spec] 导出失败：indexer-enhanced.json 解析失败：<位置>`，不写文件 |
| `pages` 缺键或不是数组 | 警告 `[feature-spec] 导出失败：enhancedIndex.pages 缺失或不是数组`，不写文件 |
| `temp/validation-report.json` 缺失 / 非法 | 不影响导出：只跳过 `consistencyIssues`，不写该来源的 gap，不警告失败 |
| `moduleName` / `version` 缺失 | 警告 `[feature-spec] 导出失败：缺少 moduleName 或 version`，不写文件（不猜值） |
| `generatedAt` 无法生成 / 时钟异常 | 警告 `[feature-spec] 导出失败：generatedAt 生成失败`，不写文件 |
| JSON 序列化或磁盘写入失败 | 警告 `[feature-spec] 导出失败：<异常信息>`；删除临时文件，保留上一轮完整文件 |
| 重跑 | 覆盖 `temp/feature-spec.json`，`generatedAt` 更新；其余内容只由输入决定 |

## 边界

- 不新增、不合成事实与 gap；只搬运 `indexer-enhanced.json`、`validation-report.json` 已有条目。
- 不把 `feature-spec` 当契约：鉴权、幂等、错误码、请求/响应体一律留在 Contract Resolver；
  不写 `temp/contract.json`、`temp/coverage-matrix.json`、`temp/project-spec.json`、`temp/data-model.json`。
- 不做类型推断、不补字段中文名、不补字典选项、不改写 PRD 文案。
- 不改写输入文件、不回写前端文档、不写 `shared/` 或最终交付目录。
- 不读 `.env`、密钥、凭据、数据库；不联网；不上传输入文件。
- 输出路径保持相对；除 `generatedAt` 外不写时间戳，不写绝对机器路径。
- 失败只警告，不阻塞流水线；失败时不写半截文件。
