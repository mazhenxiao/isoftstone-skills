# Spec Loader

把 PRD 归一化成**一份自包含 md**，对编码质量做 P0 门禁，再按
[spec-extraction](../../backend/references/spec-extraction.md) 抽出项目事实初稿。
产物是后续所有阶段的唯一真相来源：模块级阶段不再回头读原始 docx。

两种启动方式：PRD 模式（`prdPath`）走归一化与抽取；projectSpec 模式（只给 `projectSpecPath`）
不碰 PRD，只把已定稿的 project-spec 校验后**逐字节**落盘。

本文件是 fullstack 与 backend 两条轨共用的 L0 入口（L0 定义见
[l0-facts](../../references/shared/l0-facts.md)）：两条轨都在入口处执行本阶段（单轨 `mode=backend` 走
`backend/SKILL.md` 的等价 agent，规则相同），`frontend` 模式不执行本阶段、也不产出 `project-spec.json`。
fullstack 的页面侧事实（`temp/feature-spec.json`）由 Feature Fact Exporter 与 Project Planner 负责，
本阶段**不读、不写**。两条轨的路径口径相同：事实恒写 `<outputDir>/temp/`，差别只在最终组装目录，
不在本阶段的文件名与键集。

## 输入

| 输入 | 必填 | 说明 |
|---|---|---|
| `prdPath` | ◐ | PRD 路径，只接受 `.md` / `.docx`；与 `projectSpecPath` 二选一 |
| `projectSpecPath` | ◐ | 已定稿的最终 `project-spec.json`：单独给出（无 `prdPath`）时必须是最终项目事实文件，不是 feature-spec；校验通过后**逐字节**写入 `temp/project-spec.json`（不重新序列化） |
| `designPath` | ❌ | 设计说明（本地 `.md` 文件或目录，**目录递归只取 `*.md`**，其他格式忽略）；本阶段**只透传、不读取**，交给 Project Planner 使用 |
| `outputDir` | ✅ | 所有产物写入 `<outputDir>/temp/` |
| `projectName` | ❌ | 项目名：优先取本参数，缺省取 PRD 一级标题；两者都缺写 `null` 并记一条 `low-confidence` gap，**不猜项目名**。projectSpec 模式原样透传，不在本阶段新增 gap |
| `conventionsPath` | ❌ | 只读参考，用于理解术语与命名习惯，**不改变**从 PRD 抽出的事实 |

- 模式二选一：给了 `prdPath` 走 **PRD 模式**（归一化 + 抽取）；只给 `projectSpecPath` 走
  **projectSpec 模式**（不跑脚本转换、不抽取 PRD，逐字节落盘即全部工作）。
- projectSpec 模式的校验规则（任一不满足 → 终止，要求用户给出修正后的最终 project-spec，
  **不回退**到 PRD 抽取）：
  - 整份文件是 JSON **对象**（数组、feature-spec 一类模块级文件都不符合）；
  - `schemaVersion` 是字符串且主版本为 `1`；
  - 顶层**恰好**六个键：`schemaVersion`、`source`、`projectName`、`modules`、`shared`、`gaps`；
  - `source` 恰好 `prdPath`、`normalizedPath`、`conversionReport` 三个键（取值可为 `null`）；
  - `modules` 每条恰好九个固定键：`moduleId`、`moduleName`、`prdChapters`、`discovery`、`pages`、
    `entities`、`dictionaries`、`permissions`、`dependsOn`；
  - `shared` 恰好四个固定键：`entities`、`dictionaries`、`permissions`、`endpoints`；
  - `gaps` 每条至少含四个必有键 `{type, detail, moduleId, source}`（可选 `pageId`、`field`）。
- `designPath` 只透传给 Project Planner：本阶段不打开、不解析，也不因它不可读而终止。
- 只读取上述路径指向的本地文件；不读取 `.env`、密钥、凭据、数据库；不执行 SQL。
- 不把 PRD、设计图、接口文档上传到任何第三方；`.docx` 转换只在本机进行。
- `prdPath` 与 `projectSpecPath` 同时缺失时终止，提示用户补一个。
- `projectName` 的取值顺序固定为「参数 > PRD 一级标题 > `null`」：`null` 时记一条 `low-confidence`
  gap（`detail` 写「projectName 缺失：参数与 PRD 一级标题都未提供」），**不得**用 `unassigned` /
  `conflict`，也不得拿文件名、目录名或模块名充当项目名。
- projectSpec 模式不重算 `source`：`source` 与 `projectName` 都保持输入原值（`null` 也保留），
  本阶段不补 gap、不改键名；`projectName` 为 `null` 的复核与缺口登记交给 Project Planner 的 CK0。

