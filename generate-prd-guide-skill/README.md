# generate-prd-guide

把 PRD + 设计图变成**开发者不用再回头看 PRD** 的全栈开发引导文档。一次运行同时产出
前端页面指南与后端接口契约、数据模型 DDL、模块级实现指南、测试计划，两侧共享同一份
需求事实（`feature-spec.json` / `project-spec.json`），字段名、枚举、必填性只有一个真相源。

调用名：`generate-prd-guide:generate-prd-guide`。

## 安装

```bash
/plugin marketplace add mazhenxiao/isoftstone-skills
/plugin install generate-prd-guide@isoftstone-skills
```

或 clone 本仓库后软链到 Claude Code：

```bash
bash generate-prd-guide-skill/install.sh install
bash generate-prd-guide-skill/install.sh check    # 查 Python / pytest / doc-to-markdown
bash generate-prd-guide-skill/install.sh uninstall
```

QoderCLI 读的是 `~/.qoder/skills/` 下的**实体目录**（不是软链），改了仓库要自行同步：

```bash
rm -rf ~/.qoder/skills/generate-prd-guide
cp -R generate-prd-guide-skill/skills/generate-prd-guide ~/.qoder/skills/
```

## 用法

```bash
# 全栈（默认）
/generate-prd-guide mode=fullstack prdPath=@prd.md designPath=@design.yaml \
  apiDocPath=@api.md moduleName=开工管理 version=v1.0 outputDir=@output

# 只要前端
/generate-prd-guide mode=frontend prdPath=@prd.md designPath=@design.yaml \
  moduleName=开工管理 version=v1.0 outputDir=@output

# 只要后端
/generate-prd-guide mode=backend prdPath=@prd.md version=v1.0 outputDir=@output
```

| 模式 | 必填输入 | 产物布局 |
|---|---|---|
| `fullstack`（默认） | `prdPath` 或 `projectSpecPath`，加 `designPath` | `shared/` + `frontend/` + `backend/` |
| `frontend` | `prdPath` + `designPath` + `moduleName` | v2 前端布局 |
| `backend` | `prdPath` 或 `projectSpecPath` | 平铺在 `outputDir` 根 |

完整参数表（15 项，含 `stack` / `conventionsPath` / `existingSchemaPath` /
`migrationDate` / `strict` / `apiSource` / `moduleMapPath`）见
[SKILL.md](skills/generate-prd-guide/SKILL.md) 的「参数」一节。

## 它解决什么

| 问题 | 本 skill 的做法 |
|---|---|
| 前后端各读一遍 PRD，字段口径分叉 | Scanner/Indexer 一次抽取成 L0 事实，双轨都从同一份 JSON 生成 |
| 页面动作没有对应接口，联调时才发现 | `coverage-matrix.json` 把页面动作逐条映射到端点，`uncovered>0` 在 CK1 强制暂停 |
| AI 生成文档时凭印象补细节 | 每条产出必须能追溯到 PRD / API 文档 / 设计图，否则标 `[待确认: 原因]` |
| 交付物不可核对 | 4 个确定性脚本做机械校验（`check_output.py` / `validate_cross_track.py` / `validate_artifacts.py` / `check_skill_assets.py`），不靠自我感觉 |

## 设计图线框预览

img2yaml 的模块片段是纯 YAML，人核对时看不出布局。模块章节因此在 YAML 之前先给一张
终端线框图（宽 72 列，按 `bounds` 等比、同一水平带并排、超出 `MAX_ROWS` 显式说明）：

```text
┌─ nav app-header──────────────────────────────────────────────────────┐
│ ‹ 返回 │ 中远海运智能物联网平台                 │ 2026-10-10 09:50:… │
└──────────────────────────────────────────────────────────────────────┘
```

图是**派生物**，不是产物：由 `scripts/fullstack/render_wireframe.py` 从 YAML 生成，
`check_output.py` 重跑渲染器逐字比对，手写或改过 YAML 没重跑即判漂移。手写线框被禁止，
是因为图错的时候人比读 YAML 更容易信它。解析器只实现 img2yaml 的 YAML 子集（纯 stdlib，
不引 PyYAML），遇到块标量/锚点等构造直接 exit 3 报错而不是猜。

## 人工闸口 CK0–CK3

`strict=true`（默认）时四个检查点逐个暂停等确认：

| 闸口 | 位置 | 卡什么 |
|---|---|---|
| CK0 | 模式确定后 | 默认模式未经确认不进入生成 |
| CK1 | 契约解析后 | `uncovered>0` 必须现场作答，**不受 `strict=false` 降级** |
| CK2 | 数据模型后、后端生成前 | 表归属、列类型、字典取值 |
| CK3 | 双轨校验后 | `blocked` / `draft` 始终暂停 |

`strict=false` 只降级可选检查点（CK2 与无阻塞的 CK1）。

## 边界

- 只产出 DDL、SQL、方法签名、注解与实现说明，**不产出可编译业务源码**。
- 不联网、不连数据库；生成的 SQL 只是围栏示例，不被任何脚本执行。
- 依赖同机安装的 [doc-to-markdown](../doc-to-markdown-skill/README.md) 处理 `.docx` PRD；
  未安装时该路径终止并提示改用 `.md`，或用 `--convert-script` 指路。

## 测试与自检

```bash
bash test/run.sh                              # 252 passed（fullstack 192 + backend 60）
cd skills/generate-prd-guide
python3 scripts/fullstack/check_output.py \
  --output-dir fixtures/fullstack/sample-output --mode fullstack   # 样例树布局，期望 exit 0
python3 backend/scripts/check_skill_assets.py --root .             # 技能资产自检
```

脚本纯 stdlib，无 pip 依赖。`backend/tests/test_prepare_prd.py` 里走真转换器的用例带
`skipUnless(HAS_DOCX and real_converter_usable())` 双闸，未装 doc-to-markdown 的机器上跳过。

## 目录结构

```text
skills/generate-prd-guide/
├── SKILL.md              # 入口 + fullstack 流水线（阶段 0–6）
├── agents/               # 前端轨与 shared agents
│   └── shared/           # 跨轨：spec-loader / contract-* / data-model-designer / assembler
├── backend/              # 后端轨唯一出处，见 backend/README.md
│   ├── SKILL.md          # name: generate-backend-guide
│   ├── agents/ scripts/ references/ fixtures/ tests/
├── references/           # 输出模板、索引规则、shared 契约
├── scripts/fullstack/    # 确定性校验脚本
├── fixtures/             # 人工运行夹具 + 最小静态样例树
└── tests/fullstack/      # 全栈用例
```

## 关于「为什么没有独立的 generate-backend-guide 调用名」

`backend/SKILL.md` 自带 `name: generate-backend-guide`，但已安装插件的 356 个 skill 全部落在
`skills/<name>/SKILL.md` 一层，没有深度嵌套被扫描到的先例，因此本插件不赌嵌套发现：后端单轨
一律用 `mode=backend` 调用。根 `SKILL.md` 的 description 已收录「后端开发指南 / 接口契约 /
数据模型 DDL / backend guide / API contract / PRD to backend」等触发词，自然语言触发不受影响。

这样做的原因是避免第二份需要手工对齐的快照——历史上 `backend/` 与独立目录的副本已在
`SKILL.md`、`assembler.md`、`reconciler.md`、`validator.md`、`output-templates.md` 上分叉。
