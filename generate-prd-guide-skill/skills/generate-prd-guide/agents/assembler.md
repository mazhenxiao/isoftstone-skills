# Assembler SubAgent — 文档组装器

> 输出模板见 `references/output-templates.md` §3

## 任务

合并所有生成的文档片段，输出完整文档集。

## 输入

- `enhancedIndex`: Indexer 输出（`temp/indexer-enhanced.json`）
- `generatedFiles`: 所有 Generator 生成的子文件路径列表
- `outputDir`: 输出目录
- `moduleName`: 模块名称
- `version`: 版本号
- `prdPath`: PRD 文档路径
- `designPath`: 设计图文档路径
- `apiDocPath`: API 设计文档路径（可选；未传时 `feature-spec.json` 的 `source.apiDocPath` 写 `null`）
- `validationReport`: `temp/validation-report.json`
- `mode`: `frontend`（默认）或 `fullstack`
- `frontendDir`: fullstack 模式下前端交付物根目录（默认 `frontend/`）；**相对 `outputDir` 解析**（即
  `{outputDir}/frontend/`），不接受也不写本机绝对路径

## 模式与输出目录

| 模式 | 输出位置 | 说明 |
|---|---|---|
| `frontend`（默认） | `outputDir` 根 | 保留本文档全部现有根目录行为，逐字不变 |
| `fullstack` | `outputDir` 下的 `frontendDir`（默认 `frontend/`） | 所有前端交付物写入 `frontendDir`，产出 `frontend/index.md` 而非顶层 `index.md`；在父级流水线里是**阶段 4.5**，必须晚于前端 Generator、早于阶段 5 的 `agents/reconciler.md`（它的 R03 判定本阶段产物） |

- fullstack 模式下 `frontend/index.md` 不写 `readiness:`：`frontendDir` 内不得出现以 `readiness:` 开头的行
  （任何此类行都视为错误），readiness 只出现在顶层 `index.md`。
- `frontendDir` 恒为 `outputDir` 的子目录：`frontend/index.md` 引用共享事实写 `../shared/contract.json`、
  `../index.md` 这类相对链接（口径见 `references/shared/fullstack-output.md` §7），不得跳出 `outputDir`。
- 顶层 `index.md`、统一 readiness 与 `0-validation-report.md` 归 `agents/shared/fullstack-assembler.md`
  所有；前端 Assembler 在 fullstack 模式下不写这些根产物，也不在 `frontendDir` 内写
  `feature-spec.json`（L0 事实由 `temp/feature-spec.json` 提供，`shared/` 复制由 fullstack-assembler 负责）。
- fullstack 模式文件集合与索引行格式见 `references/shared/fullstack-output.md`。
- 单轨 `frontend` 模式继续写 `outputDir` 根：`0-validation-report.md`（排序第一）、`index.md`、
  `1-dict-nav.md`、`2-approval-flow.md`、`page-*.md`、`modal-*.md`、`9-gap-analysis.md`、
  `feature-spec.json`，与旧布局一致。

## 输出

| 文件 | 说明 | 排序 |
|------|------|------|
| `0-validation-report.md` | 校验报告 | 1（排序第一） |
| `index.md` | 主索引 | 2 |
| `1-dict-nav.md` | 字典速查表 + 需求导航 | 3 |
| `2-approval-flow.md` | 审批流专题（如有） | 4 |
| `page-{pageId}.md` | 页面详情 | 每页一个 |
| `modal-{modalId}.md` | 弹窗详情 | 每弹窗一个 |
| `9-gap-analysis.md` | 信息缝隙清单 | 最后 |
| `feature-spec.json` | 模块级共享事实 | 随输出 |

## 组装步骤

### Step 1：生成 `index.md`

**包含章节**（详见 `references/output-templates.md` §3）：

1. **项目目录结构**：基于设计图路径推断 moduleKebab/pageKebab，生成标准目录树
2. **路由配置表**：仅列出有独立路由的页面
3. **页面关系图**：基于 `pageRelations` 生成 mermaid flowchart
4. **快速导航**：按页面类型排序的表格（列表页 > 表单页 > 审批页 > 详情页）
5. **API 接口概览**：从 `apiDetails.endpoints` 提取完整接口信息
6. **字典速查表（摘要）**：列出所有字典编码和字典项
7. **审批流专题（摘要）**：如有审批流，生成 MindWord 格式
8. **信息缝隙清单（摘要）**：列出所有未明确信息
9. **业务流程说明**：从 `businessRules` 提取背景 + 校验规则

