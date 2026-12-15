# isoftstone-skills

iSoftStone 共享 Skills 合集，跨 AI CLI 平台使用。

## 安装（Claude Code）

```bash
# 1. 注册 marketplace
/plugin marketplace add mazhenxiao/isoftstone-skills

# 2. 安装插件
/plugin install share-task@isoftstone-skills
/plugin install isoftstone@isoftstone-skills
/plugin install img2yaml@isoftstone-skills
/plugin install doc-to-markdown@isoftstone-skills
/plugin install generate-prd-guide@isoftstone-skills
```

也可 clone 本仓库后直接使用：`bash share-task-skill/install.sh install`、
`bash doc-to-markdown-skill/install.sh install` 或
`bash generate-prd-guide-skill/install.sh install`。

## 插件列表

### share-task

跨 AI CLI 平台的任务共享工具。通过文件级黑板，在同一机器上的不同 AI 工具（Claude Code、OpenCode、QoderCLI 等）之间共享任务上下文和会话摘要。

- **push 模式（主推）**：`set` 写摘要后自动投递，对端经 hooks/指令**自动接收并注入上下文**，无需任何操作
- **pull 模式（保底）**：`get` 手动拉取对端摘要，永远可用

| 命令 | 作用 |
|---|---|
| `/share-task:start` | 配置黑板路径 + 注册本平台身份 |
| `/share-task:set` | 生成会话摘要写入黑板，并自动投递对端 |
| `/share-task:get` | 读取其他平台的摘要，注入当前上下文 |
| `/share-task:consume` | 消费推送消息（claude 侧通常由 hooks 自动完成） |
| `/share-task:clear` | 清除指定任务、全部任务或压缩队列归档（`--compact`） |

#### 快速开始

```bash
# 在 Claude Code 中初始化任务（点号后缀即本平台）
/share-task:start report.claude

# 完成阶段性工作后，提交摘要（自动投递给已注册的对端平台）
/share-task:set

# 切换到 OpenCode（已按教程接入），下一轮会话自动收到注入的摘要；
# 也可在任何平台手动拉取
/share-task:get report.oc
```

**完整教程**（安装细节、hooks 注册、OpenCode/QoderCLI 接入、工作原理、排查 FAQ）：见 [share-task-skill/README.md](share-task-skill/README.md)。

### isoftstone

isoftstone 团队插件，当前包含 skill `isoftstone-debug-recovery`（调用名 `isoftstone:isoftstone-debug-recovery`）。

Bug 修复编排工作流。以 `debugging-and-error-recovery` 做根因分析，方案经用户确认后修复，再经 `requesting-code-review` 审查；自动区分前端 / 后端 / 双端问题，双端派发前后端独立 subagent 串行执行（接口变更先后端再前端），TaskList 跟踪状态、文件黑板做后端→前端交接。

| 用法 | 说明 |
|---|---|
| `/isoftstone:isoftstone-debug-recovery <问题描述> [前端路径] [后端路径]` | 手动调用；路径选填 |
| "修 bug / 定位问题 / 排查 / debug…" | 自然语言自动触发，不受命名空间影响 |

