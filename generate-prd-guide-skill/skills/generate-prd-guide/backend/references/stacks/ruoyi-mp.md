# Stack profile: `ruoyi-mp`

> 默认后端技术栈 profile，取自 smartpark 仓库的既成事实（`smartpark-modules/smartpark-system`、`smartpark-common`）。
> `conventionsPath` 给出的项目规范优先级高于本文件；本文件只在缺失处填空。
> 本文件是**约定文档**，不产出任何项目产物。

## 1. 框架与坐标

| 维度 | 约定 |
|---|---|
| 框架 | Spring Boot 3 + Spring Cloud Alibaba + MyBatis-Plus + MySQL 8 |
| 模块 | `smartpark-common`（core / mybatis / datascope / security / log …）、`smartpark-modules`（system / job / goview / video） |
| 包根 | `com.ruoyi.smartpark` |

## 2. 包结构

```
com.ruoyi.smartpark.{module}.{controller,service,service.impl,mapper,entity,dto,vo,support}
```

以 `system` 模块为例（真实目录）：

```text
smartpark-modules/smartpark-system/src/main/java/com/ruoyi/smartpark/system/
├── controller/   # 端点，继承 BaseController
├── service/      # I{Entity}Service 接口
├── service/impl/ # {Entity}ServiceImpl
├── mapper/       # Mapper 接口（MP BaseMapper）
├── entity/       # 表映射实体，继承 BaseEntity
├── dto/          # 入参（查询 DTO 继承 PageQuery）
├── vo/           # 出参
└── support/      # 模块内协作者（如 DataScopeFragments、字典缓存）
```

资源：`src/main/resources/mapper/{module}/{Entity}Mapper.xml`（例：`mapper/system/DeviceMapper.xml`）。

## 3. 基础类

| 类 | 位置 | 用法 |
|---|---|---|
| `BaseController` | `smartpark-common-core` `...core.web.controller` | 控制器基类；提供 `success()`、`success(Object)`、`error(String)`、`toAjax(int/boolean)`、`buildPageResult(total, rows)` |
| `AjaxResult` | `...core.web.domain` | 非分页响应包装（`success` / `error` + 业务码与提示） |
| `PageResult<T>` | `...core.web.page` | 分页响应，字段 `total` + `rows`；用 `PageResult.of(total, rows)` 构造 |
| `BaseEntity` | `...core.web.domain` | 实体基类：`createBy/createTime/updateBy/updateTime/delFlag/remark`，另有 `@TableField(exist = false)` 的 `params`（承载 `params.dataScope`） |
| `PageQuery` | `...core.web.page` | 分页入参基类，继承 `BaseEntity`；`pageNum` 默认 1、`pageSize` 默认 10，读取时收敛到 `[1, 500]` |

示例（端点签名与真实 `DeviceController` 同形，无权限点）：

```java
@RestController
@RequestMapping("/system/device")
public class DeviceController extends BaseController {

    private final IDeviceService deviceService;

    public DeviceController(IDeviceService deviceService) {
        this.deviceService = deviceService;
    }

    @RequiresLogin
    @DataScope(deptAlias = "d")
    @GetMapping("/page")
    public PageResult<DeviceVO> page(DeviceQueryDTO query) {
        return deviceService.page(query);
    }

    @RequiresLogin
    @Log(title = "园区设备", businessType = BusinessType.INSERT)
    @PostMapping
    public AjaxResult add(@Validated @RequestBody DeviceSaveDTO dto) {
        return deviceService.saveDevice(dto) ? success() : error("操作失败");
    }
}
```

实体主键与表映射（`Device.java` 的真实形态）：

```java
@Data
@EqualsAndHashCode(callSuper = true)
@TableName("smart_park_device")
public class Device extends BaseEntity {

    @TableId(value = "id", type = IdType.ASSIGN_ID)
    private Long id;

    private String deviceCode;
    private Long deptId;
    private String status;
}
```

- 主键必须写 `@TableId(type = IdType.ASSIGN_ID)`，由服务端雪花算法生成；客户端传入的 `id` 在服务层丢弃（`DeviceServiceImpl#saveDevice` 先 `entity.setId(null)`），不允许「种主键」。
- 修改接口同样把实体上的 `id` 清空，只用 `dto.getId()` 定位；`deptId` 不作为可改字段（改部门等于改数据权限归属）。

## 4. 鉴权：`@RequiresPermissions`（自带登录门）与 `@RequiresLogin`

