# 数据模型（全项目）

> 事实以 [data-model.json](../shared/data-model.json) 为准。

## 表清单

| 表名 | 归属模块 | 复用 | 说明 |
|---|---|---|---|
| smart_park_device | device | new | 设备台账 |

## 新表 DDL（示意）

```sql
CREATE TABLE smart_park_device (
  id BIGINT NOT NULL AUTO_INCREMENT COMMENT '主键',
  device_no VARCHAR(64) NOT NULL COMMENT '设备编号',
  device_name VARCHAR(100) NOT NULL COMMENT '设备名称',
  status VARCHAR(16) NULL COMMENT '状态（字典 device_status：online 在线 / offline 离线）',
  del_flag CHAR(1) NOT NULL DEFAULT '0' COMMENT '删除标志（0 正常 2 删除）',
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='设备台账';
```

- `id` 与审计默认列由 profile（ruoyi-mp）在渲染时按列名去重补齐；JSON 只列需要映射的列。

## 字典种子

- `device_status`（设备状态，owner: device）：online 在线（sort 1）、offline 离线（sort 2）。

## 权限种子

- 无新增权限点（契约端点均未挂 `perms`）。

## 镜像文件清单

- 无仓库镜像（样例 `mirrors` 为空）。

## 待确认

- `smart_park_device.device_no`：PRD 3 未给发号与唯一性约束（`data-model.json` `gaps[0]`，
  `type: schema-unresolved`，见 [data-model.json](../shared/data-model.json)），样例未建唯一索引；
  按数据模型缺口口径渲染为 P1，处置见 [9-gap-analysis.md](./9-gap-analysis.md) GAP-004。
