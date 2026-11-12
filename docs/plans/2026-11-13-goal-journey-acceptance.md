# 同目标三期交付、来源读取阻塞与继续：验收计划

基线：main PR102 `3a1429c9`（从main101独立clone后快进）。初始只做验收；实际红灯后，协调者批准下述R12只读投影。
目的：验证现有真实产品路径能否串起同一目标的三期交付、明确修订、真实提问卡处理与结束屏障。

## 路径与口径

1. 宿主只通过已有应用服务准备Bot、一条v1资料、一个active Goal及关联的未来计划；没有Task、成果、提问卡种子。
2. 在原计划编辑页点击“现在运行一次”。本地Faux provider真实调用library_read、web_fetch后生成第1期回复；UI保存为成果。
3. 在资料页编辑为v2，合成来源变为第2期；原计划再次真实准入，保存第2期新成果，旧资料快照和第1期正文不变。
4. 从第2期Page Stage输入明确改稿。合成来源HTTP503经现有pageFetch测试接口进入真实web_fetch能力，持久工具步骤失败。
   Faux随后真实调用ask_user；原卡显示恢复选择，提问轮的succeeded不能计作交付，也不能保存成成果。
5. 从Goal“查看记录”回到实际提问卡，来源恢复后在原卡提交回答。新Task保留原goalAssignment、资料快照和文档引用，
   真实读取恢复的来源并publish_page为第2期v2。只计修订，不计第4期。
6. 来源和资料变为第3期，再从原计划运行并保存为独立第3期成果。检查三期root不同、第2期v1→v2链不可变。
7. UI二次确认结束Goal。推进受控调度时钟核无新准入；同id已准入请求重放仍返回原Task。
   不把结束后用户另开计划新意图误认为该目标的新工作，不要求historical ended marker永久禁止计划复用。

## 边界和停止条件

- 固定三期+一份修订，预计五个目标任务（3 routine、1改稿提问、1回答改稿），不因失败无界重试。
- 计划本身不提供ask_user，阻塞放在用户明确改稿的chat路径；不扩后台工具，也不强塞本机命令。
- provider是本地pi-ai Faux，工具走产品live路径，liveRequests可能记账；这不是付费模型、真实平台或业务可用性证据。
- pageFetch只允许固定`.invalid`合成域，并只向本宿主loopback fixture发请求。没有外网回落或账号授权。
- 真实产品HTTP、UI写入、调用预算、工具步骤、任务准入和持久版本都核对；不直接改数据库或调用finish伪造成果。
- 三宽1280/1920/375使用相同冻结记录核页面、卡片、归属、无横滚与原消息定位；手机尺寸不等于实体设备。
- 若Goal行只显示“已完成”而真实卡pending，先记录可见性红灯并上报，不擅自修改Goal编排/API/UI。
- 使用4566临时宿主，核精确health.instance，正常/信号/失败均只停止自己创建的child；不碰root、soak或用户数据。

## R12最小增量

- `GoalProgressRun.pendingQuestion?`只返回原有效卡的`questionId/title/prompts`；不返回答案、选项或任何推断状态。
- 仅当前目标确切冻结归属的Task，且卡的id、task、bot、group完全一致时才投影；已答、撤回、过期、取消或原消息撤回不显示。
- `QuestionService`原有效性判断提取成纯helper，原读写、错误文字及失效语义不变；Goal读取复用它，不写Task或卡。
- 原“最近运行”行使用“等你回答”和可断行的原卡说明；唯一“查看记录”仍只用原taskId回原消息。
- `question.updated`加入现有刷新订阅；轮询、目标访问隔离、读取失败撤下旧数据、原按钮DOM和焦点规则不变。
- API的Task.status保真；没有待回答事实时继续显示原状态。新增字段可选，旧DTO不需迁移。
- 没有Task/数据库迁移、调度、工具权限、授权、预算或目标编排改动；其它待处理卡型不在本次覆盖范围。

## 生产与组件证据

本节记录实施者自有分支结果；独立审阅与最新主干组合检查由协调者完成后再决定合入，未发布。

