# 全局列表与新建助手回执

日期：2026-11-13。文档包基线：PR100后main `3bd6caacab8491be975c124ea6d56dcaa936bcf9`。
分支基于第五轮App `1f73bae6`，专项源码SHA256：
`d69147a4ea2c36d9a5a6e5f62a44c7780016b2a060ba2f690748401226f78d2f`。
它是分支独审对象，不是主干最终源码哈希。第五轮最终`e0886c52`包含404准入守卫。root组合App为
`9a1be3cb9b5cfb8c0d05ed1a85abc8c9a5bfcc21c1c0a21814df024692e093b7`，保留e088的sendContent/contextLoader；
主干组合check与生产构建E2E已通过，待本轮GitHub提交读回；未发布客户端。

## 行为与范围

新建助手已保存，写前发出的旧列表不能再把它移出侧栏、切回Daily或禁用当前输入；同id已有较新版本不被迟到创建回执覆盖。

- refresh与refreshActivity共用接受顺序；完整全局批次才投影助手、动态、未读、群聊、待处理和目标。
  已展示的新批次及已确认创建/连接的回执有失效界；旧错误不覆盖新状态，旧列表不触发fallback切换。
- 较新读取仍pending时，未被写入或新快照失效的旧成功可先展示；不会为了等更晚的GET一直保留空列表。
- 全局批次是否接受与当前chat/context的新鲜读取分开。旧全局成功或失败都不阻止读取当前聊天和资料。
- 已确认的连接状态不因旧simulation回包回退；沿用已有连接行为，不改模型、预算或权限策略，不自动新增POST。
- 沿用既有控件样式、原入口与排版；不新增面板、按钮或视觉方向。API、数据库、持久字段和发送协议不变，无迁移。

范围只覆盖实证的新建助手、确认连接回执及相关全局读取。没有为所有GoalAct/pending mutation新增屏障，
不宣称完整R7或全部全局写入问题已修复。回退Web无需迁移数据，但会重新暴露读取竞态。

## 已完成的验证

| 证据层级 | 事实 | 限制 |
|---|---|---|
| 分支生产UI | 14场景通过；基线12项中11红后修复 | 临时Faux宿主、真实HTTP；受管Chromium |
| StrictMode | 初始化旧503在新读取pending/shown两时序先红后绿 | 真实App源码，显式注入读取失败 |
| 连接回执 | 本地合成Provider：旧simulation回包前后模拟条0→0；后端live | fixture标记live，不是真实模型、账号或付费网络 |
| 独立复测 | 生产UI14项、原问题2项、Strict2项均通过；已知v2不被创建v1回执回滚 | 复用实施者冻结后的已有构建，审阅者未重建 |
| 独立补测 | 旧全局成功/失败后当前聊天与资料均仍更新，两场景通过；连接专项再次通过 | 新临时宿主，与长期soak和用户目录隔离 |
| root最终组合 | 297文件/3325测试及七专项通过 | 组合App9a1保留e088发送/资料守卫，未发布 |

精简、可随仓库保存的事实见[独立验收凭证](../../outputs/global-lists-20261113/independent-summary.json)。
完整本地独审记录为`dailybot-global-lists-independent-review.json`；实施者为`dailybot-global-list-handoff.json`。
独审确认原第五轮chatGuard、contextLoader、sendContent三段未被此增量改写，不以新读取顺序替代已保存事实。

本人及独立审阅者已查看1280、1920、375宽整屏：没有同去处的第二入口；控件名称与去处一致；没有两套面板或按钮样式。
没有布局或信息架构改版。真实模型、实体手机、生产安装及本地发布尚未验收。

## root组合证据

`pnpm check --base ba42464`通过297文件/3325测试、规则、类型及全部构建。
`ba42464`与main PR100合并点`3bd6caac`的整棵Git tree相同，已用`git diff --exit-code`核实；
随后fast-forward仅更新提交元数据，没有改动测试中的源码。完整日志`dailybot-global-integrated-check.log`。

受管Chromium、4537独立临时宿主，最终七专项退出0：global14场景`gBWyny`、Strict2场景`pA7mMj`、
本地合成连接1场景`rkQ56D`、context20场景`LgMB35`、404四场景`wdgXvC`、IA`ND6PM0`、sweep`Y8TzPO`。
目录均在系统临时根下，日志`dailybot-global-integrated-e2e.log`。Strict为真实源码组件，合成连接不冒称真实模型。
root额外逐字核对组合后的sendContent/contextLoader与第五轮e088一致。

root亲看创建并进入新助手的整屏：[1280](../../outputs/global-lists-20261113/global-1280.png)、
[1920](../../outputs/global-lists-20261113/global-1920.png)、[375](../../outputs/global-lists-20261113/global-375.png)。
没有新增重复去处；名称与去处一致；没有第二套控件、面板或对齐规则。测试只保存合成资料，无客户端更新。
