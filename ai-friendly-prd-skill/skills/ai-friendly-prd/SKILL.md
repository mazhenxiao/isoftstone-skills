---
name: ai-friendly-prd
version: 1.0.0
description: |
  AI友好型PRD文档生成技能：将分解后的需求转化为适合AI Coding的结构化产品文档。包含数据模型YAML、状态机定义、接口契约、Given-When-Then验收标准。面向AI Coding优化，可直接用于生成代码。
triggers:
  - "写PRD"
  - "生成PRD"
  - "产品文档"
  - "需求文档"
  - "AI文档"
  - "coding文档"
  - "技术PRD"
tools:
  - read
  - write
  - edit
  - exec
mutating: true
---

# AI-Friendly PRD Skill (AI友好型PRD)

## Contract

本技能保证：
- PRD文档结构清晰，适合AI直接理解和执行
- 数据模型使用YAML/JSON结构化定义
- 状态机完整，覆盖所有状态和流转
- 接口契约明确，含输入/输出/错误码
- 验收标准使用Given-When-Then格式，可直接转化为测试用例

## 强制入参

1. **需求分解结果** (`decomposition`)
   - 类型: string/object
   - 说明: 需求分解的输出（用户故事、功能点、依赖关系）
   - 格式: Markdown或YAML

2. **技术栈** (`tech_stack`)
   - 类型: string
   - 说明: 目标技术栈（影响文档中的技术建议）
   - 示例: "Vue3+TypeScript+Node.js", "React+Java Spring Boot"
   - 可选: 如未提供，不输出技术建议

## 文档结构

### 标准PRD模板

```markdown
# PRD: [产品/功能名称]

## 元信息
- **版本**: v1.0.0
- **日期**: YYYY-MM-DD
- **作者**: [产品经理]
- **状态**: 草稿/评审中/已批准
- **依赖**: [依赖的PRD或系统]

---

## 1. 背景与目标

### 1.1 问题陈述
[描述当前痛点，用数据支撑]

### 1.2 目标
- **业务目标**: [可量化的业务指标]
- **用户目标**: [用户价值]
- **技术目标**: [技术债务或架构目标]

### 1.3 成功指标
| 指标 | 基线 | 目标 | 测量方式 |
|------|------|------|----------|
| 申请提交时间 | 2天 | 2小时 | 系统日志 |
| 审批通过率 | 60% | 80% | 数据库统计 |

---

## 2. 功能清单

| 编号 | 功能 | 优先级 | 依赖 | 状态 | 负责人 |
|------|------|--------|------|------|--------|
| F-001 | 提交申请 | P0 | - | 待开发 | - |
| F-002 | 上传附件 | P0 | F-001 | 待开发 | - |
| F-003 | 审批流程 | P1 | F-001 | 待设计 | - |

---

## 3. 用户旅程

### 3.1 主流程: 提交预立项申请
```
[开始]
  → 登录系统
    → 进入预立项模块
      → 点击"新增申请"
        → 填写表单
          → 上传附件
            → 提交申请
              → [结束: 申请已提交]
```

### 3.2 分支流程
- **保存草稿**: 在任意步骤可保存草稿，后续继续编辑
- **取消申请**: 提交前可取消，已提交需撤回

### 3.3 异常流程
- **表单验证失败**: 高亮错误字段，显示错误信息
- **附件上传失败**: 保留已上传文件，提示重新上传
- **会话超时**: 保存草稿到本地，提示重新登录

---

## 4. 页面/模块详细说明

### 4.1 申请列表页
- **路径**: /pre-project/list
- **权限**: 所有用户
- **功能**:
  - 表格展示申请列表
  - 支持筛选和排序
  - 操作按钮：查看、编辑、删除

#### 4.1.1 数据表格
| 列名 | 字段 | 类型 | 宽度 | 排序 | 说明 |
|------|------|------|------|------|------|
| 申请单号 | application_no | string | 120px | ✓ | 系统自动生成 |
| 项目名称 | project_name | string | 200px | ✓ | - |
| 申请日期 | apply_date | date | 120px | ✓ | YYYY-MM-DD |
| 审批状态 | status | badge | 100px | ✓ | 见状态定义 |

#### 4.1.2 筛选条件
| 字段 | 类型 | 选项 | 默认值 |
|------|------|------|--------|
| 审批状态 | select | 全部/草稿/审批中/已通过/已驳回 | 全部 |
| 申请日期 | date_range | - | 本月 |

### 4.2 申请表单页
- **路径**: /pre-project/apply
- **权限**: 项目经理
- **功能**: 填写和提交预立项申请

#### 4.2.1 表单字段
```yaml
form:
  sections:
    - name: "基本信息"
      fields:
        - name: "project_name"
          label: "项目名称"
          type: "text"
          required: true
          max_length: 100
          placeholder: "请输入项目名称"
          
        - name: "project_type"
          label: "项目类型"
          type: "select"
          required: true
          options:
            - value: "new"
              label: "新建项目"
            - value: "expansion"
              label: "扩建项目"
          
        - name: "capacity"
          label: "装机容量"
          type: "number"
          required: true
          unit: "MW"
          min: 0
          max: 9999
          
        - name: "apply_date"
          label: "申请日期"
          type: "date"
          required: true
          default: "today"
