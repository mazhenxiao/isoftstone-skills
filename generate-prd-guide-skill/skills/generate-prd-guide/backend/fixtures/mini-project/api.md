# 设备管理

## GET /system/device/page

- 摘要：分页查询设备
- 权限：无（sys_menu 无 system:device:*，沿用 DeviceController 的 @RequiresLogin 裁定）
- 分页：pageNum / pageSize / 10
- 幂等：none
- 请求：DeviceQueryDTO
- 响应：PageResult<DeviceVO>
- 枚举：status = device_status

### 参数

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| deviceCode | string | 否 | 设备编码，模糊匹配 |
| deviceName | string | 否 | 设备名称，模糊匹配 |
| deviceType | string | 否 | 设备类型，精确匹配 |
| areaId | long | 否 | 区域ID |
| status | string | 否 | 设备状态，取值见 device_status |
| deptId | long | 否 | 归属部门ID |

### 错误码

| 状态码 | 提示 | 触发条件 |
|---|---|---|
| 403 | 没有权限，请联系管理员授权 | 未登录或数据范围外访问 |

## GET /system/device/{id}

- 摘要：查询设备详情
- 权限：无（sys_menu 无 system:device:*，沿用 DeviceController 的 @RequiresLogin 裁定）
- 分页：无
- 幂等：none
- 请求：id
- 响应：AjaxResult<DeviceVO>
- 枚举：status = device_status

### 参数

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| id | long | 是 | 设备ID，路径变量 |

### 错误码

| 状态码 | 提示 | 触发条件 |
|---|---|---|
| 403 | 没有权限，请联系管理员授权 | 未登录或数据范围外访问 |
| 500 | 设备不存在或已被删除 | 主键不存在或 del_flag = '2' |

## POST /system/device

- 摘要：新增设备
- 权限：无（sys_menu 无 system:device:*，沿用 DeviceController 的 @RequiresLogin 裁定）
- 分页：无
- 幂等：unique-key
- 请求：DeviceSaveDTO
- 响应：AjaxResult
- 枚举：status = device_status

### 参数

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| deviceCode | string | 是 | 设备编码，全项目唯一 |
| deviceName | string | 是 | 设备名称 |
| deviceType | string | 否 | 设备类型，自由录入 |
| areaId | long | 否 | 区域ID |
| status | string | 否 | 设备状态，默认 0 |
| deptId | long | 否 | 归属部门ID |

### 错误码

| 状态码 | 提示 | 触发条件 |
|---|---|---|
| 400 | 设备编码、设备名称不能为空 | deviceCode 或 deviceName 缺失 |
| 500 | 设备编码已存在，请检查后重试 | device_code 唯一索引冲突 |
| 500 | 操作失败 | 保存失败 |

## PUT /system/device

- 摘要：编辑设备（含启用/停用）
- 权限：无（sys_menu 无 system:device:*，沿用 DeviceController 的 @RequiresLogin 裁定）
- 分页：无
- 幂等：natural-key
- 请求：DeviceSaveDTO
- 响应：AjaxResult
- 枚举：status = device_status

### 参数

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| id | long | 是 | 设备ID，主键定位 |
| deviceCode | string | 是 | 设备编码，全项目唯一 |
| deviceName | string | 是 | 设备名称 |
| deviceType | string | 否 | 设备类型，自由录入 |
| areaId | long | 否 | 区域ID |
| status | string | 否 | 设备状态，只允许 0 正常、1 停用 |
| deptId | long | 否 | 归属部门ID，服务层忽略该值 |

### 错误码

| 状态码 | 提示 | 触发条件 |
|---|---|---|
| 400 | 设备编码、设备名称不能为空 | deviceCode 或 deviceName 缺失 |
| 400 | 状态只能为 0 正常 或 1 停用 | status 不在字典取值内 |
| 403 | 没有权限，请联系管理员授权 | 未登录或数据范围外访问 |
| 500 | 设备编码已存在，请检查后重试 | device_code 唯一索引冲突 |
| 500 | 设备不存在或已被删除 | 主键不存在或 del_flag = '2' |

## DELETE /system/device/{ids}

- 摘要：删除设备
- 权限：无（sys_menu 无 system:device:*，沿用 DeviceController 的 @RequiresLogin 裁定）
- 分页：无
- 幂等：none
- 请求：ids
- 响应：AjaxResult

### 参数

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| ids | string | 是 | 设备ID，多个用逗号分隔 |

### 错误码

| 状态码 | 提示 | 触发条件 |
|---|---|---|
| 403 | 没有权限，请联系管理员授权 | 未登录或数据范围外访问 |
| 500 | 设备不存在或已被删除 | 主键不存在或 del_flag = '2' |

# 系统字典

## GET /system/dict/type/page

- 摘要：分页查询字典类型
- 权限：system:dict:list
- 分页：pageNum / pageSize / 10
- 幂等：none
- 请求：DictTypeQueryDTO
- 响应：PageResult<SysDictType>

### 参数

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| dictName | string | 否 | 字典名称，模糊匹配 |
| dictType | string | 否 | 字典类型，精确匹配 |

### 错误码

| 状态码 | 提示 | 触发条件 |
|---|---|---|
| 403 | 没有权限，请联系管理员授权 | 未登录或无 system:dict:list 权限 |

## GET /system/dict/data/type/{dictType}

- 摘要：按字典类型查询字典数据
- 权限：system:dict:list
- 分页：无
- 幂等：none
- 请求：dictType
- 响应：AjaxResult<List<SysDictData>>

### 参数

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| dictType | string | 是 | 字典类型，路径变量 |

### 错误码

| 状态码 | 提示 | 触发条件 |
|---|---|---|
| 403 | 没有权限，请联系管理员授权 | 未登录或无 system:dict:list 权限 |
