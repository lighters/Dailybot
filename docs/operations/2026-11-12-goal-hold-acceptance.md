# 目标暂停屏障验收

日期：2026-11-12。基线：`bb137ed694d61a2aef0e741cc5a561c17008afa2`。
分支：`codex/goal-hold-20261112`；状态：已基于e9d72020完成主干组合验收与独立审阅，准备GitHub提交；未部署或发布。

## 行为与兼容性

计划仍受其当前关联的暂停目标控制时，首次手动运行返回 409，并在原计划页说明原因。
守卫位于已有幂等准入事务内：已经准入的旧请求重放返回原任务；拒绝不创建任务、聊天、Outbox 或请求结果。
判断同时要求计划暂停、目标暂停、Bot 一致及当前关联仍在。显式暂停/恢复单计划解除目标暂停归属的既有规则保留；
名称/内容/时间编辑不解除。解除关联、缺失目标、已完成/结束目标的旧标记不能阻止独立运行或新目标复用。

没有存储字段、数据库版本、依赖、模型设置或预算变化；不需要迁移或自动备份。回退代码恢复旧行为，数据无需回写。
备份仍按 runbook 停宿主后复制完整数据目录。本轮不包含冻结任务目标归属、成果版本归属或完整 R7-01 验收。

## 红绿证据

- 新增测试先运行在未修复代码上：`pnpm test tests/goal-hold.test.ts tests/goals-recovery.test.ts`，18 项中 8 项失败。
  HTTP 实际返回 202 而非 409；编辑计划后仍准入；link/pause 提交后的 SIGKILL 恢复也新增了任务和 `lastTaskId`。
- 加入守卫后：`pnpm test tests/goal-hold.test.ts tests/goals.test.ts tests/goals-recovery.test.ts tests/routine-run-now.test.ts tests/routine-admission.test.ts`，5 文件 57 项通过。
- SIGKILL 复用原 worker 的 link/pause/resume 三个真实提交边界，前两项重新打开后手动运行返回 409、任务和 Outbox 仍为零。
  恢复目标的原第三项继续通过。没有用 close/reopen 替代强杀。
- 首次完整检查在沙箱中遇到本机 `listen EPERM`；该次不能算完整通过，后续使用已授权的本地测试权限重跑。
- 授权本地测试权限后，`pnpm check --base bb137ed694d61a2aef0e741cc5a561c17008afa2` 完整通过：
  295 文件、3290 测试；代码规则、typecheck、服务端/Web 构建和 Electron 构建通过。日志：`/tmp/dailybot-goal-hold-check.log`。
  被沙箱拒绝的重复检查已核对自身进程树后停止，没有停止用户宿主或其他工作树进程。

## 运行与界面验收

使用合成 Faux 数据、受管 Chromium、4510 临时宿主，不接真实模型或用户数据。
页面沿用目标、助手详情及聊天既有入口，未新增控件、页签或面板；错误通过既有计划页错误区呈现。

| 脚本 | 最终结果 | 隔离证据目录（系统临时目录下） |
|---|---|---|
| `e2e-goal-hold.mjs` | 1280 / 1920 / 375 均先返回 409、无新任务；继续目标后各准入一个成功 Faux 任务与唯一原聊天回复；无横向溢出、页面错误 | `dailybot-e2e-HtFRPZ/out` |
| `e2e-goals.mjs` | 最终退出 0，原三分组、关联、暂停/继续、结束确认与焦点通过 | `dailybot-e2e-lPt3rg/out` |
| `e2e-ia.mjs` | 最终退出 0，三个尺寸入口清单通过 | `dailybot-e2e-ozHqkz/out` |
| `e2e-sweep.mjs` | 最终退出 0，全界面三宽巡检通过 | `dailybot-e2e-IJR5zc/out` |

完整证据根目录：`/var/folders/2m/jj1m_pw93g56yqgx0xj6yvzm0000gn/T/`。
命令均通过 `pnpm e2e <脚本> --keep` 在独立宿主运行，设置 `DAILYBOT_E2E_PORT=4510`，Playwright 和 Chromium 路径来自
`~/.local/bin/pw-local --project /tmp/dailybot-goal-hold-20261112 info`。
专项以有截止时间的后端任务轮询确认真实持久成功，再核对原聊天唯一回复；不会把提交成功或流式文字当成执行完成。

实施代理已逐张查看最终 1280 / 1920 / 375 的暂停拒绝与原聊天结果六张整屏图，结论：

- 没有新增两个控件通往同一去处；运行结果仍从现有计划行打开，继续目标仍走原目标页。
- 控件名称与打开的内容一致，暂停原因说明继续目标或明确恢复单个计划。
- 同屏沿用已有面板、按钮、表单和错误样式，没有第二套样式；375 文字正常换行且无整页横向溢出。

独立代码审阅：根代理确认 `memory_fix_review` 已只读通过，重点核对幂等、四条件及历史接管。
最终合并树验证和界面交付审阅仍由根代理统一完成。

专项脚本首次暴露了两项取证问题：新脚本的宽泛计划选择器同时命中责任摘要，收窄为实际计划按钮；
既有 `e2e-goals` 的 `innerText` 受布局折行影响，在“不能撤销”前多一个换行，改读 `textContent`，
保持原有完整文案精确断言；没有更改产品样式或放宽入口清单门槛。两项均已修正并按上表重跑。
新增专项还修正了异步浏览器谓词提前返回、带时间的聊天标签精确匹配，以及手机先关闭覆盖面板再打开侧栏的取证路径；
最终以 `goal-hold-e2e.json` 的三宽成功任务和空 `failures` 为准，之前失败的轮次未计入通过。

## 交付限制

此工作树保持原基线，不合并第一轮之后的主干、不暂存或提交。根代理将在第一轮合入后的干净集成树应用变更，
手工保留双方 runner/文档索引，再独立审阅并重新执行完整检查和 E2E。这里的通过证据不能替代合并树验证。


## 协调者主干集成复验

在已合入第一轮的`e9d72020`干净副本应用本轮补丁，保留双方索引、runner和经验记录；
仅两个文档增量冲突，均保留两轮内容。产品源码无额外改动。
`pnpm check --base e9d72020`完整通过（295文件/3290测试）。组合代码的goal-hold、goals、IA、sweep均退出0，
最终78项sweep记录无布局或控制台问题。

协调者另用原5场景探针验证：仍受paused目标控制时409，Task/Outbox均0；显式接管、历史复用与解除关联均允许。
未参与实现的代理再次只读审阅事务/幂等/历史标记/强杀设计通过；协调者亲看三宽拒绝与恢复后回复整屏，
无新增重复去处、名称错配或第二套样式。所有调用为临时宿主/Faux；没有真实模型或用户数据操作。

[持久状态与界面结果](../../outputs/goal-hold-20261112/goal-hold-e2e.json) ·
[1280拒绝](../../outputs/goal-hold-20261112/goal-hold-refused-1280.png) ·
[1920恢复后回复](../../outputs/goal-hold-20261112/goal-hold-result-1920.png) ·
[375拒绝](../../outputs/goal-hold-20261112/goal-hold-refused-375.png)。

GitHub提交/PR状态以实际读回为准；未据此安装或发布客户端。组合验收日志保留于
`/tmp/dailybot-goal-hold-integrated-check.log`和`/tmp/dailybot-goal-hold-integrated-e2e.log`。
