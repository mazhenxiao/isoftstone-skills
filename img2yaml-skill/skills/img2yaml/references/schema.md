# img2yaml YAML Schema 规范

三层结构：`tokens`（全局设计 token）→ `layout`（页面级布局）→ `modules`（语义化组件树）。设计原则：全局引用优先（token 名而非裸值）、语义字段驱动还原（role 决定 HTML 标签）、坐标可追溯（bounds 记录原图位置）。

## 完整示例

```yaml
meta:
  source: login-page.png
  size: {width: 1440, height: 900}
  design_intent: "SaaS 登录页，居中卡片式布局"

tokens:
  colors:
    primary: "#4F46E5"
    bg-page: "#F9FAFB"
    text-primary: "#111827"
    text-secondary: "#6B7280"
    border: "#E5E7EB"
    surface: "#FFFFFF"
  typography:
    font-family: "Inter, -apple-system, sans-serif"
    scale:
      h1: {size: 32, weight: 700, line-height: 1.2}
      h2: {size: 24, weight: 600, line-height: 1.3}
      body: {size: 14, weight: 400, line-height: 1.5}
      caption: {size: 12, weight: 400, line-height: 1.4}
  spacing:
    unit: 8
    radius: 12

layout:
  type: flex
  direction: column
  align: center
  justify: center
  gap: 24
  padding: 48
  background: bg-page

modules:
  - id: login-card
    role: card
    bounds: {x: 520, y: 260, w: 400, h: 380}
    style:
      background: surface
      radius: 12
      shadow: "0 4px 16px rgba(0,0,0,0.08)"
      padding: 32
    layout:
      type: flex
      direction: column
      gap: 16
    children:
      - id: title
        role: heading
        level: 1
        text: "Welcome back"
        typography: h1
        color: text-primary
      - id: email-input
        role: input
        input-type: email
        placeholder: "Email"
        style: {background: surface, border: "1px solid border", radius: 8, height: 40}
      - id: submit-btn
        role: button
        text: "Sign in"
        style: {background: primary, radius: 8, height: 40}
        typography: body
        color: surface
```

## B端表单模式（推荐结构）

企业级管理系统详情页的典型结构：**卡片容器 → 多列 grid → 每格为 field-pair（label+value 水平排列）**。

```yaml
modules:
  - id: basic-info-card
    role: card
    bounds: {x: 16, y: 372, w: 2833, h: 380}
    layout:
      type: flex
      direction: column
      gap: 16
    children:
      - id: section-title
        role: heading
        level: 2
        text: "基础信息"
      - id: fields-grid
        role: container
        layout:
          type: grid
          columns: 3
          column-gap: 48
          row-gap: 16
        children:
          - id: project-name-field
            role: field-pair
            bounds: {x: 146, y: 448, w: 380, h: 40}
            layout:
              type: flex
              direction: row
              align: baseline
              gap: 12
            children:
              - id: project-name-label
                role: text
                text: "项目名称"
                typography: label
                color: text-secondary
                style:
                  min-width: 90
                  text-align: right
              - id: project-name-value
                role: input
                text: "阳春市120MW风电项目"
                typography: value
                color: text-primary
                style:
                  background: input-bg
                  padding: "8 12"
                  radius: 4
                  flex: 1
```

**阶段①识别规则（必须执行）**：

当 OCR 返回的两个文本节点满足以下**全部**条件时，**必须**合并为一个 `field-pair`，禁止拆成两个独立 module：

1. **同行判定**：y 坐标差 ≤ 8px（以 label.y 为基准，value.y 在 [label.y−8, label.y+8] 范围内）
2. **相邻判定**：前节点的右边界与后节点的左边界之间**没有其他 OCR 文本节点**（避免跨 cell 误合并）
3. **长度判定**：前者明显短于后者，且不含数字/货币符号/日期格式等 value 特征；字符数 ≤ 12（中文 B 端标签常见上限）
4. **空间邻近判定**：两节点的横向距离（后节点.x − 前节点.x − 前节点.w）≤ 48px，且纵向重叠率 ≥ 50%（以较小高度为基准）。此规则仅依赖 OCR 坐标，不要求预知 grid 结构

**决策树**（当四个条件未全部满足时）：

```
IF 条件 1+2+3+4 全部通过 → 合并为 field-pair
ELSE IF 条件 1+2+3 通过但 4 未通过 → 检查两者是否在同一 card 容器内（以 bounds 推断）；若是则仍合并（bounds 可能不精确）；若否则作为独立 module
ELSE → 作为独立 module 处理
```

**不完整字段对处理**：若某 label 在合理横向范围内（≤ 200px）找不到符合条件的 value 节点，则该 label 单独作为 `role: text` 模块，不强制合并。孤立的 value 节点保持原 role，不虚构 label。

