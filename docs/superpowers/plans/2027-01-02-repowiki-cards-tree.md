# 知识卡片视角统一为单棵树 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 `orca-repo-wiki` 面板的知识卡片视角从「模块树 + 末层平铺列表」收敛成一棵树——模块是分支、卡片是叶子，点叶子在 Orca 中间编辑区打开正文，筛选只由搜索框承担。

**Architecture:** 只改呈现层。`CardsView`（`src/panel-views.tsx`）里 `buildModuleTree()` 从"只列模块"改为"模块节点挂卡片叶子"，并吸收现有的分组逻辑（`groupCards`/`moduleLabelOf` 删除）；点击按 key 前缀分流到 `onOpenCard`；过滤改成页面视角同构的祖先回填剪枝；展开态由面板层 atom 受控。worker 侧 `wiki.cards` 契约与 `CardsViewResult` 数据结构不动。

**Tech Stack:** Orca 插件（manifestVersion 2、`ui: "components"`、无构建、`.tsx` 直接加载）、`orca` frame API 的 `Tree`/`TreeItem`、`orca/testing` 测试面、`bun:test` 风格 `test()`/`node:assert`。

**Spec:** `docs/superpowers/specs/2027-01-02-repowiki-cards-tree-design.md`

## Global Constraints

- 不新增/修改 `orca-plugin.json` 的 `contributes`（命令、快捷键、面板、capability 一律不动）——避免触发 Orca 重新审批；版本号随发布流程在 `release/0.1.x` 分支统一 bump，本计划不 bump。
- 面板代码只能 `import` 自 `orca` 与相对模块（无 `package.json`、无 npm 依赖、无构建步骤）。
- 只动知识卡片视角。首页卡片墙的「展示方式 卡片|列表」与 Repo Wiki 页面视角（`PagesView`）保持原样。
- 不写 `~/.qoder/qoder-knowledge/**`、不碰 Qoder 任何本地库；只读 `<repo>/.qoder/repowiki/` 文件层（红线，见 spec 关联设计）。
- 界面文案与提交信息用中文；提交遵循 Conventional Commits，只 `git add` 具体文件。
- 测试命令在插件目录执行：`orca plugin test`、`orca plugin check`（六个场景渲染门禁）。
- `Tree` 的 `key` 必须跨层唯一（Orca 契约，`.orca/types/orca/index.d.ts:632`）——卡片叶子一律加 `card:` 前缀。

## Review Focus

计划里各任务的测试没覆盖、但真实仓库会碰到的输入，逐条列在这里，并在对应任务里补上钉住它的测试：

- 卡片 `relPath === ''`（索引有记录、正文文件缺失）：叶子必须置灰且点击不发起 `wiki.openFile`。→ Task 3
- 模块 path 与卡片 id 命名撞车（如模块叫 `card`）：`card:` 前缀保证 key 空间不重叠，树仍能正确渲染。→ Task 3
- 仓库级卡片为空（`repoCards: []`）：不渲染空的「仓库级」节点。→ Task 3
- 过滤命中 0 张：树不报错、给出"没有匹配的卡片"，计数显示 `0/n`。→ Task 3
- 切仓或切语言后：展开态不能带旧仓的模块 key（否则新仓树初始折叠）。→ Task 2

---

## Task 1: 卡片进树 + 点击开正文 + 退役 cardScope

**Files:**
- Modify: `orca-repo-wiki/src/panel-views.tsx`（`buildModuleTree` :756-779、`moduleLabelOf` :781-784、`groupCards` :787-801、`CardsView` :803-919、`PanelViewProps` :121/:135）
- Modify: `orca-repo-wiki/src/panel.tsx`（`cardScopeAtom` :60、`reloadArtifactViews` :186、`loadCards` 的 scope 校验 :202-204、`scopeCards` :217、views 组装 :532/:535）
- Test: `orca-repo-wiki/src/panel.test.tsx`（改写 :615-636 与 :637-660 两个 test）

