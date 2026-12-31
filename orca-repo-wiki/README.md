# Repo Wiki (Orca plugin)

Orca 侧边栏插件，兼容 Qoder Repo Wiki 的 `.qoder/repowiki/` 目录结构：

- 浏览 `<lang>/content/*.md`，点击条目直接在编辑器打开原文。
- 依据 git 变更与页面哈希判断 `missing / ready / stale / generating`。
- 识别并被保护人工编辑过的页面。
- 通过 `agent.launch` 把"生成 / 刷新 Wiki"派发给工作区 Agent（Qoder / Claude Code / Codex），Agent 完成后自动刷新状态。

## 目录契约

```
<repo>/.qoder/repowiki/
├── wiki_plan.yaml
└── <lang>/
    ├── content/*.md
    └── meta/repowiki-metadata.json
```

## 开发

```bash
orca plugin types orca-repo-wiki
orca plugin validate orca-repo-wiki
orca plugin test orca-repo-wiki
orca plugin check orca-repo-wiki
orca plugin dev watch orca-repo-wiki
```

## 设置

| key | 默认 | 说明 |
| --- | --- | --- |
| `agent` | `qoder` | 派发生成所用的 Agent |
| `language` | `zh` | 展示与生成的语言目录 |
| `template` | `architecture` | `wiki_plan.yaml` 中的模板类型 |
