---
name: git-commit
description: 按 cz-git（Conventional Commits）规范自动生成 commit message 并提交推送。当用户输入"/git-commit"、"提交代码"、"commit"、"提交并推送"、"git commit" 等关键词时触发此 skill。即使用户只是隐含地表达了"想提交当前修改"的意图，也应触发此 skill。
disable-model-invocation: true
allowed-tools: true
---

# Git Commit Skill

按 cz-git（Conventional Commits）规范自动分析代码变更，生成 commit message，提交并推送到远程仓库。

## 执行流程

### 步骤 1：检查状态并分析变更（并行执行）

**一次性在同一条消息中并行发出所有 Bash tool calls**，不要分步串行等待：

```bash
# 以下命令全部并行执行
git branch --show-current           # 当前分支
git status                          # 修改状态
git diff --stat                     # 未暂存变更统计
git diff                            # 未暂存变更详情
git diff --cached --stat            # 已暂存变更统计
git diff --cached                   # 已暂存变更详情
git log --oneline -10               # 最近 commit 风格
```

**判断逻辑**：
- 无修改 → 提示"没有需要提交的修改"并退出
- 有未跟踪或已修改的文件 → 继续步骤 2

### 步骤 2：生成 commit message

根据变更内容分析，按 cz-git 规范生成 commit message。

**type 判断规则**：

| type | 判断条件 |
|------|---------|
| `fix` | 修复 bug、解决报错、修复显示问题、修复逻辑错误 |
| `feat` | 新增功能、添加新页面、添加新组件 |
| `docs` | 只修改文档文件（.md、.txt） |
| `style` | 只修改样式文件（CSS、Less、SCSS），不影响逻辑 |
| `refactor` | 代码重构、重命名、调整结构，不改变功能 |
| `test` | 添加或修改测试文件 |
| `chore` | 构建配置、依赖更新、其他杂项 |

**scope 推断规则**：

根据修改文件路径提取 scope：
- `src/views/xxx/` → 取 views 下的第一级目录名（中文映射）
- `src/components/xxx/` → `组件名`
- `src/api/xxx` → `API`
- `src/hooks/xxx` → `hooks`
- `src/utils/xxx` → `工具函数`
- `package.json` → `依赖`
- 多个 scope → 取共同父级或用逗号分隔

**subject 生成规则**：
- 用一句话概括变更的核心内容
- 不超过 50 个字符
- 使用中文
- 不加句号

**body 生成规则**（可选）：
- 列出主要变更点，每行以 `- ` 开头
- 只在有意义的变更时添加 body

**生成格式**：

```
<type>(<scope>): <subject>

<body>
```

**示例**：

```
fix(开工申请): 修复业态细分字段值不在字典中时的展示问题

- 添加 PROJ_BIZ_TYPE_DETAIL 字典数据引用
- 当 typeDetail 值不在字典中时显示 placeholder 但保留原始值提交
```

### 步骤 3：用户确认（交互式）

使用 `AskUserQuestion` 工具展示建议的 commit message，让用户交互式选择。

**AskUserQuestion 配置**：

```json
{
  "questions": [{
    "question": "确认如何使用此 commit message？",
    "header": "提交确认",
    "options": [
      {
        "label": "直接使用",
        "description": "使用建议的 commit message 提交"
      },
      {
        "label": "编辑修改",
        "description": "输入新的 commit message"
      },
      {
        "label": "取消提交",
        "description": "放弃本次提交"
      }
    ],
    "multiSelect": false
  }]
}
```

**展示格式**（在 AskUserQuestion 之前先输出）：

```
建议 commit message:

<type>(<scope>): <subject>

<body>

---
请选择下方操作：
```

**用户选择后处理**：
- **"直接使用"** → 进入步骤 4，使用建议的 message
- **"编辑修改"** → 等待用户输入新 message，验证非空后进入步骤 4
- **"取消提交"** → 提示"已取消提交"并退出 skill

### 步骤 4：执行提交

**根据用户选择执行**：

1. **用户选择"直接使用"**：
   - 使用步骤 2 生成的建议 message
   - 进入步骤 4.1 执行提交

2. **用户选择"编辑修改"**：
   - 等待用户输入新的 commit message
   - 验证用户输入非空，如果为空提示重新输入
   - 使用用户编辑后的 message
   - 进入步骤 4.1 执行提交

3. **用户选择"取消提交"**：
   - 提示"已取消提交"
   - 退出 skill，不执行任何 git 操作

**步骤 4.1：暂存文件**（只添加有实际变更的具体文件，禁止使用 `git add .` 或 `git add -A`）：
```bash
git add <具体文件路径 1> <具体文件路径 2> ...
```

**步骤 4.2：创建提交**（使用 HEREDOC 格式确保正确处理换行）：
```bash
git commit -m "$(cat <<'EOF'
<最终确认的 commit message>
EOF
)"
```

**步骤 4.3：确认提交成功**：
```bash
git log --oneline -1
```

### 步骤 5：推送到远程（必须执行）

**commit 成功后，必须立即执行推送**：

```bash
git push origin <当前分支名>
```

**推送结果处理**：
- **推送成功** → 输出"提交并推送完成"，显示 commit hash 和推送结果
- **推送失败**：
  - 不重试
  - 提示用户推送失败原因
  - 告知 commit 已成功创建，不会丢失
  - 提供手动推送命令：`git push origin <分支名>`

## 注意事项

- 只添加有实际变更的文件，不要使用 `git add .` 或 `git add -A`
- 不要提交包含敏感信息的文件（.env、密钥等）
- 尊重项目已有的 commit message 风格（参考 git log）
- 如果存在 pre-commit hook，让 hook 正常运行，不要使用 `--no-verify`
- commit message 使用中文