**Interfaces:**
- Consumes: `CardsViewResult`/`CardItem`（`src/protocol.ts:130`、`:60`）、`categoryOf(card, lang)`（:746）、`matches(card, query)`（:750）、`onOpenCard(relPath)`（`PanelViewProps` :133）
- Produces:
  - `const REPO_LEVEL_KEY = '~repo-level'`（模块树根的虚拟节点 key）
  - `function cardLeaf(card: CardItem, language: string): TreeItem` —— `key = \`card:${card.id}\``
  - `function buildModuleTree(cards: CardsViewResult, query: string): { items: TreeItem[]; hits: number }` —— **签名变更**：多一个 `query`，返回多一个 `hits`
  - `CardsView({ state, cards, cardQuery, working, onGenerate, onOpenCard, onCardQuery }: PanelViewProps)` —— 去掉 `cardScope` / `onCardScope`
  - `PanelViewProps` 不再含 `cardScope: string | null` 与 `onCardScope: (path: string | null) => void`

- [x] **Step 1: 改写卡片视角的两个测试为"单棵树"断言（先红）**

`src/panel.test.tsx` 里把 :615-636 的 test 换成下面这条（`flatten` / `treeItems` / `requestsOf` 是文件里已有的 helper，:268-287）：

```ts
test('the cards tab draws one tree with cards as leaves and opens a card in the center editor', async () => {
  const host = hostFor(makeState())
  const view = await openCards(host)

  assert.equal(requestsOf(host, 'wiki.cards').length, 1)
  assert.deepEqual(requestsOf(host, 'wiki.cards')[0]?.input, { path: '/tmp/sample', lang: 'zh' })
  assert.ok(view.find({ text: /知识卡片（7）/ }))
  assert.equal(requestsOf(host, 'wiki.card').length, 0, '只出树，不拉卡片正文')
  assert.equal(view.findAll({ type: 'Tree' }).length, 1, '只剩一棵树')
  assert.equal(view.findAll({ type: 'List' }).length, 0, '末层平铺区已删')
  assert.deepEqual(
    flatten(treeItems(view)).map((item) => item.key),
    [
      'common', 'card:card-overview', 'card:card-arch', 'card:card-tech',
      'common/redis', 'card:redis-overview',
      'system', 'card:sys-conventions',
      '~repo-level', 'card:repo/overview', 'card:repo/tech_stack'
    ],
    '模块在前、该模块的卡片紧随其后，仓库级卡片挂在虚拟节点下'
  )

  await view.activateItem({ type: 'Tree' }, 'card:card-arch')
  assert.deepEqual(requestsOf(host, 'wiki.openFile')[0]?.input, {
    file: '.qoder/repowiki/knowledge/zh/smartpark-common/架构设计.md',
    repo: '/tmp/sample'
  }, '点叶子按 repowiki 根拼路径交中间编辑区')

  await view.unmount()
})
```

:637-660 的 test 换成（去掉 `selectItem(... 'common')` / `取消模块筛选` 两段，过滤改判树）：

```ts
test('the cards view prunes the tree to cards matching the query', async () => {
  const view = await openCards(hostFor(makeState()))

  await view.type({ type: 'Input' }, 'Redis', { replace: true })

  assert.deepEqual(
    flatten(treeItems(view)).map((item) => item.key),
    ['common', 'common/redis', 'card:redis-overview'],
    '命中卡片连祖先模块保留，未命中的卡片剪掉'
  )
  assert.ok(view.find({ text: /筛选出 1\/7 张卡片/ }))
  assert.equal(view.find({ text: /取消模块筛选/ }), null, '点击模块不再兼职筛选')

  await view.unmount()
})
```

- [x] **Step 2: 跑测试确认失败**

Run: `cd orca-repo-wiki && orca plugin test`
Expected: FAIL —— 两条卡片 test 红，报 `List` 数量不为 0 / 找不到 `card:` key（说明还是旧的两块结构）。

