# img2yaml

img2yaml 插件，包含 skill：`img2yaml`（调用名 `img2yaml:img2yaml`）。

将 UI 设计稿 / 网页截图 / Figma·Axure 导出图，语义化为结构化 YAML，作为 AI 生成前端代码前的「视觉事实来源」。核心解决 AI 直接看图写代码的三个问题：颜色只能估算、反复看图消耗上下文、间距对齐等细节丢失。

## 安装

```bash
/plugin marketplace add mazhenxiao/isoftstone-skills
/plugin install img2yaml@isoftstone-skills
```

依赖：Python 3 + Pillow（颜色采样与像素 diff），macOS Vision（文字 OCR，脚本自动编译）。

## 调用

直接说"把这个设计稿转成 yaml""还原这个界面""图片转 HTML"，命中触发词自动进入；也可手动：

```
/img2yaml:img2yaml <图片路径>
```

## 工作原理

六阶段流程，产出可量化的还原结果：

1. **视觉拆解** — 读图划分模块（header/nav/card/table 等），OCR 脚本读文字（不靠目测猜字）
2. **精确校准** — `sample_color.py` 像素采样替换估算色，颜色永远以采样为准
3. **规范化** — 整理为 `tokens / layout / modules` 三层 YAML
4. **HTML 还原** — 生成自包含 HTML+CSS 单文件（验证产物）
5. **验证闭环** — 无头浏览器截图 + `pixel_diff.py` 量化对比，`similarity ≥ 0.90` 达标
6. **产出交付** — 交付 `.yaml` / `.html` / diff 可视化 / `.visual.md` 四件套

## 产出四件套

| 文件 | 用途 |
|------|------|
| `<name>.yaml` | 语义化 YAML，持久资产，生成代码时的样式事实来源 |
| `<name>.html` | 还原 HTML（验证产物，可直接当原型） |
| `<name>-diff.png` | diff 可视化，还原度证据 |
| `<name>.visual.md` | 视觉规范文档（色彩表 / 字体表 / 间距栅格 / 模块清单） |

## 目录结构

```
skills/img2yaml/
  SKILL.md              # 主流程说明
  references/schema.md  # YAML schema 规范（三层结构 + role 枚举）
  scripts/
    sample_color.py     # 像素采样取色（抗噪区域均值）
    ocr_text.py         # macOS Vision 文字识别（中英 + 坐标）
    pixel_diff.py       # 相似度 + diff 热区 + 可视化
  evals/evals.json      # skill 评测用例定义
```

## 注意事项

- 图片无法直接查看时自动回退程序化分析（PIL 色板聚类 + 行列扫描 + OCR），不靠点阵重建
- 文字识别置信度 <0.5 标 `TODO` 而非臆造
- 颜色精度不受图片尺寸影响；布局精度在程序化回退时会下降，已在 `.visual.md` 标注置信度