**多行值处理**：若 value 节点下方存在另一个文本节点，其 x 坐标与 value 对齐（差值 ≤ 8px）且 y 坐标紧邻（差值 ≤ value.h + 4px），则将这些节点视为同一 value 的多行内容，合并为一个 module，text 字段用 `\n` 连接。该多行 value 仍与其左侧 label 组成 field-pair。

**对齐约定**：

- `field-pair` 默认 `align: baseline`，确保 label 与 value 文字基线对齐
- label 默认 `text-align: right` + `min-width` 固定值（从原图测量，常见 80–120px）；若原图 bounds 显示 label 左对齐（label.x ≈ 容器.x + padding），则改为 `text-align: left`
- value/input 默认 `flex: 1` 撑满剩余空间

**列内 label 宽度统一（建议）**：

同一 grid 列中的所有 field-pair，其 label 子节点的 `min-width` 建议取该列所有 label bounds.width 的最大值（向上取整到 8 的倍数），以保证该列所有 value/input 的左边缘对齐。但若原图显示不等宽，则以 bounds 为准不强制统一。

## 字段说明

### meta

| 字段 | 必填 | 说明 |
|------|------|------|
| source | 是 | 原图文件名 |
| size | 是 | 原图像素尺寸，HTML 还原的视口依据 |
| design_intent | 是 | 一句话概括页面类型与布局意图 |

### tokens

全局设计变量，供各处引用。

- `colors`：命名规范 `<语义>-<用途>` 或语义名（primary / bg-page / text-primary / border / surface）。值来自 sample_color.py 采样，不由视觉估算终审
- `typography.scale`：每档含 size(px)、weight、line-height（数值倍数）。命名常用 h1/h2/h3/body/caption
- `spacing`：unit 为基础栅格单元（常见 4/8），radius 为全局圆角。模块特有圆角在模块 style 里覆盖

### layout

页面级布局容器，字段与模块级 layout 相同：

`type`(flex|grid) / `direction` / `align` / `justify` / `gap` / `padding` / `background`(token 名) / grid 专用：`columns` / `rows` / `column-gap` / `row-gap`

### modules

组件树，可嵌套（children）。

| 字段 | 必填 | 说明 |
|------|------|------|
| id | 是 | 模块标识，kebab-case，页面内唯一 |
| role | 是 | 语义角色，见枚举表 |
| bounds | 是 | 原图坐标 {x, y, w, h}，HTML 换算与 diff 定位依据 |
| style | 否 | 模块样式；引用 token 名，模块特有样式写裸值 |
| layout | 否 | 模块内部布局，结构同 layout |
| text | 文本类必填 | 从图中读出的文字；不确定写 "TODO: 需确认文案" |
| typography | 否 | 引用 typography.scale 档位名 |
| color | 否 | 文字色，引用 colors token 名 |
| level | heading 专用 | 标题层级 1-6，映射 h1-h6 |

## role 枚举表（含 HTML 映射）

| role | HTML 标签 | 说明 |
|------|-----------|------|
| heading | h1-h6 | 标题，需带 level |
| text | p / span | 正文、说明文字 |
| button | button | 按钮 |
| input | input / textarea | 输入框，可带 input-type、placeholder |
| select | select | 下拉框 |
| image | img | 图片，可带 alt 描述 |
| icon | svg/div | 图标（装饰性，标注大概形状即可） |
| card | div/section | 卡片容器 |
| nav | nav | 导航栏 |
| footer | footer | 页脚 |
| list | ul/li | 列表 |
| table | table | 表格 |
| divider | hr | 分隔线 |
| container | div | 纯布局容器（无独立语义） |
| badge | span | 标签/徽章 |
| avatar | img | 头像（圆形裁切） |
| checkbox | input[type=checkbox] | 复选框 |
| link | a | 链接文本 |
| field-pair | div (flex row) | label+input/value 的水平组合单元；children[0] 为 label(text)，children[1] 为 value(input/text/span)；默认 layout: {type:flex, direction:row, align:baseline, gap:12} |

扩展原则：遇到表中没有的语义时选最接近的 role，并在模块上补 `role_note` 说明实际语义。

## 引用规则

1. **token 优先**：颜色、字号、圆角优先写 token 名（`background: primary`），还原时展开为 token 值
2. **裸值例外**：模块特有样式（仅一处使用的阴影、特殊圆角）直接写值，不强行造 token
3. **typography 引用**：`typography: h1` 引用 scale 档位；特有字号写 `{size: 18, weight: 600, line-height: 1.4}`
4. **尺寸单位**：一律 px（原图像素），还原时 1:1 使用

## 还原换算约定

- 页面容器宽高 = meta.size
- bounds 是模块在原图中的位置：HTML 用 flex/grid 布局自然逼近，不必绝对定位；bounds 主要用于 diff 定位与尺寸推算（w/h 直接可用）
- spacing token 的 unit 倍数优先于 bounds 精确值（设计稿栅格化意图）；冲突时（差值 > 8px）以 bounds 为准