- [x] **Step 3: 改 `buildModuleTree` 挂叶子并支持剪枝**

在 `src/panel-views.tsx` 里替换 :756-779 的 `buildModuleTree`，并在其上方加 `REPO_LEVEL_KEY` 与 `cardLeaf`。要点（顺序与剪枝规则是决策，其余按签名自然实现）：

- 卡片按 `modulePath` 归组；模块节点的 `children` = **该模块自己的卡片叶子在前，子模块节点在后**（父模块的 5 张卡片紧跟模块名出现，与改造前的分组顺序一致）。
- `query` 非空时按 `matches(card, query)` 剪枝：卡片命中才保留该叶子；模块节点在「自身有命中卡片」或「子树有命中」时保留；模块标题自身命中 `query` 时整枝保留。
- 返回的 `hits` = 命中的卡片叶子数（含仓库级）。
- 根节点列表末尾追加仓库级节点：`repoCards.length > 0` 时为 `{ key: REPO_LEVEL_KEY, label: '仓库级', icon: 'package', children: repoCards.map(...) }`；为空时不追加。
- 模块节点保留现有 `description`（`${count} 张${scope}`）与 `folder`/`package` 图标语义，`hasChildren` 由 children 是否为空决定。

```ts
export const REPO_LEVEL_KEY = '~repo-level'

function cardLeaf(card: CardItem, language: string): TreeItem {
  return {
    key: `card:${card.id}`,
    label: categoryOf(card, language),
    description: card.summary || undefined,
    icon: 'file-text',
    disabled: card.relPath === ''
  }
}
```

- [x] **Step 4: 改 `CardsView` 渲染与点击分流，删除平铺区**

同文件 :803-919：

- 函数签名去掉 `cardScope`、`onCardScope`；`PanelViewProps` :121/:135 两行删除。
- 删掉 :832-835 的 `scoped`/`visibleModule`/`visibleRepo`/`visible` 与 :787-801 `groupCards`、:781-784 `moduleLabelOf`（确认全仓无其他引用后一并删）。
- 树改为：`const { items: tree, hits } = buildModuleTree(cards, query)`；`maxHeight` 本任务先留 `md`（Task 2 调）。
- 新增反查表 `const leafOf = new Map<string, CardItem>()`（由 `cards.cards` + `cards.repoCards` 以 `card:${id}` 建键）。
- `onSelect` / `onAction` 合流成一个 `pick(key: string)`：命中 `card:` 前缀且 `relPath !== ''` → `onOpenCard(relPath)`；否则不动（展开交给 Tree 自身的 `onToggle`，Task 2 接管受控展开）。
- 计数行 :871-875 文案改为 `` `筛选出 ${hits}/${cards.cards.length + cards.repoCards.length} 张卡片` ``，显示条件仍为 `query !== ''`。
- 底部提示 :915 改为 `点击卡片即在 Orca 中间编辑区打开正文。`
- `hits === 0 && query !== ''` 时树照常渲染（会只剩没命中的空根），所以补一条 `没有匹配的卡片` 的 `Text`（沿用 :899-902 的写法）。
- :808-831 的 `status === 'missing'` 分支不动。

- [x] **Step 5: 摘掉 `panel.tsx` 里的 cardScope**

`src/panel.tsx`：删 :60 `cardScopeAtom`、:186 的 `set(cardScopeAtom, null)`、:202-204 的 scope 存在性校验块、:217 `scopeCards`、views 组装里的 `cardScope:` :532 与 `onCardScope:` :535。`loadCards()` 保留重拉逻辑（:197-201）。

- [x] **Step 6: 跑测试确认通过**

Run: `cd orca-repo-wiki && orca plugin test`
Expected: PASS —— 全部 test 绿（含改写后的两条），无 `cardScope` 相关的类型错误。

- [x] **Step 7: 提交**