与 [share-task](#share-task) 互不冲突：share-task 管跨会话/跨平台的任务共享黑板，本插件管单会话内的 bug 修复编排（工作区本地 `.debug-recovery/` 黑板 + 内置 TaskList），可同时启用；修复完成后可用 share-task 把摘要投递给其他平台。

完整说明：见 [isoftstone-skill/README.md](isoftstone-skill/README.md)。

### img2yaml

将 UI 图片转成语义化 YAML 的 AI 前置视觉中枢。凡用户提供 UI 设计稿、网页截图、Figma/Axure 导出图，要求转 yaml、还原设计、还原样式、图片转 HTML/前端代码，或生成前端代码前需要精确视觉上下文时，先用本 skill 把图片语义化为 YAML。

用「语义化 YAML + 脚本精确校准 + 量化验证闭环」解决 AI 看图写代码的三个问题：颜色只能估算、反复看图消耗上下文、间距对齐细节丢失。颜色以像素采样为准，还原质量以 diff 分数为准。

| 用法 | 说明 |
|---|---|
| `/img2yaml:img2yaml <图片路径>` | 手动调用 |
| "转 yaml / 还原设计 / 图片转 HTML / 生成前端代码…" | 自然语言自动触发 |

六阶段流程产出四件套：`.yaml`（持久样式事实来源）、`.html`（还原验证产物）、`-diff.png`（还原度证据）、`.visual.md`（视觉规范文档）。

完整说明：见 [img2yaml-skill/README.md](img2yaml-skill/README.md)。

### doc-to-markdown

把 Word、PPT、Excel、PDF、图片转换成单文件 Markdown。在 MarkItDown 之上补齐 docx 页眉/页脚/脚注/批注/文本框、pptx 演讲者备注、xlsx 合并单元格与嵌入图片，默认图片 base64 内联，并在转换后校验 U+FFFD、乱码特征与中文字符覆盖率。

| 用法 | 说明 |
|---|---|
| `/doc-to-markdown:doc-to-markdown <文件路径>` | 手动调用 |
| "转 Markdown / 提取文档内容 / Word 转 md / 解析 PDF…" | 自然语言自动触发 |

`--strict` 模式下，乱码或中文丢字会返回非零退出码，适合批处理；`--simple` 只看正文，不导出图片与附加章节。

完整说明：见 [doc-to-markdown-skill/README.md](doc-to-markdown-skill/README.md)。

### generate-prd-guide

根据 PRD（`.md`/`.docx`）+ 设计图生成全栈开发引导文档：一次产出前端页面指南与后端接口契约、数据模型 DDL、模块级实现指南、测试计划。前后端共享同一份需求事实（`feature-spec.json` / `project-spec.json`），字段名、枚举、必填性只有一个真相源；每条产出都能追溯到 PRD / API 文档 / 设计图，追溯不到的标 `[待确认: 原因]`。

| 用法 | 说明 |
|---|---|
| `/generate-prd-guide:generate-prd-guide mode=fullstack prdPath=@prd.md designPath=@design.yaml outputDir=@output version=v1.0` | 手动调用（默认 fullstack） |
| `mode=frontend` / `mode=backend` | 单轨回退，沿用各自既有布局 |
| "生成开发指南 / PRD 转开发文档 / 接口契约 / 数据模型 DDL…" | 自然语言自动触发 |

| 模式 | 必填输入 | 产物布局 |
|---|---|---|
| `fullstack`（默认） | `prdPath` 或 `projectSpecPath`，加 `designPath` | `shared/` + `frontend/` + `backend/` |
| `frontend` | `prdPath` + `designPath` + `moduleName` | v2 前端布局 |
| `backend` | `prdPath` 或 `projectSpecPath` | 平铺在 `outputDir` 根 |

`strict=true`（默认）时 CK0–CK3 四个检查点逐个暂停等确认；`strict=false` 只降级可选检查点，CK0 模式确认、CK1 契约未覆盖项、CK3 `blocked`/`draft` 始终暂停。fullstack 缺 `designPath` 会终止并提示改用 `mode=backend`，不静默降级。后端轨只产出 DDL、SQL、方法签名与实现说明，**不产出可编译业务源码**；不联网、不连数据库。

`.docx` PRD 的转换依赖同机安装的 [doc-to-markdown](#doc-to-markdown)。

完整说明：见 [generate-prd-guide-skill/README.md](generate-prd-guide-skill/README.md)。

## 依赖

- share-task：bash + node（JSON 操作，不依赖 jq）
- img2yaml：Python 3 + Pillow（颜色采样与像素 diff），macOS Vision（文字 OCR，脚本自动编译）
- doc-to-markdown：Python 3.10+，`markitdown>=0.1.10,<0.2`、python-docx、python-pptx、openpyxl、lxml、Pillow；可选 LibreOffice（旧版 doc/xls/ppt）、tesseract+chi_sim 与 poppler（扫描件 OCR）
- generate-prd-guide：Python 3（脚本纯 stdlib，无 pip 依赖）；跑测试需 pytest；`.docx` 输入依赖 doc-to-markdown 插件
- 以上依赖均按需安装；插件本身只读写本地文件，不上传文档内容

## 贡献：新增 / 修改 / 删除 skill

改动任何插件目录前请先读
[docs/adding-a-skill.md](docs/adding-a-skill.md)，并保证 `bash scripts/skill-lint.sh` 通过——
该脚本会把"注册面是否同步、骨架是否齐全、缓存与绝对路径是否入库、版本号是否一致"变成机器判定，
不靠人记住清单。CI 在 `repo-hygiene.yml` 里对全仓库执行它。
