# E2E债务第二批：登记与真实回执加固

日期2026-11-14；基线 `1cf5f80acd74ccc1261861337b3100f470334803`。
主控Astra经Rex分配agy两条独立任务，主目录保持干净；只改E2E脚本、runner登记和说明，生产src/web/desktop无改动。

## 交付与依据

- [首次打开/技能编辑](2026-11-14-e2e-entry-skills.md)：首屏旧skip按钮已删除，基线实跑退出1；
  改为当前设置模型服务/添加服务/返回旅程。技能基线原本通过，本轮强化409、可见错误和双侧草稿/版本事实。
- [单聊/群聊丢回执](2026-11-14-e2e-lost-receipts.md)：基线两者原本通过，本轮改用requestId/taskId与真实HTTP回执，
  保留附件快照、唯一Task/用户消息、改写后的旧消息不准入；不主动补填草稿冒充同一请求。
- runner登记4项：first-run/skill-editor使用空宿主和outOnly，两个丢回执使用默认seed；现为85/118，仍有33项未登记。
- 不新增依赖，不缩短恢复/超时保护窗口，不借测试维护改模型准入或产品信息架构。

## 验证

| 项目 | 实际结果 |
| --- | --- |
| 原始四脚本加临时recipe | first-run=1；其余3项=0。不是4个生产缺陷 |
| 更新后四专项 | 全部退出0，first-run三宽、其他三个单宽原范围 |
| 负例1：群runs恢复旧slice | exit1，新增taskId与原lost Task不符；注入已恢复 |
| 负例2：技能真实冲突回包状态改200 | exit1，200不等409；注入已恢复 |
| `TMPDIR=/tmp pnpm check --base 1cf5f80a` | exit0，304文件/3383测试、typecheck、server/Web/desktop构建 |
| 最终组合：四专项 + e2e-bot-context + e2e-group-read | 6项全部退出0，端口4513、隔离临时宿主 |
| 独立审阅 | 首轮发现group倒序slice误绿及清理容错缺口；修复为ID集合差/精确id断言和finally逐资源清理后，最终Approve |

主控逐行复核diff、实际回执JSON及首屏1280/1920/375、技能冲突截图。
没有新入口或界面修改，不以浏览器截图代替实体手机/真实模型验收。
两丢回执脚本移除8处固定waitForTimeout，字面总值14.1秒；改为有界状态轮询，未声称总耗时等量下降或长期无flaky。
没有运行全部85项E2E，不能称`pnpm e2e --all`全部通过。

本机证据在 `Dailybot-e2e-debt-20261114-0935/evidence/`：baseline-results.json、four-final.log、
negative-results.json、final-check.log、final-regression.log、review.log和review-final.log。
各场景JSON保留在对应日志列出的临时目录，完整运行数据不提交。

## 后续队列

剩余33项按证据逐一处理：优先计划运行历史、连续失败/交办队列等现行场景，
以及已迁移到Page的旧成果动作脚本；权限连接器、特殊宿主和恢复脚本保持独立合同，不靠删脚本清零。
本轮无数据迁移，revert对应测试提交即可回滚；未发布或更换正式客户端、用户数据、模型账号和预算。
