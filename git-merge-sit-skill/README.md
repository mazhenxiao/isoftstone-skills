# git-merge-sit

git-merge-sit 插件，包含 skill：`git-merge-sit`（调用名 `git-merge-sit:git-merge-sit`）。

一键完成「开发分支提交 → 合并到 sit-self 提测分支 → 推送」的 git 工作流；遇到冲突保留现场退出，用户解决冲突后再次触发会自动识别 merging 状态并完成收尾。

## 安装

```bash
/plugin marketplace add mazhenxiao/isoftstone-skills
/plugin install git-merge-sit@isoftstone-skills
```

依赖：git；提交步骤复用 `git-commit` skill（建议同时安装）。

## 调用

```
/git-merge-sit
```

或说"合并到 sit""提测 sit-self""merge sit""提交并合并到 sit"等（`disable-model-invocation: true`，默认手动触发）。

## 状态机入口

触发后先检查 `.git/MERGE_HEAD`：

- 当前在 `sit-self` 且处于 merging → 走 **RESUME** 收尾流程（提交 merge + 推送）
- 其他情况 → 走 **FULL** 完整流程

## FULL 流程

1. 记录开发分支 `DEV_BRANCH` 并校验（不能是 `sit-self` / detached HEAD）
2. 调 `git-commit` 完成提交并推送开发分支（用户取消则终止）
3. 切到 `sit-self`（本地没有则从 `origin/sit-self` 创建）
4. `git pull origin sit`（冲突则打印清单并退出，等 RESUME）
5. `git merge "$DEV_BRANCH"`（冲突同样退出等 RESUME）
6. `git push origin sit-self`

## RESUME 流程

1. `git diff --name-only --diff-filter=U` 确认冲突已全部解决
2. `git add -A` + `git commit --no-edit`（merge 收尾允许的唯一 `add -A` 场景）
3. `git push origin sit-self`

## 约束

- 不使用 `--no-verify`
- 网络操作失败不重试，提示手动命令
- 冲突一律保留现场退出，不在 skill 内自动解决
