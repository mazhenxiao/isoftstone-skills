---
name: generate-dict-sql
description: 生成字典数据表INSERT SQL脚本（支持批量字典类型）
category: code-generation
tools: AskUserQuestion
version: 1.0.0
---

根据用户输入的字典信息，生成完整的字典表INSERT SQL脚本。

## 使用方式

```bash
/generate-dict-sql
```

## 输入参数

通过交互式问答获取以下信息：

1. **字典类型列表**（支持多个，每个字典之间用空行分隔）
   - 字典类型名称：如 "业务模式"
   - 字典类型编码：如 "BUSINESS_MODE"（建议大写下划线格式）
   - 字典类型备注：如 "BT/EPC/自持"（可选）

2. **字典数据项**（每个字典类型的子项，逐行输入）
   - 格式：`显示值,实际值,备注`
   - 例如：`BT,BT,BT`
   - 输入空行表示完成当前字典的数据项输入

## 输出格式

生成完整的 SQL 脚本，包含：

1. 字典类型 INSERT 语句
   ```sql
   insert into pm_platform.platform_dict_type(id,name,code,remark)
   values(REPLACE(UUID(), '-', ''),'{字典名称}','{字典编码}','{备注}');
   ```

2. 获取字典类型 ID
   ```sql
   SELECT id INTO @dict_type_id_{序号}
   FROM pm_platform.platform_dict_type
   WHERE code = '{字典编码}';
   ```

3. 字典数据 INSERT 语句
   ```sql
   insert into pm_platform.platform_dict_data(id,dict_type_id,data_label,data_value,remark)
   values
   (REPLACE(UUID(), '-',''),@dict_type_id_{序号},'{显示值}','{实际值}','{备注}'),
   ...
   ```

4. 验证查询
   ```sql
   select * from pm_platform.platform_dict_data where dict_type_id=@dict_type_id_{序号}
   ```

## 使用示例

**用户输入：**

```
字典1:
  名称: 业务模式
  编码: BUSINESS_MODE
  备注: BT/EPC/自持
  数据项:
    BT,BT,BT
    EPC,EPC,EPC
    自持,SELF_HOLD,自持

字典2:
  名称: 项目状态
  编码: PROJECT_STATUS
  备注: 项目生命周期状态
  数据项:
    待开始,NOT_STARTED,待开始
    进行中,IN_PROGRESS,进行中
    已完成,COMPLETED,已完成
```

**生成SQL:**

```sql
# 字典1：业务模式
insert into pm_platform.platform_dict_type(id,name,code,remark)
values(REPLACE(UUID(), '-', ''),'业务模式','BUSINESS_MODE','BT/EPC/自持');

SELECT id INTO @dict_type_id_1
FROM pm_platform.platform_dict_type
WHERE code = 'BUSINESS_MODE';

insert into pm_platform.platform_dict_data(id,dict_type_id,data_label,data_value,remark)
values
(REPLACE(UUID(), '-',''),@dict_type_id_1,'BT','BT','BT'),
(REPLACE(UUID(), '-',''),@dict_type_id_1,'EPC','EPC','EPC'),
(REPLACE(UUID(), '-',''),@dict_type_id_1,'自持','SELF_HOLD','自持');

select * from pm_platform.platform_dict_data where dict_type_id=@dict_type_id_1;

# ----------------------------------------
# 字典2：项目状态
insert into pm_platform.platform_dict_type(id,name,code,remark)
values(REPLACE(UUID(), '-', ''),'项目状态','PROJECT_STATUS','项目生命周期状态');

SELECT id INTO @dict_type_id_2
FROM pm_platform.platform_dict_type
WHERE code = 'PROJECT_STATUS';

insert into pm_platform.platform_dict_data(id,dict_type_id,data_label,data_value,remark)
values
(REPLACE(UUID(), '-',''),@dict_type_id_2,'待开始','NOT_STARTED','待开始'),
(REPLACE(UUID(), '-',''),@dict_type_id_2,'进行中','IN_PROGRESS','进行中'),
(REPLACE(UUID(), '-',''),@dict_type_id_2,'已完成','COMPLETED','已完成');

select * from pm_platform.platform_dict_data where dict_type_id=@dict_type_id_2;
```

## 执行步骤

1. 使用 AskUserQuestion 询问需要创建的字典数量（1-5个）
2. 循环遍历每个字典，依次询问：
   - 字典类型名称（必填）
   - 字典类型编码（必填，建议大写下划线）
   - 字典类型备注（可选，直接回车跳过）
   - 字典数据项（逐行输入，空行结束）
3. 生成完整的 SQL 脚本并输出给用户