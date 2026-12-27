# design-to-html

design-to-html 插件，包含 skill：`design-to-html`（调用名 `design-to-html:design-to-html`）。

设计图转 HTML 工作流：截图 → 结构化 YAML 规范 → 自包含 HTML 实现 → 截图视觉比对 → 迭代优化，直到还原度达标。

## 安装

```bash
/plugin marketplace add mazhenxiao/isoftstone-skills
/plugin install design-to-html@isoftstone-skills
```

依赖：无额外脚本依赖；图像理解使用 Kimi2.6 模型。

## 调用

强制入参两个：图片路径（`image_path`）与输出目录（`output_dir`）。调用时直接说明设计图路径与输出目录即可。

## 流程

| Phase | 内容 |
|-------|------|
| 0 | 参数验证与确认（图片可读、输出目录可写，不确认不建目录） |
| 1 | 创建标准目录结构并登记图片元数据 |
| 2 | 为每张截图生成结构化 YAML（页面类型、模块、样本数据、备注） |
| 3 | 由 YAML 生成自包含 HTML（内嵌 CSS、语义化结构） |
| 4 | 截图与 HTML 视觉比对，记录全部差异 |
| 5 | 迭代优化：修复 YAML → 重生成 HTML → 重新比对 |

## 输出目录结构

```
{output_dir}/
├── images/       # 源截图
├── yaml/         # YAML 规范文件
├── html/
│   ├── pages/
│   └── components/
└── review/       # 比对报告
```

## 约束

- 未经用户确认不创建目录；不跳过 YAML 阶段直接从截图写 HTML
- 比对发现的差异全部记录，不忽略
- 同一项目的页面保持统一配色与设计系统
