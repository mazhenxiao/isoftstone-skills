# 页面：设备列表页

> 页面 ID：`device-list` ｜ 路由：`/system/device` ｜ 类型：列表页 ｜ PRD：2.1（样例为纯文本引用，不外链输入文件）

## 模块 M1：搜索区

| 字段 | 组件 | 必填 | API 字段 | PRD |
|---|---|---|---|---|
| 设备名称 | Input | 否 | `deviceName` | 2.1.1 |

按钮：查询（提交筛选表单并回到第 1 页）。

## 模块 M2：数据表格

| 列名 | API 字段 | 字典 | 展示 |
|---|---|---|---|
| 设备编号 | `deviceNo` | — | 等宽字体 |
| 设备名称 | `deviceName` | — | 超长省略 |
| 状态 | `status` | `device_status` | 在线绿色标签 / 离线灰色标签 |

按钮：新增（`[待确认: contract-missing-endpoint]` 样例契约快照未收录新增端点，打开「新增设备」弹窗）、
导出（`[待确认: contract-missing-endpoint]` 样例契约快照未收录导出端点，覆盖矩阵见
[coverage-matrix.json](../shared/coverage-matrix.json)，两个动作均为 uncovered）。

分页：`pageNum` / `pageSize`，默认每页 10 条，展示 `total`。

## 接口定义

- 分页查询设备：`GET /system/device/page`（operationId `devicePage`，见
  [contract.json](../shared/contract.json)）——查询参数 `deviceName`，响应行字段
  `deviceNo` / `deviceName` / `status`。
- 新增设备、导出设备：样例契约快照未收录端点，故本节不写路径与参数（api.md 的
  `deviceAdd` / `deviceExport` 有意未纳入本快照，见「特别强调」）。

## 新增设备弹窗

字段：设备名称（必填，最长 100）、状态（下拉 `device_status`，默认 online）；
按钮：保存（行为占位：提交新增并刷新列表，端点未纳入样例契约）、取消（关闭弹窗）。

> **契约映射**（弹窗字段；「新增」动作 uncovered，故四项均按绑定索引原值渲染）
> - 设备名称：endpoint `—` · apiType `[待确认: contract-missing-endpoint]` · confidence `unconfirmed` · contractRef `—`
> - 状态：endpoint `—` · apiType `[待确认: contract-missing-endpoint]` · confidence `unconfirmed` · contractRef `—`

## 特别强调

- ⚠️ API 未定义动作/字段：「新增」「导出」两个按钮在覆盖矩阵中 uncovered，绑定索引对弹窗字段写
  `[待确认: contract-missing-endpoint]`；交付前需在 CK1 逐条确认（明细见
  [9-gap-analysis.md](./9-gap-analysis.md)），不得凭 PRD 拼造路径。
