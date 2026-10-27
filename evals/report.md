# 评测报告（Faux）

- 时间：2026-10-27T14:24:47.203Z · 提交：`45168134` · 模型：Faux（离线模拟，不代表真实模型的表现）
- 结果：通过 10，失败 0，Faux 不覆盖 11

| 用例 | 场景 | 结论 | 请求 | 说明 |
| --- | --- | --- | --- | --- |
| a01-local-command | 本机命令：只读命令先确认 | — Faux 不覆盖 | — | Faux 不会提出 run_command；需要真实模型，见真实验收 A1。 |
| a02-install-denied | 本机命令：安装命令被拒绝 | — Faux 不覆盖 | — | Faux 不会提出安装命令；需要真实模型，见 A2。 |
| a03-plain-chat | 普通聊天不交办、不多花请求 | ✅ 通过 | 2 |  |
| a04-web-research | 联网研究带来源 | — Faux 不覆盖 | — | Faux 不会联网；需要真实模型与搜索服务，见 A4。 |
| a05-fallback | 失效候选被跳过 | — Faux 不覆盖 | — | 需要真实的模型连接与一个失效密钥，见 A5。 |
| a06-question-card | 信息不足时先出提问卡 | — Faux 不覆盖 | — | Faux 不会调用提问工具；需要真实模型，见 A6。 |
| a07-memory-card | 回答后提议记住偏好 | — Faux 不覆盖 | — | Faux 不会提议记忆；需要真实模型，见 A7。 |
| a08-two-handoff-memo | 一句话交给两位助手，纪要人人一份（D1、D5、#66） | ✅ 通过 | 4 |  |
| a08b-comma-lead-in | 逗号后的“纪要如下：”也是材料（#66） | ✅ 通过 | 4 |  |
| a09-partial-failure | 一位助手做不到时如实汇总 | — Faux 不覆盖 | — | 需要真实模型在子任务里失败或受限，见 A9。 |
| a10-skill | 按技能出晨报 | — Faux 不覆盖 | — | Faux 不读取技能；需要真实模型，见 A10。 |
| a11-search-service | 真实搜索服务 | — Faux 不覆盖 | — | 需要真实搜索服务，见 A11。 |
| a12-shared-memory-card | 让所有助手都记住一件事 | ✅ 通过 | 2 |  |
| a13-plain-remember | 普通的“记住”只给这个助手 | ✅ 通过 | 2 |  |
| a14-profile-change | 纠正做法后提议修改职责 | — Faux 不覆盖 | — | Faux 不会调用 propose_profile_change；需要真实模型，看是否只在“以后……”时提议、是否写完整职责。 |
| a15-digest-card | 整理动态时出动态卡 | — Faux 不覆盖 | — | Faux 不会调用 publish_digest；需要真实模型，看来源是否可点、未核实是否如实标注、回复是否不重抄条目。 |
| c01-create-bot | 说一句话就建好助手 | ✅ 通过 | 2 |  |
| c02-routine | 说一句话就建好计划 | ✅ 通过 | 2 |  |
| c03-digest-plan | 说一句话就建好每天的动态计划 | ✅ 通过 | 2 |  |
| d09-plain-verb | 日常说法也能交办（D9、#72） | ✅ 通过 | 3 |  |
| d10-long-handoff | 超过 500 字的交办照常执行（#67） | ✅ 通过 | 4 |  |
