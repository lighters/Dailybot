# 日常说法也能交办（D9、#72）

“让闲聊助手讲一个一句话的冷笑话”曾被说成找不到助手，真实模型重试了 4 次。

```json
{
  "bots": [
    {
      "name": "闲聊",
      "purpose": "陪我聊两句"
    }
  ],
  "send": {
    "to": "主助手",
    "content": "让闲聊助手讲一个一句话的冷笑话"
  },
  "expect": {
    "status": "succeeded",
    "children": [
      {
        "bot": "闲聊",
        "prompt": "讲一个一句话的冷笑话",
        "status": "succeeded"
      }
    ],
    "maxRequests": 4
  }
}
```
