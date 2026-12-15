# 全栈输出布局与写入契约（fullstack-output）

`mode=fullstack` 的最终目录、文件集合、索引行格式与写入顺序。单轨模式不适用本文件。

- 生产者：Fullstack Assembler（只复制/链接，不重算事实）。
- 读者：Fullstack Assembler、输出检查脚本 `scripts/fullstack/check_output.py`、最终交付读者。
- readiness 语义与跨轨规则见 [cross-track-rules](./cross-track-rules.md)。

## 1. 完整输出树

```text
{outputDir}/
├── index.md                          # 全栈总索引：范围、readiness、双轨链接、共享事实
├── 0-validation-report.md            # 统一校验报告（前端 R + 后端 B + 跨轨 X）
├── shared/
│   ├── feature-spec.json             # L0 页面侧事实投影（schemaVersion 1.0）
│   ├── project-spec.json             # L0 模块侧事实
│   ├── contract.json                 # L1 接口契约
│   ├── coverage-matrix.json          # 页面动作 → 端点覆盖
│   ├── data-model.json               # L2 数据模型（六键）
│   └── validation-report.json        # 统一校验结果（readiness/counts/findings）
├── frontend/
│   ├── index.md                      # 前端索引；不得写 readiness
│   ├── 1-dict-nav.md                 # 有字典导航时产出
│   ├── 2-approval-flow.md            # 有审批流时产出
│   ├── page-*.md                     # 页面文档，按页面事实产出
│   ├── modal-*.md                    # 弹窗文档，按弹窗事实产出
│   └── 9-gap-analysis.md             # 前端缺口清单
└── backend/
    ├── index.md                      # 后端索引（项目地图 + 模块清单 + API/ER 概览 + readiness）
    ├── 1-api-contract.md
    ├── 2-data-model.md
    ├── 3-backend-{moduleId}.md       # 每个模块一份
    ├── 4-test-plan.md
    └── 9-gap-analysis.md
```

- 全栈不写 `backend/0-backend-validation-report.md`：统一报告是根目录的 `0-validation-report.md`
  （后端 Assembler 以 `layout=fullstack` 运行时跳过该文件）。
- 全栈不写 `backend/feature-specs/` 副本：共享事实在 `shared/`。
- `backend/` 这六类文件由 `backend/agents/assembler.md`（阶段 5.5，`layout=fullstack`）写出，
  不是 Fullstack Assembler 的产物；`frontend/` 由阶段 4.5 的前端 Assembler 写出。
- `shared/` 固定六个 JSON，文件名逐字如上，不增不减。

## 2. 文件集合

### 2.1 必需文件

| 文件 | 说明 |
|---|---|
| `index.md` | 顶层总索引；第 2 行 readiness 必需 |
| `0-validation-report.md` | 统一校验报告 |
| `shared/feature-spec.json` | 从 `temp/feature-spec.json` 复制 |
| `shared/project-spec.json` | 从 `temp/project-spec.json` 复制 |
| `shared/contract.json` | 从 `temp/contract.json` 复制 |
| `shared/coverage-matrix.json` | 从 `temp/coverage-matrix.json` 复制 |
| `shared/data-model.json` | 从 `temp/data-model.json` 复制 |
| `shared/validation-report.json` | 从 `temp/fullstack-validation-report.json` 复制 |
| `frontend/index.md` | 前端索引；不得含 readiness 行 |
| `backend/index.md` | 后端索引 |
| `backend/1-api-contract.md` | 全项目契约 |
| `backend/2-data-model.md` | 全项目数据模型 |
| `backend/4-test-plan.md` | 测试计划 |
| `backend/9-gap-analysis.md` | 后端缺口清单 |

### 2.2 条件文件

| 文件 | 条件 |
|---|---|
| `backend/3-backend-{moduleId}.md` | 每个 `project-spec.modules[].moduleId` 一份；设置 `moduleName` 时只要求目标模块那份，其余可缺（`check_output.py --module-name` 收的是该模块的 `moduleId`，模块名需先映射） |
| `frontend/page-*.md` | 按 `feature-spec.pages[]` 中实际存在的页面产出；每个页面至少一份 |
| `frontend/modal-*.md` | 按页面内的弹窗事实产出；无弹窗不产出 |
| `frontend/1-dict-nav.md` | 存在字典导航需求时产出 |
| `frontend/2-approval-flow.md` | 存在审批流时产出 |
| `frontend/9-gap-analysis.md` | 前端存在缺口时产出；无缺口写空态文件也可 |