```bash
git add orca-repo-wiki/src/panel-views.tsx orca-repo-wiki/src/panel.tsx orca-repo-wiki/src/panel.test.tsx
git commit -m "refactor(repo-wiki): 知识卡片视角收敛为单棵树，卡片作叶子点击直开正文"
```

---

## Task 2: 受控展开、命中分支强制展开与树高

**Files:**
- Modify: `orca-repo-wiki/src/panel-views.tsx`（`CardsView` 的 `<Tree>` :889-897 区块）
- Modify: `orca-repo-wiki/src/panel.tsx`（新增 `cardExpandedAtom`、`reloadArtifactViews` 清理、views 组装）
- Test: `orca-repo-wiki/src/panel.test.tsx`（新增一条展开态 test）

**Interfaces:**
- Consumes: Task 1 的 `buildModuleTree(cards, query)` 与 `REPO_LEVEL_KEY`
- Produces:
  - `function branchKeys(items: readonly TreeItem[]): string[]`（`src/panel-views.tsx`，导出给测试外的面板复用）—— 递归收集所有有 children 的节点 key
  - `PanelViewProps` 新增 `cardExpanded: readonly string[] | null`、`onCardExpanded: (keys: readonly string[]) => void`
  - `panel.tsx`：`const cardExpandedAtom = atom<readonly string[] | null>(null)`、`function setCardExpanded(keys: readonly string[]): void`

- [x] **Step 1: 写展开态测试（先红）**

```ts
test('the cards tree starts fully expanded and keeps manual collapse across filtering', async () => {
  const host = hostFor(makeState())
  const view = await openCards(host)
  const tree = { type: 'Tree' }

  assert.deepEqual(
    [...view.expandedOf(tree)].sort(),
    ['~repo-level', 'common', 'common/redis', 'system'].sort(),
    '默认展开全部带卡片的模块分支'
  )
  assert.equal(view.find({ type: 'Tree' })?.props.maxHeight, 'lg', '卡片进树后放宽高度')

  await view.collapse(tree, 'common')
  assert.deepEqual(
    [...view.expandedOf(tree)].sort(),
    ['~repo-level', 'common/redis', 'system'].sort(),
    '折叠只影响该分支'
  )

  await view.type({ type: 'Input' }, 'Redis', { replace: true })
  assert.ok(view.expandedOf(tree).includes('common'), '过滤时命中分支无视折叠强制展开')

  await view.unmount()
})
```

改已有的 `'switching the focused repo reloads the tree and cards instead of keeping the old repo'`（:661）：在它现有的 `view.post('wiki.state', ...)` **之前**插一行折叠，post 之后补一条断言，钉住 Review Focus 第 5 条。

```ts
await view.collapse({ type: 'Tree' }, 'common')          // 插在 post 之前
await view.post('wiki.state', makeState({ workspace: { id: 'ws-2', name: 'other-one', branch: 'main', path: '/tmp/other-one' } }))
assert.ok(view.expandedOf({ type: 'Tree' }).includes('common'), '换仓后展开态归零，不把旧仓的折叠带过来')   // 紧跟 post 之后
```

- [x] **Step 2: 跑测试确认失败**

Run: `cd orca-repo-wiki && orca plugin test`
Expected: FAIL —— `expandedOf` 为空（现在用的是 `defaultExpanded`，只展开有子模块的父节点）且 `maxHeight` 仍是 `md`。

- [x] **Step 3: 实现受控展开**

`src/panel-views.tsx`：

- 加 `export function branchKeys(items: readonly TreeItem[]): string[]`，递归收集 `children?.length` 的 key。
- `CardsView` 里 `const expanded = query ? branchKeys(tree) : (cardExpanded ?? branchKeys(tree))`，传给 `<Tree expanded={expanded} onToggle={({ key, expanded: open }) => onCardExpanded(open ? [...expanded, key] : expanded.filter((k) => k !== key))} />`，删掉原来的 `defaultExpanded` :893。
- `maxHeight` 改 `"lg"`。
- `PanelViewProps` 加 `cardExpanded` / `onCardExpanded` 两个字段。