- 权限点命名 `{module}:{entity}:{action}`，例：`system:role:list`、`system:dict:add`、`system:menu:query`（与 `sys_menu.perms` 种子逐字一致）。
- **有权限点种子时只写 `@RequiresPermissions("a:b:c")`，不要再叠加 `@RequiresLogin`**。`PermissionAspect` 在「无 `LoginUser`」「注解解析不到」「权限不足」三种情况下都 fail-closed 抛 403（`没有权限，请联系管理员授权`），因此权限注解一道就同时覆盖登录态与按钮级授权。仓库事实：`SysRoleController`（14 处）、`SysUserController`（10 处）、`SpModuleConfigController` 的写读端点都只挂 `@RequiresPermissions`，没有一个额外写 `@RequiresLogin`。
- `@RequiresLogin` 只用于**没有对应权限点种子**的端点（见下节显式例外），或公共读端点（如 `SysMenuController#getRouters` 每次登录都要取路由，不设按钮级授权）。
- 两个切面都受 `security.enabled` 开关约束：关掉时下游不校验，测试用开关验证「有/无权限」两侧。
- 超管 `*:*:*` 短路；普通角色必须能在角色管理界面里勾到对应 F 节点。

### 权限点缺失时的显式例外（必须照抄口径）

`DeviceController` **只挂 `@RequiresLogin`，不挂 `@RequiresPermissions`**，这是裁定不是遗漏：`sys_menu` 的种子（`docker/mysql-migrate/2026-12-04-sys-menu-perms.sql`，42 行、30 个 perms）只覆盖 menu/role/user/dept/dict 五组，**没有任何 `system:device:*`**。凭空标一个种子里不存在的权限点，等于造一个谁都授权不出来的字符串——除超管外全线 403，而角色管理界面里那个勾选项永远不会出现。设备接口的行级边界由 `@DataScope` 兜住。仓库里 `SystemWriteEndpointAuthTest.deviceAndOperLogStayAtLoginLevel` 专门钉着这个决定。

生成指南时的规则：

- 项目种子存在对应 perms：只写 `@RequiresPermissions("...")`（不叠加 `@RequiresLogin`），并在「权限与数据范围矩阵」注明来源（`sys_menu` 行或迁移脚本）。
- 项目种子**没有**对应 perms：按上面这种「显式例外」写清 `@RequiresLogin` + `@DataScope`，说明为什么不加权限注解，并在缺口清单标注「如需按钮级授权，需先补 C 菜单与 F 权限种子」。这是 `@RequiresLogin` 单用的唯一合法场景。
- 禁止发明不可授权的权限点字符串；确实需要新权限点时，一并给出 `sys_menu` 的 C/F 种子行与授权迁移，标 `[待确认]`。
- 记录例外时同步记录守护测试（新增/复用一条断言登录级的测试），避免后续「顺手补个注解」造成 403。

## 5. 数据范围：`@DataScope` + `DataScopeFragments`

两条消费路径，同一份片段语义（范围算法只由 `DataScopeAspect#buildSql` 产出）：

1. **XML 联表**：控制器写 `@DataScope(deptAlias = "d")`，切面把片段写进查询对象的 `params`，XML 以 `${q.params.dataScope}` 拼接，片段自带前导 `AND`，必须用 `<if>` 保护 null/空串。

```xml
<select id="selectDevicePageWithArea" resultType="com.ruoyi.smartpark.system.vo.DeviceVO">
    SELECT d.id AS id, d.device_code AS deviceCode, d.status AS status
    FROM smart_park_device d
    LEFT JOIN smart_park_area a ON d.area_id = a.id
    <where>
        d.del_flag = '0'
        <if test="q.params != null and q.params.dataScope != null">
            ${q.params.dataScope}
        </if>
    </where>
</select>
```

2. **单表 MyBatis-Plus**：服务层用 `DataScopeFragments` 现取片段，列限定符用**被查询的表名**（单表 MP SQL 无别名），避免控制器注解别名与服务查询表不一致导致 MySQL 1054。

```java
LambdaQueryWrapper<Device> wrapper = new LambdaQueryWrapper<>();
scopes.applyByTable(wrapper, "smart_park_device");   // DataScopeFragments
wrapper.eq(Device::getId, id);
```

- `@DataScope(deptAlias = ...)`：联表写别名（如 `"d"`），单表写限定表名（如 `"smart_park_device"`）。
- 表没有 `user_id` 列时传 `userAlias = null`，`DataScopeFragments` 会让「仅本人」范围失败关闭为 `AND (1 = 0)`，而不是拼出不存在的列。
- 数据隔离实体（含 `dept_id`）的列表/详情/改/删都必须声明数据范围；越权与不存在返回同一条业务提示，不泄露记录是否存在。

## 6. 审计字段、逻辑删除与主键