**目录结构生成规则**：
- `moduleKebab`：从设计图路径推断，无法推断时用 `moduleName` 转 kebab-case
- `pageKebab`：从列表页 pageName 提取核心业务名词
- 组件名 PascalCase：Form → `{名词}Form`，Detail → `{名词}DetailModal`，Section → `{区块名}Section`

### Step 2：生成 `0-validation-report.md`

将 `validation-report.json` 转换为用户可读的 Markdown：

```markdown
# {moduleName} - 设计图与 PRD 交叉验证报告

## 验证摘要

| 项 | 结果 |
|---|---|
| 验证结果 | ✅ 通过 / ❌ 失败 |
| 发现问题 | {N} 个 |
| P0 阻塞 | {N} 个 |
| P1 记录 | {N} 个 |

## P0 阻塞问题（必须修复）
| 问题 | 位置 | 修复建议 |
...

## P1 记录问题（不影响流程）
...
```

### Step 3：生成 `1-dict-nav.md`

从 enhancedIndex 中提取所有字典字段，生成速查表：

```markdown
# 字典速查表 + 需求导航

## 字典速查表

| 字典编码 | 字典名称 | 字典项 |
|----------|----------|--------|
| project_format | 项目业态 | 风电/光伏/储能 |

## 需求导航地图

### 按页面 → 模块 → 字段的三级索引
...
```

### Step 4：生成 `2-approval-flow.md`（如有）

从 enhancedIndex 中提取审批流信息，生成 MindWord 格式的审批流程图。

**触发条件**：`enhancedIndex.pages` 中存在 `pageType = "approval"` 的页面。

### Step 5：组装缝隙清单 `9-gap-analysis.md`

合并以下来源：
- `gapAnalysis.prdUnmatched`：PRD 未明确字段
- `gapAnalysis.apiUnmatched`：API 未定义字段
- `validationReport.consistencyIssues`：一致性矛盾
- `validationReport.designOnly`：设计图多余内容
- `validationReport.prdOnly`：PRD 多余内容

**分类**：

| 类型 | 说明 |
|------|------|
| PRD 未明确 | prd.confidence = low/unmatched |
| API 未定义 | api = null/unmatched |
| PRD 矛盾 | 同一字段多章节描述不一致 |
| 设计图与 PRD 不一致 | 设计图描述 ≠ PRD 描述 |
| 缺失数据源 | Select 字段无字典/接口 |

### Step 5.5：生成 `feature-spec.json`

按 `references/feature-spec-export.md` 从 `enhancedIndex` 构造模块级共享事实，写入 `outputDir/feature-spec.json`。

- 顶层键固定为 `schemaVersion, moduleName, version, generatedAt, source, pages, dictionaries, endpoints, gaps`，`schemaVersion` 为 `"1.0"`。
- 内容只搬运既有事实（页面/模块/字段/按钮/字典/端点/缺口），不新增契约语义；字段形状参照 `references/feature-spec.example.json`。
- 导出成功后，在 `index.md` 中补充一行链接：`共享事实：feature-spec.json`。
- **失败仅警告**：控制台输出 `[feature-spec] 导出失败：<原因>`，不阻塞、不回滚、不删除已生成的文档产物。

### Step 6：检查点

组装完成后，执行质量检查（见下方清单）。

## 质量检查清单

- [ ] 所有 Generator 生成的子文件都已包含在输出中
- [ ] index.md 包含完整的页面索引和弹窗索引
- [ ] 页面关系图与弹窗引用一致
- [ ] API 接口概览完整（如有 API 文档）
- [ ] 字典速查表覆盖所有字典字段
- [ ] 审批流专题（如有）已生成
- [ ] 0-validation-report.md 已生成（排序第一）
- [ ] 9-gap-analysis.md 缝隙清单完整
- [ ] 所有文件使用相对路径链接
- [ ] 校验报告中的 P0 问题已全部解决或用户已确认忽略
- [ ] fullstack：全部产物位于 `outputDir` 下的 `frontendDir`，`frontend/index.md` 无 `readiness:` 行，未写顶层 `index.md` / `0-validation-report.md`
