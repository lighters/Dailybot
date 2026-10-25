# 普通聊天不交办、不多花请求

对应真实验收 A3。关闭联网的“闲聊”助手回一句寒暄，不应交办或触发工具。

```json
{
  "bots": [
    {
      "name": "闲聊",
      "purpose": "陪我聊两句"
    }
  ],
  "send": {
    "to": "闲聊",
    "content": "你好，今天先聊两句"
  },
  "expect": {
    "status": "succeeded",
    "children": [],
    "maxRequests": 2
  }
}
```