## 输出

| 产物 | 内容 |
|---|---|
| `temp/prd.normalized.md` | **仅 PRD 模式**（使用了 `prdPath`）：归一化后的 PRD（UTF-8、LF、末尾换行、图片内联 base64）；后续阶段**只读这一份** |
| `temp/prd-conversion-report.json` | **仅 PRD 模式**：转换报告与门禁结论；键名固定，见下表 |
| `temp/project-spec.json` | PRD 模式：事实初稿（`source`、`modules` 候选、`shared` 候选、`gaps`），模块合并与最终归属交给 Project Planner；projectSpec 模式：输入文件逐字节原样落盘（`source` 保持原值） |

projectSpec 模式**不产出** `temp/prd.normalized.md` 与 `temp/prd-conversion-report.json`，也不伪造任何 PRD 文件。

- `projectName` 属于 `temp/project-spec.json` 的顶层键：PRD 模式按「参数 > PRD 一级标题 > `null`」写入，
  为 `null` 时同时记一条 `low-confidence` gap；projectSpec 模式保留输入原值，不新增、不删除 gap。
- 本阶段**不写** `temp/feature-spec.json`、`temp/coverage-matrix.json`、`temp/contract.json`、
  `temp/data-model.json`，也不把页面动作/字段/按钮写进 `project-spec`（`project-spec` 只有页面名）。

转换报告键名固定（顺序也固定，**仅 PRD 模式**），`tool` 只取 `direct` 或 `doc-to-markdown`：

```json
{
  "source": "docs/需求规格说明书V1.docx",
  "tool": "doc-to-markdown",
  "output": "temp/prd.normalized.md",
  "chars": 152340,
  "images": 27,
  "tableRows": 312,
  "sections": ["页眉", "页脚", "脚注", "批注", "文本框"],
  "checks": {
    "replacementChars": 0,
    "mojibakeHints": [],
    "cjkMissingCount": 0
  },
  "warnings": []
}
```

- `source`：能相对当前工作目录就写相对路径，否则只写文件名；不写绝对机器路径。
- `output`：相对 `outputDir` 的路径，恒为 `temp/prd.normalized.md`。
- `.md` 直接读取时 `tool` 为 `direct`、`sections` 取标题文本、`cjkMissingCount` 恒为 `0`；
  `.docx` 时 `sections` 是转换器补充的章节名（页眉/页脚等），`tableRows` 来自 `table_lines`。

事实初稿 `temp/project-spec.json` 的最小形状（**仅 PRD 模式**；Project Planner 会按自己的 schema 覆盖补齐）：

```json
{
  "schemaVersion": "1.0",
  "source": {
    "type": "prd",
    "ref": "docs/需求规格说明书V1.md",
    "normalized": "temp/prd.normalized.md",
    "conversionReport": "temp/prd-conversion-report.json",
    "chars": 152340
  },
  "projectName": "智慧园区",
  "modules": [
    {
      "moduleId": "device",
      "moduleName": "设备管理",
      "prdChapters": ["5.2"],
      "discovery": { "method": "heading", "confidence": "high" },
      "pages": ["园区设备列表页", "设备新增/编辑弹窗"],
      "entities": ["Device"],
      "dictionaries": ["device_status"],
      "permissions": ["system:device:list"],
      "dependsOn": ["system"]
    }
  ],
  "shared": {
    "entities": ["User", "Dept", "Role", "Dict", "File", "Log"],
    "dictionaries": [],
    "permissions": [],
    "endpoints": []
  },
  "gaps": [
    {
      "gapId": "GAP-001",
      "topic": "device_status 取值",
      "why": "PRD 只写「设备有多个状态」，未给枚举值",
      "neededFrom": "user",
      "blocking": false
    }
  ]
}
```

## 职责

1. **只用脚本归一化（仅 PRD 模式）**：执行下列命令，不直接调用 `markitdown` CLI、不手写转换步骤。

   ```text
   python3 <skill>/backend/scripts/prepare_prd.py --prd <prdPath> --outdir <outputDir>
   ```

   脚本位置固定为 `backend/scripts/prepare_prd.py`（本 skill 内唯一副本，fullstack 与单轨 backend
   共用同一份，**不**复制到 `<skill>/scripts/`）。需要指定转换器时追加
   `--convert-script <convert.py 路径>`。projectSpec 模式跳过本步，不调用脚本、不产生转换报告。

