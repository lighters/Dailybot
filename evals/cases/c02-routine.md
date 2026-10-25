# 说一句话就建好计划

“每天早上9点…”在当前助手上建一个计划。

```json
{
  "bots": [
    {
      "name": "晨会",
      "purpose": "准备会议资料"
    }
  ],
  "send": {
    "to": "晨会",
    "content": "每天早上9点帮我准备会议资料"
  },
  "expect": {
    "status": "succeeded",
    "routines": 1
  }
}
```
