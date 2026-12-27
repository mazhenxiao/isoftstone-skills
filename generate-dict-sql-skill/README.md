# generate-dict-sql

generate-dict-sql 插件，包含 skill：`generate-dict-sql`（调用名 `generate-dict-sql:generate-dict-sql`）。

根据字典信息生成完整的字典表 INSERT SQL 脚本，支持一次批量生成多个字典类型。

## 安装

```bash
/plugin marketplace add mazhenxiao/isoftstone-skills
/plugin install generate-dict-sql@isoftstone-skills
```

依赖：无额外依赖（交互式问答使用宿主平台提问工具）。

## 调用

```
/generate-dict-sql
```

## 输入方式

通过交互式问答收集：

1. 字典数量（1-5 个）
2. 每个字典依次填写：字典类型名称（必填）、字典类型编码（必填，建议大写下划线）、备注（可选）、数据项（逐行 `显示值,实际值,备注`，空行结束）

## 输出 SQL 结构

每个字典生成四段：

1. `platform_dict_type` 类型 INSERT（UUID 去横线作为主键）
2. `SELECT id INTO @dict_type_id_N` 取类型 ID
3. `platform_dict_data` 数据项批量 INSERT
4. 验证查询 `select * from platform_dict_data where dict_type_id=@dict_type_id_N`
