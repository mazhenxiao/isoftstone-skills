# 设备管理 - 信息缝隙清单

> 返回：[前端索引](./index.md)

> **说明**：本清单列出样例输入与绑定结果中未明确、或未被样例契约快照覆盖的信息，开发前需与产品 / 后端确认。
> 覆盖状态以 [coverage-matrix.json](../shared/coverage-matrix.json) 为准，前端不重算覆盖。

---

## 动作覆盖缺口（样例有意简化）

| 页面 | 模块 | 动作 | 覆盖状态 | 占位标记 | 处理建议 |
|------|------|------|----------|----------|----------|
| 设备列表页 | device | 新增 | `uncovered` | `[待确认: contract-missing-endpoint]` | 样例契约快照只收录 `devicePage`，api.md 的 `deviceAdd`（`POST /system/device`）未纳入；纳入后重跑契约阶段即转 `covered`，或在 CK1 确认砍掉该按钮 |
| 设备列表页 | device | 导出 | `uncovered` | `[待确认: contract-missing-endpoint]` | 同上，api.md 的 `deviceExport`（`GET /system/device/export`）未纳入样例快照，**不是 API 文档缺接口** |

- 对应共享事实缺口：`coverage-matrix.gaps[0]`（新增）· `gaps[1]`（导出），后端侧渲染见
  [../backend/9-gap-analysis.md](../backend/9-gap-analysis.md) GAP-002 / GAP-003。
- `feature-spec.gaps` 为空：导出/新增的端点缺失只在契约覆盖侧成立，页面侧没有 `apiUnmatched` 事实
  （api.md 三个端点都能与动作对上）。

## PRD 未明确字段

| 页面 | 模块 | 字段名 | 中文名 | 说明 |
|------|------|--------|--------|------|
| 设备列表页 | device | `deviceNo` | 设备编号 | PRD 2.1.2 有列描述（等宽展示），但 PRD 3 未明确发号规则（手动录入 / 自动发号），新增弹窗字段也未包含该项 |

## API 未定义字段

| 页面 | 模块 | 字段名 | 中文名 | 原因 |
|------|------|--------|--------|------|
| 设备列表页 | device | `—` | 设备名称（新增设备弹窗） | 「新增」动作 `uncovered`，`field.api.apiFieldName` 为 `null`，按 `[待确认: contract-missing-endpoint]` 渲染；不猜字段名 |
| 设备列表页 | device | `—` | 状态（新增设备弹窗） | 同上；字典 `device_status` 的取值本身已由 PRD 2.3 确立，缺的是新增端点而非字典事实 |

## PRD 矛盾项

| 页面 | 模块 | 字段名 | 矛盾描述 | 暂定结论 |
|------|------|--------|----------|----------|
| — | — | — | 无 | — |

## 设计图与 PRD 不一致

| 页面 | 模块 | 类型 | 设计图描述 | PRD 描述 | 处理建议 |
|------|------|------|------------|----------|----------|
| — | — | — | 无 | — | — |

- 口径说明：`design.yaml` 把「新增 / 导出」放在独立 `工具栏`（`type: action`）模块，
  `feature-spec.json` 按页面事实把这两个按钮归到 `moduleType: table` 的「数据表格」模块，
  属于模块划分口径，不构成字段级不一致。
