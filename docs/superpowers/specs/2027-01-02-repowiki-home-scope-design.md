# 首页仓库扫描范围可选

日期：2027-01-02
状态：已实施（docs/superpowers/plans/2027-01-02-repowiki-home-scope.md）
关联：`docs/superpowers/specs/2027-01-01-repo-wiki-orca-parity-design.md:224`（原定义「仓库来源 = `workspace.list` ∪ `project.list` 按 path 去重」，本设计把默认来源收窄并提供可选范围，其余首页能力不动）

## 意图

首页卡片墙现在把 Orca 里注册过的**所有**工作区都列出来，用户在 `/Users/issuser/orca/workspaces/isoftstone-skills/spurdog` 干活时，墙上混进 `/Users/issuser/orca/bots/bot-2`、`bot-3`、`COSCO`、`cosco-2` 这类完全无关的仓，找自己的仓反而要靠搜索框。

要的是：**范围由用户自己选，默认只看当前工作目录下的仓库；也可以指定任意目录**。

## 现状

- `src/worker.ts:638 homeNow()` —— `:644` 拿 `orca.host.call('workspace.list')` 的全量条目，和聚焦仓一起交给 `discoverRepos`，没有任何范围概念。
- `src/scan.ts:53 discoverRepos()` —— 只做跨列表按 path 去重，不判目录、不探文件系统。
- `src/protocol.ts:156 HomeView{repos, scanning, cli}` —— 不回传范围，面板不知道"现在在扫哪儿"。
- 首页工具栏 `src/panel-views.tsx:274-290` 只有搜索框、状态筛选、展示方式三件；仓库数量 `:266` 显示「仓库（N）」。
- 单仓详扫 `scanRepo()`（`src/scan.ts:137`）与索引缓存 `store.repos()[path]` 都按 path 走，跟来源无关 —— 新增发现方式不需要动它们。

## 决策

- **三档范围**（用户选定）：`当前目录`（默认）/ `Orca 全部工作区` / `指定目录`。
- **「当前目录」= `dirname(聚焦工作区路径)`**。Orca 的 worktree 布局是 `…/workspaces/<project>/<branch>`，取父目录即同一批 worktree + 同项目兄弟仓；`bots` 那批不会进来。
- **发现深度 = 目录本身 + 一层子目录**（用户选定）。判据：该目录下有 `.git`（worktree 的 `.git` 是文件，必须用 exists 不能用 `isDirectory`）**或**有 `.qoder/repowiki`。
- **`Orca 全部工作区` 保留为逃生口**：走现在的 `workspace.list` 全量逻辑，一行不改。
- **指定目录只能手打路径**：Orca 没有插件侧目录选择器（host 方法只有 `files.saveAs`、`shell.openExternal`）。worker 侧展开 `~`、`resolve`、要求是已存在目录，否则报「目录不存在或不是目录」并保留上一个有效范围。
- **固定（★）的仓跨范围保留**：换范围后还能找到自己收藏的仓；`homePending` 队列在范围变化时按新范围裁剪，否则旧范围未扫完的仓会继续往面板推。
- **范围存插件私有 store**（`IndexStore` 的 kv，键 `homeScope`），重启后还是用户上次选的那档；`mode === 'dir'` 时连 root 一起存。

## 界面

```
仓库（3）                                     qoder CLI 未检测到…
[搜索仓库        ]  [状态筛选 ▾]  展示方式 (卡片|列表)
[扫描范围 ▾ 当前目录]  扫 /Users/issuser/orca/workspaces/isoftstone-skills
                                        ↑ mode=指定目录时换成：[目录路径，支持 ~] [应用]
```

计数行在范围生效且被裁掉过时写成 `仓库（3）· 范围：当前目录`；`全部工作区` 档不显示后缀（那是原来那批）。

## 改动点