- 红灯：`/tmp/dailybot-goal-journey-actual3.log`，临时目录后缀`actual3-ugbChG`。
  六段真实协议均成立，但三个宽度的目标行仍只显示“文档修订 · 已完成”，原卡实际pending，退出1。
- 绿灯：`/tmp/dailybot-goal-journey-green.log`，临时目录后缀`green-wzYqHq`。
  六段协议通过，`gaps=[]/errors=[]`；五个真实准入Task，三期独立成果root和第2期v2链均核对。
  同内容1280/1920/375的原卡和目标行截图已本人看过；没有重复去处、名称一致，没有新增面板或按钮样式。
- 宿主停止后用Node SQLite `readOnly:true`核对：五个Task、各一条user/assistant消息、五个已settled Outbox；
  卡已answered、web_fetch一次失败四次成功、三份v1与一份v2已收录。无写库伪造。
- 调用账本`modelRequests=16/liveRequests=16`，provider全部为`faux-goal-journey`。
  这是本地Faux走产品live工具路径的计数，真实模型、付费模型与真实第三方请求均为0。
- API十五项边界与既有Question/Goal归属回归共51项通过，见`/tmp/dailybot-goal-pending-unit-final.log`。
  初始字段缺失单测红灯保存在`/tmp/dailybot-goal-pending-unit-red.log`。
- StrictMode组件四项通过，见`/tmp/dailybot-goal-pending-ui-final/goal-pending-ui.json`。
  这里明确是合成读取DTO/事件；长英文URL三个宽度截图已本人看过，不替代生产HTTP证据。
  SSE专项先进入connected的30秒轮询，再要求question.updated在5秒内清除提示并保留同一焦点按钮，避免1秒断线轮询掩盖。
- 自有clone的`pnpm check --base 3a1429c9`退出0：规则、typecheck、299文件3348测试及全部构建通过，
  日志`/tmp/dailybot-goal-pending-fullcheck-permitted.log`。首次沙箱拒绝loopback的运行不计通过。

生产HTTP场景运行真实应用与路由的测试宿主，Web读取本clone构建的`dist/web`；没有Vite替代生产页面。
组件夹具另用Vite，仅证明渲染、SSE订阅和回归。两者均无真实模型、第三方账号、真实业务资料或实体手机验收。

## 复跑命令与集成recipe

在独立clone先`pnpm build`，不与其它代理共享dist。输出必须在系统`TMPDIR`内，宿主只绑定空闲loopback端口。

```sh
~/.local/bin/pw-local --project "$PWD" info
export DAILYBOT_E2E_PLAYWRIGHT="$(~/.local/bin/pw-local --project "$PWD" module-path)"
unset DAILYBOT_E2E_CHROME
JOURNEY_OUT=$(mktemp -d "$TMPDIR/dailybot-goal-journey.XXXXXX")
DAILYBOT_GOAL_JOURNEY_PORT=4566 ~/.local/bin/pw-local --project "$PWD" node \
  scripts/e2e/e2e-goal-journey.mjs "$JOURNEY_OUT"
PENDING_UI_OUT=$(mktemp -d "$TMPDIR/dailybot-goal-pending-ui.XXXXXX")
~/.local/bin/pw-local --project "$PWD" node scripts/e2e/e2e-goal-pending-ui.mjs "$PENDING_UI_OUT"
pnpm exec vitest run tests/goal-pending-question.test.ts
pnpm check --base 3a1429c9
```

协调者在共享runner添加以下两条recipe；本增量不写共享runner。journey自己经真实服务seed合法Bot/资料/Goal/计划，
不另设任务种子；组件不seed持久数据。`DAILYBOT_GOAL_JOURNEY_PORT`专供其自有宿主，避免误用现有服务。

```ts
'e2e-goal-journey.mjs': { selfHosted: true, noSeed: true, outOnly: true },
'e2e-goal-pending-ui.mjs': { selfHosted: true, noSeed: true, outOnly: true },
```
