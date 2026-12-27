# chinese-painting-lineart

chinese-painting-lineart 插件，包含 skill：`chinese-painting-lineart`（调用名 `chinese-painting-lineart:chinese-painting-lineart`）。

将一幅中国国画转换为数字油画线稿图：颜色聚类分区 → 边缘提线 → 色块中心标注颜料编号，并输出色号对照表。支持工笔（细腻线条、多色）与写意（大色块、少色）两种模式。

## 安装

```bash
/plugin marketplace add mazhenxiao/isoftstone-skills
/plugin install chinese-painting-lineart@isoftstone-skills
```

依赖：Python 3 + Pillow + numpy + opencv-python + scikit-learn。

## 调用

输入一幅国画图片路径，或直接说"国画转线稿""数字油画""线稿图""色块编号标注"。

脚本直跑：

```bash
python3 skills/chinese-painting-lineart/lineart.py <输入图片> \
  [--style gongbi|xieyi|auto] [--colors N] [--preview] [--output-dir DIR]
```

| 参数 | 默认值 | 说明 |
|------|--------|------|
| `--style` | `auto` | `gongbi` 工笔 / `xieyi` 写意 / `auto` |
| `--colors` | 自动 | 聚类颜色数量（4-24） |
| `--preview` | 关闭 | 额外输出带底色的分区预览图 |
| `--output-dir` | 同输入目录 | 输出目录 |

## 输出

| 文件 | 内容 |
|------|------|
| `<原名>_线稿.png` | 黑白线条轮廓 + 色块颜料编号 |
| `<原名>_色号表.txt` | 编号 → 水彩颜料名与 RGB 对照表 |
| `<原名>_分区预览.png` | 可选，带底色的分区效果 |

内置 24 色水彩颜料色号体系（钛白、柠檬黄、藤黄、朱砂、花青、赭石、墨等）。
