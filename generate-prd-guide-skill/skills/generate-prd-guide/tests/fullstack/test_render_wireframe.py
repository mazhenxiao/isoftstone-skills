"""render_wireframe 的设计图线框渲染测试。

用例输入全部取自真实交付物（docs/ioc/frontend/*.md 里嵌入的 img2yaml 片段形状），
而不是理想化样例：跨行 flow map、值后跟 # 注释、cells 内联数组、缺 bounds 的降级分支
都在这批语料里真实出现过。
"""

import unittest

from scripts.fullstack.render_wireframe import (
    UnsupportedConstruct,
    display_width,
    parse_snippet,
    render,
)

# 真实片段 1：根节点是缩进 2 空格的序列（源文件 modules: 的切片），叶子用跨行 flow map
HEADER = """
# ───────────────────────── 顶部标题栏 ─────────────────────────
  - id: app-header
    role: nav
    bounds: { x: 0, y: 0, w: 1600, h: 53 }
    style: { background: bg-header, border-bottom: "1px solid border-card" }
    children:
      - { id: back-link, role: link, text: "‹ 返回", typography: nav, color: border-cyan,
          bounds: { x: 24, y: 21, w: 36, h: 13 } }
      - { id: platform-title, role: heading, level: 1, text: "中远海运智能物联网平台",
          typography: h1, color: text-primary, align: center, bounds: { x: 680, y: 17, w: 239, h: 20 } }
      - { id: header-clock, role: text, text: "2026-10-10 09:19:37", typography: caption,
          color: text-muted, bounds: { x: 1458, y: 22, w: 118, h: 9 }, ocr_confidence: 0.5 }
"""

# 真实片段 2：值后跟 # 注释；注释里还有 # 与中文括号，不能被当成值
FILTER_TAIL = """
      - id: trend-chart
        role: container
        bounds: { x: 145, y: 0, w: 1169, h: 229 }
        chart:
          type: line
          color: border-warn          # 遮罩后折线橙 #453318（原色约 #F9A826 压暗）
"""

# 真实片段 3：flow 序列套 flow map，文字在 t 字段而不是 text
CELLS = """
  - id: risk-card
    role: card
    bounds: { x: 186, y: 180, w: 338, h: 132 }
    children:
      - id: r1-values
        role: list
        layout: { type: flex, direction: row, justify: space-between, flex: 1 }
        cells: [{ t: "高1", color: "alarm-red" }, { t: "中0", color: "value-zero" }, { t: "低0", color: "value-zero" }]
"""


class TestParse(unittest.TestCase):
    def test_root_indented_sequence(self):
        nodes = parse_snippet(HEADER)
        self.assertEqual(len(nodes), 1)
        self.assertEqual(nodes[0]["id"], "app-header")
        self.assertEqual(nodes[0]["bounds"], {"x": 0, "y": 0, "w": 1600, "h": 53})

    def test_flow_map_spanning_two_lines(self):
        nodes = parse_snippet(HEADER)
        back, title, clock = nodes[0]["children"]
        self.assertEqual(back["text"], "‹ 返回")
        self.assertEqual(back["bounds"], {"x": 24, "y": 21, "w": 36, "h": 13})
        self.assertEqual(title["level"], 1)
        self.assertEqual(clock["ocr_confidence"], 0.5)

    def test_hash_only_stripped_outside_quotes(self):
        nodes = parse_snippet(HEADER)
        self.assertEqual(nodes[0]["style"]["border-bottom"], "1px solid border-card")
        quoted = parse_snippet('  - id: c\n    style: { background: "#F9FAFB" }\n')
        self.assertEqual(quoted[0]["style"]["background"], "#F9FAFB")

    def test_trailing_comment_not_swallowed_into_value(self):
        nodes = parse_snippet(FILTER_TAIL)
        self.assertEqual(nodes[0]["chart"]["type"], "line")
        self.assertEqual(nodes[0]["chart"]["color"], "border-warn")

    def test_decorative_box_comments_ignored(self):
        self.assertEqual(parse_snippet("# ─────┬───── 区块 ─────\n").__len__(), 0)

    def test_root_metadata_map_skipped_not_fatal(self):
        # 真实片段会在模块序列后面跟一段给人读的注记（overflow_audit / coordinate_space 之类）
        nodes = parse_snippet(HEADER + "\noverflow_audit:\n  before: 238\n  after: 0\n")
        self.assertEqual([n.get("id") for n in nodes], ["app-header"])

    def test_flow_sequence_of_flow_maps(self):
        nodes = parse_snippet(CELLS)
        cells = nodes[0]["children"][0]["cells"]
        self.assertEqual([c["t"] for c in cells], ["高1", "中0", "低0"])

    def test_bare_words_stay_strings(self):
        nodes = parse_snippet('  - id: k\n    role: card\n    alarm: none\n    radius: 6\n')
        self.assertEqual(nodes[0]["alarm"], "none")
        self.assertEqual(nodes[0]["radius"], 6)

    def test_prose_value_with_parens(self):
        nodes = parse_snippet(FILTER_TAIL + '        coordinate_space: "页面绝对坐标（卡片顶边在视口外，SVG 直接铺满卡片）"\n')
        self.assertIn("卡片顶边在视口外", nodes[0]["coordinate_space"])

    def test_unsupported_constructs_raise_not_silently_misparse(self):
        for body in (
            "  - id: a\n    text: |\n      多行\n",
            "  - id: a\n    text: >\n      折叠\n",
            "  - id: a &anchor\n",
            "  - *alias\n",
            "  - id: a\n    style: !!python/object x\n",
            "  - id: a\n\trole: card\n",
        ):
            with self.assertRaises(UnsupportedConstruct, msg=body):
                parse_snippet(body)