`src/panel.tsx`：加 `cardExpandedAtom`（初值 `null`）与 `setCardExpanded`；`reloadArtifactViews` 里 `set(cardExpandedAtom, null)`（切仓/切语言重置，覆盖 Review Focus 第 5 条）；views 组装补 `cardExpanded: read(cardExpandedAtom)`、`onCardExpanded: setCardExpanded`。

- [x] **Step 4: 跑测试确认通过**

Run: `cd orca-repo-wiki && orca plugin test`
Expected: PASS

- [x] **Step 5: 提交**

```bash
git add orca-repo-wiki/src/panel-views.tsx orca-repo-wiki/src/panel.tsx orca-repo-wiki/src/panel.test.tsx
git commit -m "feat(repo-wiki): 知识卡片树改为受控展开，默认全开展示卡片"
```

---

## Task 3: 边界回归、渲染门禁与文档同步

**Files:**
- Test: `orca-repo-wiki/src/panel.test.tsx`（`DrawnItem` :269-273 扩字段 + 新增边界 test）
- Modify: `orca-repo-wiki/README.md`（卡片视角描述，:91 附近的命令说明不动）
- Modify: `docs/superpowers/specs/2027-01-02-repowiki-cards-tree-design.md`（状态改「已实施」并挂本计划链接）

**Interfaces:**
- Consumes: Task 1/2 的全部产出（`card:` key、`REPO_LEVEL_KEY`、受控 `expanded`）
- Produces: 无新对外接口（本任务只加断言与文档）

- [x] **Step 1: 扩测试面的 `DrawnItem`**

`src/panel.test.tsx` :269-273 的 `interface DrawnItem` 加 `label?: string` 与 `disabled?: boolean`（`treeItems()` 读的是 Tree 的 `props.items`，字段本来就带）。

- [x] **Step 2: 补边界测试（Review Focus 的 1/2/3/4 条）**

```ts
test('the cards tree degrades on edge inputs instead of breaking', async () => {
  const host = hostFor(makeState())
  const view = await openCards(host)
  const tree = { type: 'Tree' }

  const dead = flatten(treeItems(view)).find((item) => item.key === 'card:sys-conventions')
  assert.equal(dead?.disabled, true, '正文缺失的卡片置灰')
  await view.activateItem(tree, 'card:sys-conventions')
  assert.equal(requestsOf(host, 'wiki.openFile').length, 0, '置灰叶子不发起打开')

  await view.type({ type: 'Input' }, 'zzz-no-match', { replace: true })
  assert.ok(view.find({ text: /没有匹配的卡片/ }))
  assert.ok(view.find({ text: /筛选出 0\/7 张卡片/ }))
  assert.equal(view.errors.length, 0)

  await view.unmount()
})

test('the cards tree skips the repo-level node when there are no repo cards', async () => {
  const host = hostFor(makeState(), makeHome([makeSummary()]), makeTree(), pageFixture(), {
    ...CARDS,
    repoCards: []
  })
  const view = await openCards(host)

  assert.equal(flatten(treeItems(view)).some((item) => item.key === '~repo-level'), false)
  assert.ok(view.find({ text: /知识卡片（5）/ }))

  await view.unmount()
})

test('the cards tree keeps module and card keys apart when a module is named like a card id', async () => {
  const host = hostFor(makeState(), makeHome([makeSummary()]), makeTree(), pageFixture(), {
    ...CARDS,
    modules: [{ path: 'card:x', dirName: 'card:x', title: '撞名前缀', scope: [], parentPath: null, ordinal: 0 }],
    cards: [{ id: 'card-x', modulePath: 'card:x', cardType: 'overview', title: '撞名卡片', relPath: 'knowledge/zh/card:x/概述.md', summary: '' }],
    repoCards: []
  })
  const view = await openCards(host)

  const keys = flatten(treeItems(view)).map((item) => item.key)
  assert.ok(keys.includes('card:x'), '模块节点用原始 path 作 key')
  assert.ok(keys.includes('card:card-x'), '卡片叶子带 card: 前缀，不与模块撞车')

  await view.activateItem({ type: 'Tree' }, 'card:card-x')
  assert.deepEqual(requestsOf(host, 'wiki.openFile')[0]?.input, {
    file: '.qoder/repowiki/knowledge/zh/card:x/概述.md',
    repo: '/tmp/sample'
  }, '撞名场景下点击仍打开卡片而不是模块')

  await view.unmount()
})
```