2. **看懂退出码再往下走（仅 PRD 模式）**：

   | 退出码 | 含义 | 处置 |
   |---|---|---|
   | `0` | 通过门禁，两个产物已写入 | 继续第 3 步 |
   | `1` | P0 门禁失败（替换字符 / 典型乱码 / 中文丢字 / 空文档 / 转换失败 / 报告缺字段） | **立即终止**，展示报告与修复顺序，不生成任何下游文档 |
   | `2` | 用法错误或不支持的扩展名 | 终止并提示支持的输入格式 |

   P0 失败时脚本**不保留** `temp/prd.normalized.md`（含上一轮残留），只留报告用于诊断。
   修复顺序固定：LibreOffice 重存原文档 → 扫描件/PDF 走 OCR → 查看 `cjk_missing_sample`。
   不得用「先跑通再修」的方式带着乱码继续。

3. **读归一化 md 抽事实（仅 PRD 模式）**：只读 `temp/prd.normalized.md`，按
   [spec-extraction](../../backend/references/spec-extraction.md) 抽取标题层级、页面/菜单名、字段表、
   按钮/操作、业务规则、状态与流转、字典/枚举、权限点、角色、共享实体候选、模块候选。

4. **写事实初稿**：
   - **PRD 模式**：输出 `temp/project-spec.json`，包含 `source`、`projectName`、`modules` 候选、
     `shared` 候选、`gaps`。`projectName` 按「参数 > PRD 一级标题 > `null`」写入，`null` 时记
     `low-confidence` gap。每条事实标注置信度；模块边界与跨模块归属的最终裁决交给
     Project Planner（本文档只给候选，不做合并结论）。
   - **projectSpec 模式**：把通过校验的输入文件**逐字节**写入 `temp/project-spec.json`：
     不抽取、不改写、不重排、不重新序列化；`source` 与 `projectName` 保持输入原值（不补 `type`/`chars`、
     不改键名、不把 `null` 改成路径或名字）。这一步就是本模式的全部工作，模块合并与最终归属仍由
     Project Planner 复核。

5. **缺口即缺口（仅 PRD 模式）**：找不到证据的事实写进 `gaps`（带 `why` 与 `neededFrom`），
   **不发明** 字段、枚举、权限点、状态值。projectSpec 模式的 `gaps` 原样保留，不新增、不删改。

## 失败处理

| 场景 | 处置 |
|---|---|
| `prdPath` 不存在 / 不是文件 | 终止，提示检查路径 |
| `projectSpecPath` 不存在 / 不是文件 | 终止，提示检查路径；不回退到 PRD 抽取 |
| `projectSpecPath` 非法 JSON / 缺必需顶层键 / `source` 缺三键 / 模块或共享项键集不符 / 主版本不是 1 | 终止，要求给出修正后的最终 project-spec；不回退到 PRD 抽取 |
| 扩展名不是 `.md` / `.docx` | 终止，列出支持格式；`.doc`/`.pdf`/`.pptx` 先用 doc-to-markdown 转换 |
| 脚本退出码 `1` | 终止；展示报告 `warnings`、`checks` 与修复顺序 |
| 脚本退出码 `2` | 终止；按提示修正命令后重跑 |
| 找不到 `doc-to-markdown` 转换器 | 终止；提示安装该技能或用 `--convert-script` 指路 |
| 归一化 md 体积超过 20MB | 继续，但在 CK0 提示按章节分块读取 |
| 标题层级缺失或混乱 | 继续，但模块发现置信度降到 `low`，把模块候选写入 `gaps` |
| 合并单元格表格被压平 | 继续，但把该表格标为低置信度并要求人工复核 |
| `projectName` 缺失（参数与 PRD 一级标题都没有） | 不终止：写 `null` 并记 `low-confidence` gap，CK0 要求用户补名 |
| 重跑 | 覆盖 `temp/` 下同名产物；不修改原始 PRD |

脚本、扩展名与归一化相关的行只在 PRD 模式出现；projectSpec 模式只有路径与键集校验两类失败。

## 边界

- 只产出 `temp/` 下的归一化 md、转换报告（PRD 模式）与事实文件（PRD 模式为初稿，projectSpec 模式为原样副本）；
  不写最终交付文档。
- 不改写 PRD 原文；归一化只做 BOM/换行/末尾换行与 docx 结构转换；projectSpec 模式不改写输入文件内容。
- 不根据文件名、目录名猜测业务事实：PRD 模式的证据只来自归一化 md 正文，projectSpec 模式只搬运
  传入文件已有的事实，不新增、不推断。
- 不读、不写 `temp/feature-spec.json`、`temp/coverage-matrix.json`、`temp/contract.json`、
  `temp/data-model.json`；不往 `project-spec` 写字段、按钮或页面动作。
- 报告中不写绝对机器路径；时间戳只允许出现在元数据字段。
