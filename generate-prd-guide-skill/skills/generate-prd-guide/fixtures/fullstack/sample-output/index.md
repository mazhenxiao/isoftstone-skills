# 智慧园区 全栈开发指南
readiness: draft
<!-- generatedAt: 2026-12-11T00:00:00Z · version: v1.0 · 时间戳仅此一行，重跑对比时删除 -->

> 样例说明：本树是**手工构造的最小 fullstack 交付树**，用于 `check_output.py` 的布局与静态 JSON
> 演练；事实集是 `mini-project` 输入的简化子集（契约快照只收录 `devicePage`，api.md 的
> `deviceAdd` / `deviceExport` 有意未纳入，因此「新增 / 导出」两个动作留作 uncovered；弹窗内嵌于
> 页面文档、不产 `modal-*.md`），不承诺与真实技能运行输出逐字节一致。

## 范围

- 项目：智慧园区（单模块：设备管理 `device`）
- 页面：设备列表页（含「新增设备」弹窗）
- 字典：`device_status`（online 在线 / offline 离线）

## 双轨链接

- [统一校验报告](./0-validation-report.md)
- [前端索引](./frontend/index.md)
- [后端索引](./backend/index.md)

## 共享事实

- [project-spec.json](./shared/project-spec.json)
- [feature-spec.json](./shared/feature-spec.json)
- [contract.json](./shared/contract.json)
- [coverage-matrix.json](./shared/coverage-matrix.json)
- [data-model.json](./shared/data-model.json)
- [validation-report.json](./shared/validation-report.json)

## 缺口摘要

- 「新增」「导出」动作在样例契约快照里 uncovered（`coverage-matrix.gaps` 两条 `api-missing`）：
  页面侧对应 `[待确认: contract-missing-endpoint]` 占位，明细见
  [前端缺口清单](./frontend/9-gap-analysis.md) 与 [后端缺口清单](./backend/9-gap-analysis.md)
  GAP-002 / GAP-003；api.md 已给出 `deviceAdd` / `deviceExport`，缺口来自样例快照的有意简化。
- 另有 R09（P1，见 [统一校验报告](./0-validation-report.md)）与数据模型
  `schema-unresolved`（P1，GAP-004），readiness 封顶 `draft`。
