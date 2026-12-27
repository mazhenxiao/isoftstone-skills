# code-self-test

code-self-test 插件，包含 skill：`code-self-test`（调用名 `code-self-test:code-self-test`）。

前端代码自测：用 YAML 描述测试用例，按用例选择引擎执行并生成 Markdown 测试报告。支持双引擎——LightPanda（快速接口/静态测试）与 Chrome Bridge（完整页面交互/截图测试）。

## 安装

```bash
/plugin marketplace add mazhenxiao/isoftstone-skills
/plugin install code-self-test@isoftstone-skills
```

依赖：
- Node.js（执行 `scripts/run.js`）
- LightPanda 可执行文件（默认 `~/mazhenxiao/tools/lightpanda-x86_64-macos`，可用环境变量 `LIGHTPANDA_PATH` 覆盖）
- mcp-chrome-bridge 服务（`http://127.0.0.1:12306/mcp`，未启动时流程会停止并提示）

## 调用

说"自测""测试一下""跑测试""验证功能""code test"等即可触发。

## 执行流程

1. **环境校验**：LightPanda 可执行 + mcp-chrome-bridge 可达
2. **认证处理**：`--token` / `--headers` 优先；`auth.mode: auto` 时调用登录接口，缓存到会话级临时文件
3. **解析用例**：`--file` 或 `--dir` 下 YAML 用例，每个用例指定 `engine: lightpanda | chrome`
4. **执行测试**：lightpanda 走 `lightpanda fetch`；chrome 走 mcp-chrome-bridge 工具（navigate/fill/click/screenshot/read_page）
5. **失败处理**：默认继续；`--retry N` 重试；失败现场保存截图或 HTML 快照
6. **生成报告**：`test/{模块名}/report-YYYYMMDD-HHmmss.md`

## 参数

| 参数 | 说明 | 默认值 |
|------|------|--------|
| `--file` | 测试用例文件路径 | - |
| `--dir` | 测试用例目录 | - |
| `--engine` | `lightpanda` / `chrome` / `auto` | `auto` |
| `--token` | 认证 token | - |
| `--headers` | 自定义请求头 JSON | - |
| `--concurrency` | 并发数 | `1` |
| `--output` | 报告输出目录 | `test/{模块名}/` |
| `--retry` | 失败重试次数 | `0` |

## 目录结构

```
skills/code-self-test/
  SKILL.md
  scripts/run.js
  references/test-case-template.md
  references/yaml-schema.md
  examples/api-test.yaml
  examples/form-test.yaml
```

## 输出目录规范

测试用例与报告必须放在 `test/` 下按模块分独立文件夹：

```
test/
└── equipment-submission-approval/
    ├── test-cases.yaml
    └── report-20260417-103000.md
```
