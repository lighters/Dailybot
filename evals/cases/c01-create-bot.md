# 说一句话就建好助手

产品行为：Bot 由用户按需创建，名称或职责即可开始。

```json
{
  "send": {
    "to": "主助手",
    "content": "创建一个会议助手，负责准备会议和整理纪要"
  },
  "expect": {
    "status": "succeeded",
    "createdBot": "会议助手",
    "children": []
  }
}
```
