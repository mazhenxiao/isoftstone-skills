---
name: img2yaml
description: 将 UI 图片转成语义化 YAML 的 AI 前置视觉中枢。凡用户提供 UI 设计稿、网页截图、Figma/Axure 导出图，要求转 yaml、还原设计、还原样式、图片转 HTML/前端代码，或生成前端代码前需要精确视觉上下文时，必须先使用本 skill 将图片语义化为 YAML 再进行后续工作，即使用户没有明确说"yaml"三个字。
---

# img2yaml — 图片 → 语义化 YAML → 还原验证

AI 直接看图写前端代码的三个问题：颜色只能估算（#F5F5F5 与 #FAFAFA 看图分不清）、反复看图消耗上下文、间距对齐等细节丢失。本 skill 用「语义化 YAML + 脚本精确校准 + 量化验证闭环」解决：颜色以像素采样为准，还原质量以 diff 分数为准，不靠自我感觉。

核心产出是 `.yaml`（持久资产，AI 生成代码时的样式事实来源），HTML 只用于验证 YAML 的还原保真度。

## 流程总览

```
① 视觉拆解 → ② 精确校准 → ③ 规范化 → ④ HTML 还原 → ⑤ 验证闭环 → ⑥ 产出交付
```

开始前先完整阅读 `references/schema.md`（YAML 规范），然后按下列阶段执行。脚本位于本 skill 目录 `scripts/` 下，下文以 `<scripts>` 指代该路径。

## 阶段① 视觉拆解

读图（Claude 直接看图），从前端视角产出粗稿 YAML：

- **模块划分**：header / nav / hero / card / list / table / footer 等，每个模块标注语义 role
- **布局结构**：flex 还是 grid、方向、对齐、间距、嵌套层级
- **颜色 / 字体 / 尺寸**先凭视觉估算填入，作为初值

关键动作：为每个待校准的颜色 token 记下采样坐标。取色点选在纯色区域中心，避开文字、图标、渐变和阴影边缘——采到杂色会污染整个 token。

**文字一律用 OCR 脚本读，不要靠目测或逐像素认读猜字**：

```bash
python3 <scripts>/ocr_text.py <图片> --fallback-todo
```

返回每段文字的文本、置信度、像素坐标（`trusted: false` 表示置信度 <0.5，配 `--fallback-todo` 时已替换为 TODO 占位）。Vision 的 zh-Hans 模型对 12-14px 的中英文界面文字识别率很高，一次调用 1-2 秒完成。逐像素点阵认读文字是无界的时间黑洞，小字越读越猜、越猜越久，而 YAML 的价值在结构与颜色的精度——还原相似度主要由布局和颜色决定，个别小字文案对 diff 分数影响极小，用户事后补一句文案只需几秒。

**如果图片无法直接查看**（Read 返回 Unsupported Image 等）：不要试图用点阵重建图片。改为程序化分析——用 PIL 做色板聚类与行列扫描定位模块边界，用 OCR 脚本拿文字与坐标，据此完成①-③。颜色采样的精度不受影响，布局精度会下降，在 .visual.md 中如实标注置信度即可。

## 阶段② 精确校准

用脚本采样替换估算值，颜色永远以采样结果为准：

```bash
python3 <scripts>/sample_color.py <图片> --coords "x1,y1 x2,y2 ..."
```

返回 JSON：每个坐标的精确 hex。将结果写回 `tokens.colors`。

字体大小与间距的推算依据：原图总宽度 + 常见参考物比例（正文 14-16px、按钮高 36-40px、导航高 56-64px、卡片圆角 8-12px）。推算值取整到 4 或 8 的倍数（符合设计栅格习惯）。

## 阶段③ 规范化

按 schema.md 规范整理粗稿为三层结构（tokens / layout / modules），自检清单：

- [ ] 颜色、字号引用 token 名而非裸值（模块特有样式除外）
- [ ] role 使用枚举表中的值，且与内容语义匹配
- [ ] bounds 为原图像素坐标
- [ ] 文字内容全部从图中读出；模糊不确定的写 `text: "TODO: 需确认文案"`，不臆造

## 阶段④ HTML 还原

YAML → 自包含 HTML+CSS 单文件，零外部依赖：

- role 映射语义标签：heading→h1-h6、button→button、input→input、image→img、list→ul、table→table、nav→nav、footer→footer、其余→div/section
- 尺寸按 bounds 与 spacing token 换算；整体页面尺寸 = meta.size
- token 引用展开为对应 CSS 值
- 不添加图中不存在的交互逻辑；hover/动效省略

## 阶段⑤ 验证闭环

```bash
# 1. 截图（视口尺寸 = meta.size）。浏览器按序探测第一个可用的：
#    Chrome → Edge → Chromium（均为 Chromium 内核，参数一致）
BROWSER="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"   # macOS Chrome
BROWSER="/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" # macOS Edge
BROWSER="$(which chromium || which google-chrome)"                      # Linux
"$BROWSER" --headless --disable-gpu --hide-scrollbars \
  --screenshot=shot.png --window-size=<W>,<H> "file://<html绝对路径>"
# （macOS 上 CVDisplayLink 报错是无害警告，忽略即可）
# 全部不可用时回退 tabbit 浏览器截图

# 2. 量化对比
python3 <scripts>/pixel_diff.py <原图> shot.png --output <name>-diff.png
```

返回 JSON：`similarity`（0-1）、`hotspots`（差异热区列表，按严重度排序）、diff 可视化图路径。

- `similarity ≥ 0.90`：通过，进入⑥
- `< 0.90`：对照原图看 hotspots 覆盖的区域，判断根因（颜色偏差 → 回②重新采样；布局/尺寸偏差 → 修 HTML 或 bounds；缺模块 → 修 modules），修正后回到④。**最多 3 轮**
- 3 轮后仍不达标：输出当前最优版本 + diff 报告，向用户说明差距所在（哪些区域、疑似原因），交人工判断。不要死循环

为什么用量化分数：还原质量必须可度量。"看起来挺像"是错觉，990/1000 个像素一致和 850/1000 个像素一致，肉眼都可能觉得"像"，但代码层面的样式差异是实实在在的。

## 阶段⑥ 产出交付

交付 4 件到用户指定目录（未指定则当前目录）：

| 文件 | 用途 |
|------|------|
| `<name>.yaml` | 语义化 YAML，持久资产，后续生成代码时作为样式事实来源 |
| `<name>.html` | 还原 HTML（验证产物，也可直接当原型用） |
| `<name>-diff.png` | diff 可视化，还原度证据 |
| `<name>.visual.md` | 视觉规范文档：设计意图、色彩表、字体表、间距栅格、模块清单，供设计/开发文档引用 |

.visual.md 从 YAML 的 tokens 与 modules 机械派生，不添加图中没有的信息。

## 错误处理

| 场景 | 处理 |
|------|------|
| 图片无法直接查看 | 改用程序化分析（见阶段①），不要用点阵重建图片 |
| 文字识别不确定 | OCR 置信度 <0.5 标 TODO 而非臆造；不要逐像素认读 |
| 图片 >4000px | 先等比缩放到 ≤2000px 分析，坐标按比例换算回原图 |
| Python/PIL 缺失 | 降级纯视觉估算，明确告知用户颜色/尺寸精度降低 |
| 无头 Chrome 不可用 | 回退 tabbit 截图；tabbit 也不可用则告知用户无法自动验证，交付 YAML + HTML 不带 diff |
| 截图与原图尺寸不一致 | pixel_diff.py 自动归一化 |
| 文字识别不确定 | 标注 TODO 而非臆造 |
