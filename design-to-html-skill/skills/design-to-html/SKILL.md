---
name: design-to-html
version: 2.0.0
description: |
  设计图转HTML工作流：截图→YAML规范→HTML实现→视觉比对→迭代优化。强制入参：图片路径、输出目录。使用Kimi2.6模型处理图像理解。
triggers:
  - "design to html"
  - "截图转HTML"
  - "设计图转代码"
  - "生成yaml"
  - "还原设计图"
  - "比对设计图"
  - "design-to-html"
tools:
  - read
  - write
  - edit
  - exec
  - canvas
model: "kimi2.6"
mutating: true
---

# Design-to-HTML Agent (设计图转HTML)

## Contract

本技能保证：
- 截图被转换为结构化YAML规范，包含完整UI元素定义
- HTML文件从YAML生成，布局、样式、组件结构准确
- 截图与HTML输出之间的视觉差异被识别并记录
- 迭代优化循环：比对→修复YAML→重新生成HTML，直到还原度达标
- 所有交付物按标准目录结构组织
- **强制入参**：图片路径、输出目录地址

## 强制入参

调用本技能时必须提供以下两个参数：

1. **图片路径** (`image_path`)
   - 类型: string
   - 说明: 设计图截图的文件路径或目录路径
   - 示例: `/Users/xxx/project/screenshots/` 或 `/Users/xxx/project/page1.png`
   - 验证: 路径必须存在且可读

2. **输出目录** (`output_dir`)
   - 类型: string
   - 说明: YAML和HTML文件的输出目录
   - 示例: `/Users/xxx/project/output/`
   - 验证: 目录不存在时会询问用户是否创建

## 模型配置

- **默认模型**: Kimi2.6
- **用途**: 图像理解、UI元素识别、YAML生成
- **配置**: 使用视觉能力分析截图，提取UI结构和样式

## Phases

### Phase 0: 参数验证与确认
1. **验证入参**
   - 检查 `image_path` 是否存在
   - 检查 `output_dir` 是否可写
   - 如目录不存在，询问用户是否创建
2. **确认计划**
   - 展示识别到的图片列表
   - 展示输出目录结构
   - **等待用户确认**后再执行

### Phase 1: 设置与图片接收
1. **接收截图**（支持格式：PNG、JPG、JPEG）
2. **创建标准目录结构**：
   ```
   {output_dir}/
   ├── images/              # 源截图（复制或引用）
   ├── yaml/                # YAML规范文件
   ├── html/
   │   ├── pages/          # 完整页面HTML
   │   └── components/     # 可复用组件HTML
   └── review/             # 比对报告
   ```
3. **记录图片元数据**：尺寸、页面名称、序号

### Phase 2: YAML规范生成
为每张截图生成结构化YAML文件：

```yaml
page:
  name: "页面名称"
  type: "page_type"           # list_page, form_page, modal_dialog, approval_review
  source_image: "image.png"
  
layout:
  type: "page|modal_dialog|fullscreen_modal"
  width: "auto|900px|100%"
  
modules:
  - name: "模块名称"
    type: "module_type"       # search_filter, data_table, form_section, info_display
    label_color: "orange_left_border"
    layout: "grid_3col|grid_4col|flex"
    fields:
      - name: "字段名称"
        type: "field_type"    # text, select, date, number, textarea, radio
        required: true/false
        placeholder: "提示文本"
        unit: "单位"
        options: []
    
  - name: "数据表格"
    type: "data_table"
    row_selection: "radio|checkbox|none"
    columns:
      - name: "列名"
        type: "column_type"
        width: "100px"
    conditional_actions:
      - condition: "status == 'draft'"
        actions: ["详情", "编辑", "删除"]
    
  - name: "附件表格"
    type: "attachment_table"
    fixed_rows: true
    row_count: 12
    columns: [...]
    
  - name: "审批流程"
    type: "approval_flow_table"
    columns: [序号, 审批节点, 审批人, 审批状态, 审批结论, 审批时间, 审批意见]
    
  - name: "操作按钮"
    type: "button_group"
    alignment: "left|center|right"
    buttons:
      - text: "按钮文本"
        type: "primary|default|danger"
        style: "orange|orange_outline"
        action: "submit|save|cancel"

sample_data:
  # 表格和表单的示例数据
```

**YAML规则**：
- 中文标签，英文键名
- 必填字段标记 `required: true`
- 包含与截图匹配的样本数据
- 定义所有条件逻辑（visible_when, conditional_actions）
- 使用CSS变量指定颜色（如 `--primary-orange: #ff6600`）

### Phase 3: HTML生成
从YAML规范生成HTML：

1. **基础模板**：
   - CSS重置和变量
   - Microsoft YaHei字体
   - 橙色主题（#ff6600）
   - 左侧橙色边框的区块标题
   
