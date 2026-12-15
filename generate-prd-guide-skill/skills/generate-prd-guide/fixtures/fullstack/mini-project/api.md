# 接口文档（设备管理 · 迷你夹具 api.md）

> 只声明接口事实（方法、路径、operationId、参数与响应字段），分页参数统一为 `pageNum` / `pageSize`。
> 鉴权：全部接口要求登录态，未设按钮级权限点。

## 1 分页查询设备

- `GET /system/device/page` → operationId: `devicePage`
- 分页：是（`pageNum` 默认 1，`pageSize` 默认 10，响应含 `total`）

请求参数（query）：

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| deviceName | string | 否 | 设备名称，模糊匹配 |

响应字段（`rows[]` 单行）：

| 字段 | 类型 | 说明 |
|---|---|---|
| deviceNo | string | 设备编号 |
| deviceName | string | 设备名称 |
| status | string | 状态，取字典 `device_status`（online/offline） |

## 2 新增设备

- `POST /system/device` → operationId: `deviceAdd`
- 请求体（JSON）：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| deviceName | string | 是 | 设备名称，最长 100 |
| status | string | 否 | 默认 `online` |

- 响应：`AjaxResult`，无业务字段。

## 3 导出设备

- `GET /system/device/export` → operationId: `deviceExport`
- 请求参数（query）：与 `devicePage` 相同（`deviceName`）。
- 响应：文件流（blob），不分页。
