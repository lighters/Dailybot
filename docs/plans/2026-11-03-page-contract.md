# Page I1 冻结合同（实施分支）

基线17fd7cba。本轮不合并/推送/发布，不使用真实模型。已确认conversation-next为视觉基线。

## 对象

沿用Deliverable稳定id/rootId/version/previousId；新增可选 `page: {content:string; simulated:boolean}`。
显式Page仍属于原task/bot/group，正文不可变；旧saved成果按原任务withDigest投影，旧candidate不自动变Page。
Page写入不表示用户采用，excluded不自动设false；显式Page可阅读但收录仍由用户现有动作决定。
`PageReferenceInput={id:string;version:number}`；`PageReference`增加rootId/title/content/botId/groupId?/taskId/action:'read'|'revise'。
TaskRecord.pageReference?在准入冻结；只读引用不设置revisionOf/groupReworks。修改权由可信当前用户prompt守卫判定，非客户端传action。

## 服务

`PageService(store)`：`read(id):{deliverable,content,simulated,versions}` 验证原task及父链未撤回、Bot/群有效。
显式Page的excluded只控制成果收录，不禁止聊天、历史、导出读取；旧回复仍仅saved可作为Page打开。
`freeze(botId,input,prompt,groupId?,mentions?):PageReference` 仅saved旧成果或显式page；scope须匹配；群revise必须作者仍成员且@顺序包含作者（主持作者无需@）；read无此强制。
`publish(taskId,{instruction,title,content}):Deliverable` 单任务至多一份，id仍dlv:task；store.once以taskId作key，完整args signature防变更重放。
只许queued/running且未取消/撤回；read引用禁止publish；revise只能作者匹配且基准为当前root最新版本，事务409冲突不覆盖。
新建需明确文档创作指令，支持“把…汇总成一页报告”；修改支持“隐藏风险章节”“把风险那一节去掉”。
“不要改变其他内容”等明确保留/真实性约束不否定首句动作；撤销动作、询问、翻译、引文不授权。子任务只能沿父指令/明确目标，不对外扩大；群成员page保留groupId。
可在回复失败时保留先前已写Page；取消不再新增Page，已提交记录不谎称撤回已发生保存。

## 接线

工具 `publish_page` 参数instruction沿INSTRUCTION_LIMITS，title/content沿导出常量(PAGE_TITLE_MAX=120,PAGE_BODY_MAX=60000)。
不增加loop；使用Pi safe replay。origin chat/group/delegation，禁summary/reply/mail/simulationRetry；权限不由模型提供。
GET /api/pages/:id 返回read；GET /api/pages/:id/download?format=md|html导出同正文；复用现有deliverable详情下载路径尽量统一。
POST单聊/群消息额外pageReference:{id,version}，派生重发/回答/模拟重答保留原冻结reference，但先校验源文档仍可读；客户端不传正文。
Task HTTP投影保留reference身份/action，title/content为空；正文读取仅走Page端点。
源消息撤回时同事务清空引用的title/content，并持久取消活跃引用任务与子任务，启动恢复先落实取消。
API chat增加pages列表（当前会话显式page+saved旧成果），独立于回复成功；列表只给必要摘要，正文按read获取。

## UI与旧动作去向

Stage覆盖聊天区，与右栏互斥，顶栏仅标题/Share/关闭，共用原输入框；page卡无动作页脚，旧同根折为下方已更新。
成果列表：主点击打开Stage；现有预览与版本改为“历史与管理”带返回子页（非第二阅读抽屉），保留版本diff/收录/复制/存资料/计划动作。
普通历史candidate仍可在原回复保存，保存后进入Page。旧ResultReview正文预览删除，历史子页只展示版本与diff、打开某版进入Stage。
群成果不允许存Bot私有资料；保留群原消息入口/版本管理边界。Share只MD/HTML，不混入管理动作。

## 迁移

仅兼容JSON字段，无schema迁移、不重编号；旧正文仍原任务为源。回滚须结束新Page任务、停机备份整个数据目录，旧版忽略Page正文与引用，不能接手未结Page任务。
