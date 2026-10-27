# 一次性的请求不出目标卡

只要求这一次的结果时，不出目标提议卡（R7-01，分支）。

```json
{
  "bots": [{ "name": "研究", "purpose": "整理行业资料" }],
  "send": { "to": "研究", "content": "帮我整理一下这周 AI 编程助手有什么新闻" },
  "expect": { "status": "succeeded", "cards": [] }
}
```
