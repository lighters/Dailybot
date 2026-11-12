# 单聊资料快照与发送回执

日期：2026-11-13。最初准备基线：main `d40806f3`；文档随main `44de531b`保留已合入的harness记录。最终App源码SHA256：
`e0886c521782193e4839db2c6005fcf5dcf3b34a5a0b5dc1db590337575494c2`。
分支、独立审阅与root主干组合已通过；客户端未发布。

## 行为与范围

只修原单聊的资料读取和写入/准入回执，不新增入口、面板、样式、API、持久字段或模型权限，保留第一轮聊天/Page守卫。

- details、capabilities、attachments完整快照受访问代次和请求顺序约束；AB、ABA、StrictMode的旧成功/失败不投影到新访问。
  有效资料读取失败结束loading；后续成功只清对应读取告警，保留其它业务错误。
- 上传、保存资料、移除附件、回复存为资料的持久成功与GET刷新分开。上传busy只覆盖解析/POST；
  GET pending/失败不回滚写入、不因刷新自动重发POST，也不结束后一次上传的busy。
- 消息POST或只读核对确认准入后，立即失效写前读取，按Task冻结输入移除实际消费附件；新添未消费文件保留。
  刷新失败不能复活消费附件、让下一条消息再次带失效id。
- 旧访问回执不清新访问草稿；持久草稿仍匹配提交内容才移除。旧请求只清自己拥有的pending，不删W2未知回执；
  重载后重试仍复用W2请求和Task。
- 真实404仅在原访问仍有效、pending仍属原请求时继续提交当前草稿。旧404不发起旧访问的新POST，不覆盖W2；
  当前访问本人404仍允许正常准入。已发POST不因离开页面取消。

指纹、幂等协议和草稿/pending格式保持兼容，无数据库迁移；回退前端不需改写数据，但会重新暴露竞态。
本轮不构成长期记忆策略、完整R7、真实模型、实体手机或生产安装验收。

## 红灯与验证

先复现消费附件复活、资料回退、旧503串访问、刷新等待覆盖上传结束态，以及旧回执删除新草稿/新pending。
404增量另复现W1旧404晚回额外POST、覆盖已准入W2的未知回执，重载换id后Task数1→3。

| 证据层级 | 已完成 | 限制 |
|---|---|---|
| 实施者回归 | 20个真实HTTP上下文/ACK场景、StrictMode3场景通过 | 合成临时Faux；Strict含显式失败/畸形读取注入 |
| 404实施者回归 | ABA、ABA新pending、同访问第二tab三场景先红后绿 | 自有生产构建；W2重载同id/Task，Task1→1 |
| 上下文/ACK独审 | `1f73bae6`源码、消费、草稿重载、pending、Strict3通过 | 源码Vite+真实临时Faux HTTP；未独立重跑完整20场景 |
| 404独审 | `e0886c52`精确增量、三反例及一正向404通过 | 用实施者冻结后已有构建，审阅者未重建 |
| root主干组合 | 297文件/3325测试、七专项及最终404四场景通过 | 真实Faux产品HTTP与Strict组件分列，未发布 |

完整独审摘要为临时文件`dailybot-bot-context-independent-review.json`、`dailybot-app-lookup-404-independent-review.json`。
[精简独审凭证](../../outputs/bot-context-20261113/independent-summary.json)只保留来源哈希和有限事实，
不复制完整聊天、数据库、请求正文、账号或凭据。

404独审证明撤销增量后哈希精确回到已审的`1f73bae6`；三反例pending保持原字节、W2重载复用同requestId/Task；
正向当前访问本人404仍只准入一个替代Task。独审记录已查看1280/1920/375资料截图，入口和样式未改。
各测试只管理自身临时宿主，未操作正式4317或长期Faux长稳宿主；真实模型/账号、跨网络与生产部署未验证。

## root最终组合

基于main `44de531b`，`pnpm check --base 44de531b`通过：297文件/3325测试、规则、类型与全部构建，
日志`dailybot-context-final-check.log`。源App保持上述e088哈希；永久404脚本另加入当前本人合法恢复正向断言，
与三个旧访问反例同跑四场景退出0，不会只靠一律禁止404新准入获得绿灯。

| 专项 | 系统临时目录后缀 | 证据类型 |
|---|---|---|
| bot-context，20场景 | `TTUmiq` | 生产dist、实际UI/产品HTTP |
| lookup-404，最终4场景 | `yFX6ss` | 生产dist、实际UI/产品HTTP |
| bot-context-strict，3场景 | `oaYBEa` | 真实App源码/StrictMode、明确注入读取失败 |
| memory-retry | `bQ6JsH` | 保存丢回执、慢/失败刷新及满额重试 |
| pages | `y38kws` | 当前Page路径 |
| IA | `rJCVb1` | 入口与名称规则 |
| sweep | `eIZspd` | 整屏扫描，无布局或控制台问题 |

所有专项退出0；全批日志`dailybot-context-main99-e2e.log`，最终四场景日志`dailybot-context-main99-404-final.log`。
root亲看本轮正常资料/消费状态的整屏：[1280](../../outputs/bot-context-20261113/context-1280.png)、
[1920](../../outputs/bot-context-20261113/context-1920.png)、[375](../../outputs/bot-context-20261113/context-375.png)。
没有新增重复去处；名字与去处一致；控件、图标和面板沿同一套样式，没有叠加视觉补丁。
原工作区41条未提交状态与开工快照逐字一致。全部合成Faux、受管Chromium，不代表真实模型、实体手机或客户端安装。