- 检查脚本的静态必需集只含 §2.1；模块指南另按 `project-spec` 模块集合动态核对。
- 不应为了「凑齐目录」写空文件；条件文件只在对应事实存在时产出。

## 3. 顶层 `index.md`

前三行固定：

```text
# {projectName} 全栈开发指南
readiness: {ready|draft|blocked}
<!-- generatedAt: {generatedAt} · version: {version} · 时间戳仅此一行，重跑对比时删除 -->
```

- 第 1 行是 Markdown 一级标题；不得用 HTML 注释或空行占据。
- 第 2 行**逐字**为 `readiness: ` 加三个取值之一；`readiness` 小写，冒号后一个空格，行内不得追加其他文字。
- 第 3 行是元数据行；`generatedAt` 是最终文档里唯一允许的时间戳（`shared/contract.json` 的
  `source.resolvedAt` 是数据字段，不属于文档时间戳）。
- 第 4 行起为正文：范围、双轨链接、共享事实链接、缺口摘要。所有链接必须是本次实际写出的文件。
- readiness 来源是 `shared/validation-report.json` 的 `readiness`，不得由 Assembler 另行计算。

## 4. `frontend/index.md`

- 第 1 行是前端一级标题；第 2 行起沿用现有前端索引结构（导航、页面清单、缺口链接等）。
- **不得写 `readiness:` 行**：任何以 `readiness:` 开头的行都视为错误，避免与顶层索引冲突。
- 前端索引的元数据行按现有前端模板保留，不新增时间戳。

## 5. `shared/` 六个 JSON 的复制来源

| 目标 | 来源 | 处理 |
|---|---|---|
| `shared/feature-spec.json` | `temp/feature-spec.json` | 逐字节复制，不改 `generatedAt` |
| `shared/project-spec.json` | `temp/project-spec.json` | 逐字节复制 |
| `shared/contract.json` | `temp/contract.json` | 逐字节复制 |
| `shared/coverage-matrix.json` | `temp/coverage-matrix.json` | 逐字节复制 |
| `shared/data-model.json` | `temp/data-model.json` | 逐字节复制 |
| `shared/validation-report.json` | `temp/fullstack-validation-report.json` | 逐字节复制 |

- 只复制、不重算、不改键、不重新排序；JSON 的键序与缩进在生成阶段已定稿。
- 源文件缺失时终止组装并列出缺失项，不写空对象占位。
- 不修改 `temp/` 下的任何文件。

## 6. 写入顺序

固定顺序：

1. `0-validation-report.md`
2. `index.md`
3. `shared/*.json`（六个）
4. `frontend/`
5. `backend/`

- 序号是**交付树的层次**，不是严格的时刻序：第 5 步由阶段 5.5 的 [backend/agents/assembler.md](../../backend/agents/assembler.md)
  （`layout=fullstack`）先落盘，第 4 步由阶段 4.5 的前端 Assembler（`mode=fullstack`、
  `frontendDir=frontend/`）落盘，Fullstack Assembler
  （阶段 6）只写第 1–3 步并复核第 4–5 步。
- `frontend/`：`index.md`（无 `readiness:` 行）+ `page-*.md` + `modal-*.md`（无弹窗不写）+
  条件文件 `1-dict-nav.md` / `2-approval-flow.md` / `9-gap-analysis.md`。
- `backend/`：`index.md`（第 2 行 `readiness:`）+ `1-api-contract.md` + `2-data-model.md` +
  每个模块一份 `3-backend-{moduleId}.md` + `4-test-plan.md` + `9-gap-analysis.md`；
  **不写** `0-backend-validation-report.md`（统一校验报告是第 1 步的根 `0-validation-report.md`）与
  `feature-specs/` 副本（共享事实是第 3 步的 `shared/`）。
- 先写报告与索引，确保 readiness 与结论先落盘；再写共享事实与双轨文档。
- 每个文件先组装完整内容再落盘，不写半截文件。
- 组装后调用 `scripts/fullstack/check_output.py` 自检；有错误列出并停止交付，不删除已写文件。

