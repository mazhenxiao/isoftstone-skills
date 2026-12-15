# fixtures/fullstack — 全栈模式夹具

`mode=fullstack` 的人工输入夹具与静态样例输出。本目录**不由任何流水线自动执行**：
两个输入场景供人手工跑 skill 验证链路，`sample-output/` 供脚本做布局与静态 JSON 演练。

## 场景一：mini-project（有 API 文档）

| 文件 | 内容 |
|---|---|
| `mini-project/prd.md` | 单模块「设备管理」（module ID `device`）：设备列表页（查询条件「设备名称」，列表列「设备编号 / 设备名称 / 状态」，按钮「查询 / 新增 / 导出」）、弹窗「新增设备」、字典 `device_status`（online / offline） |
| `mini-project/design.yaml` | 与 PRD 同形状的最小设计图：`type: page`「设备列表页」+ 搜索区 / 数据表格 / 工具栏模块 + 弹窗「新增设备」 |
| `mini-project/api.md` | 3 个端点：`GET /system/device/page` → `devicePage`（分页，响应 `deviceNo`/`deviceName`/`status`）、`POST /system/device` → `deviceAdd`、`GET /system/device/export` → `deviceExport` |

预期链路：契约 `confidence: high`（有 API 文档），CK1 展示覆盖矩阵后进入双轨生成。

## 场景二：no-api（无 API 文档）

`no-api/prd.md` 与 `no-api/design.yaml` 复用 mini-project 的页面 / 字段 / 按钮 / 字典，
**不提供 api.md**。预期链路：契约进入 draft，前端受影响字段/按钮标
`[待确认: contract-draft]` / `[待确认: contract-missing-endpoint]`，顶层 `index.md` 第 2 行
readiness 为 `draft`。

## 人工运行命令（不自动执行）

以下命令在宿主 CLI 中调用技能、以技能根目录为工作目录手工执行（本夹具不自建 runner），
`outputDir` 自行指定（示例写 `out/`，为临时产物目录，跑完可自行删除）：

```bash
# 场景一：有 API 文档
/generate-prd-guide mode=fullstack prdPath=fixtures/fullstack/mini-project/prd.md \
  designPath=fixtures/fullstack/mini-project/design.yaml \
  apiDocPath=fixtures/fullstack/mini-project/api.md \
  moduleName=设备管理 version=v1.0 outputDir=out/mini-project

# 场景二：无 API 文档（draft 契约）
/generate-prd-guide mode=fullstack prdPath=fixtures/fullstack/no-api/prd.md \
  designPath=fixtures/fullstack/no-api/design.yaml \
  version=v1.0 outputDir=out/no-api
```

两条命令都会经过 CK0（模块确认）/ CK1（契约与覆盖矩阵确认）人工闸口，需现场作答。

## sample-output：最小静态样例树

`sample-output/` 是按 `references/shared/fullstack-output.md` 手工构造的**最小 fullstack 交付树**：

- 根 `index.md`（第 1 行标题、第 2 行 `readiness: draft`、第 3 行 generatedAt 注释）；
- `0-validation-report.md`（摘要 + 固定三段，无未知规则故不写 `## 未归类`）；
- `shared/` 恰好六个 JSON（project-spec 六键、feature-spec 九键、contract 七键、
  coverage-matrix 三键、data-model 六键、validation-report 三键）；
- `frontend/`（`index.md` 无 readiness 行 + `page-device-list.md` + `9-gap-analysis.md`，页面与
  缝隙清单均含 `[待确认: contract-missing-endpoint]` 占位）；
- `backend/`（index、1-api-contract、2-data-model、3-backend-device、4-test-plan、9-gap-analysis）。

用途与边界：

1. **只验证布局与静态 JSON**：供 `check_output.py --mode fullstack` 演练文件集合、
   索引前三行、shared 恰好六文件、相对链接与绝对路径口径。根 `index.md` 的缺口摘要同时链向
   `frontend/9-gap-analysis.md` 与 `backend/9-gap-analysis.md`（后者按 `backend` 模板
   §8 的级别映射渲染：数据模型 `gaps` 一律 P1、来源写 `data-model:{type}`、建议动作取
   「补表 / 列事实后重跑数据模型阶段」；覆盖矩阵的两条 `api-missing` 也是 P1）。
2. **不是逐字节基线**：事实集是 mini-project 的**有意简化**——`mini-project/api.md` 定义了
   `devicePage` / `deviceAdd` / `deviceExport` 三个端点，而样例的 `contract.json` 只收录
   `devicePage` 这一份**契约快照子集**，`deviceAdd`、`deviceExport` 被排除在外，因此
   coverage-matrix 的「新增」「导出」两个动作呈 `uncovered`（各配一条 `api-missing` gap）用于演示
   gap 形状；**这两条缺口不表示 api.md 缺接口**，真实运行把三个端点全部纳入契约后应为 `covered`。
   同理 `feature-spec.gaps` 写空数组：端点缺口属于契约覆盖侧事实，页面侧没有 `prdUnmatched` /
   `apiUnmatched` 条目可搬运（不合成缺口）。「新增设备」弹窗在 `page-device-list.md` 内**以章节内嵌**，
   不产出独立的 `modal-*.md` 文件，
   因此 R02（每个弹窗应有 `modal-{modalId}.md`）场景在本样例**不被模拟**，
   `validation-report.json` 也没有对应 finding；`project-spec.modules[].pages` 按 schema
   含弹窗名（页面/菜单/弹窗），而 `feature-spec.pages` 只列独立页面，两者条目数不一致是
   设计口径而非数据矛盾。Markdown 正文也不追求与真实运行一致；
   禁止把本目录当回归快照做 diff 断言。
3. **不含 bound-index**：`frontend-bound-index.json` 只存在于 `temp/`，不进 `shared/`
   （shared 恰好六 JSON），因此本目录无法直接跑 `validate_cross_track.py`——该脚本必须
   传入 bound-index 文件，缺失即 exit 2。X01–X04 与 bound-index 场景由
   `tests/fullstack/test_validate_cross_track.py` 的内联夹具覆盖。
   若需对本目录做跨轨一致性演练，可在**目录外**临时构造一份与 `shared/*.json` 对齐的
   bound-index（bindings 引用 `devicePage`、unbound 记 `contract-missing-endpoint`），
   用 `--project-spec/--feature-spec/--contract/--data-model` 指向本目录、
   `--bound-index/--out` 指向临时文件运行，findings 应为空数组。

## 自检命令

```bash
# 样例树布局检查（期望 exit 0）
python3 scripts/fullstack/check_output.py \
  --output-dir fixtures/fullstack/sample-output --mode fullstack

# 技能资产检查（期望与改造前基线一致：24 项已知 findings，无本目录新增）
python3 backend/scripts/check_skill_assets.py --root .
```

## 安全

夹具与样例全部为本地文本，生成/自检过程不联网、不连数据库、不执行 SQL、不含任何
密钥或真实环境地址；`backend/2-data-model.md` 里的 DDL 只是围栏示例，不被任何脚本执行。