1. `src/scan.ts` —— 新增 `export type HomeScopeMode = 'cwd' | 'all' | 'dir'`、`export interface HomeScope { mode: HomeScopeMode; root: string | null }`、`export async function findReposUnder(root: string, opts?: { max?: number }): Promise<string[]>`（默认 `max = 200`）。复用已有的 `listDir`/`isDirectory`，另加一个 `exists()`（`.git` 是文件）。
2. `src/index-store.ts` —— `scope(): HomeScope | null` / `setScope(scope: HomeScope): void`，照 `pinned()`/`setPinned()`（`:191-197`）的写法走 kv。
3. `src/worker.ts homeNow()` —— 按 `store.scope()` 决定候选来源：`all` 走原路；`cwd` 用 `dirname(focused.path)`、`dir` 用 `scope.root`，都走 `findReposUnder`；三种模式下聚焦仓自身都进候选。branch 优先取 `workspace.list` 里同 path 的条目，取不到给 `null`（`scanRepo` 自己会 `git rev-parse`）。最后补 pinned。
4. `src/worker.ts` —— 新增 `applyHomeScope(orca, input)`：校验 + 归一 root、落 store、裁 `homePending`、重跑 `homeNow({ wait: false })`；注册 `orca.panels.handle('wiki.homeScope', …)`（`:1941` 那一片）。
5. `src/protocol.ts` —— `HomeView` 加 `scope: HomeScope`（含生效后的 root）；`PluginRequests` 加 `'wiki.homeScope': { input: { mode: HomeScopeMode; root?: string }; output: HomeView }`；re-export `HomeScope` 类型（照 `:13`）。
6. `src/panel-views.tsx HomeView()` —— 工具栏加 `Select label="扫描范围"`（三档）+ mode 为 `dir` 时的 `Input label="扫描目录"` 与「应用」按钮，范围根用一行 muted 文本显示；`PanelViewProps` 加 `homeScope: HomeScope | null`、`homeRootDraft: string`、`onHomeScope: (mode: HomeScopeMode, root?: string) => void`、`onHomeRootDraft: (value: string) => void`。
7. `src/panel.tsx` —— `homeScopeAtom` 与 `homeRootDraftAtom`，前者初值随 `wiki.home` / `wiki.homeScope` 的返回更新（不新开 atom 源，避免面板与 worker 两套真相）；`onHomeScope` 发请求并把返回的 HomeView 写进 `homeAtom`。
8. `README.md:11` 首页那行补范围口径。

## 测试

- `src/scan.test.ts`：`findReposUnder` 收 `.git` 目录与 worktree 的 `.git` 文件、收只有 `.qoder/repowiki` 的目录、跳过隐藏目录与文件、`max` 截断、root 不可读返回 `[]` 不抛。
- `src/worker.test.ts`：默认 `cwd` 时范围外（`workspace.list` 有、目录里没有）的仓不进墙；`all` 时仍进；`dir` 时按给定根扫（用 `mkdtemp` 造两个平级目录）；`~` 与相对路径归一；不存在的目录报错且不覆写已存范围；pinned 的仓跨范围保留；换范围后 `homePending` 不再推旧仓；重启后（同一 store）范围仍在。
- `src/panel.test.tsx`：首页出现「扫描范围」控件且显示 `home.repos` 那条计数行；选到「指定目录」出现路径输入框，提交发 `wiki.homeScope` 请求（`requestsOf(host, 'wiki.homeScope')` 断入参）；worker 回传的 scope 渲染进界面。
- 门禁：`orca plugin test`、`orca plugin check`、`orca plugin shot local.repo-wiki`。

## 风险

- 聚焦仓若在「项目集合」目录的第一层（例如 `/Users/issuser/orca/workspaces/proj` 直接是仓，父目录 `workspaces/` 下全是项目名而非仓），一层扫不到兄弟 —— 缓解：聚焦仓自身始终进候选，要跨项目就切 `Orca 全部工作区` 或指定目录；不做"扫不到就偷偷加深一层"的魔法。
- 指定目录给成 `~` 会命中大量仓，靠 `max=200` 兜底；面板如实显示候选数量，不假装扫全了。
- 范围变窄后，`store.repos()` 里范围外的缓存条目只是不再展示，不删除；切回 `all` 立刻能用，不用重扫。
- 目录发现的候选不在 `workspace.list` 里，分支只能自己认（注册表 → `.git/HEAD` → 未知）：`scanRepo` 把 `branch: null` 当缓存通配，不解析就会出现"旧分支冒充现状"。见计划「复查修正」必修 1。
- dir 档存盘后目录被删/移走：按 `cwd` 降级并回传 `note` 说明原因，不静默留死路径。
