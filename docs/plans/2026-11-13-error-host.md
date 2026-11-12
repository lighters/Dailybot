# 当前上下文中的单一全局错误宿主

语义基线：main100 `3bd6caac` + global增量9a1 + 第8回执增量3520，App冻结5ff252c8。
相对5ff只交本轮App增量、SidePanel与必要共用间距、新E2E/seed；root在7/8之后统一集成，不提交或推送。

## 已固化的事实

只读UX报告：`/tmp/dailybot-global-error-ux-review.md`。现有5ff构建15场景显示375三个面板都隐藏聊天内全局错误；
成果自己的GET503同样隐藏且仍显示空态。1280/1920可见，但错误远离右栏。局部404本来可见。
失败E2E：`dailybot-error-host-red2-R7uTtP/out/error-host-e2e.json`，21项无脚本错误，有面板15项均未满足宿主合同。
桌面关闭提示后focus=BODY也是真实红灯；无面板的单聊/群聊六项基线通过。

## 窄合同

- App只创建一份现有ErrorBanner。有面板时投公共SidePanel标题下、panel-scroll外的notice槽；无面板保留群/单composer位置。
  所有宽度同一策略，不加手机副本、悬浮层、新导航或错误队列；不解除conversation隐藏。
- 原颜色、字号、关闭/重新连接和局部错误保持；不把局部4xx提升为全局，不宣称合并所有相关请求故障。
- 提示到达不focus、不滚动、不重挂内容。dismiss只清提示；焦点确在将删除的提示按钮时，才回已有panel并preventScroll。
  不改panel/selected/scroll，不因旧提示清除/新提示出现取消业务。共用slot仅复用既有24/20px面板间距。
- 不改API、模型/预算/权限、GET顺序、context/send/Goal8回执、请求协议或全局事件策略。

## 验收

三宽×三面板背景GET失败、成果读取503、真实局部404、无面板单聊/群聊，共21场景；可见且仅一份global banner。
关闭保留当前面板/实体/搜索/scroll，局部错误继续显示；到达保留焦点，零浏览器POST及模型调用。
用自己独立生产build复跑，亲看同内容三宽，再测导航与ErrorBanner相关静态合同。真实手机/读屏器另列未验。

## 最终结果

独立生产构建最终目录：`dailybot-error-host-final-nowrap-xT3KtZ/out/error-host-e2e.json`，21场景无failure/pageerror。
全部global banner可见且DOM仅一份；六项已有提示开/关单/群面板迁移后仍一份；三项非零scroll与全部到达focus保持。
局部404未被关闭全局提示清除；浏览器POST、模型/真实请求均0。关闭label逐项单行几何通过。
补充实红：首次slot内长context警告使三宽关闭文字换行，`dailybot-error-host-wrap-red-CAAJfs`记录3红；
仅在notice槽加flex-shrink:0/nowrap后全绿，原字体、颜色、正文和按钮形状未改。
`pnpm build`、typecheck、style-only与六文件44项测试通过。IA/sweep使用4584独立临时宿主，结果由交付清单记录。
原21项App SHA256：`f7f4f5aacc149382572ab8d3927c094adb0724729b3afeac1f6f418eb8c03769`。
已亲看三宽同内容/状态整屏：无新增同去处第二入口、面板名与入口一致、没有第二套面板或按钮。
源码中的ErrorBanner JSX仅一处；context/send/global顺序及refresh、Goal8回执区逐字未改。增量按5ff单独往返通过。
完整新主干+7/8/9组合、独立审阅与配套文档索引由root收口；本轮无API/存储/恢复修改，不需SIGKILL替代UI验证。
未提交、推送、发版，也未对root/7/8/soak写入。设置弹窗、实体手机与读屏器不在这21项证据内；不宣称所有相关错误去重。


## 独审键盘重连补修

原21项独审全绿后，审阅者另以真实键盘Enter触发重新连接，成功清提示后focus落BODY（W1tBy8）。
本树将三宽重连固化为21+3项，`dailybot-error-host-reconnect-red-wPAhnC`仅新增三项dismiss焦点红，原21项保持绿。
关闭与重新连接改复用同一带焦点条件的clearErrorBanner；后者仍仅void refresh，不新增网络/模型/错误归并策略。
最终24项、原独立键盘probe、构建/类型/规则及相关测试证据由handoff记录；原21通过不能代替这项补修的最终独审。

最终24项目录`dailybot-error-host-final24-7kqFTy/out`全绿；原独立键盘probe未改直接重跑，`producer-reconnect-green-nSCzaC/out`转绿。
App最终SHA256：`0c569b46ea72ae79f803dcdd9246fa6469cee16506ffffcce57fcf0fbea55266`。typecheck/build/规则、6文件44测试重跑通过。
