# 目标负责人完整名称与聊天动作

日期：2026-11-13，第十轮。producer源码基线main103 `526507c6`，文档初稿基于main104 `92b3ace1`；
本次从已合main105 `af032294`追加组合验收，保留前轮完成事实。**producer和独审通过；main105隔离组合完整检查与六项E2E通过。仅交付源代码；未安装或发布客户端。**

## 用户问题与最小修复

真实同内容对照已确认这是旧主干既有布局问题：桌面“到「长助手名」的聊天”重复全文并挤占负责人列，
8字“目标计划验收助手”最后一字独立换行；更长中文可压成竖排，合法连续英文可在容器外被裁切。
手机中文本来可换行，但连续英文仍越界。不以全局页面无横滚作为全文可见的证明。

负责人行现保留完整助手名，原唯一按钮只写“打开聊天”，读屏名包含可见标签与完整助手名。
原botId和44px命中区保持；只在该Goal语义行给予名称阅读空间和换行，本页计划标题/说明长英文也可换行。
不新增入口、按钮或样式体系，不改App、GoalRecentRuns、API、调度、权限、模型、存储或任何全局panel-row规则。
与第十二轮确切待回答运行投影分区独立，不将该功能算成本轮交付。

## 红绿与实际验证

| 证据 | 结果与范围 | 限制 |
|---|---|---|
| 真实产品UI/HTTP红灯 | 冻结旧生产构建完成36场景，无脚本错误；几何/旧长标签断言红，键盘botId原本正确 | 合成Faux宿主、临时数据，未使用用户聊天 |
| 真实产品UI/HTTP绿灯 | 36场景全绿；光亮三宽×5名称×Enter/Space，暗色三宽×连续英文×两键 | 名称含合法60字中文、60字连续英文及有空格英文 |
| 可观察断言 | 完整名称及标题/说明glyph在容器内；常用8字名保持单行；按钮80×44；两键进入正确botId聊天 | 本轮专项Task、浏览器写请求、模型/真实调用均0 |
| 工程与既有路径 | typecheck、build、规则/diff、38项相关测试、Goals/IA/sweep通过 | producer范围；main105完整检查见下节，后续增量组合仍由协调者验收 |
| 本人看图 | 已看1280/1920/375常用中文及连续英文、375长中文、375暗色英文 | 仅浏览器手机尺寸，不代表实体手机或读屏器 |
| 独立审阅/组合 | next独立36项及main105组合源审通过；本树完整检查/六项E2E通过，后续增量组合待协调者核对 | 不先写成全部验收或完整R7通过 |

三项界面检查：没有两个控件去同一个聊天；“打开聊天”与实际目标一致；同屏沿用原panel-row和settings-button。
原计划和最近运行的层级、开关/操作区域保持。Impeccable局部布局检测为空发现，机械检测不替代实际看图。

本地原始证据：红灯`dailybot-goal-owner-layout-red-Y7fvHf/out/goal-owner-layout-e2e.json`；
绿灯与18张截图`dailybot-goal-owner-layout-green-gSepzS/out/`。
Goals `dailybot-e2e-h7oC4o`、IA `dailybot-e2e-iokSdE`、sweep `dailybot-e2e-Wjo2mD`。
独立复验目录`dailybot-goal-owner-layout-independent10-yJfqCy/out/`，报告`/tmp/dailybot-goal-owner-layout-independent-review.json`。
独审另补字体ready及两帧后375长中文命中区验证通过，未改源码或构建。
完整临时路径、源文件SHA和准确重跑命令见`/tmp/dailybot-goal-owner-layout-handoff.json`。
生产局部增量SHA256：`3b68de3cf57b6758bdb1151f74b82a9eb5f4b81068e8346f46b868591ff5bfe1`；
已在独立scratch正反回读main103并验证可叠第九轮组合，不复制完整GoalsPanel。

[实施计划](../plans/2026-11-13-goal-owner-layout.md)由producer代码包单独提供，本文档包不重复覆盖。
没有运行SIGKILL：本轮只改Web布局，无运行时/存储边界。无迁移、真实模型、外部写入、提交、推送或发布。


## main105组合验收

本文档从已合main105 `af032294`追加，不覆盖第十二轮的已完成正文或索引。
源码只应用原负责人增量；逆回后GoalsPanel逐字等于第十二轮`7a8075ad`（含真实状态runState），
CSS逐字等于第九轮版本，App及API/Task/Question源不变。next已只读核此组合，未构建或修改本树。

`pnpm check --base af032294`通过：299文件、3350测试、规则、类型及全部构建。
六项runner recipe通过：owner-layout36、goals、goal-progress9、goal-pending-ui6（含失败/运行中原状态）、IA、sweep。
本轮36项浏览器写请求/Task/模型与live请求均0；最近运行回归仍含实际Faux准入，不将其当真实模型成功。
[精简凭证与六张已看图](../../outputs/goal-owner-layout-20261113/integrated-summary.json)保留准确日志、临时目录和源SHA。

本人已看本次构建三宽常用中文与连续英文、375长中文及暗色英文整屏：完整名称可见，唯一动作与聊天一致，
原面板和按钮样式保持；没有增加第二去处。原12待回答与真实执行状态在永久6项组件中继续通过。
这是main105加第十轮的独立组合；协调者后续叠第十三轮及其他增量仍需保留这些边界。
无客户端安装、实体手机、读屏器或真实模型验收。协调者已逐行检查暂存范围，并亲看本次三宽及375连续英文图；GitHub提交与合并以PR实际状态为准。
