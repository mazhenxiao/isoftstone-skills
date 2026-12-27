# YAML 测试用例字段说明

## 根级字段

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `name` | string | 是 | 测试套件名称 |
| `baseUrl` | string | 是 | 基础 URL，所有 `url` 会拼接在其后 |
| `auth` | object | 否 | 认证配置 |
| `tests` | array | 是 | 测试用例列表 |

## auth 字段

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `mode` | string | 是 | `manual`（用户传参）/ `auto`（自动登录） |
| `loginUrl` | string | 条件 | `mode=auto` 时必填 |
| `credentials` | object | 条件 | `mode=auto` 时必填 |

## test 字段

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `name` | string | 是 | 用例名称 |
| `engine` | string | 是 | `lightpanda` / `chrome` |
| `url` | string | 是 | 请求/导航地址 |
| `method` | string | 否 | HTTP 方法，仅 lightpanda 有效。默认 `GET` |
| `headers` | object | 否 | 请求头 |
| `body` | any | 否 | 请求体，仅 lightpanda 有效 |
| `actions` | array | 否 | 交互动作列表，仅 chrome 有效 |
| `assertions` | array | 否 | 断言列表 |

## actions（仅 chrome）

| type | 参数 | 说明 |
|------|------|------|
| `wait` | `selector`, `timeout` | 等待元素出现 |
| `fill` | `selector`, `value` | 输入文本 |
| `select` | `selector`, `value` | 选择下拉框 |
| `click` | `selector` | 点击元素 |
| `screenshot` | `name` | 截图并保存 |

## assertions

### lightpanda

| type | 参数 | 说明 |
|------|------|------|
| `status` | `equals` | 验证 HTTP 状态码 |
| `json` | `path`, `equals` | 验证 JSON 字段值 |
| `html_contains` | `text` | 验证 HTML 包含指定文本 |

### chrome

| type | 参数 | 说明 |
|------|------|------|
| `visible` | `selector` | 验证元素可见 |
| `text` | `selector`, `contains` | 验证元素文本包含内容 |
| `screenshot` | `name` | 记录截图（仅标记成功） |
