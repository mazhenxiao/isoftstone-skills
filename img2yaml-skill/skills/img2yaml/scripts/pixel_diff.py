#!/usr/bin/env python3
"""量化对比两张 UI 图片：相似度分数 + diff 热区 + 可视化图。

用法:
    python3 pixel_diff.py original.png screenshot.png --output diff.png

两图尺寸不一致时自动归一化到第一张图的尺寸。

输出 JSON:
    {"similarity": 0.93,
     "hotspots": [{"x":..., "y":..., "w":..., "h":..., "severity":...}, ...],
     "diff_image": "diff.png"}
"""
import argparse
import json
import sys

try:
    from PIL import Image, ImageChops, ImageDraw
except ImportError:
    print(json.dumps({"error": "PIL 不可用，请先 pip3 install pillow"}))
    sys.exit(1)

BLOCK = 32          # 热区检测块大小（px）
HOT_THRESHOLD = 30  # 块内平均差异超过此值判为热区（0-255）
MAX_HOTSPOTS = 20   # 最多报告的热区数


def mean_of_hist(hist, total):
    return sum(i * c for i, c in enumerate(hist)) / total


def analyze(a_path, b_path):
    a = Image.open(a_path).convert("RGB")
    b = Image.open(b_path).convert("RGB")
    if a.size != b.size:
        b = b.resize(a.size, Image.LANCZOS)

    diff = ImageChops.difference(a, b)
    gray = diff.convert("L")
    hist = gray.histogram()
    total = a.width * a.height
    mean_diff = mean_of_hist(hist, total)
    similarity = 1 - mean_diff / 255
    return a, gray, similarity


def hotspots(gray):
    w, h = gray.size
    spots = []
    for by in range(0, h, BLOCK):
        for bx in range(0, w, BLOCK):
            box = (bx, by, min(bx + BLOCK, w), min(by + BLOCK, h))
            region = gray.crop(box)
            n = (box[2] - bx) * (box[3] - by)
            m = mean_of_hist(region.histogram(), n)
            if m > HOT_THRESHOLD:
                spots.append({"x": bx, "y": by, "w": box[2] - bx,
                              "h": box[3] - by, "severity": round(m, 1)})
    spots.sort(key=lambda s: -s["severity"])
    return spots[:MAX_HOTSPOTS]


def visualize(base, spots, out_path):
    img = base.convert("L").convert("RGB")
    draw = ImageDraw.Draw(img, "RGBA")
    for s in spots:
        draw.rectangle([s["x"], s["y"], s["x"] + s["w"], s["y"] + s["h"]],
                       fill=(255, 0, 0, 60), outline=(255, 0, 0, 255), width=2)
    img.save(out_path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("original")
    ap.add_argument("screenshot")
    ap.add_argument("--output", default="diff.png", help="diff 可视化输出路径")
    args = ap.parse_args()

    base, gray, similarity = analyze(args.original, args.screenshot)
    spots = hotspots(gray)
    if spots:
        visualize(base, spots, args.output)
        diff_image = args.output
    else:
        diff_image = None  # 无热区不产出可视化图

    print(json.dumps({
        "similarity": round(similarity, 4),
        "hotspots": spots,
        "diff_image": diff_image,
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
