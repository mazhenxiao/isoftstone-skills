# 缺口分析（智慧园区 · v1.0）

## 摘要

| 级别 | 数量 | 说明 |
|---|---|---|
| P0 | 0 | 无阻塞项 |
| P1 | 4 | 校验 finding 1 条（R09）+ 覆盖矩阵 `api-missing` 2 条 + 数据模型 `schema-unresolved` 1 条 |
| P2 | 0 | 无提示项 |

- readiness 只由统一校验报告的 `counts` 决定（见
  [0-validation-report.md](../0-validation-report.md)）：findings 只有 R09 一条 P1 → `draft`；
  本文档的编号与计数不参与 readiness。
- 编号从 `GAP-001` 起连续，顺序按 P0 → P1 → P2，同级按来源顺序（校验 findings → 契约 gaps →
  项目事实 gaps → 数据模型 gaps）。

## P0（阻塞）

本段无缺口。

## P1（需确认）

| 编号 | 级别 | 来源 | 模块 | 说明 | 建议动作 |
|---|---|---|---|---|---|
| GAP-001 | P1 | validator:R09 | device | 字段「状态」缺少 PRD 链接 | 前端 Generator 重跑补 PRD 章节列（P1 记录并确认） |
| GAP-002 | P1 | coverage-matrix:api-missing | device | 「新增」按钮在 PRD 2.1.3 中明确，但样例的 contract.json 快照有意只收录 `devicePage`，api.md 的 `deviceAdd` 未纳入，故该动作 uncovered；真实运行应命中 `POST /system/device` 转 covered，样例在 CK1 逐条确认 | 把 api.md 的 `deviceAdd` 纳入契约快照后重跑 Contract Resolver，该动作即转 covered；或在 CK1 确认砍掉该按钮 |
| GAP-003 | P1 | coverage-matrix:api-missing | device | 「导出」按钮在 PRD 2.1.3 中明确，但样例的 contract.json 快照有意只收录 `devicePage`，api.md 的 `deviceExport` 未纳入，故该动作 uncovered；真实运行应命中 `GET /system/device/export` 转 covered，样例在 CK1 逐条确认 | 把 api.md 的 `deviceExport` 纳入契约快照后重跑 Contract Resolver，该动作即转 covered；或在 CK1 确认砍掉该按钮 |
| GAP-004 | P1 | data-model:schema-unresolved | device | PRD 3 只写「设备编号的生成规则（手动录入还是自动发号）PRD 未明确」，未给唯一性约束，无法判定 `device_no` 是否建唯一索引，样例未建 | 补表 / 列事实后重跑数据模型阶段（发号规则与唯一性由产品确认后写入 PRD 3） |

## P2（提示）

本段无缺口。

## 来源对照

| 来源 | 原文位置 | 条数 |
|---|---|---|
| 校验规则 | `shared/validation-report.json.findings[0]`（统一报告第 1 段） | 1 |
| 契约缺口 | `shared/contract.json.gaps` | 0 |
| 覆盖矩阵缺口 | `shared/coverage-matrix.json.gaps[0]`（新增）· `gaps[1]`（导出） | 2 |
| 项目事实缺口 | `shared/project-spec.json.gaps` | 0 |
| 数据模型缺口 | `shared/data-model.json.gaps[0]`（`source: prd:3`） | 1 |

- 全栈口径下，「动作无端点」这一类缺口落在 `coverage-matrix.gaps`（每条 `uncovered` 动作一条
  `api-missing`），后端单轨的对应写法是 `contract:api-missing`；样例 `contract.json.gaps` 为空，
  故来源列写 `coverage-matrix:api-missing` 而非 `contract:api-missing`，不与契约缺口重复计数。
- 前端侧的动作覆盖缺口另见 [frontend/9-gap-analysis.md](../frontend/9-gap-analysis.md)（占位与字段影响面）。
