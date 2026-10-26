# 纠正做法后提议修改职责

用户说“以后周报先写结论”，助手调用 propose_profile_change 出职责修改提议卡；只说“这次”时不出卡（2026-10-26，R4-06）。

```json
{
  "faux": "Faux 不会调用 propose_profile_change；需要真实模型，看是否只在“以后……”时提议、是否写完整职责。",
  "bots": [{ "name": "周报", "purpose": "整理每周项目周报" }],
  "send": { "to": "周报", "content": "以后周报先写结论，再列细节" },
  "expect": {}
}
```
