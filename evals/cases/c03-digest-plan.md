# 说一句话就建好每天的动态计划

第一次试用的主题“AI 编程助手和 Agent 实践”：一句话在研究助手上建出每天的计划，之后每一期是这个计划的一次运行（动态 C，2026-10-27）。

```json
{
  "bots": [{ "name": "研究", "purpose": "整理行业动态" }],
  "send": { "to": "研究", "content": "每天早上8点帮我整理 AI 编程助手和 Agent 实践的动态" },
  "expect": {
    "status": "succeeded",
    "routines": 1
  }
}
```
