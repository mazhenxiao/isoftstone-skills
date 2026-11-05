#!/usr/bin/env python3
"""像素采样取色：对图片中指定坐标取区域均值色（抗噪）。

用法:
    python3 sample_color.py image.png --coords "520,260 600,300" [--region 5]

输出 JSON:
    {"image": "image.png", "region": 5,
     "samples": [{"x": 520, "y": 260, "hex": "#FFFFFF"}, ...]}
"""
import argparse
import json
import sys

try:
    from PIL import Image
except ImportError:
    print(json.dumps({"error": "PIL 不可用，请先 pip3 install pillow"}))
    sys.exit(1)


def sample(img, x, y, region=5):
    r = region // 2
    x0 = max(0, x - r)
    y0 = max(0, y - r)
    x1 = min(img.width, x + r + 1)
    y1 = min(img.height, y + r + 1)
    px = [img.getpixel((i, j)) for j in range(y0, y1) for i in range(x0, x1)]
    n = len(px)
    avg = tuple(round(sum(p[i] for p in px) / n) for i in range(3))
    return "#%02X%02X%02X" % avg


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("image")
    ap.add_argument("--coords", required=True,
                    help='空格分隔的坐标列表，如 "520,260 600,300"')
    ap.add_argument("--region", type=int, default=5,
                    help="采样区域边长（奇数，默认 5）")
    args = ap.parse_args()

    img = Image.open(args.image).convert("RGB")
    coords = []
    for pair in args.coords.split():
        xs, ys = pair.split(",")
        coords.append((int(xs), int(ys)))

    samples = []
    for x, y in coords:
        x = min(max(x, 0), img.width - 1)
        y = min(max(y, 0), img.height - 1)
        samples.append({"x": x, "y": y, "hex": sample(img, x, y, args.region)})

    print(json.dumps({
        "image": args.image,
        "region": args.region,
        "samples": samples,
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
