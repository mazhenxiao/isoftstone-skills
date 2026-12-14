# generate-prd-guide 收录设计

日期：2026-12-14 · 分支：`feat/generate-prd-guide`

## 意图与动因

`generate-prd-guide` 一直在 `~/.qoder/skills/` 单机演进，仓库里没有出处。后果已经实测到：

- 同一 skill 存在 **3 份副本**，其中 2 份是旧的——`ai/pm3-case/skills/generate-prd-guide`
  停在 v2（132K，无 backend/scripts/tests），`~/.qoder/skills/generate-backend-guide`
  与树内 `backend/` 已在 `SKILL.md`、`assembler.md`、`reconciler.md`、`validator.md`、
  `output-templates.md` 五个文件上分叉。
- 没有 CI，221 个用例只在作者本机跑过；换机器即失守。
- 别人无法通过 marketplace 安装，团队用不上。

收录动机是**把唯一真相源从个人 home 目录迁进仓库**，并让测试在 CI 上常态化。

## 目标 / 非目标 / 反目标

| | |
|---|---|
| 目标 | 插件形态可 `/plugin install`；221 用例进 CI；根 README 有能照着敲的使用说明 |
| 非目标 | 不改 skill 的任何生成规则；不重构 v2/v3 文档史；不给 img2yaml/isoftstone 补骨架 |
| 反目标 | 出现第二份需要同步的 `generate-backend-guide` 副本——**这次分叉的成因本身就是失败** |

## 约束

1. `SKILL.md:94`：`mode=backend` 下 **`backend/` 就是后端技能的根**，`backend/SKILL.md`
   与 `backend/agents/*` 里的 `<skill>/scripts/...` 一律在 `backend/` 内解析。
   → 任何拆分、转发、复制或移动 `backend/` 的做法都要重写路径解析。
2. `backend/tests/*.py` 用 `sys.path.insert(parents[1] / "scripts")` 定位被测脚本；
   `tests/fullstack/*.py` 用 `from scripts.fullstack.X import ...`，依赖
   `python3 -m pytest` 把 CWD 塞进 `sys.path[0]`。
   → 测试**必须在技能根执行**，换工作目录即 import 失败。
3. 脚本纯 stdlib，无 pip 依赖，与 doc-to-markdown 不同，不需要 `requirements.txt`/`deps`。
4. `.docx` 输入依赖同机安装的 doc-to-markdown（`prepare_prd.py:37` 探测
   `~/.qoder/skills/doc-to-markdown/scripts/convert.py`）。

## 方案对比与取舍

| 方案 | 做法 | 为何不选 |
|---|---|---|
| **A 单插件单入口**（选） | `skills/generate-prd-guide/` 整棵树照搬，含 `backend/`；后端走 `mode=backend` | — |
| B 单插件双入口 | A 之上再复制一份 `skills/generate-backend-guide/` | 直接撞上反目标：制造第二份需手工对齐的快照，正是眼下分叉的成因 |
| C 并入 `isoftstone-skill` | 塞进现有 bug 修复插件 | 语义不符（该插件是 bug 编排），体积差两个数量级（132K vs 1.5M），升级节奏互相拖累 |

### 关于「嵌套 SKILL.md 能否被发现」的实测

形态 A 的唯一风险是 `backend/SKILL.md`（自带 `name: generate-backend-guide`）在插件形态下
不被注册，从而少一个调用名。spike 结论：扫遍 `~/.qoder/plugins/` 与 `~/.claude/plugins/`
的已安装插件，**356 个 SKILL.md 全部落在 `skills/<name>/SKILL.md` 一层，depth>1 为 0**，
没有任何嵌套被扫描到的先例——不赌。

不赌的代价为零：根 `SKILL.md` 的 description 触发词**已包含**「后端开发指南 / 接口契约 /
数据模型 DDL / backend guide / API contract / PRD to backend」，自然语言触发不受影响，
只少一个显式的 `:generate-backend-guide` 调用名，用 `mode=backend` 代替。

## 已定的执行事项

- 目录名 `generate-prd-guide-skill/`，与 marketplace `path` 一致（沿用另 4 个插件命名）。
- `install.sh` 复用 doc-to-markdown 骨架，三处改动：插件名、无 `deps` 子命令、
  `check` 改验 `python3` + `pytest` + `compileall` + doc-to-markdown 是否在场。
  顺带 `compileall` 生成的 `__pycache__` 立刻清掉。
- `test/run.sh` 分 `==> fullstack` / `==> backend` 两段，先 `cd` 到技能根（约束 2）。
- 净化：排除 `__pycache__`、`.pytest_cache`、`temp/`、`.DS_Store`；重写
  `backend/README.md`（原文要求"与 `~/.qoder/skills/generate-backend-guide` 保持同步"，
  是分叉的制度化，改为声明本目录是后端轨唯一出处）。
- `.docx` 真转换器用例带 `skipUnless(HAS_DOCX and real_converter_usable())` 双闸，
  CI 上跳过而非失败，保留原样。

## 留给后续（不在本次范围）

- img2yaml / isoftstone 缺 `package.json`/`install.sh`/`test`/`docs`，lint 记 WARN 待补。
- share-task 3 处本机路径残留（登记在 `scripts/skill_lint.py` 的 `LEGACY_HOME_PATHS`）：
  文档写死已失效的旧仓库路径、个人黑板地址被提交进 `config.json`。
- `ai/pm3-case/skills/generate-prd-guide` 与 `~/.qoder/skills/generate-backend-guide`
  两份旧副本待标记废弃——需本人确认后才动。
