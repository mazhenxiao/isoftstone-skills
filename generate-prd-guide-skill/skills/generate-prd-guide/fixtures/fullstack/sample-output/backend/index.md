# 智慧园区 后端开发指南（样例）

## 摘要

| 项 | 值 |
|---|---|
| readiness | draft（取自 [validation-report.json](../shared/validation-report.json)） |
| 模块数 | 1（`device`） |
| 契约端点数 | 1 |
| 新表数 | 1 |

## 项目地图

- [全栈总索引](../index.md)
- [统一校验报告](../0-validation-report.md)
- [接口契约](./1-api-contract.md)
- [数据模型](./2-data-model.md)
- [模块指南：设备管理](./3-backend-device.md)
- [测试计划](./4-test-plan.md)
- [缺口清单](./9-gap-analysis.md)

## 共享事实

- [contract.json](../shared/contract.json)
- [data-model.json](../shared/data-model.json)

## API / ER 概览

- `GET /system/device/page`（`devicePage`）：分页查询设备。
- 实体：`smart_park_device`（新表）；字典 `device_status`（online / offline）。
