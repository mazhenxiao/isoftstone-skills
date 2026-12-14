# backend — 后端轨

`mode=backend` 与 fullstack 的后端阶段都由本目录的规则驱动。对后端 agents 而言
**技能根就是本目录**：`backend/SKILL.md` 与 `backend/agents/*` 里出现的
`<skill>/scripts/...`、`scripts/...` 一律在本目录内解析。

- 入口：`SKILL.md`（frontmatter `name: generate-backend-guide`）
- 阶段规则：`agents/`
- 契约与输出规范：`references/`
- 确定性脚本：`scripts/`（`prepare_prd.py` / `validate_artifacts.py` /
  `check_fixture_output.py` / `check_skill_assets.py`）
- 夹具与用例：`fixtures/`、`tests/`

## 与根技能的关系

根 `SKILL.md` 只做入口转发，不改写后端规则，因此后端 CK0–CK3 门禁、产物布局、
参数细则一律以本目录 `SKILL.md` 为准。

`mode=backend` 走 `layout=single`，产物平铺在 `outputDir` 根；`mode=fullstack` 走
`layout=fullstack`，由阶段 5.5 的 `agents/assembler.md` 写到交付目录的
`{outputDir}/backend/` 子树。**技能根的 `backend/`（规则目录）与交付目录的
`backend/`（产物子树）不是一回事**，前者只在解析技能内路径时出现。

## 唯一的后端轨副本

本目录是后端轨的唯一出处，不再维护同名的独立技能目录。需要改动后端规则时直接改
这里；根 `SKILL.md` 与各 shared agents 引用它，不存在第二份需要手工对齐的快照。
