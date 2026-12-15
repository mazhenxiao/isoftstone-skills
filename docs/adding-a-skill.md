# 新增 / 修改 / 删除 skill 的流程

本仓库的每个插件都要同时存在于 **6 个地方**：插件目录、`marketplace.json`、根 README 三处、
`.github/workflows/`、以及已安装平台的副本。人记不住 6 处，所以：

> **改完必须跑 `bash scripts/skill-lint.sh`，退出码非零就不许提交。**
> CI 在 `repo-hygiene.yml` 里对全仓库执行它。可选本地闸门见文末。

lint 拦得住"注册面没同步、缓存入库、版本号分叉、链接指向不存在的文件"；
拦不住"文档写得准不准、触发词够不够"——那部分仍靠人读下面的清单。

```bash
bash scripts/skill-lint.sh            # FAIL 非零；WARN 不阻塞
bash scripts/skill-lint.sh --strict   # WARN 也非零
bash scripts/test/skill-lint.test.sh  # 闸门自身的 13 项正反用例，改 lint 必须跑
```

lint 自己也有测试：它在临时目录里造一个最小合规仓库，逐个制造"有目录没注册""marketplace
指向已删目录""版本分叉""README 缺小节""缓存入库""新增本机路径""删插件忘删 workflow"
"豁免之外的新增路径""shell 定界隐患"九类失配，断言每种都被拦、修好后又转绿。
**没有这层测试，闸门可能只是永远返回 0 的装饰。**

---

## 通用：三态都要过的四道关

| 关 | 内容 | 机器判定 |
|---|---|---|
| 唯一源 | 动手前先确认改的是哪份：仓库 ≠ `~/.qoder/skills/` ≠ `~/.claude/plugins/` | — |
| 注册面 | 目录 / marketplace / README 三处 / workflow | ✅ lint FAIL 级 |
| 版本 | `package.json.version` 为唯一真相源，`marketplace.json` 跟随它 | ✅ lint FAIL 级 |
| 生效 | 重装后在运行态验证，不只是文件改了 | — |

版本 bump 规则：

| 变更 | 位 | 例 |
|---|---|---|
| 修 bug，能力面不变 | patch | 1.3.0 → 1.3.1 |
| 新增子命令 / 参数 / 模式 | minor | 1.3.0 → 1.4.0 |
| 破坏既有调用或产物布局 | major | 1.3.0 → 2.0.0 |
| 删除 | 先 major +1 走废弃，再物理移除 | — |

`plugin.json` **不加** version 字段（4 个现有插件都没有，保持一致）。

---

## 一、新增 skill

### 0. 定形态

新 skill 若内含子技能（一份目录里两个 `SKILL.md`），先确认宿主会不会发现嵌套：
已安装插件的 356 个 skill 全在 `skills/<name>/SKILL.md` 一层，**没有 depth>1 的先例**，
默认按"不会被发现"设计。子技能走主入口的 `mode=` 转发，不复制目录制造第二份快照。

### 1. 取源

只认运行时生效的那份，并 `diff -rq` 出所有候选副本确认谁是最新。
本仓库吃过这个亏：同一 skill 3 份副本、2 份是旧的，且 `backend/` 与独立副本已在 5 个文件上分叉。

### 2. 净化

```bash
rsync -a --exclude='__pycache__/' --exclude='.pytest_cache/' --exclude='*.py[cod]' \
       --exclude='temp/' --exclude='.DS_Store' --exclude='.venv/' <源>/ <目标>/

grep -rnE "/Users/|Path\.home\(\)|expanduser|~/\.(qoder|claude)" --include='*.md' --include='*.py' --include='*.sh' <目标>
grep -rniE "token|secret|password|api[_-]?key" --include='*.py' --include='*.json' <目标>
```

判定口径：

- **本机绝对路径** → 必须清零。lint 会 FAIL。
- **`Path.home()` 拼串** → 允许，但必须同时具备①可被命令行参数覆盖 ②缺依赖时 skip 而非 fail。
  例：`prepare_prd.py` 有 `--convert-script`，`test_prepare_prd.py` 有
  `skipUnless(HAS_DOCX and real_converter_usable())`。lint 记 WARN 提醒人核对。
