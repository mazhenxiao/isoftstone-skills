# 知识卡片视角统一为单棵树

日期：2027-01-02
状态：已实施（docs/superpowers/plans/2027-01-02-repowiki-cards-tree.md）
关联：`docs/superpowers/specs/2027-01-01-repo-wiki-orca-parity-design.md`（三视角中"知识卡片 = 模块树 + 卡片列表"的原始定义，本设计改掉其展示层形态，数据层不动）

## 意图

知识卡片视角现在把同一份数据画了两遍：上面一棵只有模块的树，下面把树的末层又平铺成「模块（N 张）+ 卡片列表」。用户要的是**一棵树**：模块是分支、卡片是叶子，点叶子在 Orca 中间编辑区打开正文，筛选靠搜索框。

数据层（`wiki.cards` 请求、`CardsViewResult`、worker 侧解析）不动，只改 `src/panel-views.tsx` 的呈现与 `src/panel.tsx` 的点击态。

## 现状

`src/panel-views.tsx`：

- `CardsView` :803-919 —— 树 :889-897（`buildModuleTree` :756-779，节点只有模块，`description` 为"N 张 · scope"，`onSelect`/`onAction` :894-895 切 `cardScope`）；平铺区 :899-914（`cardScope !== null` 出一个 `List`，否则 `groupCards` :787-801 按模块分组，每组标题 + `List`）。
- `PagesView` :646-744 已经是目标形态：单棵树、页面作叶子、`filterNodes()` :621-644 命中连祖先剪枝、`defaultExpanded` 由可见节点算、`maxHeight="lg"`、点击直接开正文。本设计把卡片视角对齐它。
- 类别中文名来自 `categoryOf()` :746 + `src/card-taxonomy.ts`；`CardItem.relPath === ''` 表示正文缺失（现在 :844 用 `disabled` 处理）。

`src/panel.tsx`：`cardScopeAtom` :60，切仓/切语言重置 :183-186，重拉后校验 scope 是否还存在 :202-204，`scopeCards()` :217，`onOpenCard` :533 → `openCard(relPath)`。

Tree 组件（`.orca/types/orca/index.d.ts:622-648`）：`TreeItem{key,label,description,icon,disabled,hasChildren,children}`；`TreeProps` 有受控 `expanded` + `onToggle`、`selected`、`maxHeight: sm|md|lg|none`；注释明确 **key 跨层唯一**、"Tab 切换会卸载 Tree，Orca 自存的展开态会丢"。

## 决策

- **模块节点点击 = 展开/折叠**（用户选 A）。`cardScope` 这条"点击模块当筛选"的隐式状态退役，连带删掉"取消模块筛选"按钮 :865-869。
- **筛选能力保留**，由搜索框承担（用户明确：筛选不多余，靠筛选过滤卡片内容）：命中卡片保留、祖先模块链保留、未命中整枝剪掉、命中分支自动展开。
- 叶子标签用类别中文名（概述 / 架构设计 / 技术栈 / 编码规范 / 特殊配置与命令），不加模块前缀 —— 与现 `ListItem` :841 一致。副作用是一棵树里会出现多个「概述」，靠缩进区分。此为我的默认，可改。
- 只动卡片视角。首页卡片墙的「展示方式 卡片|列表」:282-291 与页面视角不受影响。

## 界面

```
知识卡片（70）                                  knowledge/zh · 784c5ab1
[按标题、摘要或类别过滤]        筛选出 12/70 张
▾ 网关服务  5 张 · ioc-gateway
    概述          一句话说清职责
    架构设计
    技术栈
    编码规范
    特殊配置与命令
▸ 公共基础模块  5 张 · ioc-common
    ▾ 公共核心能力  2 张 · ioc-common/ioc-common-core
        概述
        编码规范
▾ 仓库级  2 张
    概述
    技术栈
点击卡片即在 Orca 中间编辑区打开正文。
```

## 改动点

1. `buildModuleTree(cards)` :756-779 —— 模块节点 children = 子模块 + 该模块卡片叶子。叶子：`key='card:'+card.id`、`label=categoryOf(card)`、`description=card.summary || undefined`、`icon='file-text'`、`disabled = card.relPath === ''`。模块节点保留 `description`（"N 张 · scope"）与 `folder`/`package` 图标。
2. 仓库级卡片（`cards.repoCards`，`modulePath === null`）—— 根上追加虚拟节点 `{ key: '~repo-level', label: '仓库级', children: repoCards 叶子 }`，替代现在 :906 的"仓库级（2 张）"分组。
3. 点击分流 —— `onSelect`/`onAction` 先判 `key.startsWith('card:')`：命中则从 `Map<string, CardItem>` 反查、`relPath` 非空才调 `onOpenCard(relPath)`；否则交给模块分支（Tree 自己处理展开，不再改筛选态）。
4. 删除平铺区 :899-914 与 `groupCards` :787-801、`moduleLabelOf` :781-784（确认无其他引用后一并删）；提示文案 :915 改为"点击卡片即在 Orca 中间编辑区打开正文"。
5. 过滤剪枝 —— 为模块树写一个与 `filterNodes()` :621-644 同构的函数：以卡片命中为准，回填祖先模块 path；`matches()` :750-754 的口径不变（标题 + 摘要 + cardType + 类别名）。计数行 :871-875 改为"筛选出 x/总数 张"。
6. 展开态改受控 —— 弃用 :893 的 `defaultExpanded`（只展开有子模块的父节点，卡片进树后看不见内容），改 `expanded` + `onToggle` 由面板持有，初始为全部模块 path（含 `~repo-level`），过滤时并入命中分支的 path。
7. `maxHeight` :896 由 `md` 提到 `lg`（70 个叶子，与页面视角 :723 一致）。
8. `src/panel.tsx` —— 移除 `cardScopeAtom` 及其 :183-186 / :202-204 / :217 的连带逻辑与 `PanelViewProps.cardScope`、`onCardScope`；展开态若要跨 tab 保留，放在面板层 atom。

## 测试

`src/panel.test.tsx`：

- :615-636 现断言 `List` 恰 4 个、分组标题「公共模块（3 张）」「仓库级（2 张）」→ 改为：`Tree` 1 个、`List` 0 个；树内按 `label:'架构设计'` 找得到叶子；`view.press({ label:'架构设计' })` 触发 `wiki.openFile`（:629-633 的入参断言原样保留）。
- :637+ 过滤测试断言 `Redis 封装（1 张）` → 改为断言剪枝后树里只剩命中分支（`Redis 封装` 在、未命中的同级模块不在）。
- 新增：仓库级虚拟节点渲染出 2 张卡片叶子；`relPath === ''` 的卡片（fixture `sys-conventions`）在树里 `disabled: true` 且点击不发 `wiki.openFile`。
- 命令：`orca plugin test` + `orca plugin check orca-repo-wiki`；dev 目录已挂载，保存即热重载，用 `orca plugin shot local.repo-wiki` 与改造前截图做视觉比对。

## 风险

- 卡片数上千时（大仓 + 多模块），单棵树一次渲染全部叶子可能变慢。缓解：`maxHeight="lg"` 内部滚动 + 过滤剪枝；若实测卡顿，再按 `hasChildren` 做懒展开（展开模块时才产出该模块叶子），本设计先不做。
- 退役 `cardScope` 后，"只看某个模块"要靠搜索模块名剪枝，比原来点一下多一步。若实际不顺手，恢复为模块节点上的独立图标按钮（`ListItem` 式）比恢复点击语义更干净。