- [x] **Step 3: 跑全量测试与渲染门禁**

Run: `cd orca-repo-wiki && orca plugin test && orca plugin check`
Expected: `test` 全绿；`check` 六个场景（含 `panel.check.ts` 的卡片场景）无 runtime error。

- [x] **Step 4: 与改造前截图做视觉比对**

```bash
orca plugin shot local.repo-wiki --out /tmp/cards-tree.png --json
```
Expected: `ok: true`、`errors: []`；读图确认一棵树里能看到「模块名（N 张 · scope）」与其下的类别叶子，底部不再有重复的分组列表。看完删掉 `/tmp/cards-tree.png`。

- [x] **Step 5: 同步文档**

- `orca-repo-wiki/README.md`：把知识卡片视角一句从"模块树 + 卡片列表"改为"一棵模块树，卡片是叶子，点击在中间编辑区打开正文；搜索框按标题/摘要/类别剪枝"。
- spec 文件头部 `状态：待批准` → `状态：已实施（docs/superpowers/plans/2027-01-02-repowiki-cards-tree.md）`。

- [x] **Step 6: 提交**

```bash
git add orca-repo-wiki/src/panel.test.tsx orca-repo-wiki/README.md docs/superpowers/specs/2027-01-02-repowiki-cards-tree-design.md
git commit -m "test(repo-wiki): 补齐知识卡片树的边界断言并同步文档"
```

## 实施记录（2027-01-02）

三处与本计划不同，均为宿主行为所致，已按实际情况钉住：

- Task 2 Step 1 的「过滤时命中分支强制展开」最初断言 `expandedOf` 失败：Orca 的 Tree 只在挂载时用 `expanded` 建立展开记录，之后 `expandedOf` 报的是「当前可见且展开」的项，prop 变更不会覆盖手工折叠。实现上给 Tree 加了 `key={\`cards:${query}\`}`，换过滤词即重挂、命中分支按新 `expanded` 展开；断言因此仍走 `expandedOf`。
- 同一步的「换仓后展开态归零」改为断言 `props.expanded`：`view.post('wiki.state')` 之后 Tree 实例未卸载，宿主的展开记录保留旧折叠，只有面板侧的 `cardExpandedAtom` 重置是可观察、也是本条要钉的东西。
- Task 3 Step 2 的置灰叶子：`view.activateItem` 对 `disabled` 项直接抛 `cannot be activated`，故用 `.catch(() => undefined)` 后断言「没有发起 `wiki.openFile`」，不去钉宿主的报错文案。
- Code review 后修掉三处（`fix(repo-wiki)` 一笔带过）：卡片 key 改复合 `card:${modulePath}:${id}`（`id` 取自仓库 YAML 且不去重，同 id 会撞 key 并让 `leafOf` 后写覆盖，点 A 打开 B）；`parentPath` 成环的模块从根走不到，其卡片按原始 path 补到顶层（原来靠平铺分组兜底，收敛成单树后会静默丢卡）；过滤期的折叠不再写回 `cardExpandedAtom`（否则清空过滤词后其余分支被折叠）。顺带：模块图标改按 children 判定，`tree.length === 0` 且无过滤词时提示「知识卡索引里还没有卡片」。
