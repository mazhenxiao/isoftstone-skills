# git-commit

git-commit 插件，包含 skill：`git-commit`（调用名 `git-commit:git-commit`）。

按 cz-git（Conventional Commits）规范自动分析变更、生成中文 commit message，经用户确认后暂存具体文件、提交并推送当前分支。

## 安装

```bash
/plugin marketplace add mazhenxiao/isoftstone-skills
/plugin install git-commit@isoftstone-skills
```

依赖：git。

## 调用

```
/git-commit
```

或直接说"提交代码""commit""提交并推送"等（该 skill 默认仅手动调用，`disable-model-invocation: true`）。

## 流程

| 步骤 | 动作 |
|------|------|
| 1 | 并行执行 git branch/status/diff/log 分析变更 |
| 2 | 按 cz-git 规则生成 `<type>(<scope>): <subject>`（中文 subject、≤50 字） |
| 3 | 交互式确认：直接使用 / 编辑修改 / 取消提交 |
| 4 | `git add <具体文件...>` → `git commit`（HEREDOC） |
| 5 | `git push origin <当前分支>`（推送失败不重试，提示手动命令） |

## 约束

- 禁止 `git add .` / `git add -A`，只暂存有实际变更的具体文件
- 不提交 `.env`、密钥等敏感文件
- 不使用 `--no-verify`，尊重项目 pre-commit hook
- commit message 使用中文，style 类型仅用于纯样式文件
