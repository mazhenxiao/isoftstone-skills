# 接口契约（全项目）

> 事实以 [contract.json](../shared/contract.json) 为准，本文档只做展示，不另立第二套接口真相。

## 公共约定

- 鉴权基线：全部端点要求登录态；无按钮级权限点（`sys_menu` 无 `system:device:*` 种子）。
- 分页：`pageNum`（默认 1）/ `pageSize`（默认 10）。
- `basePath`：无。

## 端点清单

| operationId | 方法 | 路径 | 说明 | 分页 | 幂等 | 置信度 |
|---|---|---|---|---|---|---|
| devicePage | GET | /system/device/page | 分页查询设备 | 是 | none | high |

## DTO 与枚举

- `DeviceQueryDTO`：`deviceName`（string，选填）。
- `DeviceVO`：`deviceNo`（string）、`deviceName`（string）、`status`（string）。
- 枚举 `device_status`（source: dict）：online 在线 / offline 离线。

## 已知缺口

- 「新增」「导出」动作在样例契约里 uncovered（见
  [coverage-matrix.json](../shared/coverage-matrix.json) 的 uncovered 动作与
  [9-gap-analysis.md](./9-gap-analysis.md) GAP-002 / GAP-003）：本快照有意只收录 `devicePage`，
  api.md 的 `deviceAdd`、`deviceExport` 未纳入样例契约，**不是 API 文档缺接口**。