```

---

## 5. 数据模型

### 5.1 实体关系图
```
[User] 1--* [Application] 1--* [Attachment]
[Application] *--1 [ApprovalFlow] 1--* [ApprovalNode]
```

### 5.2 实体定义

#### Application (预立项申请)
```yaml
entity:
  name: "Application"
  table: "pre_project_application"
  fields:
    - name: "id"
      type: "bigint"
      primary_key: true
      auto_increment: true
      
    - name: "application_no"
      type: "varchar(32)"
      unique: true
      nullable: false
      comment: "申请单号，格式: PP-YYYYMMDD-XXXX"
      
    - name: "project_name"
      type: "varchar(100)"
      nullable: false
      comment: "项目名称"
      
    - name: "project_type"
      type: "varchar(20)"
      nullable: false
      enum: ["new", "expansion", "renovation"]
      comment: "项目类型"
      
    - name: "capacity"
      type: "decimal(10,2)"
      nullable: false
      comment: "装机容量(MW)"
      
    - name: "status"
      type: "varchar(20)"
      nullable: false
      default: "draft"
      enum: ["draft", "submitted", "reviewing", "approved", "rejected"]
      comment: "申请状态"
      
    - name: "applicant_id"
      type: "bigint"
      nullable: false
      foreign_key: "user.id"
      comment: "申请人ID"
      
    - name: "apply_date"
      type: "date"
      nullable: false
      comment: "申请日期"
      
    - name: "created_at"
      type: "datetime"
      default: "CURRENT_TIMESTAMP"
      
    - name: "updated_at"
      type: "datetime"
      default: "CURRENT_TIMESTAMP"
      on_update: "CURRENT_TIMESTAMP"

  indexes:
    - columns: ["application_no"]
      unique: true
    - columns: ["status", "apply_date"]
      
  constraints:
    - check: "capacity > 0"
    - check: "apply_date <= CURRENT_DATE"
```

### 5.3 状态机

```yaml
state_machine:
  entity: "Application"
  initial_state: "draft"
  
  states:
    - name: "draft"
      label: "草稿"
      color: "#999999"
      
    - name: "submitted"
      label: "已提交"
      color: "#1890ff"
      
    - name: "reviewing"
      label: "审批中"
      color: "#faad14"
      
    - name: "approved"
      label: "已通过"
      color: "#52c41a"
      
    - name: "rejected"
      label: "已驳回"
      color: "#f5222d"
  
  transitions:
    - from: "draft"
      to: "submitted"
      event: "submit"
      guard: "form_valid && attachments_complete"
      
    - from: "submitted"
      to: "reviewing"
      event: "start_review"
      guard: "reviewer_assigned"
      
    - from: "reviewing"
      to: "approved"
      event: "approve"
      guard: "all_nodes_approved"
      
    - from: "reviewing"
      to: "rejected"
      event: "reject"
      side_effect: "notify_applicant"
      
    - from: "rejected"
      to: "draft"
      event: "revise"
      guard: "within_deadline"
      
    - from: "draft"
      to: "deleted"
      event: "delete"
      guard: "is_owner"
