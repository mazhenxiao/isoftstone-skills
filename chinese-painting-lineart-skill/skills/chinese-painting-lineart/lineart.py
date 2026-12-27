#!/usr/bin/env python3
"""中国国画 → 数字油画线稿图转换工具"""

import argparse
import os
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from sklearn.cluster import KMeans

PALETTE = [
    (1, "钛白",     (255, 255, 255)),
    (2, "柠檬黄",   (247, 231, 51)),
    (3, "藤黄",     (255, 200, 61)),
    (4, "朱砂",     (226, 61, 40)),
    (5, "朱膘",     (232, 106, 51)),
    (6, "胭脂",     (178, 58, 72)),
    (7, "大红",     (237, 28, 36)),
    (8, "花青",     (29, 78, 137)),
    (9, "酞菁蓝",   (43, 95, 158)),
    (10, "群青",    (43, 68, 156)),
    (11, "普蓝",    (29, 60, 110)),
    (12, "赭石",    (139, 90, 43)),
    (13, "熟褐",    (107, 68, 35)),
    (14, "熟棕",    (112, 66, 20)),
    (15, "墨",      (26, 26, 26)),
    (16, "汁绿",    (141, 182, 0)),
    (17, "藤黄绿",  (184, 212, 50)),
    (18, "石绿",    (61, 139, 55)),
    (19, "头绿",    (74, 124, 35)),
    (20, "花青绿",  (46, 139, 87)),
    (21, "紫色",    (139, 0, 139)),
    (22, "玫瑰红",  (231, 84, 128)),
    (23, "橙黄",    (230, 153, 77)),
    (24, "土黄",    (217, 164, 65)),
]


def load_image(path: str) -> np.ndarray:
    img = cv2.imread(path)
    if img is None:
        print(f"错误：无法读取图片 {path}", file=sys.stderr)
        sys.exit(1)
    return img


def color_quantize(img_bgr: np.ndarray, n_colors: int):
    h, w = img_bgr.shape[:2]
    pixels = img_bgr.reshape(-1, 3).astype(np.float32)
    kmeans = KMeans(n_clusters=n_colors, n_init=5, random_state=42)
    labels = kmeans.fit_predict(pixels)
    centers = kmeans.cluster_centers_.astype(np.uint8)
    label_map = labels.reshape(h, w)
    return label_map, centers


def match_palette(centers: np.ndarray):
    mapping = []
    for center in centers:
        b, g, r = int(center[0]), int(center[1]), int(center[2])
        best_dist = float("inf")
        best_id, best_name, best_rgb = 0, "", (0, 0, 0)
        for pid, pname, prgb in PALETTE:
            pr, pg, pb = prgb
            dist = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2
            if dist < best_dist:
                best_dist = dist
                best_id, best_name, best_rgb = pid, pname, prgb
        mapping.append((best_id, best_name, best_rgb, (r, g, b)))
    return mapping


def extract_lines(img_bgr: np.ndarray, style: str) -> np.ndarray:
    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
    blurred = cv2.GaussianBlur(gray, (3, 3), 0)

    if style == "gongbi":
        low, high = 30, 80
    elif style == "xieyi":
        low, high = 60, 150
    else:
        low, high = 40, 100

    edges = cv2.Canny(blurred, low, high)
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (2, 2))
    lines = cv2.dilate(edges, kernel, iterations=1)
    return lines