- **测试数据里故意写的 `/Users/dev/x`** → 保留（那是被测规则的输入）。
- **文档里的来源说明**（"从 `~/.qoder/skills/xxx` 快照而来，保持同步"）→ 必须重写掉，
  这种句子是分叉的制度化。

**shell 写法坑（实测命中三次）**：`$VAR` 紧跟全角标点时，bash 会把高位字节并进变量名，
运行到那一行直接 `unbound variable` 崩掉——而且只在**走到该分支时**才暴露，
`bash -n` 查不出来。写中文提示语一律用 `${VAR}` 定界。lint 已把这条设成 FAIL。

```bash
echo "值 $path，不是本插件"     # 坏：运行到这里才炸
echo "值 ${path}，不是本插件"   # 好
```

### 3. 建骨架

```text
<name>-skill/
├── .claude-plugin/plugin.json     # name / description / author（不写 version）
├── package.json                   # version（真相源）+ scripts.test + pi.skills
├── skills/<name>/                 # 净化后的树
├── README.md                      # 完整说明 + 端到端示例
├── install.sh                     # install / uninstall / check
├── test/run.sh                    # 唯一测试入口，CI 调它
└── docs/YYYY-MM-DD-<name>-design.md
```

`plugin.json.description` 写**触发场景**而不是功能罗列——自动命中率取决于它。

### 4. 注册（6 处）

- [ ] `.claude-plugin/marketplace.json` 追加条目，`version` = `package.json.version`
- [ ] 根 README `/plugin install <name>@isoftstone-skills`
- [ ] 根 README clone 直装那句
- [ ] 根 README `### <name>` 小节 —— 固定骨架：介绍段 → `| 用法 | 说明 |` 表 →
      （参数多时加模式表）→ 差异化行为段 → `完整说明：见 …`
- [ ] 根 README `## 依赖` 加一行
- [ ] `.gitignore` 补该插件专属的运行产物

### 5. CI

`.github/workflows/<name>.yml`，`paths` 过滤 `<name>-skill/**` 与自身，
`permissions: contents: read`。**不要**插值任何 `github.event.*` 字段进 shell。

工作目录陷阱：若测试依赖 `sys.path` 相对定位，`test/run.sh` 内部先 `cd` 到技能根，
不要在 workflow 里裸跑 `pytest`。

### 6. 验证（证据先于结论）

| 项 | 命令 | 门槛 |
|---|---|---|
| 单测 | `bash <name>-skill/test/run.sh` | 全绿，**把通过数原样贴出来** |
| shell | `bash -n <name>-skill/install.sh <name>-skill/test/run.sh` | 0 |
| 安装态 | `install.sh install` → 确认调用名可见 → `check` → `uninstall` | 只动指向本目录的软链 |
| 冒烟 | 用自带 fixture 实跑一次 | 产物结构与声明一致 |
| 一致性 | `bash scripts/skill-lint.sh` | 0 FAIL |

### 7. 提交

新分支 `feat/<name>`，三段式：

```
feat(<name>): 引入…插件
test(<name>): 增加…套件与 CI 工作流
docs(<name>): 补充插件说明、主页用法与设计文档
```

按路径精确 add，不用 `git add -A`（仓库里有 `.qoder/worktrees/` 整棵副本）。

---

## 二、修改 skill

### M0 定位唯一源

`~/.qoder/skills/` 是**实体目录不是软链**，仓库改完它不会跟着变。三处都要对齐。

### M1 读设计意图

先读 `docs/*-design.md`。改动若违反原设计，**先改设计文档再改代码**，不要默默偏。

### M2 改实现必须同批带上「行为说明面」

只改脚本不改 SKILL.md = 文档说谎。share-task 的历史提交几乎每个 fix 都同时动这四类：

| 层 | 例 |
|---|---|
| 脚本 | `scripts/relay-core.cjs` |
| 行为契约 | `skills/<子技能>/SKILL.md` |
| 协议 / 规则文档 | `references/relay-protocol.md` |
| 测试 | `test/*.test.sh` |

