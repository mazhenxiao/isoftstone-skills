#!/usr/bin/env python3
"""文字识别：用 macOS Vision 框架识别图片中的文字（中文 + 英文）及位置。

用法:
    python3 ocr_text.py image.png [--fallback-todo]

输出 JSON:
    {"image": "...", "texts": [
        {"text": "登录账号", "confidence": 0.98, "x": 253, "y": 100, "w": 120, "h": 24}
     ]}

坐标为原图像素，左上角原点。confidence < 0.5 的条目视为不可信。

为什么用这个脚本而不是目测猜字：小字号 UI 文字靠看图或点阵认读既慢又不准，
Vision 的 zh-Hans 模型对 12-14px 的中英文界面文字识别率很高，一次调用即完成。
--fallback-todo 时，低于阈值的结果直接输出 "TODO: 需确认文案"，便于写进 YAML。
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile

SWIFT_SRC = r'''
import Foundation
import Vision
import AppKit

let path = CommandLine.arguments[1]
guard let img = NSImage(contentsOfFile: path),
      let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    print("{\"error\": \"cannot load image\"}")
    exit(1)
}
let W = Double(cg.width), H = Double(cg.height)
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["zh-Hans", "en-US"]
request.usesLanguageCorrection = true
let handler = VNImageRequestHandler(cgImage: cg, options: [:])
try handler.perform([request])
var out: [[String: Any]] = []
for obs in request.results ?? [] {
    guard let cand = obs.topCandidates(1).first else { continue }
    let b = obs.boundingBox
    out.append([
        "text": cand.string,
        "confidence": Double(cand.confidence),
        "x": Int(b.origin.x * W),
        "y": Int((1 - b.origin.y - b.size.height) * H),
        "w": Int(b.size.width * W),
        "h": Int(b.size.height * H)
    ])
}
let data = try JSONSerialization.data(withJSONObject: out, options: [])
print(String(data: data, encoding: .utf8)!)
'''

CACHE_DIR = os.path.join(tempfile.gettempdir(), "img2yaml_ocr")
BIN = os.path.join(CACHE_DIR, "ocr_bin")


def ensure_binary():
    if os.path.exists(BIN):
        return True
    os.makedirs(CACHE_DIR, exist_ok=True)
    src = os.path.join(CACHE_DIR, "ocr.swift")
    with open(src, "w") as f:
        f.write(SWIFT_SRC)
    r = subprocess.run(["swiftc", "-O", src, "-o", BIN],
                       capture_output=True, text=True)
    if r.returncode != 0:
        print(json.dumps({"error": "swiftc 编译失败", "stderr": r.stderr[-800:]},
                         ensure_ascii=False))
        return False
    return True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("image")
    ap.add_argument("--fallback-todo", action="store_true",
                    help="置信度 <0.5 的文本替换为 TODO 占位")
    args = ap.parse_args()

    if not ensure_binary():
        sys.exit(1)

    r = subprocess.run([BIN, os.path.abspath(args.image)],
                       capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        print(json.dumps({"error": "OCR 执行失败", "stderr": r.stderr[-800:]},
                         ensure_ascii=False))
        sys.exit(1)

    try:
        items = json.loads(r.stdout)
    except json.JSONDecodeError:
        print(json.dumps({"error": "OCR 输出解析失败", "stdout": r.stdout[-800:]},
                         ensure_ascii=False))
        sys.exit(1)

    for it in items:
        it["confidence"] = round(it["confidence"], 3)
        it["trusted"] = it["confidence"] >= 0.5
        if args.fallback_todo and not it["trusted"]:
            it["text"] = "TODO: 需确认文案"

    items.sort(key=lambda t: (t["y"], t["x"]))
    print(json.dumps({"image": args.image, "texts": items}, ensure_ascii=False))


if __name__ == "__main__":
    main()