```

---

## 6. 接口契约

### 6.1 提交申请

**Endpoint**: `POST /api/pre-project/applications`

**Request**:
```json
{
  "project_name": "光伏电站一期",
  "project_type": "new",
  "capacity": 100.5,
  "location": "江苏省南京市",
  "investment_amount": 50000000,
  "grid_connection_date": "2025-06-30",
  "attachments": [
    {
      "type": "project_report",
      "file_id": "file_123456"
    }
  ]
}
```

**Validation Rules**:
- `project_name`: required, 1-100 chars
- `project_type`: required, enum ["new", "expansion", "renovation"]
- `capacity`: required, number, > 0
- `investment_amount`: required, number, > 0
- `grid_connection_date`: required, date, >= today

**Response (Success)**:
```json
{
  "code": 200,
  "data": {
    "id": 10001,
    "application_no": "PP-20240521-0001",
    "status": "submitted",
    "created_at": "2024-05-21T10:30:00Z"
  }
}
```

**Response (Error)**:
```json
{
  "code": 400,
  "error": {
    "type": "VALIDATION_ERROR",
    "message": "表单验证失败",
    "details": [
      {
        "field": "capacity",
        "message": "装机容量必须大于0"
      }
    ]
  }
}
```

**Error Codes**:
| Code | Type | Description |
|------|------|-------------|
| 400 | VALIDATION_ERROR | 表单验证失败 |
| 401 | UNAUTHORIZED | 未登录或Token过期 |
| 403 | FORBIDDEN | 无权限提交申请 |
| 409 | DUPLICATE_ERROR | 申请单号重复 |
| 500 | INTERNAL_ERROR | 服务器内部错误 |

---

## 7. 验收标准

### 7.1 功能验收

#### AC-001: 提交申请
```gherkin
Feature: 提交预立项申请

  Scenario: 成功提交申请
    Given 用户已登录且角色为"项目经理"
    And 用户进入"预立项申请"页面
    When 用户填写以下信息:
      | 字段 | 值 |
      | 项目名称 | 光伏电站一期 |
      | 项目类型 | 新建项目 |
      | 装机容量 | 100.5 |
    And 用户上传"项目报告.pdf"
    And 用户点击"提交"按钮
    Then 系统显示"提交成功"提示
    And 系统生成申请单号"PP-YYYYMMDD-XXXX"
    And 申请状态为"已提交"
    And 系统发送通知给审批人

  Scenario: 提交时表单验证失败
    Given 用户已登录
    And 用户进入"预立项申请"页面
    When 用户留空"项目名称"字段
    And 用户点击"提交"按钮
    Then "项目名称"字段高亮显示错误
    And 显示错误信息"项目名称不能为空"
    And 申请未被创建

  Scenario: 未登录用户提交申请
    Given 用户未登录
    When 用户访问"预立项申请"页面
    Then 系统重定向到登录页面
    And 显示提示"请先登录"
```

### 7.2 性能验收
| 场景 | 指标 | 目标值 |
|------|------|--------|
| 页面加载 | 首屏时间 | < 2s |
| 表单提交 | 响应时间 | < 3s |
| 列表查询 | 响应时间 | < 1s |
| 并发用户 | 同时在线 | > 100 |

### 7.3 兼容性验收
- Chrome 90+
- Firefox 88+
- Safari 14+
- Edge 90+
- 移动端: iOS Safari, Android Chrome

---

## 8. 边界与异常

### 8.1 边界Case
| 场景 | 输入 | 预期行为 |
|------|------|----------|
| 最大装机容量 | 9999.99 MW | 允许提交 |
| 超长项目名称 | 100个字符 | 允许，101个字符拒绝 |
| 并发提交 | 同一用户同时提交2个申请 | 都成功，单号不同 |
| 附件大小 | 50MB文件 | 允许上传 |
| 附件大小 | 51MB文件 | 拒绝，提示"文件过大" |

### 8.2 异常处理
| 异常 | 触发条件 | 处理策略 |
|------|----------|----------|
| 网络中断 | 提交时断网 | 保存草稿到本地，提示网络异常 |
| 服务超时 | API响应>10s | 显示"服务繁忙，请稍后重试" |
| 数据冲突 | 同时编辑同一申请 | 后提交者看到"数据已更新"提示 |
| 权限变更 | 提交后角色被撤销 | 已提交的继续审批，新建时提示无权限 |

---

## 9. 附录

### 9.1 术语表
| 术语 | 定义 |
|------|------|
| 预立项 | 项目正式启动前的可行性研究和审批流程 |
| 装机容量 | 电站设计的发电能力，单位MW |
| 并网日期 | 电站接入电网的预计日期 |

### 9.2 参考资料
- [公司项目管理规范]
- [UI设计稿链接]
- [相关系统接口文档]

### 9.3 变更记录
| 版本 | 日期 | 作者 | 变更内容 |
|------|------|------|----------|
| v1.0.0 | 2024-05-21 | PM | 初始版本 |
```

## AI友好特性说明

### 为什么这样设计？

1. **结构化数据模型**: AI可以直接将YAML转化为数据库Schema、TypeScript接口、API文档
2. **状态机定义**: AI可以生成状态管理代码（Redux、Vuex、XState）
3. **Given-When-Then**: AI可以生成自动化测试用例（Cypress、Playwright、JUnit）
4. **接口契约**: AI可以生成API文档（Swagger/OpenAPI）、Mock数据、前端调用代码
5. **明确的验证规则**: AI可以生成表单验证逻辑（Yup、Zod、VeeValidate）

### 使用建议

- 将此PRD作为单一数据源（Single Source of Truth）
- 任何变更先更新PRD，再同步到代码
- 使用版本控制管理PRD变更
- 定期回顾和更新PRD

## 检查清单

- [ ] 所有功能点有编号和优先级
- [ ] 用户旅程覆盖主流程、分支、异常
- [ ] 数据模型含字段类型、约束、索引
- [ ] 状态机覆盖所有状态和流转
- [ ] 接口契约含请求/响应/错误码
- [ ] 验收标准使用Given-When-Then格式
- [ ] 边界case有明确的输入和预期
- [ ] 术语表统一且无歧义
