# Repo Wiki Orca 插件实施计划

> **已被取代**：本计划只覆盖插件骨架（三态状态 + 单视角浏览）。1:1 复刻的完整实施见
> `docs/superpowers/plans/2027-01-01-repo-wiki-orca-parity.md`，对应设计见
> `docs/superpowers/specs/2027-01-01-repo-wiki-orca-parity-design.md`。此处保留作历史沿革，不再更新。

对应设计：`docs/superpowers/specs/2026-12-31-repo-wiki-orca-plugin-design.md`

## 任务拆分

1. **插件骨架**
   - 新建 `orca-repo-wiki/`：`orca-plugin.json`、`tsconfig.json`、`.gitignore`、`.gitattributes`、`README.md`。
   - `src/protocol.ts`：声明 `PluginRequests` 与 `PluginPanelEvents`。
   - 运行 `orca plugin types orca-repo-wiki` 生成 `.orca/types`（不提交）。

2. **数据层 `src/wiki-core.ts`（纯函数）**
   - `parsePlanTemplate(yaml)` 提取 `template`。
   - `firstHeading(markdown)` / `pageTitle`。
   - `hashText(text)`（djb2/FNV 足够，避免 node:crypto 依赖）。
   - `deriveStatus({ hasWiki, changedFiles, generating })`。
   - `diffChangedFiles({ headChanged, headDiff, porcelain })` 过滤 `.qoder/repowiki/`。
   - `buildGenerationPrompt({ state, settings, template, staleFiles })`。

3. **Worker `src/worker.ts`**
   - `resolveWorkspace(orca)`：`workspace.readContext` + `workspace.list`。
   - `readWikiState(root, lang)`：扫描 `.qoder/repowiki`，读取 `wiki_plan.yaml`、各语言 `content/`、标题与哈希。
   - `gitInfo(root)`：`execFile('git', ...)` 读取 HEAD / diff / status，失败降级为 null。
   - 快照读写（`orca.storage`）与 `edited` 判定。
   - `panels.handle`：`wiki.state` / `wiki.page` / `wiki.refresh` / `wiki.generate` / `wiki.openPage`。
   - `commands.register`：`repo-wiki.generate` / `repo-wiki.refresh`。
   - `events.on`：`workspace.changed` 重算并广播；`agent.status.changed` 生成收尾。
   - 状态栏 `statusBar.update`。
   - `export default function activate(orca)`。

4. **面板 `src/panel.tsx`**
   - 原子状态：`wikiState`、`selectedPath`、`pageContent`、`busy`。
   - `setup`：订阅 `wiki.state`，拉取 `wiki.state`。
   - 顶部栏、状态区（missing / stale / generating / ready）、页面列表 + `Markdown` 预览 + 打开编辑器。

5. **测试与检查**
   - `src/wiki-core.test.ts`：标题解析、变更文件过滤、状态推导、提示词包含关键约束。
   - `src/worker.test.ts`：临时仓库夹具（`/tmp/repo-wiki-orca-test-*`）覆盖 missing / ready / stale / edited / 生成派发与完成收尾。
   - `src/panel.test.tsx`：mock requests 覆盖空态、过期态、页面预览、点击生成。
   - `src/panel.check.ts` + `test/fixtures/sample-repo`：`orca plugin check` 场景（missing / ready / stale）。
   - 运行：`orca plugin validate orca-repo-wiki --json`、`orca plugin test orca-repo-wiki --json`、`orca plugin check orca-repo-wiki --json`、`bash scripts/skill-lint.sh`。

6. **收尾**
   - 根 `README.md` 增加 `repo-wiki`（Orca 插件）说明与安装/开发命令。
   - 检查无家目录绝对路径、无 `.orca/` 入库、无 `__pycache__`。