2. **组件映射**：
   | YAML类型 | HTML元素 |
   |-----------|-------------|
   | `text` | `<input type="text">` |
   | `select` | `<select>` + `<option>` |
   | `date` | `<input type="date">` |
   | `number` | `<input type="number">` + unit span |
   | `textarea` | `<textarea>` |
   | `radio` | Radio按钮组 |
   | `data_table` | `<table>` + 样式表头 |
   | `attachment_table` | 固定行表格 + 上传/预览/删除 |
   | `button_group` | Flex容器 + 样式按钮 |
   | `modal_dialog` | 居中模态框 + 遮罩 |

3. **布局系统**：
   - `grid_3col`: `grid-template-columns: repeat(3, 1fr)`
   - `grid_4col`: `grid-template-columns: repeat(4, 1fr)`
   - 表单项：flex布局，label(100px) + value(flex: 1)
   - 模态框：fixed定位 + 居中容器

### Phase 4: 视觉比对与审查
1. **加载截图和HTML**并排对比
2. **比对维度**：
   - 布局结构（网格列数、模态框宽度）
   - 字段完整性和顺序
   - 必填字段标识（*）
   - 按钮标签和颜色
   - 徽章/状态颜色
   - 表格列宽
3. **记录差异**到审查报告

### Phase 5: 迭代优化
1. **识别差异**从审查报告
2. **更新YAML**修复差异：
   - 添加缺失字段
   - 修正字段类型
   - 调整布局
   - 修复按钮标签/颜色
3. **重新生成HTML**
4. **重新比对**直到还原度≥95%
5. **重复**直到所有页面通过

## 边界条件与Fallback

| 场景 | 触发条件 | 处理动作 |
|---|---|---|
| 图片路径不存在 | `image_path` 无效 | 报错并提示用户提供有效路径 |
| 输出目录不可写 | 权限不足 | 提示用户检查权限或更换目录 |
| 图片格式不支持 | 非PNG/JPG/JPEG | 跳过该文件，记录警告 |
| YAML生成失败 | 截图无法识别 | 记录错误，继续下一张 |
| HTML生成失败 | YAML格式错误 | 修复YAML后重试 |
| 比对差异过大 | 还原度<50% | 提示用户检查截图质量 |
| 迭代超过5轮 | 仍未达标 | 暂停并询问用户是否继续 |

## 输出格式

### 目录结构
```
{output_dir}/
├── images/
│   ├── 01-页面名称.png
│   ├── 02-页面名称.png
│   └── ...
├── yaml/
│   ├── 01-页面名称.yaml
│   ├── 02-页面名称.yaml
│   └── ...
├── html/
│   ├── pages/
│   │   ├── 01-页面名称.html
│   │   └── ...
│   └── components/
│       ├── 回复意见弹窗.html
│       └── ...
└── review/
    ├── comparison_report.md
    └── discrepancy_log.md
```

### YAML文件格式
- Frontmatter包含页面元数据
- Modules区块含完整字段定义
- 样本数据用于可视化
- Notes记录特殊情况

### HTML文件格式
- 自包含单文件（嵌入式CSS）
- 响应式布局（如适用）
- 符合设计系统（颜色、字体、间距）
- 语义化HTML结构

## Anti-Patterns

- **绝不**在用户确认前创建目录
- **绝不**跳过YAML阶段直接从截图写HTML
- **绝不**忽略比对发现的差异（记录所有差异）
- **绝不**在不同页面使用不同配色（保持一致性）
- **绝不**硬编码应响应式的尺寸
- **绝不**遗漏表格和表单的样本数据
- **绝不**使用模糊按钮标签（明确区分"保存"和"存草稿"）
- **绝不**在未验证入参的情况下开始处理

## 比对检查清单

每页验证：
- [ ] 布局结构匹配（网格列数、模态框宽度）
- [ ] 所有字段存在且标签正确
- [ ] 字段类型正确（text/select/date/number/textarea）
- [ ] 必填字段标记*
- [ ] 按钮标签和颜色匹配设计
- [ ] 表格列数和宽度正确
- [ ] 状态徽章使用正确颜色
- [ ] 附件表格结构正确（固定行vs动态行）
- [ ] 样本数据真实完整
- [ ] 橙色主题一致（#ff6600）
- [ ] 区块标题有左侧橙色边框

## 使用示例

### 基本调用
```
用户：
image_path: /Users/xxx/project/screenshots/
output_dir: /Users/xxx/project/output/

Agent：
1. 验证入参存在且有效
2. 展示计划：识别到10张截图，输出到指定目录
3. 等待用户确认
4. 执行Phase 1-5
5. 交付最终文件
```

### 单张图片
```
用户：
image_path: /Users/xxx/project/homepage.png
output_dir: /Users/xxx/project/output/

Agent：
1. 验证单张图片
2. 生成对应YAML和HTML
3. 比对并优化
```

## 工具使用

- `read` / `write` / `edit`: YAML和HTML文件操作
- `exec`: 目录列表和文件管理
- `canvas`: 截图和HTML渲染的视觉比对

## 版本历史

- v2.0.0: 添加强制入参验证、模型配置、边界条件处理
- v1.0.0: 初始版本
