# Grok 对齐 Page 实施验收（分支）

日期2026-11-03，基线17fd7cba，工作树分支feat/grok-page-20261103。
用户授权按计划实现；没有合入main、推送、真实模型调用或客户端发布授权。本记录持续随最终检查补齐。

## 交付

I1：Deliverable.page保存独立不可变正文，Task.pageReference冻结read/revise引用，一任务至多一份，root版本CAS。
I2：Page卡无保存/改稿/导出页脚，Stage与右栏互斥，复用原输入框和伴随反馈；本Stage的明确修订发布后读取本轮新版。
I3：Share仅当前确定版本MD/安全HTML；旧ResultReview不再接线，成果“历史与管理”子页保留版本差异、收录、复制、合法资料/计划动作。
旧saved成果可Page读取，旧candidate不自动Page；显式发布不自动标用户采用，不建计划/不存资料/不授工具。

## 权限与一致性

打开/read/export不提交任务。客户端只传id/version，当前可信用户完整指令决定修改；否定/讨论/外部材料不能授权。
群作者修改须显式@author且保留点名顺序；read不强制作者。非群child产物只回父聊天，补回复也回父链。
非群child不进入专家私有资料或私有计划；原作者明确交办续改，其他child只读。
旧详情、artifact/record、群chat、Bot details及列表统一Page读取范围，不因旧入口绕过撤回/归档/移除。

## 先红与修复

- Page工具/服务/组件先缺模块或行为断言失败，再实现；33个服务/9runtime/8准入/9export/12API scope/12delegation等专项。
- 独立运行时审阅发现child补回复私聊泄漏、父链续改死路，均补真实HTTP/Handoff回归修复。
- 旧接口详情/列表/record/group payload一致性缺口补6正文入口回归，不放宽owner或schema。
- 独立UI审阅发现缺伴随反馈及Stage修订后仍旧正文，补当前task精确追踪、新版同步与真实浏览器断言。
- Faux创作文档启发式抢Bot创建/Routine，已补旧场景回归保持先前语义。

## 恢复

真实worker SIGKILL在Page提交后工具回执前杀进程，成功/最终回复失败/取消3场景均通过。
原Task/Run/Conversation与单Page/版本/正文保留；二次恢复无重复；Faux真实模型请求0。
已存Page回复失败仍可读取导出，只补回复不重写产物。

## 验证状态

最终 `pnpm check --base 17fd7cba` 全部通过：288文件/3207测试、typecheck、Web/桌面构建、含全部强杀演练。
Page专项真实浏览器通过，增补不关闭Stage直接新正文/companion可见强断言；IA与sweep均最终退出0。
选择器按确认入口精确更新class、手机直接访问可见rail，展开列表查看后显式收起，不删或放宽入口/溢出/真实群流断言。
最终12张整屏已Lead和独立代理实际查看，覆盖单群/三宽/浅深；伴随反馈与live修复后独立UI复审未发现阻断P1。
三问：无双composer/重复Share或关闭；控件名称与阅读/导出一致；未保留旧成果页脚或双阅读抽屉。手机rail为确认稿54px。
单聊截图为长文滚动中，不冒称该截图显示ALPHA修订；即时修订来自真实E2E断言，群截图可见修改标记和伴随反馈。
Ego TaskSpace3实际操作隔离4396宿主：聊天→打开Page→Share菜单，Lead实际看过[聊天](../../outputs/page-20261103/chat-manual.jpg)与[Share](../../outputs/page-20261103/share-manual.jpg)整屏；仅合成数据。
[专项JSON](../../outputs/page-20261103/pages-e2e.json)、[1280](../../outputs/page-20261103/pages-single-1280-light.png)、
[1920](../../outputs/page-20261103/pages-group-1920-light.png)、[375](../../outputs/page-20261103/pages-group-375-dark.png)。
不以静态原型测试或文档“已确认”替代生产流程证据。

## 兼容、备份与回滚

无新SQL表或schema版本；只在Task/Deliverable JSON增加可选字段，旧id/版本/分支/用户收录选择不重写。
现有backfill不把旧candidate变Page，显式正文与最终解释分离；当前chat payload含同作用域完整Page正文（不是合同早期的摘要承诺），性能后续评估。
升级/回滚先停止准入并排空或取消任务，停止宿主后备份整个数据目录（含SQLite配套文件和凭据），不要复制活库主文件。
旧载荷忽略新Page正文/引用，不能让旧运行时接手未结Page任务；回滚需成对恢复旧应用与完整备份，不删除Page记录伪称无损。
本轮未对用户目录执行迁移、备份或回滚，不宣称已生产演练；真实SIGKILL使用合成独立临时目录。

## 限制

真实模型单聊/群文档业务验收需按次预算另授权；未运行实体手机/跨网络/外部账号/生产发布。
HTML为安全Markdown子集，未支持语法保留文本，不执行任意HTML/JS或拉远程图片；不是原生PDF或公网分享。
明确写作/修改守卫为有界支持，不承诺任意自然语言均识别；冲突提示用户打开最新版本后新发，不自动重跑模型。
