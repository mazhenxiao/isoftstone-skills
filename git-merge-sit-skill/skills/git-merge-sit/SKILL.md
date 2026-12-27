---
name: git-merge-sit
description: 一键完成「开发分支提交 → 合并到 sit-self 提测分支 → 推送」的 git 工作流。当用户输入"/git-merge-sit"、"合并到sit"、"提测sit-self"、"merge sit"、"提交并合并到sit"、"合到sit测试"等关键词时触发此 skill。即使用户只是隐含表达"提测"、"把当前分支合到测试环境"、"合并分支到sit"等意图,也应触发此 skill。冲突时保留现场,用户解决后再次触发会自动收尾。
disable-model-invocation: true
allowed-tools: true
---

# Git Merge Sit Skill

一键把当前开发分支的改动合并到 `sit-self` 提测分支并推送。覆盖完整链路:开发分支提交推送 → 切 sit-self → 拉 origin/sit → 合并开发分支 → 推送 sit-self。冲突时保留现场,解决后再次触发自动收尾。

## 核心机制:状态机入口

触发后第一步必须判断 `sit-self` 是否处于**未完成的 merge**。判断依据:`.git/MERGE_HEAD` 文件是否存在(它在 `git pull` / `git merge` 产生冲突未完成时由 git 自动创建,merge 完成后自动删除)。

```bash
# 判断方式:检测当前是否在 sit-self 且处于 merging 状态
git branch --show-current                                  # 当前分支
test -f "$(git rev-parse --git-dir)/MERGE_HEAD" && echo "MERGING" || echo "CLEAN"
```

- 当前在 `sit-self` **且** `MERGING` → 走【RESUME 收尾流程】(说明上次冲突停在这里)
- 其他情况 → 走【FULL 完整流程】

这个入口是整个 skill 的关键:它让用户解决完冲突后不必记任何手动命令,只需再触发一次 `/git-merge-sit`,skill 自动识别 merging 状态并完成收尾。

---

## FULL 完整流程

### 步骤 1:记录开发分支并校验

```bash
DEV_BRANCH=$(git branch --show-current)
```

- 若 `DEV_BRANCH` 是 `sit-self` → 提示"当前已在 sit-self,无需合并自己"并退出
- 若 `DEV_BRANCH` 为空或处于 detached HEAD → 提示并退出

记录 `DEV_BRANCH` 是为了后续 `git merge` 知道要合并哪个分支。

### 步骤 2:提交并推送开发分支

使用 `git-commit` skill 的完整流程完成本步(它会自动分析变更、生成 cz-git 规范的 commit message、通过 `AskUserQuestion` 让用户确认、暂存具体文件、commit、`push origin $DEV_BRANCH`)。

- 若用户在 `git-commit` 中选择「取消提交」→ **终止整个流程**,不切分支、不做后续操作
- 提交推送成功后继续步骤 3

复用而非内联 `git-commit` 的逻辑,是为了保持 commit message 风格与暂存规则(只加具体文件、不用 `git add .`)的统一,避免两处实现漂移。

### 步骤 3:切换到 sit-self

```bash
# 本地已有 sit-self
git checkout sit-self

# 本地没有,从远程创建
git checkout -b sit-self origin/sit-self
```

- 切换失败(通常因工作区有未提交修改)→ 提示"工作区不干净,请先 stash 或 commit",终止流程

### 步骤 4:拉取 origin/sit 最新

```bash
git pull origin sit
```

把 `origin/sit` 的最新内容合进当前 `sit-self`,保证提测分支基于最新的 sit。

- **产生冲突** → 打印冲突文件清单(`git diff --name-only --diff-filter=U`)→ 提示用户"pull origin sit 出现冲突,请解决后重新触发 /git-merge-sit 完成收尾"→ **退出**(后续走 RESUME,因为此时 `MERGE_HEAD` 已存在)
- **网络失败** → 提示失败原因,终止,不重试
- 无冲突继续

### 步骤 5:合并开发分支

```bash
git merge "$DEV_BRANCH"
```

- **产生冲突** → 打印冲突文件清单(`git diff --name-only --diff-filter=U`)→ 提示用户"merge $DEV_BRANCH 出现冲突,请解决后重新触发 /git-merge-sit 完成收尾"→ **退出**(后续走 RESUME)
- **无冲突** → git 默认生成 merge commit(形如 `Merge branch 'feature/xxx' into sit-self`),继续步骤 6

不使用 `--no-ff` 或自定义 message,保留 git 默认 merge commit 便于追溯合并来源。

### 步骤 6:推送 sit-self

```bash
git push origin sit-self
```

- 推送成功 → 输出"合并并推送完成",展示 merge commit hash 与推送结果
- 推送失败 → 不重试,提示失败原因与手动命令 `git push origin sit-self`,告知 merge 已完成不会丢失

---

## RESUME 收尾流程

当步骤 0 判定处于 merging 状态时执行。此时用户已在 sit-self 上解决了冲突(无论来自 pull 还是 merge),需要完成最后的 commit + push。

### 步骤 R1:检测冲突是否已全部解决

```bash
git diff --name-only --diff-filter=U
```

- 输出**非空**(仍有 unmerged paths)→ 提示"还剩 N 个文件未解决:"并列出文件清单,退出,等用户继续解决
- 输出**为空**(冲突已全部解决,但仍处 merging 状态)→ 继续步骤 R2

### 步骤 R2:完成 merge commit

```bash
git add -A
git commit --no-edit
```

- `git add -A`:这是 **merge 收尾的例外场景**,允许使用 `add -A`。原因是 merge 冲突的文件必须全部标记为已解决才能提交,而这些文件都是本次 merge 产生的冲突文件,不存在误提交无关变更的风险。这与 `git-commit` skill 中"禁止 `git add .`/`add -A`"的规则并不冲突——后者针对的是日常提交场景,目的是避免把无关的临时文件混入 commit。
- `git commit --no-edit`:使用 git 准备好的默认 merge commit message(形如 `Merge branch 'xxx' into sit-self`),不打开编辑器、不自定义。

### 步骤 R3:推送 sit-self

```bash
git push origin sit-self
```

成功则输出"收尾完成,已推送 sit-self";失败则提示手动命令。

---

## 错误处理速查

| 场景 | 处理 |
|------|------|
| 当前分支就是 sit-self(FULL) | 提示无意义,退出 |
| `git-commit` 中取消提交 | 终止整个流程,不切分支 |
| 切 sit-self 失败(工作区脏) | 提示先 stash/commit,终止 |
| `pull origin sit` 冲突 | 打印清单,退出,等 RESUME |
| `pull origin sit` 网络失败 | 提示原因,终止,不重试 |
| `merge $DEV_BRANCH` 冲突 | 打印清单,退出,等 RESUME |
| RESUME 时仍有未解决冲突 | 列出文件,退出 |
| `push sit-self` 失败 | 不重试,提示手动命令 |

## 注意事项

- 全程不使用 `--no-verify`,尊重项目 pre-commit hook
- 不重试任何网络操作(push/pull),失败即提示用户手动处理,避免重复请求
- 冲突一律保留现场后退出,由 RESUME 流程统一收尾,不在 skill 内尝试自动解决冲突
- `DEV_BRANCH` 仅在 FULL 流程记录;RESUME 不需要它(merge 来源已在 merging 状态中确定)
