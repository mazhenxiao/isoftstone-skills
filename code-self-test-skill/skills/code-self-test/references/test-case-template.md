# 测试用例模板

## 基础结构

```yaml
name: "模块自测名称"
baseUrl: "http://localhost:5173"
auth:
  mode: "auto"  # manual | auto
  loginUrl: "/api/login"
  credentials:
    username: "${ENV:TEST_USER}"
    password: "${ENV:TEST_PASSWORD}"

tests:
  - name: "API 接口测试示例"
    engine: "lightpanda"
    url: "/api/xxx/list"
    method: "POST"
    headers:
      Content-Type: "application/json"
    body:
      current: 1
      size: 10
    assertions:
      - type: "status"
        equals: 200
      - type: "json"
        path: "code"
        equals: 0

  - name: "页面交互测试示例"
    engine: "chrome"
    url: "/xxx/page"
    actions:
      - type: "wait"
        selector: ".ant-form"
        timeout: 5000
      - type: "fill"
        selector: "#proName"
        value: "测试项目"
      - type: "select"
        selector: "#format"
        value: "1"
      - type: "click"
        selector: "button[type=submit]"
      - type: "wait"
        selector: ".ant-message-success"
        timeout: 10000
      - type: "screenshot"
        name: "submit-success"
    assertions:
      - type: "visible"
        selector: ".ant-message-success"
```

## 变量替换

支持 `${ENV:VAR_NAME}` 语法从环境变量读取值。