| 项 | 约定 |
|---|---|
| 审计字段 | `create_by/create_time/update_by/update_time` 由 `MyMetaObjectHandler`（`smartpark-common-mybatis`）自动填充；插入时只填 null 字段，不覆盖显式值；鉴权关闭时 `create_by` 回落 `system` |
| 逻辑删除 | `del_flag`：`'0'` 正常、`'2'` 删除；插入时由 `MyMetaObjectHandler` 填 `'0'` |
| 逻辑删除生效范围 | MP 全局逻辑删除由 Nacos 的 mybatis-plus 配置开启，**手写 SQL（含 XML 与 `@Select`）不会被改写，必须自行过滤 `del_flag = '0'`** |
| 例外表 | `sys_menu` 不带 `del_flag`（RuoYi 原生结构，删除即物理删除），加列会让全局逻辑删除给菜单 SQL 追加条件 |
| 主键 | `@TableId(type = IdType.ASSIGN_ID)`，服务端雪花 ID |

## 7. 字典与菜单权限种子

- 字典：`sys_dict_type`（`dict_type` 唯一，缓存键与跨服务查询的稳定标识）+ `sys_dict_data`（`dict_type` 关联、`dict_value`/`dict_label`/`dict_sort`）。`status`（0 正常 / 1 停用）与 `del_flag`（0/2）是两件事，不要混用。
- 枚举值域必须有字典或 API `enum` 来源；全项目按 `dict_type` 去重，跨模块共享只生成一次。
- 菜单/权限：`sys_menu` 的 `menu_type` 取 `M`（目录）/`C`（菜单）/`F`（按钮）；`perms` 列写权限点；种子必须显式 `menu_id` 且 `INSERT IGNORE` 可重复执行。
- `sys_role_menu` 只在 PRD 明确角色时生成，否则标 `[待确认]`；给角色授权前先确认菜单行存在，避免孤儿授权行。

```sql
INSERT IGNORE INTO sys_dict_type (dict_id, dict_name, dict_type, status, create_by, create_time)
VALUES (1001, '设备状态', 'device_status', '0', 'admin', '2026-12-10 10:00:00');

INSERT IGNORE INTO sys_dict_data (dict_code, dict_sort, dict_label, dict_value, dict_type, create_by, create_time)
VALUES (10011, 1, '正常', '0', 'device_status', 'admin', '2026-12-10 10:00:00');
```

## 8. SQL 镜像路径（必须同步，不直接改文件）

`mirrorMode: repo-files`：同一份 DDL / 种子块在本仓库有多个「家」，改一处必须同步全部：

| 类型 | 路径 |
|---|---|
| 应用自建表 DDL | `smartpark-modules/{module}/src/main/resources/schema.sql` |
| 应用种子 | `smartpark-modules/{module}/src/main/resources/data.sql` |
| 容器初始化 | `docker/mysql-init/01-schema.sql`、`02-data.sql`、`03-goview-schema.sql`、`04-video-schema.sql` |
| 停机迁移 | `docker/mysql-migrate/{migrationDate 或 YYYY-MM-DD}-{topic}.sql`（配套同名 `.sh` 编排；未提供 `migrationDate` 时日期段写字面占位 `{YYYY-MM-DD}`，不写运行当天日期） |

- 生成指南只**列出**需要同步的镜像位置与块级范围，不直接改这些文件。
- 镜像一致性由 `SqlMirrorIntegrityTest` 校验（块级逐字一致，非文件级）；新增表/列/种子时必须让它能通过。

## 9. 测试要求

| 要求 | 说明 |
|---|---|
| 框架 | JUnit 5；Web 层 `MockMvc`；Mapper XML 用可执行的纯 SQL 测试或块级一致性测试 |
| 权限反证 | 无权限角色必须被拒（403/业务码），有权限角色必须放行；**同一用例要能从两侧证明**，不能只测正例 |
| 数据范围反证 | ALL/DEPT/DEPT_AND_CHILD/CUSTOM/SELF 至少覆盖边界组合，越权记录不可见；「仅本人」在无 `user_id` 列的表上要验证失败关闭 |
| 逻辑删除 | 手写 SQL 的查询必须覆盖 `del_flag = '2'` 记录不可见的断言 |
| 种子一致性 | 权限点、字典、菜单行数/内容与迁移脚本文本一致（参考 `PermissionsSeedConsistencyTest`、`DictSeedConsistencyTest`、`SqlMirrorIntegrityTest`） |
| 无外部依赖 | 纯 JUnit 测试不连数据库、不起 Spring 上下文（镜像与种子一致性测试即如此） |

## 10. 生成指南时的检查清单

- [ ] 包结构与文件清单按第 2 节给出。
- [ ] 每个端点有方法签名、注解、入参/出参、错误码、权限、数据范围、日志列。
- [ ] 每个持久化字段有「列 ↔ Entity ↔ DTO/VO ↔ 契约字段」四列映射。
- [ ] 写端点的权限点要么有种子来源，要么按第 4 节的显式例外口径记录。
- [ ] 手写 SQL 已加 `del_flag = '0'`，`${}` 只出现在数据权限白名单位置。
- [ ] 新表/新字典/新权限的镜像同步位置已列出。
- [ ] 测试清单包含权限、数据范围、逻辑删除的反证用例。