class TestDisplayWidth(unittest.TestCase):
    def test_cjk_counts_two_cells(self):
        self.assertEqual(display_width("风险"), 4)
        self.assertEqual(display_width("高1"), 3)
        # U+2039 是 ambiguous width，按 wcwidth 默认记 1 列
        self.assertEqual(display_width("‹ 返回"), 6)
        self.assertEqual(display_width(""), 0)

    def test_pad_and_truncate_keep_line_width_exact(self):
        from scripts.fullstack.render_wireframe import fit

        for text in ("风险", "2026-10-10 09:19:37", "中远海运智能物联网平台", "", "abc"):
            for width in (1, 2, 3, 7, 40):
                self.assertLessEqual(display_width(fit(text, width)), width, f"{text}/{width}")


class TestRender(unittest.TestCase):
    def test_same_band_children_side_by_side_ordered_by_x(self):
        out = render(HEADER, width=60)
        lines = out.splitlines()
        self.assertIn("‹ 返回", out)
        self.assertIn("中远海运智能物联网平台", out)
        body = [ln for ln in lines if "‹ 返回" in ln]
        self.assertEqual(len(body), 1, "同一 y 带的三个叶子应落在同一行")
        row = body[0]
        self.assertLess(row.index("返回"), row.index("中远海运"))
        self.assertLess(row.index("中远海运"), row.index("2026-10-10"))

    def test_different_bands_stack_top_to_bottom(self):
        out = render(
            "  - id: card\n    role: card\n    bounds: { x: 0, y: 0, w: 400, h: 200 }\n"
            "    children:\n"
            "      - { id: t, role: heading, text: " + '"标题"' + ", bounds: { x: 8, y: 8, w: 100, h: 20 } }\n"
            "      - { id: b, role: button, text: " + '"保存"' + ", bounds: { x: 8, y: 160, w: 60, h: 28 } }\n",
            width=40,
        )
        self.assertLess(out.index("标题"), out.index("保存"))

    def test_output_fits_declared_width(self):
        for src, w in ((HEADER, 60), (CELLS, 48), (FILTER_TAIL, 72)):
            for line in render(src, width=w).splitlines():
                if line.startswith("```"):
                    continue
                self.assertEqual(display_width(line), w, line)

    def test_fence_block_shape(self):
        out = render(HEADER, width=60)
        self.assertTrue(out.startswith("```text"), out[:20])
        self.assertTrue(out.rstrip().endswith("```"))

    def test_missing_bounds_degrades_to_document_order(self):
        src = (
            "  - id: form\n    role: card\n"
            "    children:\n"
            "      - { id: a, role: text, text: " + '"设备名称"' + " }\n"
            "      - { id: b, role: input, text: " + '"GK-101"' + " }\n"
        )
        out = render(src, width=48)
        self.assertIn("设备名称", out)
        self.assertIn("GK-101", out)
        self.assertIn("bounds", out)  # 明示这是降级视图，不假装是布局

    def test_nested_containers_flatten_to_labeled_leaves(self):
        # 真实语料的卡片是 卡片 → grid → field-pair → label/value 四层；只画直接子节点会得到
        # 一排 `container` 空框，等于没画
        src = (
            "  - id: basic-card\n    role: card\n    bounds: { x: 16, y: 372, w: 1200, h: 200 }\n"
            "    children:\n"
            "      - id: fields-grid\n        role: container\n        layout: { type: grid, columns: 3 }\n"
            "        children:\n"
            "          - { id: f1, role: text, text: \"项目名称\", bounds: { x: 30, y: 390, w: 90, h: 20 } }\n"
            "          - { id: f2, role: text, text: \"装机容量\", bounds: { x: 430, y: 390, w: 90, h: 20 } }\n"
            "          - { id: f3, role: text, text: \"业主单位\", bounds: { x: 830, y: 390, w: 90, h: 20 } }\n"
        )
        out = render(src, width=60)
        self.assertIn("项目名称", out)
        self.assertIn("业主单位", out)
        self.assertNotIn("container", out)
        row = [ln for ln in out.splitlines() if "项目名称" in ln][0]
        self.assertLess(row.index("项目名称"), row.index("装机容量"))
        self.assertLess(row.index("装机容量"), row.index("业主单位"))

    def test_row_cap_is_announced(self):
        src = "  - id: tall\n    role: card\n    bounds: { x: 0, y: 0, w: 600, h: 900 }\n    children:\n" + "".join(
            f"      - {{ id: r{n}, role: text, text: \"第{n}行\", "
            f"bounds: {{ x: 8, y: {n * 40}, w: 200, h: 24 }} }}\n"
            for n in range(20)
        )
        out = render(src, width=50)
        self.assertIn("带未画", out)
        self.assertLessEqual(len(out.splitlines()), 50 // 2)
        # 不截断时：上下围栏 2 + 顶边 1 + 20 行 + 底边 1
        self.assertEqual(len(render(src, width=50, max_rows=20).splitlines()), 24)

    def test_label_key_carries_text_too(self):
        # 语料实测：导轨类节点用 label 而不是 text 装文案（page-alarm-detail 场景导轨）
        src = (
            "  - id: rail\n    role: container\n    bounds: { x: 20, y: 137, w: 121, h: 400 }\n"
            "    children:\n"
            "      - { id: cat-fire, role: list, bounds: { x: 20, y: 177, w: 121, h: 91 },"
            " label: \"火情早期\", link: \"跳转到大屏 ›\" }\n"
            "      - { id: cat-power, role: list, bounds: { x: 20, y: 293, w: 121, h: 91 },"
            " label: \"外线电源与变电站\" }\n"
        )
        out = render(src, width=44)
        self.assertIn("火情早期", out)
        self.assertIn("外线电源", out)
        self.assertLess(out.index("火情早期"), out.index("外线电源"))

    def test_chart_node_is_named_by_chart_type(self):
        # 真实语料：图表卡是 role: container + chart.type，只写 role 会画成一个空 container 框，
        # 等于把"这里是一张折线图"这个最有用的信息丢掉了
        src = (
            "  - id: bg-trend-card\n    role: card\n    bounds: { x: 145, y: 0, w: 1169, h: 229 }\n"
            "    children:\n"
            "      - id: trend-chart\n        role: container\n"
            "        bounds: { x: 145, y: 0, w: 1169, h: 229 }\n"
            "        chart:\n          type: line\n          color: border-warn\n"
        )
        out = render(src, width=60)
        self.assertIn("chart:line", out)
        self.assertNotIn("│ container", out)

    def test_idempotent(self):
        self.assertEqual(render(CELLS, width=48), render(CELLS, width=48))

    def test_no_geometry_claim_when_only_flow_layout(self):
        out = render(CELLS, width=48)
        self.assertIn("高1", out)
        self.assertIn("中0", out)
        self.assertIn("无 bounds", out)  # 位置是补出来的，必须说出来

    def test_empty_snippet_says_so(self):
        out = render("# 只有注释\n", width=48)
        self.assertIn("```text", out)
        self.assertIn("无可定位节点", out)


if __name__ == "__main__":
    unittest.main()