## 7. 链接与路径

- 所有链接写成**所在文件到目标**的相对路径，且不得跳出 `outputDir`。
  - 根 `index.md`：`./shared/contract.json`、`./backend/1-api-contract.md`、`./frontend/index.md`。
  - `frontend/index.md`：`./page-*.md`、`../shared/contract.json`、`../index.md`。
  - `backend/index.md`：`./1-api-contract.md`、`../shared/data-model.json`、`../index.md`。
- 不写机器绝对路径、不写 `~`、不写 `file://`。
- 引用中间产物时写反引号路径（如 `` `temp/contract.json` ``），不做成链接，避免交付目录断链。
- 链接目标必须是本次实际写出的文件；条件文件缺失时不得留下指向它的链接。

## 8. 单轨模式

| 模式 | 布局 | 不产出 |
|---|---|---|
| `frontend` | 旧前端布局：`outputDir` 根下 `0-validation-report.md`、`index.md`、`1-dict-nav.md`、`2-approval-flow.md`、`page-*.md`、`modal-*.md`、`9-gap-analysis.md`、`feature-spec.json` | `shared/`、`backend/`、`coverage-matrix.json` |
| `backend` | 旧后端布局：`outputDir` 根下 `0-backend-validation-report.md`、`index.md`、`1-api-contract.md`、`2-data-model.md`、`3-backend-{moduleId}.md`、`4-test-plan.md`、`9-gap-analysis.md` | `0-validation-report.md`、`shared/`、`frontend/`、`coverage-matrix.json` |

- 单轨模式继续使用各自旧布局与旧 readiness 口径；不得套用 fullstack 的分层目录。
- `mode=backend` 下 `outputDir` **就是**后端子技能的根：产物平铺在 `outputDir` 根（含
  `0-backend-validation-report.md`），`backend/` 只是子技能的目录名、不是输出层；fullstack 的
  `backend/` 则是 `outputDir/backend/` 这棵嵌套子树，两者不是同一语义。
- 单轨模式**不产出** `shared/coverage-matrix.json`；覆盖矩阵只在 `fullstack` 产出。
- `frontend` 模式按旧前端布局产出根目录 `0-validation-report.md`（旧版兼容，排序第一）；它与 fullstack 的统一报告同名，但只覆盖前端 R 类校验，不含后端 B 与跨轨 X 结论。
- 两种单轨模式各自写自己的 `index.md`（旧布局口径），不写 fullstack 根 `index.md` 的 `shared/`、`frontend/`、`backend/` 分层链接。
- `frontend` 模式不读取、不产出 `contract.json`；需要契约绑定时改用 `fullstack + moduleName`。

## 9. 确定性与重跑

- 同一输入重跑：文件集合一致，`shared/*.json` 除 `generatedAt` / `source.resolvedAt` 外逐字节一致。
  Markdown 只比较文件集合、标题结构、规则校验结果与事实引用，不比较正文字面。
- 重跑覆盖同名文件；不删除 `frontend/`、`backend/` 中已存在且仍属于本次输出的文件。
- UTF-8、LF、末尾换行；不写生成命令、不写绝对路径。

## 10. 组装自检清单

- [ ] 根 `index.md` 第 1 行标题、第 2 行 `readiness:`、第 3 行元数据齐全。
- [ ] `frontend/index.md` 没有任何 `readiness:` 行。
- [ ] `shared/` 六个 JSON 全部存在且可解析，来源与 §5 一致。
- [ ] 每个 `project-spec` 模块有对应 `backend/3-backend-{moduleId}.md`（`moduleName` 收窄时除外）。
- [ ] 所有链接指向实际存在的文件，且不含绝对路径。
- [ ] 写入顺序符合 §6；`check_output.py` 返回空错误列表。
- [ ] `backend/` 六类文件由 `backend/agents/assembler.md`（`layout=fullstack`）写出，目录内**不存在**
      `0-backend-validation-report.md` 与 `feature-specs/`。
- [ ] `### 设计图线框` 块逐字等于对紧随其后的 ```yaml 块重跑 `render_wireframe.py` 的结果
      （宽度按线框顶边反推）；无「设计图结构」YAML 块的线框、或改过 YAML 没重跑，都算漂移。
