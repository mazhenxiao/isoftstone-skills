# 设计图线框预览（wireframe preview）设计

日期：2026-12-14 · 分支：`feat/generate-prd-guide` · 插件版本：1.0.0 → 1.1.0

## 意图与动因

`generator-module` 把 img2yaml 确认过的模块片段整段嵌进 `frontend/page-*.md`（`### 设计图结构（完整内容）`）。
这段 YAML 是唯一真相源，但人核对它时要在大脑里"跑一遍布局"：`bounds: { x: 145, y: 0, w: 1169, h: 229 }`
看不出这是通栏还是半栏，`children` 缩进三层后也看不出谁和谁并排。核对成本高，实际结果就是没人核对。

诉求原话：**"yaml 展示模块时需要在前面加一个 ascii 码展示示例，这样方便核对，只是 yaml 时有点抽象，
根据这个思路给出一个方案，可以反驳我"**，随后补充 **"yaml 在生成设计方案时是 img2yaml 生成后人工确认过的，
在 yaml 模块前加上上述的 ascii 码图就行"**。

这两句定死了两件事：YAML 是已确认的事实（线框不是新事实来源），位置在 YAML 之前。

## 目标 / 非目标 / 反目标

| | |
|---|---|
| 目标 | 人扫一眼线框即可判断"层级对不对、谁和谁并排、比例是否离谱"；线框与 YAML 的派生关系由脚本可验证 |
| 非目标 | 不做像素级还原；不替代字段清单；不给 HTML/ASCII/Markdown 设计格式生成线框；不要求历史交付补齐 |
| 反目标 | **出现一张和 YAML 一起错的图** —— 人信图胜过信 YAML，图错得"看起来对"比没有图更坏 |

## 关键取舍：为什么必须脚本派生

最初的想法是让生成模块文档的 agent 顺手把线框画出来（模型读 YAML → 输出 ASCII）。这条路被否：

- 模型画图不产生新信息，只是把 YAML 换一种写法重抄一遍，抄错时没有任何东西能发现；
- 人工确认阶段看图签字，图与 YAML 同时错时错误被"确认"固化，比原来更隐蔽；
- 同一份 YAML 两次生成得到不同图，违反 §9 确定性口径。

因此定案为**确定性脚本 + 交付前逐字重跑比对**：`render_wireframe.py` 产出线框，
`check_output.py` 对每个已存在的线框重跑渲染器并比对，不一致即报漂移、停止交付。
线框的全部价值在于"派生"这件事本身。

## 约束

1. **纯 stdlib**。`scripts/fullstack/` 与 `backend/scripts/` 下所有脚本只吃 JSON/文本，整个生态
   没有一处 import PyYAML，CI 只装 pytest（`test/run.sh`）。→ 线框渲染器自己实现 img2yaml
   实际产出的 YAML 子集，且**遇到子集之外的构造抛 `UnsupportedConstruct`**（exit 3）而不是静默
   误解析——猜出来的图正是反目标。
2. **测试必须在技能根执行**（`tests/fullstack/*` 依赖 `from scripts.fullstack.X`）。
   `check_output.py` 与 `render_wireframe.py` 同目录，故前者用 `sys.path.insert(parent)` 兜住
   直接执行与包导入两种入口。
3. 交付文档宽度按 72 列（60 列时中文标签大面积省略，实测见下）。
4. 中文按东亚宽度双列计（`unicodedata` W/F=2，Ambiguous 如 U+2039 记 1，与 wcwidth 默认一致），
   否则框线在终端里对不齐。

## 渲染规则

| 规则 | 依据 |
|---|---|
| 只有带文案的节点参与布局：`text`/`label`/`title`/`value`/`name` → `cells[].t` → `columns[].label` | 66 个真实片段实测 `label:` 出现 20 次、`text:` 788 次，少认一个键线框就退化成一片 role 名 |
| 无文案的容器递归展平到带文案的孙辈 | 真实语料是 卡片→grid→field-pair→label/value 四层，只画直接子节点得到一排空 `container` 框 |
| `chart.type` 优先于 `role`（`chart:line` 而非 `container`） | 图表卡是 `role: container` + `chart:`，画成 container 等于丢掉"这里是一张折线图" |
| 同一水平带 = 纵向重叠 ≥ ½ min(自身高, 带高)，与 img2yaml 邻近判定同口径 | 用"中点落在带内"会把跨两行的高盒子整列并成一行，那是假比例 |
| 带内列宽按 `bounds.w` 等比分配，每格下限为标签实宽（≤12 列），不足则折行并声明 | 一格少于 5 列只剩省略号，等于没画 |
| 缺 `bounds` 的节点按文档顺序接在前一个右边界之后，并强制输出 `⚠ 部分子节点无 bounds` | 静默丢节点是最容易被眼睛放过的错；降级必须自曝 |
| 行数超 `MAX_ROWS=12` 时输出 `⚠ 共 N 带，余 M 带未画` | 线框只为人服务，截断要说明而不是悄悄截 |
| 根级元信息映射（`overflow_audit:` 等）跳过但不报错 | 真实切片在模块序列后常跟人读的注记 |

## 闸门口径（`check_output._check_wireframes`）

- 只认标题 `^#{2,6}\s*设计图线框` 下面的 ` ```text ` 块，其它 `text` 块（命令示例）不受影响；
- 该块之后**紧跟**的围栏必须是 ` ```yaml `，否则报"无从核对派生关系"（模板顺序即 线框 → 设计图结构）；
- 比对宽度从线框顶边反推，因此整体换宽度不算漂移；
- 只核对已存在的线框，不检查"必须有"，历史交付与 HTML/ASCII/Markdown 格式不受影响。

## 实测

- `tests/fullstack/test_render_wireframe.py` 24 项，输入形状逐字取自真实交付物；
- `tests/fullstack/test_check_output.py::TestWireframeGate` 7 项：派生通过、手写改动失败、改 YAML
  没重跑失败、无 YAML 块失败、无关 text 块不误伤、宽度不同不误伤、YAML 不可解析时报"渲染失败"；
- `bash test/run.sh` → **192 + 60 = 252 passed**；
- 真实语料 `smartpark` 仓库 `docs/ioc/frontend`（本仓库外的一次实际交付）：66 个模块章节全部渲染成功、
  注入后闸门 0 条告警；二次注入内容哈希一致（幂等）；把某个线框顶边改一个字符 → 闸门报 1 条。

## 已知边界

- 66 个真实线框里，降级标注出现 **43 次 `部分子节点无 bounds` + 19 次 `无 bounds：按文档顺序`**，
  另有 30 次「同一水平带 N 格，按宽度折行显示」（N 最大 40），`MAX_ROWS` 截断 0 次。
  根因是 img2yaml 对 `cells`/统计类叶子常只给 `layout` 不给 `bounds`，以及整模块无几何信息。
  线框如实降级并自曝，但要真正消除得回到 img2yaml 侧补几何信息——这属于另一个需求。
- 解析器只覆盖子集。多行字符串、锚点/别名、tag、tab 缩进一律 exit 3；若 img2yaml 将来产出这些
  构造，闸门会拦住而不是画出错的图。
