# 助手详情读取状态与错误归属

基线：main104 `92b3ace101080c4bbfb10a2dbd4f74b601beb6e1`，BotDetails `697e044b`。
目标：原详情页读取失败不继续宣称加载或成功空；恢复只清自己的读错，保留操作/能力与App独立警告。
不改API、存储、Task、调度、模型、预算、权限、入口、请求id或自动重发。

## 合同

- 当前Bot及被接受读取序号下区分loading、ready、unavailable。没有成功快照时不显示0/空态。
- 同Bot旧成功快照可留，标明上次读取、可能未更新；保留原计划行、开关DOM和键盘焦点。
- accepted200才清自己的readError；旧成功/旧失败、切Bot和ABA不能清新错误或覆盖新状态。
- 一个现有局部错误位置呈现自身readError与原操作/能力错误，复用唯一“重新加载”。
- 读错不能经共用refresh变成“写入失败”；真实POST失败仍失败，POST成功后附带GET失败只影响读取。
  协调者已明确批准该窄refresh返回合同；不改body、请求id、POST重发、准入或原成功关闭点。
- 沿用现有SSE、reset及30秒连接/1秒断线轮询，不扩错误队列或改变busy调度。
- 同一详情无data时，记忆/电脑子页及其概览说明也显示未知；不把undefined记忆变成空数组。
  有data时原MemorySection、草稿、控件与权限不变，不修改MemorySection源。

## 红绿步骤

1. 固化真实HTTP/生产dist三宽E2E：首pending/503与200恢复、同Bot旧快照、实际409操作错误保留、AB/ABA与迟到响应。
2. 真实UI保存记忆后故障GET：核实际PATCH一次、持久revision/content、表单收起及只读错误，无自动重发。
3. 最小修改BotDetails状态与读取边界；检查全部readDetails/refresh调用者。
4. 组件StrictMode补接受序号/cleanup与聚焦DOM回归；明确组件夹具不替代产品HTTP。
5. 相关测试、typecheck/build/fullcheck；IA/sweep及同内容1280/1920/375截图本人核对。
6. 冻结source increment、测试包和凭证交独立只读审阅；root完成最新主干组合后再决定合入。

## 限制

本地临时数据、Faux、managed Chromium；无真实模型、第三方账号或业务资料，375尺寸不等于实体手机。
LibraryPanel仅加可选readState供助手详情资料子页使用，其他消费者默认不变；不传空数组伪造空态，保留添加/导入。
所有计划均未来运行，Task与模型请求应为0；当前只做分支实现，不提交、推送或发布。

## 读取调用者与写入边界

`readDetails`在接受Bot/序号内更新状态并resolve；SSE、reset、轮询不再把同一读错写入操作error。
`refresh`仅在详情成功被接受后读取能力，能力读取失败在原error显示并resolve，详情成功不清它。
`mutate`的真实业务失败/未知回执仍返回false；操作body、版本、请求id与原成功关闭点保持原样。
计划保存/开关/手动运行、删除后保鲜、记忆增改删与Library的onRefresh都核过此边界，不重发POST。
详情GET一直pending时，原await/busy时长仍可能等待；本轮不搭通用ACK框架或修改执行策略。

## 实施者实际结果

- 未改生产前的完整红灯：`/tmp/dailybot-botdetails-red-final.log`，15场景、15项行为断言失败、errors空。
  覆盖错误加载态、HTTP200后旧读错、操作错被读恢复清掉、已保存记忆的表单不收起及资料子页未知状态。
- 首轮生产dist专项：`/tmp/dailybot-botdetails-final.json`，18场景、failures/errors空。
  除三宽同状态，还核真实409、真实记忆PATCH200+GET503、真实PATCH200丢回执保留表单与单次请求、能力错误保持、AB/ABA。
  SSE专项保留真实EventSource传输；确认connected后，在30秒轮询条件下要求真实计划事件在5秒内更新。
- 相邻边界先红：`/tmp/dailybot-botdetails-adjacent-red.log`，19场景中仅记忆/电脑无data四项失败、errors空；
  其余18场景仍通过。协调者批准后只改BotDetails无data分支；新候选结果以handoff为准。
- 新候选生产dist专项：`/tmp/dailybot-botdetails-adjacent-green.json`，19场景全部通过；
  StrictMode三项在`/tmp/dailybot-botdetails-ui-adjacent-green.json`再次通过，记忆/电脑未知三宽截图已本人看过。
- StrictMode源组件专项：`/tmp/dailybot-botdetails-ui-green.json`，3项检查、errors空。
  Vite仅作组件宿主；读取代理到真实临时HTTP，事件时序受控。旧setup、同访问乱序和ABA都不污染新状态或抢焦点。
- `pnpm check --base 92b3ace1`退出0：299文件3337测试、规则、typecheck及全部构建通过，
  最终日志`/tmp/dailybot-botdetails-adjacent-fullcheck.log`。相关6文件85测试另通过，包含Library默认消费者兼容。
- IA与sweep均退出0：`/tmp/dailybot-botdetails-ia-sweep.log`，证据目录分别`8vOs51`与`espZ8K`。
  新候选重新运行的IA/sweep日志为`/tmp/dailybot-botdetails-adjacent-ia-sweep.log`，最终退出码单列handoff。
  两项现均退出0，最终目录分别`5A44Ey`和`jLJwNL`。
- 同内容1280/1920/375初次失败和旧快照顶部截图已本人看过；另保留手机焦点开关截图。
  没有新增重复去处，原控件名字与动作一致，没有新增第二套面板或按钮样式。
- 本轮产品专项modelRequests/liveRequests均0；计划为未来时间，所有故障为本地合成GET故障。
  并发作者与SSE准备只用真实产品HTTP更新合成计划，待验保存/失败/未知回执由真实UI发起，没有数据库伪造。

独立只读审阅已通过，见`/tmp/dailybot-botdetails-independent-review.json`；独立19场景、Strict3项与三宽未保存草稿回归全绿。
最新main组合检查与发布仍由协调者决定，本节不把分支结果写成已合入或生产验收。
App原有独立上下文警告未被详情读取清除；这里不宣称所有global/local提示去重。

## 集成与复跑

两个场景都使用默认生产dist后端与`seed-botdetails-read.mts`，不要把组件Vite入口当成正常产品页面。
组件场景额外自建Vite源组件宿主，只用于StrictMode；后端仍是隔离真实HTTP。
共享runner由协调者补以下recipe，本增量不修改它：

```ts
'e2e-botdetails-read.mjs': { noSeed: true, seeds: ['seed-botdetails-read.mts'] },
'e2e-botdetails-read-ui.mjs': { noSeed: true, seeds: ['seed-botdetails-read.mts'] },
```

```sh
~/.local/bin/pw-local --project "$PWD" info
export DAILYBOT_E2E_PLAYWRIGHT="$(~/.local/bin/pw-local --project "$PWD" module-path)"
unset DAILYBOT_E2E_CHROME
pnpm build
DAILYBOT_E2E_PORT=4574 pnpm e2e e2e-botdetails-read.mjs e2e-botdetails-read-ui.mjs --keep
pnpm check --base 92b3ace1
```

recipe尚未集成时，handoff列出的两个独立临时wrapper可复跑，随机空闲端口、精确health.instance与自有child收尾均有核对。

最终root main107组合完整检查301/3359通过；原七专项绿，memory旧手机等待先红，修正测试并加14持久断言后单独真实绿。
两源30a/efc8与独审冻结源不变，未安装或发布客户端。
