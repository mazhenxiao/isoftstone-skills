# Stack profile: `plain-spring`（测试用）

> 第二套技术栈 profile，用于验收 `stack` 切换。它只定义代码侧约定；表、列、字典与种子仍由
> `temp/data-model.json` 与 `2-data-model.md` 决定。本文件是约定文档，不产出任何项目产物。
> `conventionsPath` 给出的项目规范优先级高于本文件。

## 1. 框架与坐标

| 维度 | 约定 |
|---|---|
| 框架 | Spring Boot 3 + Spring Data JPA + Spring Security + Bean Validation |
| 数据库 | MySQL 8（沿用数据模型的表与列） |
| 包根 | `com.example.{module}` |
| 模块 | 单模块应用；不依赖任何 RuoYi 风格公共模块 |

## 2. 包结构

```text
com.example.{module}
├── controller/   # @RestController，返回 ResponseEntity
├── service/      # 接口
├── service/impl/ # @Service + @Transactional
├── repository/   # Spring Data JpaRepository / JpaSpecificationExecutor
├── entity/       # @Entity，映射数据模型中的表
├── dto/          # 请求 DTO，Bean Validation
├── vo/           # 响应 VO
└── config/       # Security、JPA Auditing、数据范围拦截
```

## 3. Controller 返回类型

| 场景 | 返回类型 |
|---|---|
| 非分页 | `ResponseEntity<ApiResponse<T>>` |
| 分页 | `ResponseEntity<Page<T>>` |
| 无响应体 | `ResponseEntity<ApiResponse<Void>>` |
| 错误 | `ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ApiResponse.error(...))` |

- `ApiResponse<T>` 是本项目的统一响应体：`code`、`message`、`data` 三个字段。
- 不返回裸 `Map`、不返回框架专有包装类；每个端点都显式写 `ResponseEntity`。

## 4. 分页

- 响应使用 Spring Data 的 `Page<T>`。
- 请求参数保持 `pageNum`（默认 1）与 `pageSize`（默认 10，上限 100）；实现时换算为
  `PageRequest.of(pageNum - 1, pageSize)`，返回前把 `pageNum` 还原为 1-based 语义。
- 导出端点不分页，返回 `ResponseEntity<byte[]>` 并设置 `Content-Disposition`。

## 5. 权限注解

- 有权限点：`@PreAuthorize("hasAuthority('{perm}')")`；权限点字符串逐字来自数据模型/契约。
- 无种子权限点：`@PreAuthorize("isAuthenticated()")`，并在权限矩阵的「权限来源」列写明
  `auth.exception` 的原因与结论，注解名按本 profile 替换为 `@PreAuthorize(...)`；原文保留在契约 /
  `1-api-contract.md`，不把 RuoYi 注解抄进指南；不得发明权限字符串。
- 公开端点：不加权限注解，Security 配置放行；矩阵写「公开」。

## 6. 数据范围

- 注解：`@DeptScope(deptAlias = "{alias}")`；联表查询写别名，单表查询写表名。
- 实现：`DeptScopeSpecification` 在 Repository 查询上追加 `dept_id` 条件；越权与不存在返回同一条
  `404` 或 `403` 业务提示，不泄露记录是否存在。
- 含 `dept_id` 的实体，列表/详情/编辑/删除都必须声明数据范围；新增不声明。

## 7. 主键、审计与逻辑删除

| 项 | 约定 |
|---|---|
| 主键 | `@Id @GeneratedValue(strategy = GenerationType.IDENTITY)`；客户端传入的 `id` 在服务层忽略 |
| 审计字段 | `@CreatedBy` / `@CreatedDate` / `@LastModifiedBy` / `@LastModifiedDate`，由 `AuditingEntityListener` 填充 |
| 审计列 | 沿用数据模型的 `create_by`、`create_time`、`update_by`、`update_time` |
| 逻辑删除 | 沿用数据模型的 `del_flag`（`'0'` 正常 / `'2'` 删除）；实体加 `@SQLRestriction("del_flag = '0'")`；手写 SQL 必须自行过滤 |
| 删除语义 | 删除写 `del_flag = '2'`，不做物理删除 |

## 8. 日志与校验

- 写端点：`@AuditLog(action = "{INSERT|UPDATE|DELETE}")`；记录操作人、目标 ID 与结果。
- 请求 DTO：`@NotBlank` / `@NotNull` / `@Size` 按契约必填与长度约束声明；Controller 参数加 `@Valid`。
- 事务：多表写 `@Transactional(rollbackFor = Exception.class)`；只读查询不加事务。

## 9. 渲染替换（stack 覆盖）

生成指南时，本 profile 的取值覆盖 agent 与模板中的默认约定：

| 维度 | 本 profile 取值 |
|---|---|
| 包结构 | `com.example.{module}` |
| 非分页返回 | `ResponseEntity<ApiResponse<T>>` |
| 分页返回 | `ResponseEntity<Page<T>>` |
| 分页入参 | `pageNum` / `pageSize` → `PageRequest` |
| 权限 | `@PreAuthorize("hasAuthority('{perm}')")`；无种子用 `@PreAuthorize("isAuthenticated()")` |
| 数据范围 | `@DeptScope(deptAlias = "{alias}")` |
| 主键 | `@GeneratedValue(strategy = GenerationType.IDENTITY)` |
| 审计 | JPA Auditing |
| 逻辑删除 | `del_flag` + `@SQLRestriction("del_flag = '0'")` |
| 日志 | `@AuditLog(action = "...")` |
| 镜像 | 无（§10，mirrorMode=none） |

阶段顺序、CK0–CK3、契约/数据模型形状与校验规则不变；只替换代码侧写法。

## 10. 数据模型与仓库镜像

- `mirrorMode: none`：本 profile 不要求仓库镜像；生成指南时不得出现 `smartpark-modules/` 与
  `docker/mysql-*` 路径。
- 表与列只来自 `temp/data-model.json` 与 `2-data-model.md`；DDL 与 INSERT 也只写在 `2-data-model.md` 内。
- 不生成按模块划分的迁移文件，也不把它们当作仓库镜像；DDL/INSERT 的唯一落点是 `2-data-model.md`。
- 若 PRD 明确要求复用平台表（`sys_dict_type` / `sys_dict_data` / `sys_menu`），这些种子照常保留并渲染：
  种子是否存在由 `data-model.json` 与 PRD 决定，profile 只约束代码写法与镜像位置，**不删除** PRD 指定的种子。
