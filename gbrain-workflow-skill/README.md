# gbrain-workflow

gbrain-workflow 插件，包含 skill：`gbrain-workflow`（调用名 `gbrain-workflow:gbrain-workflow`）。

gbrain 知识管理与 AGENTS.md 集成工作流：开发前自动查询规范，开发后自动沉淀经验，让踩坑与约定长期留存。

## 安装

```bash
/plugin marketplace add mazhenxiao/isoftstone-skills
/plugin install gbrain-workflow@isoftstone-skills
```

依赖：已配置 gbrain MCP 工具（`put_page` / `get_page` / `query` / `search` / `add_tag` / `list_pages`）；gbrain 不可达时自动跳过，不阻塞开发。

## 调用

通过 AGENTS.md 规则自动触发，无需手动调用；也可说"查规范""存入知识库""经验沉淀""gbrain"。

## 页面结构

```
rules/          — 开发规范（comp-{name} 组件、api-{module} 接口、coding-{topic} 编码规范）
experiences/    — 踩坑经验（{module}-{issue}）
projects/       — 项目上下文（{module-name}）
```

## 工作流程

| 时机 | 动作 |
|------|------|
| 开发前（开始新任务、使用组件、调用接口） | `query` 搜索 `rules/`，命中则 `get_page` 读取并应用 |
| 开发后（修 bug、接口联调完成、组件踩坑） | 按模板组织问题/原因/解决方案，`put_page` 写入并 `add_tag` |
| 会话结束前 | 回顾本次会话，补齐应沉淀的规范与经验 |

## 安全边界

- 查询规范、新建页面自动执行
- 覆盖已有页面、批量操作（>3 页）需用户确认
- 禁止自动删除页面
- gbrain 不可达时跳过；写入失败重试 1 次后提示手动处理
