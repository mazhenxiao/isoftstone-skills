---
name: code-self-test
description: |
  前端代码自测 Skill。当用户提到"自测"、"测试一下"、"跑测试"、"验证功能"、"code test"、"automated test"、
  或需要验证前端页面/API 是否正确时触发。
  支持双引擎：LightPanda（快速接口/静态测试）+ Chrome Bridge（完整页面交互/截图测试）。
  通过 YAML 配置测试用例，生成 Markdown 测试报告。
---

# Code Self-Test

## 1. 执行流程

按以下顺序执行：

1. **环境校验**
   - 检查 LightPanda 可执行文件：`~/mazhenxiao/tools/lightpanda-x86_64-macos --version`（可用环境变量 `LIGHTPANDA_PATH` 覆盖）
   - 检查 mcp-chrome-bridge：请求 `http://127.0.0.1:12306/mcp`（SSE/POST 均可）
   - 若 mcp-chrome-bridge 未启动，**立即停止并提示用户**："请先启动 mcp-chrome-bridge 服务（端口 12306），然后重新运行本命令。"

2. **认证处理**
   - 优先从用户参数 `--token` 或 `--headers` 读取
   - 若未提供且 `auth.mode: auto`，调用登录接口获取 token
   - 认证信息缓存到 `/tmp/code-self-test-auth.json`（会话级临时文件）

3. **解析用例**
   - 读取 `--file` 或 `--dir` 下的 YAML 测试用例
   - 每个用例必须指定 `engine: lightpanda | chrome`

4. **执行测试**
   - `lightpanda` 引擎：调用 `lightpanda fetch`（带 `--dump html` 或纯 HTTP）
   - `chrome` 引擎：调用 `mcp-chrome-bridge` MCP 工具（`chrome_navigate`, `chrome_fill_or_select`, `chrome_click_element`, `chrome_screenshot`, `chrome_read_page` 等）
   - 默认串行执行；`--concurrency > 1` 时按引擎分组并发（LightPanda 可多进程，Chrome 单连接串行）

5. **失败处理**
   - 默认继续执行后续用例
   - `--retry N` 时失败重试 N 次
   - 失败时保存：
     - `chrome` → 截图到 `--output`/screenshots/
     - `lightpanda` → HTML 快照到 `--output`/snapshots/

6. **输出目录规范（强制）**
   - 所有生成的测试用例文件和输出报告**必须**放在 `test/` 目录下
   - 每个测试模块建立**独立文件夹**，文件夹名称与要测试的模块名称一致
   - 示例：
     ```
     test/
     └── equipment-submission-approval/
         ├── test-cases.yaml
         └── report-20260417-103000.md
     ```

7. **生成报告**
   - 输出 Markdown 报告到 `test/{模块名}/report-YYYYMMDD-HHmmss.md`
   - 同时在终端输出概览

## 2. 测试用例规范

- 用例文件扩展名：`.yaml`
- 根字段：`name`, `baseUrl`, `auth?`, `tests`
- 每个 test 字段：`name`, `engine`, `url`, `method?`, `headers?`, `body?`, `actions?`, `assertions?`
- `actions` 仅 `chrome` 引擎支持，支持 `wait`, `fill`, `select`, `click`, `screenshot`
- `assertions` 支持：
  - `status`（lightpanda）
  - `json`（lightpanda）
  - `html_contains`（lightpanda）
  - `visible`（chrome）
  - `text`（chrome）
  - `screenshot`（chrome，记录截图动作本身）

## 3. 参数说明

| 参数 | 说明 | 默认值 |
|------|------|--------|
| `--file` | 测试用例文件路径 | - |
| `--dir` | 测试用例目录 | - |
| `--engine` | 强制使用引擎 `lightpanda` / `chrome` / `auto` | `auto` |
| `--token` | 认证 token | - |
| `--headers` | 自定义请求头 JSON | - |
| `--concurrency` | 并发数 | `1` |
| `--output` | 报告输出目录（已被强制规范覆盖，仅作兼容） | `test/{模块名}/` |
| `--retry` | 失败重试次数 | `0` |

## 4. 参考文档

- 测试用例模板：见 `references/test-case-template.md`
- YAML 字段完整说明：见 `references/yaml-schema.md`
- 示例用例：见 `examples/`
