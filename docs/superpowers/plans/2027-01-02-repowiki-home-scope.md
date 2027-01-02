# 首页仓库扫描范围可选 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 首页卡片墙默认只显示聚焦仓所在目录下的仓库，并允许用户切到「Orca 全部工作区」或指定任意目录。

**Architecture:** 发现层新增 `findReposUnder()`（按文件系统探仓），范围状态由 worker 侧 `IndexStore` 持有并随 `HomeView` 回传给面板；面板只做控件与显示，不持有第二份真相。详扫/缓存/首页队列（`scanRepo`、`drainHome`、`postHome`）全部不动。

**Tech Stack:** Orca 声明式插件（无构建步骤）、TypeScript、`node:fs/promises`、内置测试套件 `orca plugin test`。

**Spec:** `docs/superpowers/specs/2027-01-02-repowiki-home-scope-design.md`

## Global Constraints

- 面板代码（`src/panel.tsx`、`src/panel-views.tsx`）只能 import `orca` 与相对模块，不能碰 `node:*`。
- 类型依赖方向固定为 `protocol.ts → {scan.ts, index-store.ts}`：`HomeScope` 定义在 `scan.ts`，由 `protocol.ts` re-export，不得反向 import。
- 一次回复只改一个可交付切片，每片收尾跑 `cd orca-repo-wiki && orca plugin test`，全绿才提交。
- 提交用 Conventional Commits 中文 message，只 `git add <具体文件>`。
- 不新增插件设置项（范围是运行时状态，不是配置）。

## Review Focus

- 范围目录不存在、指向文件、或无权限读取：报错并保留上一个有效范围，不能把墙清空或让 worker 抛。
- worktree 的 `.git` 是文件而不是目录：只按 `isDirectory` 判会整批漏掉 Orca worktree。
- 用户把目录填成 `~`、相对路径或带尾斜杠：归一到绝对路径；候选数超上限时如实截断，不假装扫全。
- 没有聚焦工作区时的「当前目录」档：显示空墙加明确文案，不能崩、不能退回全量。
- 换范围的瞬间后台队列里还有旧范围的仓在扫：新墙不能再被旧仓回填。
- 老快照里没有 `homeScope` 键（已装插件升级）：默认走「当前目录」，不是「全部工作区」。

---

### Task 1: 文件系统发现仓库

**Files:**
- Modify: `orca-repo-wiki/src/scan.ts`
- Test: `orca-repo-wiki/src/scan.test.ts`

**Interfaces:**
- Consumes: `scan.ts` 内部已有的 `listDir(path)`、`isDirectory(path)`、`normalizePath(path)`
- Produces:
  - `export type HomeScopeMode = 'cwd' | 'all' | 'dir'`
  - `export interface HomeScope { mode: HomeScopeMode; root: string | null }`
  - `export async function findReposUnder(root: string, opts?: { max?: number }): Promise<string[]>`（默认 `max = 200`，返回归一化绝对路径，目录本身排第一）

- [x] **Step 1: 写失败测试**

在 `scan.test.ts` 追加（用文件已有的 `mkdtemp`/`mkdir`/`writeFile` 导入，缺则补）：

```ts
test('findReposUnder takes the dir itself plus one level, by .git or .qoder/repowiki', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'repo-wiki-scope-'))
  const root = join(sandbox, 'proj')
  await mkdir(join(root, 'wt-a', '.git'), { recursive: true })
  await mkdir(join(root, 'wt-b'), { recursive: true })
  await writeFile(join(root, 'wt-b', '.git'), 'gitdir: /elsewhere\n', 'utf8') // worktree：.git 是文件
  await mkdir(join(root, 'wiki-only', '.qoder', 'repowiki'), { recursive: true })
  await mkdir(join(root, '.hidden', '.git'), { recursive: true })
  await writeFile(join(root, 'note.txt'), 'x', 'utf8')
  await mkdir(join(root, 'deep', 'inner', '.git'), { recursive: true }) // 两层，不收

  assert.deepEqual(await findReposUnder(root), [root, join(root, 'wt-a'), join(root, 'wt-b'), join(root, 'wiki-only')])
})
```

另写三条：root 本身是普通目录且子层无仓 → `[]`；`max` 截断 → 返回条数等于 `max`；root 不存在 → `[]` 且不抛。

- [x] **Step 2: 跑测试确认失败**

Run: `cd orca-repo-wiki && orca plugin test`
Expected: FAIL，`findReposUnder` 未定义（当前基线 173 pass）

