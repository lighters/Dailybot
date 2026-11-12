# Goal操作可信回执与列表读取

隔离树基于main100 `3bd6caac` 加第六轮global增量，开工App SHA256：
`9a1be3cb9b5cfb8c0d05ed1a85abc8c9a5bfcc21c1c0a21814df024692e093b7`。
只交相对该文件的增量、专用E2E/seed及本计划；root统一接新主干与Goal7 adapter，不提交或推送。

## 已固化的红灯

真实HTTP、现有生产构建、独立临时Faux宿主：三宽pause/resume/link/unlink，各配目标GET pending/503，
24个场景均POST200、持久Goal新revision，但UI仍旧状态/关联。另6个真实409、丢200未知及迟到ACK场景基线绿。
有效红目录：`dailybot-goal-receipt-red2-Ap0APD/out/goal-receipts-e2e.json`，30场景、24失败、无pageerror。
根因是App的onAct/onLink忽略POST返回的Goal；finally只靠refreshActivity列表读取投影，区别于Goal7跨资源乱序。

## 最小合同

- 仅Goal handlers/helper：可信POST200后立即复用invalidateGlobalReads，按goalId更新或补入回执。
  同目标已知更高revision保留；不清其它目标，不猜读回失败的写入结果。
- 保留finally原有的立即busy释放；refreshActivity独立void读取，业务Promise在ACK后结束。新鲜GET、确认和键盘动作保持。
  GET pending/503不撤销已保存状态；
  业务409仍在目标页显示，丢200未知不假投影、不自动重发。已提交工作不因离开页面取消。
- 原context/send/global序号代码逐字保留，GoalsPanel不改；无API/schema、数据迁移、预算、权限、模型或请求协议变化。
- 不扩展GoalCreate、pending或其它操作入口，不新增全局事件策略，不把本轮结果当Goal7适配完成。

## 验证

先用现有构建跑红，再实施App最小增量，在本树独立build后跑相同30项真实UI/HTTP场景。
正常200覆盖1280/1920/375，核持久revision、状态/关联、单次POST、无Task/模型调用和键盘开关焦点；
409/丢回执与已显示较高revision的迟到ACK另作反例。读取503只核独立global告警，不能写成操作保存失败。
手机全屏目标面板沿用原有遮罩；不为此另加错误控件或改样式。完整组合、独审、配套索引和主干验收由root收口。

## 补充实证与最终验证

最小ACK helper已让原30项转绿，但追加真实UI发现旧GET晚结束才resolve onAct，清掉新“结束目标”确认并抢标题焦点。
`dailybot-goal-receipt-promise-red-Lx4ceE`中33项仅此红；pause/link的第二POST busy在旧GET前后本来均为true，未当作缺陷修改。
root授权两行await refreshActivity→void后，`dailybot-goal-receipt-final33-hqkNWx/out`全部33业务逻辑通过，模型/真实调用均0。
最后三项验证新确认仍arming=1且焦点仍在确认按钮；第二POST能开始，旧GET不释放它的busy，POST保持两次。
`pnpm build`、typecheck、style-only、五文件68项相关测试和增量patch精确往返校验通过；完整集成检查由root执行。
最终App SHA256：`5ff252c8b30df58de571b1d31db9f9a70ed1f4e08ff25b76481b1c4b93623d01`。

独立保留手机既有布局问题：旧9a1构建的`dailybot-goal-receipt-layout-baseline-I6YMmf/out`包含截图与DOM几何。
375宽目标面板覆盖全屏，conversation祖先visibility:hidden，global error-banner虽在(12,660,351,40)有DOM但不可见。
最终33项结果另列4条knownLayoutIssues；DOM存在不等于手机可见，不宣称错误可见性验收通过。本逻辑修复不改CSS或GoalsPanel。
已亲看最终三宽：无新入口、名称与去处一致、无第二套面板/按钮。未提交、推送、发布，也未动root/Goal7/soak。
