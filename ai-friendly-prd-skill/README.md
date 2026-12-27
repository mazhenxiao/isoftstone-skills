# ai-friendly-prd

ai-friendly-prd 插件，包含 skill：`ai-friendly-prd`（调用名 `ai-friendly-prd:ai-friendly-prd`）。

将需求分解结果转化为适合 AI Coding 的结构化产品文档（PRD）：数据模型用 YAML/JSON 定义、状态机覆盖完整流转、接口契约含入参/出参/错误码、验收标准统一使用 Given-When-Then 格式，可直接转化为测试用例。

## 安装

```bash
/plugin marketplace add mazhenxiao/isoftstone-skills
/plugin install ai-friendly-prd@isoftstone-skills
```

依赖：无额外依赖。

## 调用

```
/ai-friendly-prd:ai-friendly-prd
```

或直接表达"写 PRD""生成 PRD""产品文档""需求文档""技术 PRD"，命中触发词自动进入。

## 输入

| 参数 | 必填 | 说明 |
|------|:---:|------|
| 需求分解结果 `decomposition` | 是 | 用户故事、功能点、依赖关系（Markdown 或 YAML） |
| 技术栈 `tech_stack` | 否 | 如 `Vue3+TypeScript+Node.js`；未提供时不输出技术建议 |

## 文档结构

标准 PRD 模板覆盖 9 章：背景与目标、功能清单、用户旅程（主流程/分支/异常）、页面与模块详细说明、数据模型（实体关系图、实体定义、状态机）、接口契约、验收标准（功能/性能/兼容性）、边界与异常、附录（术语表、参考资料、变更记录）。

## AI 友好特性

- 结构化优先：表格、YAML、状态机替代大段自然语言描述
- 可追溯：功能编号（F-001）、接口错误码表、验收用例编号统一
- 可直接执行：验收标准为 Given-When-Then，状态机与数据模型可直接落到代码与校验脚本