- [x] **Step 3: 实现**

在 `scan.ts` 加 `exists(path)`（`stat` try/catch，不能用 `isDirectory`）、`isRepoDir(path)`（`exists(<p>/.git) || exists(<p>/.qoder/repowiki)`）、`findReposUnder`（`normalizePath` → root 自身 → `listDir` 一层、跳过 `.` 开头、跳过非目录 → 去重 → `max` 截断，顺序稳定）。同文件加 `HomeScopeMode`/`HomeScope`。

- [x] **Step 4: 跑测试确认通过**

Run: `cd orca-repo-wiki && orca plugin test`
Expected: PASS，全部用例绿

- [x] **Step 5: 提交**

```bash
git add orca-repo-wiki/src/scan.ts orca-repo-wiki/src/scan.test.ts
git commit -m "feat(repo-wiki): 新增按目录发现仓库的 findReposUnder"
```

---

### Task 2: 范围落盘并接管首页发现

**Files:**
- Modify: `orca-repo-wiki/src/index-store.ts`
- Modify: `orca-repo-wiki/src/worker.ts`
- Modify: `orca-repo-wiki/src/protocol.ts`
- Test: `orca-repo-wiki/src/worker.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `findReposUnder`、`HomeScope`；`IndexStore.pinned()` 的 kv 写法（`:191-197`）；`discoverRepos(lists)`（`all` 档原样复用）
- Produces:
  - `IndexStore.scope(): HomeScope | null` / `IndexStore.setScope(scope: HomeScope): void`
  - `HomeView` 多一个 `scope: HomeScope`（`root` 为**实际生效**的绝对路径，`cwd` 档由 worker 填 `dirname(聚焦仓)`）
  - 新请求 `'wiki.homeScope': { input: { mode: HomeScopeMode; root?: string }; output: HomeView }`

- [x] **Step 1: 写失败测试**

`worker.test.ts` 复用现有夹具模式（`mkdtemp` + `cp test/fixtures/official-repo` + `mockHost({ results: { 'workspace.list': … } })`，见 `:749` 起的 home 用例）：

```ts
test('home defaults to the focused workspace directory and switches scope on request', async () => {
  // sandbox/proj/{repo-a,repo-b} 各放一份 official-repo 复制；workspace.list 额外列一个 sandbox/elsewhere/repo-x
  const home = await workerHandle.request('wiki.home')
  assert.equal(home.scope.mode, 'cwd')
  assert.deepEqual(home.repos.map((r) => r.name).sort(), ['repo-a', 'repo-b'])
  assert.ok(!home.repos.some((r) => r.path.endsWith('repo-x')))

  const all = await workerHandle.request('wiki.homeScope', { mode: 'all' })
  assert.ok(all.repos.some((r) => r.path.endsWith('repo-x')))

  const dir = await workerHandle.request('wiki.homeScope', { mode: 'dir', root: join(sandbox, 'other') })
  assert.equal(dir.scope.root, join(sandbox, 'other'))
})
```

另写六条：不存在的 `root` → 请求 throw 可读错误（面板侧已有 `errorMessageAtom` 兜住），且 `store.scope()` 仍是旧值；`root` 指向一个文件 → 同样 throw；`~` 与尾斜杠归一；pinned 的范围外仓仍出现；同一 worker 实例重跑 `wiki.home` 时范围仍在（store 持久）；`workspace.readContext` 返回 `null`（无聚焦仓）且范围为默认的 `cwd` → `repos` 为空、`scope.root` 为 `null`、不抛。

默认档本身即"老快照里没有 `homeScope` 键"的路径：Step 1 第一条测试在一份全新 store 上断 `home.scope.mode === 'cwd'`，就是这条的显式回归。

- [x] **Step 2: 跑测试确认失败**

Run: `cd orca-repo-wiki && orca plugin test`
Expected: FAIL，`home.scope` 为 undefined

- [x] **Step 3: 实现 store 与协议**

`index-store.ts` 照 `pinned()` 加 `scope()`/`setScope()`（键 `homeScope`）。`protocol.ts`：`HomeView` 加 `scope: HomeScope`、`PluginRequests` 加 `'wiki.homeScope'`、`:13` 那行 re-export 补 `HomeScope, HomeScopeMode`。

- [x] **Step 4: 实现 worker 侧**

`worker.ts`：
- 抽 `resolveHomeEntries(orca, store, focused, lists)` 返回 `HomeEntry[]` —— `all` 走 `discoverRepos([...])`（现 `:645-648` 原逻辑），`cwd`/`dir` 走 `findReposUnder(root)`；branch 从 `lists?.workspaces` 按 path 查，查不到给 `null`；最后把 `store.pinned()` 里缺的补上（`branch: null`）。
- `homeNow()` 把 `:645` 那段换成 `resolveHomeEntries`；`postHome`/`homeRepos` 是整体赋值，范围外仓自然掉出；额外把 `homePending` 按新范围过滤一次。
- 加 `applyHomeScope(orca, input)`（校验 + 归一 root：`~` 用 `homedir()`、`resolve`、`stat` 必须是目录）→ `store.setScope` → `homeNow(orca)`；`:1941` 一片里注册 `orca.panels.handle('wiki.homeScope', …)`。
- 检查现有 home 用例：默认档变成 `cwd` 后，凡假设「`workspace.list` 全量都进墙」的断言要按新范围复核（`mkdtemp` 夹具里聚焦仓与候选同在一个 sandbox，多数应仍为 1 个仓；若断言确实依赖旧行为，改成显式 `wiki.homeScope {mode:'all'}` 再断，不要放宽断言）。

- [x] **Step 5: 跑测试确认通过**

Run: `cd orca-repo-wiki && orca plugin test`
Expected: PASS

- [x] **Step 6: 提交**

```bash
git add orca-repo-wiki/src/index-store.ts orca-repo-wiki/src/worker.ts orca-repo-wiki/src/protocol.ts orca-repo-wiki/src/worker.test.ts
git commit -m "feat(repo-wiki): 首页按可选范围发现仓库，范围落插件私有索引"
```

---

### Task 3: 首页「扫描范围」控件

**Files:**
- Modify: `orca-repo-wiki/src/panel-views.tsx`
- Modify: `orca-repo-wiki/src/panel.tsx`
- Test: `orca-repo-wiki/src/panel.test.tsx`

**Interfaces:**
- Consumes: Task 2 的 `HomeView.scope`、`'wiki.homeScope'` 请求
- Produces: `PanelViewProps` 新增 `homeScope: HomeScope | null`、`homeRootDraft: string`、`onHomeScope: (mode: HomeScopeMode, root?: string) => void`、`onHomeRootDraft: (value: string) => void`

- [x] **Step 1: 写失败测试**

`panel.test.tsx` 首页用例（沿用现有 `mount(Panel)` + `mockHost` + `requestsOf`）：

```ts
test('the home toolbar offers a scan scope picker and asks the worker to switch it', async () => {
  // home 事件带 scope: { mode: 'cwd', root: '/tmp/proj' }
  assert.ok(view.find({ component: 'Select', props: { label: '扫描范围' } }))
  view.select({ component: 'Select', props: { label: '扫描范围' } }, 'dir')
  const box = view.find({ component: 'Input', props: { label: '扫描目录' } })
  assert.ok(box)
  view.type({ component: 'Input', props: { label: '扫描目录' } }, '/tmp/other')
  view.press({ label: '应用' })
  assert.deepEqual(requestsOf(host, 'wiki.homeScope').slice(-1), [{ mode: 'dir', root: '/tmp/other' }])
})
```

另断：`cwd` 档下计数行显示 `范围：/tmp/proj`；切回「当前目录」时请求体只有 `{ mode: 'cwd' }`（不带 root）；`home.repos` 为空时不渲染控件之外的碎文案（沿用现有 `EmptyState`）。

- [x] **Step 2: 跑测试确认失败**

Run: `cd orca-repo-wiki && orca plugin test`
Expected: FAIL，找不到 `label: '扫描范围'`

- [x] **Step 3: 实现面板**

`panel-views.tsx`：加 `HOME_SCOPE_OPTIONS`（当前目录 / Orca 全部工作区 / 指定目录），工具栏 `Select label="扫描范围"`；`scope.mode === 'dir'` 时再渲染 `Input label="扫描目录"` + `Button label="应用"`。输入框的值走面板层 `homeRootDraftAtom`（本面板不用 hooks，草稿态与其余首页控件同构）。计数行按设计文档加范围后缀。`panel.tsx`：`homeScopeAtom` + `homeRootDraftAtom`，`onHomeScope` 发 `plugin.request('wiki.homeScope', …)` 并 `set(homeAtom, result)`、`set(homeScopeAtom, result.scope)`；`wiki.home` 事件里同步 `homeScopeAtom`（不新开 atom 源，真相只有 worker 一份）。

- [x] **Step 4: 跑测试确认通过**

Run: `cd orca-repo-wiki && orca plugin test`
Expected: PASS

- [x] **Step 5: 提交**

```bash
git add orca-repo-wiki/src/panel-views.tsx orca-repo-wiki/src/panel.tsx orca-repo-wiki/src/panel.test.tsx
git commit -m "feat(repo-wiki): 首页加扫描范围选择器，支持指定目录"
```

---

### Task 4: 门禁与文档

**Files:**
- Modify: `orca-repo-wiki/README.md`
- Modify: `docs/superpowers/specs/2027-01-02-repowiki-home-scope-design.md`

- [x] **Step 1: 跑全量门禁**

```bash
cd orca-repo-wiki && orca plugin test && orca plugin check
```
Expected: 测试全绿（基线 173 + 新增）；`orca-plugin.json: ok`，六个场景无 runtime error

- [x] **Step 2: 真实渲染取影**

```bash
orca plugin shot local.repo-wiki --out /tmp/home-scope/home.png --json
```
Expected: `errors: []`、`settled: true`；肉眼确认默认只显示当前目录下的仓、三档切换后计数变化

- [x] **Step 3: 同步文档**

`README.md:11` 首页行改为含范围口径；spec 的 `状态：待批准` 改为 `状态：已实施（docs/superpowers/plans/2027-01-02-repowiki-home-scope.md）`。

- [x] **Step 4: 提交**

```bash
git add orca-repo-wiki/README.md docs/superpowers/specs/2027-01-02-repowiki-home-scope-design.md
git commit -m "docs(repo-wiki): 记录首页扫描范围口径"
```

## 实施记录（2027-01-02）

- `findReposUnder` 的 root 只在**自身也是仓**时才进结果（计划里 Step 1 的期望值把非仓的 root 也列了，实现按语义修正）：`cwd` 档的 root 是父目录，通常不是仓，聚焦仓由 `resolveHomeEntries` 单独补进候选。
- 三种档位下聚焦仓始终在候选里 —— 否则切到「指定目录」会把"当前仓"从墙上摘掉，面板的「当前」徽标与按仓动作一起失效。dir 档测试因此断 `['repo-a','repo-x']`。
- 既有的「30 仓首屏只详扫聚焦仓」用例给兄弟目录补了 `.git` 文件：默认档换成目录发现后，纯空目录不再算仓；补完这条用例顺带覆盖了新发现路径。
- 选「指定目录」只露出输入框，点「应用」才下发请求（空路径会被 worker 拒），草稿态走面板层 `homeScopeDraftAtom`；`~` 归一做成 `scan.ts` 的纯函数 `expandHomePath(raw, home)`，worker 侧只校验存在与是否目录，便于单测。
- 范围变窄时在 `homeNow` 里裁 `homePending`，避免旧范围排队未扫的仓继续回填卡片墙；`postHome` 的签名并入 scope，换范围一定会推送。
## 复查修正（2027-01-02，`4b60cdb`）

fresh reviewer 判「需修后发布」，3 条必修 + 4 条建议，逐条核过源码后按下面处理：

- **必修 1 成立**：`scan.ts:197` 的 `opts.branch === null` 是缓存通配而不是"未知待解析"，目录发现的仓不在 `workspace.list` 里，缓存旧分支会冒充现状。修法选在**候选阶段**解析而不是改 `scanRepo`：新增 `scan.ts readHeadBranch(path)`（读 `.git/HEAD`，worktree 跟 `gitdir:` 指针，游离 HEAD 给 null），`resolveHomeEntries` 按「注册表 → HEAD → null」取分支。`scanRepo` 的"stamp 不变就不跑 git"契约（`scan.test.ts:145` 钉着）保持不变，且 HEAD 是文件读，比 spawn git 便宜。
- **必修 2 成立**：`homePending.filter` 挡不住已 `shift()` 出去在 `await scanRepo` 的那条，而 `homeNow` 又要 `await` 这个 drain，回包后 `upsertHomeRepo` 把旧范围仓 push 回新墙。修法：候选集存成模块级 `homeScopeKeep`，`upsertHomeRepo` 按其过滤（一处收口，`postHome` 不用再判）。
- **必修 3 成立**：`repos.length === 0` 的提前 return 不含范围控件，无聚焦仓或 dir 目录为空时换不回「Orca 全部工作区」，且"打开本地项目后 Orca 会自动列出"与新语义相反。修法：删掉提前 return，工具栏常驻，空态改成范围内没有产物的说明；筛选空态另判 `home.repos.length > 0`，不出现两个空态。
- **建议 4 已修**：`storedScope` 改异步校验 dir 的 root，目录已删/不是目录 → 退回 `cwd` 并回传 `HomeScope.note`，`postHome` 签名并入 note，面板用 danger 文本显示降级原因（不静默）。
- **建议 5 已修**：pinned 补录改用「既不在 root 下也非聚焦仓」的仓（原来 pin 的是聚焦仓，删掉补录循环也照样过 —— 确认假绿）；补上 plan 点名的两条：root 指向文件要 throw、无聚焦仓时 `repos` 为空且不退回全量。
- **建议 7 已修**：`pickScope` 请求前清 `homeScopeDraftAtom`，失败时下拉回到真正生效那档，不再与范围行矛盾。切档 await drain 期间的 pending 态没做（`scanning` 的 Spinner 已覆盖大部分场景）。
- **建议 6 未改，记为已知限制**：`findReposUnder` 的 `max` 只截结果不截工作量（上万个非仓子目录仍会逐个 stat），且每次 `homeNow` 重跑。范围是给"项目集合目录"用的，不是给 `~` 用的；真要扫大目录该走 `all` 档的注册表。
- 复跑门禁：`orca plugin test` 186 pass / 0 fail（新增 7 条），`orca plugin check` ok，`orca plugin shot local.repo-wiki` → `/tmp/home-scope/home-fix.png` `errors: []`、`settled: true`；实测本 worktree 的 `cwd` 档显示 1 个仓（`spurdog`，分支 `mazhenxiao/spurdog`），范围行 `/Users/issuser/orca/workspaces/isoftstone-skills`。

- 实测（`orca plugin shot local.repo-wiki` → `/tmp/home-scope/home.png`）：默认档下卡片墙从 6 个仓缩到 2 个（`smartpark`、`smartpark-web`），范围行显示 `/Users/issuser/work/中国远洋`；门禁 `orca plugin test` 179 pass / 0 fail，`orca plugin check` ok。
## 验收步骤（人工）

前置：`local.repo-wiki` 已 dev-load 指向本工作区；改过代码先 `orca plugin dev reload`。

1. **默认档**：打开面板首页 → 「扫描范围」显 `当前目录`，范围行显 `扫描范围：当前目录 · <聚焦仓的父目录>`；墙上只有该目录本身（若它是仓）+ 一层子目录里的仓（有 `.git` 或 `.qoder/repowiki`），`bots`/别的项目不出现，`.hidden` 与两层以下也不出现。
2. **聚焦仓常驻**：无论切到哪档，聚焦仓都在墙上并带「当前」徽标。
3. **固定仓跨范围**：★ 一个不在当前范围内的仓 → 三档之间来回切，它始终在墙上（含「Orca 全部工作区」档）。
4. **指定目录**：选「指定目录」只出现输入框、不发请求；填 `~/某目录/` 点「应用」→ 范围行显归一后的绝对路径且墙重出；填不存在的路径或指向文件 → 顶部报「扫描目录不存在/不是目录」，刷新面板确认范围仍是上一档。
5. **逃生口**：切「Orca 全部工作区」→ 墙 = 注册表全量（改动前的行为），范围行不带路径。
6. **降级**：把指定目录从磁盘删掉 → 点「刷新」→ 退回 `当前目录` 并显红字 `扫描目录不存在，已退回当前目录：<path>`；重建该目录再刷新 → 回到指定目录档、红字消失。
7. **分支不串**：在一个未注册到 Orca 的仓里 `git checkout -b tmp/x` → 刷新首页 → 卡片「分支」显 `tmp/x`，不是缓存里的旧分支。
8. **空墙可达**：把范围指到空目录（或没有聚焦仓）→ 显示 `仓库（0）` + 空态说明，但「扫描范围」下拉仍可用，能切回来。
9. **持久化**：切到某档后重启 Orca（或 reload 插件）→ 打开面板仍是那档。
10. **筛选与范围互不干扰**：搜索框按名称/路径过滤当前墙并显 `筛选出 N/M 个仓库`，「清除筛选」恢复；范围切换不受搜索影响。
11. **切档不越界**：范围切窄的瞬间后台还在扫的仓不会回填进新墙（等 Spinner 结束后墙稳定）。

自动化门禁：`cd orca-repo-wiki && orca plugin test`（186 pass / 0 fail）、`orca plugin check`（6 场景无 runtime error）、`orca plugin shot local.repo-wiki`（`errors: []`）。