def generate_lineart(
    img_bgr: np.ndarray,
    label_map: np.ndarray,
    lines: np.ndarray,
    palette_mapping: list,
    output_path: str,
):
    h, w = img_bgr.shape[:2]
    white_bg = np.ones((h, w, 3), dtype=np.uint8) * 255
    line_mask = lines > 0
    white_bg[line_mask] = [0, 0, 0]

    pil_img = Image.fromarray(white_bg)
    draw = ImageDraw.Draw(pil_img)

    try:
        font = ImageFont.truetype("/System/Library/Fonts/PingFang.ttc", 14)
    except (OSError, IOError):
        font = ImageFont.load_default()

    for cluster_id in range(len(palette_mapping)):
        mask = label_map == cluster_id
        if not mask.any():
            continue
        ys, xs = np.where(mask)
        if len(ys) < 100:
            continue
        cy = int(np.median(ys))
        cx = int(np.median(xs))
        pid = palette_mapping[cluster_id][0]
        text = str(pid)
        bbox = draw.textbbox((cx, cy), text, font=font)
        tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
        draw.rectangle(
            [cx - tw // 2 - 2, cy - th // 2 - 2, cx + tw // 2 + 2, cy + th // 2 + 2],
            fill="white",
        )
        draw.text((cx - tw // 2, cy - th // 2), text, fill="black", font=font)

    pil_img.save(output_path)
    return pil_img


def generate_preview(
    label_map: np.ndarray,
    lines: np.ndarray,
    palette_mapping: list,
    output_path: str,
):
    h, w = label_map.shape
    preview = np.ones((h, w, 3), dtype=np.uint8) * 255

    for cluster_id, (pid, pname, prgb, orig_rgb) in enumerate(palette_mapping):
        mask = label_map == cluster_id
        lr, lg, lb = orig_rgb
        light_r = int(lr + (255 - lr) * 0.7)
        light_g = int(lg + (255 - lg) * 0.7)
        light_b = int(lb + (255 - lb) * 0.7)
        preview[mask] = [light_b, light_g, light_r]

    line_mask = lines > 0
    preview[line_mask] = [0, 0, 0]

    cv2.imwrite(output_path, preview)


def generate_color_chart(palette_mapping: list, title: str, output_path: str):
    lines_out = [f"{title} - 颜料色号对照表", "=" * 40, "编号 | 颜料名   | RGB值", "-" * 40]
    seen = set()
    for pid, pname, prgb, orig_rgb in palette_mapping:
        if pid in seen:
            continue
        seen.add(pid)
        hex_val = "#{:02X}{:02X}{:02X}".format(*prgb)
        lines_out.append(f" {pid:>2}  | {pname:<8} | {hex_val}")
    lines_out.append("")

    with open(output_path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines_out))


def detect_style(img_bgr: np.ndarray) -> str:
    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
    edges = cv2.Canny(gray, 50, 150)
    edge_ratio = np.count_nonzero(edges) / edges.size
    return "gongbi" if edge_ratio > 0.08 else "xieyi"


def auto_color_count(img_bgr: np.ndarray, style: str) -> int:
    if style == "gongbi":
        return 14
    elif style == "xieyi":
        return 8
    return 10


def process(
    input_path: str,
    style: str = "auto",
    n_colors: int | None = None,
    preview: bool = False,
    output_dir: str | None = None,
):
    img = load_image(input_path)
    stem = Path(input_path).stem
    out_dir = output_dir or str(Path(input_path).parent)
    os.makedirs(out_dir, exist_ok=True)

    if style == "auto":
        style = detect_style(img)
        print(f"自动检测风格: {style} ({'工笔' if style == 'gongbi' else '写意'})")

    if n_colors is None:
        n_colors = auto_color_count(img, style)
    print(f"颜色数量: {n_colors}")

    print("颜色分区聚类...")
    label_map, centers = color_quantize(img, n_colors)

    print("匹配颜料色号...")
    palette_mapping = match_palette(centers)

    print("提取线条轮廓...")
    lines = extract_lines(img, style)

    lineart_path = os.path.join(out_dir, f"{stem}_线稿.png")
    print(f"生成线稿图: {lineart_path}")
    generate_lineart(img, label_map, lines, palette_mapping, lineart_path)

    chart_path = os.path.join(out_dir, f"{stem}_色号表.txt")
    print(f"生成色号表: {chart_path}")
    generate_color_chart(palette_mapping, stem, chart_path)

    if preview:
        preview_path = os.path.join(out_dir, f"{stem}_分区预览.png")
        print(f"生成分区预览: {preview_path}")
        generate_preview(label_map, lines, palette_mapping, preview_path)

    print("完成!")
    return lineart_path, chart_path


def main():
    parser = argparse.ArgumentParser(description="中国国画 → 数字油画线稿图")
    parser.add_argument("input", help="输入图片路径")
    parser.add_argument("--style", choices=["gongbi", "xieyi", "auto"], default="auto", help="风格 (默认: auto)")
    parser.add_argument("--colors", type=int, default=None, help="颜色数量 (默认: 自动)")
    parser.add_argument("--preview", action="store_true", help="输出分区预览图")
    parser.add_argument("--output-dir", default=None, help="输出目录 (默认: 同输入目录)")
    args = parser.parse_args()

    process(args.input, args.style, args.colors, args.preview, args.output_dir)


if __name__ == "__main__":
    main()