### M3 只有能力面变化才动公开面

新增子命令 / 参数 / 模式时：`plugin.json.description` + `marketplace.json.description`
（触发词变了必改）+ 根 README 用法表 + 子 README 示例。纯内部重构不动这些。

### M4 测试数量只升不降

降了要解释删了哪条、为什么。跑 `test/run.sh` 并贴通过数。

### M5 版本 + 变更说明

按上面的 bump 规则改 `package.json`，**同步改 `marketplace.json`**（漏改 lint 直接 FAIL）。

### M6 重装生效 + 扫死链

```bash
bash <name>-skill/install.sh install
find ~/.claude/plugins -maxdepth 1 -type l ! -exec test -e {} \; -print
```

`install.sh uninstall` 的判据是"只处理指向本目录的软链"，**仓库搬过位置后旧软链它自己清不掉**
（实测存在指向已删除路径的 `share-task` 死链）。扫出来手工删。

### M7 提交

`fix(<name>): <根因与修法>` —— 把"为什么会坏"写进标题，参考
`35f6f51 fix(share-task): sync-index 加内容闸门与上一版备份，一次拼串错误不再把注册表清成 0 字节`。

---

## 三、删除 skill

### D0 blast radius（先于任何删除动作）

```bash
git grep -n "<name>" -- . ':!.qoder'
```

**必须排除 `.qoder/worktrees/`**，里面有整棵仓库旧副本，会污染结果。
本仓库已存在真实跨插件依赖：`generate-prd-guide` 的 `backend/SKILL.md`、
`agents/shared/spec-loader.md`、`backend/scripts/prepare_prd.py` 都引用 **doc-to-markdown**。
有下游引用就先迁移，不许直接删。

### D1 选删除类型

| 类型 | 动作 |
|---|---|
| 废弃过渡（默认） | 保留目录，根 README 小节标 `⚠️ 已废弃，请改用 X`，marketplace 保留但描述加注 |
| 彻底移除 | 走 D2–D4 |
| 只移出 marketplace | 摘注册、留代码（团队内部继续 clone 用） |

已安装插件的用户在下次更新时会因条目消失而报错，所以默认走废弃过渡。

### D2 uninstall 必须早于 rm -rf

```bash
bash <name>-skill/install.sh uninstall   # 脚本在被删目录里，删了就跑不了
```

再手工清：`~/.claude/plugins/installed_plugins.json` 的条目、`~/.qoder/skills/<name>`
实体目录、D-M6 那类死链。

### D3 摘注册面（与新增的 6 处逆序一一对应）

- [ ] 删 `.github/workflows/<name>.yml` —— **忘删的话 lint 会 FAIL**（paths 指向不存在目录）
- [ ] 根 README 4 处：安装命令行、clone 直装句、`### <name>` 整节、依赖行
- [ ] `.claude-plugin/marketplace.json` 删条目
- [ ] `.gitignore` 删该插件专属行
- [ ] `rm -rf <name>-skill/`（设计文档随目录一起走；结论值得留档就移进 `docs/archive/`）
- [ ] 其他插件里指向它的链接与说明一并改掉

### D4 提交

`chore(<name>): 移除插件，原因…` + `docs: 同步主页 README 与 CI`。
正文写清替代方案与下游影响面。

---

## 本地闸门（可选）

仓库不能把 `.git/hooks` 提交进去，用 `core.hooksPath` 分发：

```bash
git config core.hooksPath scripts/hooks
```

`scripts/hooks/pre-commit` 存在时会在提交前跑 lint。不配也不影响 CI 拦截。

---

## lint 覆盖不到的部分（仍靠人）

- 触发词写得够不够 —— 只影响自动命中率，机器判不了好坏
- 行为说明与实现是否真的对得上 —— 只能靠 M2 的自觉 + code review
- 设计文档是否被遵守 —— 违反设计时先改文档这条没有机器闸门
- `LEGACY_HOME_PATHS` 豁免清单只许删不许加：新增条目等于当场降低标准，评审时要盯住
