# Page、技能与资料草稿回归维护

日期：2026-11-13。集成文档基线 main109 `ea85aadf228291b74f3992cb17d3583c3226dbd6`。
本轮先强化四份保存与版本 E2E，整批回归另修当前导航与等待，不改产品能力、`src/`、`web/`、API或保存协议。
最终13份脚本完整检查302文件/3364项通过；明确清单的50项重新批跑全部通过，退出0。
没有安装或发布客户端；不能把本记录写成 `pnpm e2e --all` 全部通过。

## 为什么维护

- 旧 `e2e-results.mjs` 在已移除的 `.deliverable-card` 超时，协调者目录 `dailybot-e2e-3apU0b`、
  producer 独立目录 `dailybot-e2e-OZHVSX` 都保留红灯。这是旧测试与当前 Page/Stage 交互漂移，未据此修改产品。
- 三份技能/资料草稿脚本原样都退出 0，但停止临时宿主后只读 SQLite 发现技能任务仍为 `running`。
  原脚本仅等到任务出现，不能证明执行成功；其他输出字段也有“记录了但未断言”的缺口。
  原样审计在 `/tmp/dailybot-skills-e2e-baseline-audit.json`，没有将过早停止宿主归为产品执行故障。

## 保留的真实路径与新增门槛

| 脚本 | 用户原路径与硬断言 |
|---|---|
| `e2e-results.mjs` | 候选不计保存；真实 UI 历史中保存 200，再打开 PageStage/单一原 composer 与 PageCompanion；显式 pageReference 发出 202，得到同 root v2。核 sourceTask、作者、版本与 previousId、旧正文/原回复/资料快照不变、仅一个新 Task 及一对消息；v2 发布仍不自动收藏。三宽均核真实 HTTP 搜索命中/不命中。 |
| `e2e-skills.mjs` | 真实 UI 保存技能 201 不等于启用；启用 200、保存指定技能计划 201、发送 202 分别核回执。动态等 actualTask 终态并要求 succeeded，全文冻结技能 id/v1/名称/适用场景/正文；技能、启用、计划唯一，版本历史与持久绑定正确。 |
| `e2e-skill-draft.mjs` | 草稿原确认按钮 200 后才有技能；SKILL.md 导入只填表，保存 201 才产生第二个技能。精确字段、各自 v1、唯一 id/版本历史；保存不启用任何助手技能、不创建计划。 |
| `e2e-library-draft.mjs` | 原预览可聚焦、正文完整；确认 200 前资料为 0，确认后唯一资料的 owner/标题/正文/v1 精确。手机重载仍是原 confirmed 卡与同一资料，不出现再次保存按钮，不重复创建。 |

四份均保留原有合成 UI 路径，不通过 Node POST 或数据库写入代替用户保存。
Node 产品访问只有只读 HTTP；额外数据库复核在各自宿主停止后以 `readOnly:true` 打开。
正常 HTTP 状态必须逐项符合真实协议，不用“按钮消失”代替保存成功。
用持久终态和 UI 条件动态等待；失败非零，`finally` 留下报告并关闭自己的 browser/context。
使用 pw-local 的 managed Chromium、新上下文和临时 Faux 宿主，不读取日常浏览器、真实账号或剪贴板。

## 分开记录的实际证据

| 证据 | 实际结果 | 范围 |
|---|---|---|
| results producer | `dailybot-e2e-kSupMj/out/results-e2e-20261018.json`：65 断言、errors 为空、退出 0 | 独立 main106 构建；1280×720、1920×1080、375×812，六张保存/Stage v2 原图已亲看 |
| 三脚本原样审计 | 原样均退出 0；`dailybot-e2e-vkOzvU` 的新技能 Task 仍 running | 这是被修正的验收漏洞，不计为成功执行 |
| skills 强化正例 | `dailybot-e2e-0Z3ZiU`：退出 0；停止后 RO 核原 Task succeeded、Outbox settled、完整 v1 快照和唯一技能/计划 | 独立 main107 构建 |
| draft 强化正例 | `dailybot-e2e-aaBFHN`：两个精确 v1 技能、无启用/计划；`dailybot-e2e-xniWxu`：唯一 v1 资料，原正文一致；均退出 0 | 停止后的 RO 核验另存；保留原 1280 及原有 375 视图，不冒称三脚本新增完整三宽 |
| 合成负例 | `/tmp/dailybot-skills-e2e-negative-proof.json`：预期空列表被纯合成 fixture 破坏，脚本退出 1、JSON 错误报告留存 | 未访问产品宿主、未模拟产品写成功；只证明失败传播，不能替代上方真实 UI 正例 |
| 工程检查 | 四脚本 node 语法、相应增量代码规则、diff 与精确补丁 apply/readback 通过；原各自独立 build 通过 | 不是最终组合 fullcheck 的替代结果 |

完整临时目录以系统 TMPDIR 为根。冻结哈希、准确证据路径和命令见
[精简凭证](../../outputs/e2e-maintenance-20261113/verification.json)。
原 producer 交付分别是 `/tmp/dailybot-results-e2e-handoff.json` 与
`/tmp/dailybot-skills-e2e-strengthened-handoff.json`；三脚本 RO 正例见
`/tmp/dailybot-skills-e2e-final-readonly.json`。这些是隔离验收资料，不是生产业务数据。

以上四份保存用例新增任务为 Faux simulation。其中 results 原seed有一条 synthetic-provider 账本；新增live账本为0，
不能把原 `liveRequests=1` 或预算预留当成真实模型成功。未调用真实/付费模型、第三方账号或实体手机。

## 协调者最终组合

- 本记录随本次测试维护提交；对应提交与PR以GitHub关联记录为准。
- `/tmp/dailybot-final-gates-check.log`：退出0，302文件/3364测试，规则、类型、服务端/Web与Electron构建通过。
- `/tmp/dailybot-final-gates-50.log`：明确清单50项全部退出0，清单、逐场目录与日志哈希写入凭证；没有运行`--all`。
- 隔离Electron renderer五项实际标题与截图独审通过；只验证渲染器，未安装客户端。
- 13份最终MJS经独立只读审阅，协调者已逐行核对暂存代码；产品源、runner、seed与权限未变。
- 四小时正式runner及独立审计已通过，冻结后端载荷证据单列；30分钟UI属于独立长稳验收，不从本轮测试推导。

仅测试脚本变化，无持久字段、迁移或数据转换；回退只影响验收脚本，不改变产品中已保存的内容。
不新增 SIGKILL 演练或 Design/路线图功能要求；最终验收不能替代真实来源、外部审批、跨网络、合盖或 24×7 运行证明。

## 整批回归发现的验收漂移

首次50项为39通过、11失败，原始日志保留。修正范围仍是测试，产品界面没有补回旧入口。

- 三项启动环境缺少显式受管Chromium路径；按pw-local info核对二进制后重跑。
- 手机侧栏隐藏后的可见导航等待、共用记忆名称、Magpie目录、目标聊天入口与单面板导航按当前UI修订。
- 手机首击用例过去可能选中旧种子回复；现绑定本次POST202的Task ID，先验证普通文本工具栏，再核同Task保存成果。
- 设置分区点击等真实标题与焦点到位；手机列表按既有模态合同屏蔽页面快捷键，Escape关闭后再验搜索。
- 首次失败、脚本哈希与复验目录以最终凭证为准；合成网关的live记账不等于真实或付费模型。

最终检查在另一隔离树运行。长稳测试的30分钟UI载荷保持原183文件，未重建其目录。
