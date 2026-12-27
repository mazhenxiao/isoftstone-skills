---
name: gbrain-workflow
description: gbrain 知识管理与 Codex 集成工作流。在开发任务前自动查询规范，开发后自动沉淀经验。触发词：gbrain、存入知识库、查规范、经验沉淀、知识管理。典型场景：使用组件前查规范、修复bug后存经验、接口联调后更新契约。
---

# gbrain 工作流

gbrain 是 Codex 的长期记忆层，用于沉淀开发规范、积累经验、管理需求文档。

## 依赖的 MCP 工具

| 工具 | 用途 | 参数 |
|------|------|------|
| `mcp__gbrain__put_page` | 写入/更新页面 | `slug`, `content` |
| `mcp__gbrain__get_page` | 读取页面 | `slug` |
| `mcp__gbrain__query` | 语义搜索 | `query`, `limit` |
| `mcp__gbrain__search` | 关键词搜索 | `query`, `limit` |
| `mcp__gbrain__add_tag` | 添加标签 | `slug`, `tag` |
| `mcp__gbrain__list_pages` | 列出页面 | `limit`, `tag` |

## 页面结构

```
rules/              — 开发规范（组件、API、编码约定）
  comp-{name}       — 组件规范（如 comp-storage、comp-upload）
  api-{module}      — 接口契约（如 api-preproject）
  coding-{topic}    — 编码规范（如 coding-tsx、coding-naming）
experiences/        — 踩坑经验
  {module}-{issue}  — 如 preproject-attachment-validation
projects/           — 项目上下文
  {module-name}     — 如 preproject-apply
```

## 自动触发机制

本 skill 通过 **AGENTS.md 规则**实现自动触发，无需用户手动调用：

1. AGENTS.md 的"复杂任务工作流"中，**Step 0 是知识检索**（强制执行）
2. AGENTS.md 的"gbrain 知识管理"段定义了查询/存储规则
3. **会话结束前**必须将本次学到的知识沉淀到 gbrain
4. **代码修改完成后**自动触发 gbrain 沉淀（新增）

**判断任务模块的方法**：
- 从用户输入中提取关键词（如"储能"→ rules/comp-storage）
- 从当前编辑的文件路径推断（如 `src/views/overseas/preproject-apply/` → 预立项模块）
- 从组件名推断（如 `DoubleInputNumber` → comp-storage）

**会话结束前沉淀**：
- 回顾本次会话修复了哪些问题、学到了哪些规范
- 用 `put_page` 存入对应的 slug（rules/ 或 experiences/）
- 这是强制步骤，不可跳过

**代码修改后自动沉淀**（新增）：
- 每次 `edit` 工具调用完成后，自动判断是否需要沉淀
- 判断规则：
  - 修改了组件文件（`components/`）→ 检查是否涉及组件规范变更 → `rules/comp-{name}`
  - 修复了 bug（用户提到"bug"/"修复"/"不工作"）→ `experiences/{module}-{issue}`
  - 修改了 API 相关文件（`api/`）→ `rules/api-{module}`
  - 修改了业务模块文件 → `experiences/{module}-{issue}`
- 沉淀内容格式：
  ```markdown
  ---
  name: {简短名称}
  description: {一句话描述}
  tags: [{模块名}, {类型：规范/经验/组件/接口}]
  ---

  # {标题}

  ## 问题
  {描述遇到的问题}

  ## 原因
  {分析根因}

  ## 解决方案
  {具体修改的代码和行号}

  ## 修改文件
  - {文件路径}
  ```
- 如果 slug 已存在 → 提示用户确认覆盖
- 如果 slug 不存在 → 自动写入
- 如果 gbrain 不可达 → 跳过，不阻塞开发

## 工作流程

### Phase 1: 开发前查询（自动）

**触发条件**：开始新任务、使用组件、调用接口

**步骤**：
1. 从用户输入或文件路径提取关键词
2. 用 `query` 搜索 `rules/` 下相关规范
3. 如找到，`get_page` 读取完整内容
4. 将规范应用到开发中

**示例**：
```
用户："修改储能规模组件的单位"
→ 提取关键词："储能"、"组件"、"单位"
→ mcp__gbrain__query query="储能 组件 规范" limit=5
→ 命中 rules/comp-storage
→ mcp__gbrain__get_page slug="rules/comp-storage"
→ 按规范修改代码
```

### Phase 2: 开发后沉淀（自动）

**触发条件**：修复 bug、接口联调完成、组件踩坑

**步骤**：
1. 组织内容（问题、原因、解决方案）
2. 用 `put_page` 写入 gbrain
3. 用 `add_tag` 添加标签便于检索

**示例**：
```
修复了附件校验不触发的 bug
→ put_page slug="experiences/preproject-attachment-validate" content="---
name: 附件校验不触发
description: DoubleInputNumber 组件的 validator 方法调用方式
tags: [预立项, 附件, 校验]
---

# 附件校验不触发

## 问题
提交表单时附件必填校验没有提示

## 原因
1. handleSubmit 没有 try-catch，错误被吞掉
2. DoubleInputNumber 不是标准表单控件，name 绑定无效

## 解决方案
1. handleSubmit 添加 try-catch + message.error
2. 使用自定义 validator 直接检查子字段值
"
```

## 检查点（需用户确认）

| 场景 | 是否自动 | 说明 |
|------|---------|------|
| 查询规范 | ✅ 自动 | 只读操作，无风险 |
| 新建页面 | ✅ 自动 | 新 slug，无冲突 |
| 覆盖已有页面 | ⚠️ 需确认 | 提示用户"页面已存在，是否覆盖" |
| 删除页面 | ❌ 禁止 | 不在自动流程中，需用户主动操作 |
| 批量操作 | ⚠️ 需确认 | 超过 3 个页面时提示确认 |

## 错误处理

| 错误 | 处理 |
|------|------|
| gbrain 不可达 | 跳过查询/存储，继续开发，不阻塞 |
| put_page 失败 | 重试 1 次，仍失败则提示用户手动操作 |
| query 无结果 | 正常，说明暂无相关规范，继续开发 |
| slug 冲突 | 提示用户选择覆盖或新建 |

## 存储模板

```markdown
---
name: {简短名称，如"储能组件规范"}
description: {一句话描述，用于搜索匹配}
tags: [{模块名}, {类型：规范/经验/项目}]
---

# {标题}

## 问题
{描述遇到的问题或规范内容}

## 原因
{分析根因}

## 解决方案
{具体的解决方案和代码}
```

**tags 取值规范**：
- 模块名：预立项、机会管理、开工管理、立项
- 类型：规范、经验、组件、接口、项目
