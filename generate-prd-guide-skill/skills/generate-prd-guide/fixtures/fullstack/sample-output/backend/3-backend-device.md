# 后端模块指南：设备管理（device）

> 模块事实：1 个端点（`devicePage`）、1 张新表（`smart_park_device`）、1 个字典
> （`device_status`）；实体与接口详情见 [contract.json](../shared/contract.json)、
> [data-model.json](../shared/data-model.json)。

## 1. 模块概述

设备台账维护：本期样例契约只落 `devicePage`（分页查询）；新增与导出在 api.md 有定义
（`deviceAdd` / `deviceExport`），但未纳入样例契约快照，故本指南按待定处理
（见 [9-gap-analysis.md](./9-gap-analysis.md) GAP-002 / GAP-003）。

## 2. 接口实现清单

| operationId | 方法 | 路径 | Controller 方法（建议） |
|---|---|---|---|
| devicePage | GET | /system/device/page | DeviceController#page |

## 3. 库表与字段映射

- `smart_park_device`：`device_no`↔`deviceNo`、`device_name`↔`deviceName`、`status`↔`status`（字典 `device_status`）。

## 4. 权限矩阵

- 全部接口仅登录态（沿用 @RequiresLogin 裁定），无按钮级权限点。

## 5. 状态机

- online（在线）↔ offline（离线）；状态变更入口待接口定稿后补充。

## 6. 事务与幂等

- 读接口 `devicePage`：无事务要求，`idempotency: none`。

## 7. 命名与分层约定

- ruoyi-mp profile：`Device` / `DeviceVO` / `DeviceQueryDTO` / `DeviceMapper` / `DeviceService`。

## 8. 日志与异常

- 查询接口仅记录慢 SQL 日志；错误码沿用全局 `AjaxResult` 口径。

## 9. 跨模块依赖

- 依赖平台字典（`system:dict:list`），无业务模块依赖。

## 10. 待确认

- 样例契约未收录的新增 / 导出端点（api.md 已给 `POST /system/device`、`GET /system/device/export`，
  待纳入契约快照后补请求响应细节）；设备编号发号规则（见 `2-data-model.md`「待确认」）。
