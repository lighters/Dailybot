# 助手详情读取状态与写后保鲜

日期：2026-11-13。实现基线main104 `92b3ace1`；本文档包基线main105 `af032294`。
main107组合最终完整检查301文件/3359项通过；生产专项、独审及修正后的记忆回归通过，未发布或安装客户端。

## 用户结果与范围

详情读取失败时，计划、资料、记忆和电脑显示当前读数未知，不把未成功读取当成零条、空态或持续加载。
同助手已有成功快照可留，并写明上次读取、可能未更新；新访问和迟到读数不能混入当前助手。

- 详情GET有loading/ready/unavailable，readError与原操作/能力错误分开；被接受的200只清自己的读错。
- 原“重新加载”、SSE/reset及连接30秒/断线1秒轮询保留；原开关DOM、焦点、确认、草稿与权限不变。
- 资料子页仅增加可选readState；未知不传空数组，添加/导入仍在原位置。其他Library消费者默认行为兼容。
- 无详情data时，记忆与电脑也说明未知；有data时保留原MemorySection和未保存草稿，MemorySection源未改。
- 已确认POST后，附带GET失败状态化，不使该操作返回未保存；真实POST失败/未知回执仍为原失败结果。
  POST body、版本、requestId、准入、原成功收表单点及自动重发策略均未改。

只改Web读态，没有API、Task实际状态、存储、调度、预算、模型、授权或数据格式变化，无迁移。
长时间pending的GET仍可能保持原await/busy，本轮没有通用ACK框架或所有资源错误队列。
App独立上下文警告不由详情200清除，不宣称所有global/local错误已去重。

## 红灯、分支与独立证据

源冻结：BotDetails SHA256 `30a134aa0a7ed2ca66641b9db2fbc880e7d5f8f399207e6a292aa43e0c08885d`，
LibraryPanel `efc8aca30e6660133b2fa2680d302e21bbdbb58f42d39e7987a6898e49511d63`。
两源增量SHA256 `f5c8bca6855506fb8e7272144c3b4e274edb4eb92f0a8a00a8a145bf36eb6e8e`。

| 证据层级 | 实际结果 | 范围 |
|---|---|---|
| 基线红灯 | 15场景完整运行，15项断言失败，errors空 | 错误加载态、旧读错、操作错误丢失、已保存表单未收起、资料子页未知 |
| 相邻边界红灯 | 19场景中仅新增4项失败，原18仍通过 | 无data记忆/电脑概览及子页 |
| 最终产品UI/HTTP | 19场景退出0，failures/errors空 | 冻结生产dist、临时Faux、实际API和真实UI写入；故障GET明确注入 |
| StrictMode组件 | 3项退出0 | 真实BotDetails源组件与临时HTTP，受控事件；不替代生产dist |
| 实施者完整check | 299文件3337测试、规则/类型/全部构建退出0 | 自有main104分支，不能代替最新main组合 |
| 实施者IA/sweep | 两项退出0；目录后缀5A44Ey/jLJwNL | managed Chromium；同内容三宽本人已看 |
| 最终独审 | 独立19+Strict3、4静态测试与三宽草稿回归通过 | 同源已有构建，审阅者未重建；14个写调用参数/方法/版本/id与基线等价 |

19场景包括503→200、同助手旧快照、新访问/ABA、实际版本409、操作/能力错误保留、
记忆PATCH200后GET503、真实PATCH200丢回执仍保留表单且不自动重发，以及真实SSE传输更新。
SSE先确认connected，再在30秒轮询条件下要求实际计划事件5秒内更新，避免1秒轮询冒充事件。
独审另核三宽未保存记忆草稿：503/200期间同一textarea DOM、焦点、内容不变，PATCH为0。

宿主停止后的Node SQLite readOnly审计：Task/calls/messages/outbox均0。
产品专项modelRequests/liveRequests均0，无真实模型、付费调用、真实第三方账户或业务数据。
375是浏览器viewport，不是实体手机、跨网络或24/7证据。

[精简凭证](../../outputs/botdetails-read-20261113/review-summary.json)仅保留审过的来源哈希、数量与范围；
不复制完整聊天、请求正文、数据库、账号或凭据。临时原记录为`dailybot-botdetails-read-handoff.json`和
`dailybot-botdetails-independent-review.json`，日志与目录索引在handoff内。
三宽没有新增重复去处，控件名字对应原动作，没有第二套面板或按钮样式。

## main107 最新组合验收

基线 `75a8f13b91228cc89f5442309b8b35546232cbae`。最终 `pnpm check --base 75a8f13b`：301文件、3359项、规则/类型/全部构建通过。
原八专项首批 **7通过、1失败**：details19、Strict3、error-host24、results-read24、bot-context、IA、sweep通过；
memory在手机步骤等待未展开侧栏的可见按钮而超时，`dailybot-e2e-dPw0US`原红灯保留。

只修该测试：先等composer，打开侧栏后再等可见助手；初始空态等成功详情；原流程包try/finally。
新增14条硬断言核0→1确认、Task成功与记忆v1冻结、当前编辑v2、取消仍1、首删1/确认删0及手机无横滚。
修正后的真实 `e2e-memory.mjs` 在 `dailybot-e2e-X0xGkq` 单独退出0，errors为空。
独立代理只读逐项核该实际JSON与脚本差异为PASS，未声称独审又跑浏览器；旧截图等待仍保留，不称全动态化。
测试修复后再跑上述最终完整check；没有为旧脚本补产品按钮或修改源行为。

生产两源仍严格30a/efc8；逆f5c8逐字回main107，其余272个src/web源均与基线一致，App fc8f/Goals e31/CSS d0保持。
保护核对是实施者组合自检，原Next19+Strict3+三宽草稿/API调用AST独审另行保留，不混称。
协调者实际查看本次1280/1920/375失败图及375旧快照、未知记忆/电脑图，入口名称、原样式与去处一致。
相同底层端点的App聊天上下文警告仍可能与详情局部错误并存；本轮没有把其他域错误静默清除或声称全部去重。

[精简凭证及六图](../../outputs/botdetails-read-20261113/review-summary.json)。
日志 `/tmp/dailybot-details-integrated-final-check.log`、`/tmp/dailybot-details-integrated-e2e.log` 和 `/tmp/dailybot-memory-test-green.log`。
GitHub提交与合并以本PR实际状态为准，未安装或发布客户端。

## 运行与回退

先构建当前树，并用pw-local与managed Chromium；两条recipe均使用默认生产dist宿主、noSeed和
`seed-botdetails-read.mts`。组件场景额外建Vite源组件宿主，仍读取隔离真实后端，不能标selfHosted跳过后端。

```sh
~/.local/bin/pw-local --project "$PWD" info
export DAILYBOT_E2E_PLAYWRIGHT="$(~/.local/bin/pw-local --project "$PWD" module-path)"
unset DAILYBOT_E2E_CHROME
pnpm build
DAILYBOT_E2E_PORT=4574 pnpm e2e e2e-botdetails-read.mjs e2e-botdetails-read-ui.mjs --keep
```

测试用独立临时目录和空闲端口，核精确health.instance，只停止自己创建的child，不指向4317或长稳宿主。
未知写结果不以再次POST替代核对；重新加载只读取，不改变Task、记忆或资料的持久内容。
正常备份沿用停宿主后完整数据目录；回退前端不需迁移或改数据库，但会重新暴露旧读态与写后GET误判。
