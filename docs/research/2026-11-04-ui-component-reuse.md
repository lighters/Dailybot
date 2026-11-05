# Dailybot UI 组件复用选型

日期：2026-11-04。状态：调研与接入建议，尚未安装依赖、修改产品 UI 或完成运行验收。

同日调整：Owner 要求整体产品设计。本文件仅作为[整体体验方案](../design/2026-11-04-product-experience-design.md)
的选型附件；下文组件顺序不是产品迭代顺序，交付应按完整旅程和统一设计系统组织。

## 结论

保留已确认的 Alma 设置稿的布局、薄荷色、排版和密度；优先复用成熟组件的交互与状态表达。
建议以 shadcn/ui + Base UI 作为基础控件候选，Tailwind 作为样式工具，beUI 补充细节动效，
Beautiful UI 提供 Agent 工作过程的展示模式，Rare UI 按组件择优接入。
Tailwind 本身不是成品组件库。选库不能替代设计，也不应把三家的外观直接拼成三套 UI。

## 具体选哪些

以下优先级是接入试验顺序，不代表新增产品路线图承诺。

| 顺序 | 来源与组件 | Dailybot 落点 | 复用与适配 |
|---|---|---|---|
| 1 | [beUI StatefulButton](https://beui.dev/components/motion/button) | 模型连接、验证连接、检查更新 | 复用受控的处理中/成功/失败切换；使用中文文案，结果来自后端；收敛逐字翻滚效果 |
| 1 | [beUI Animated Alert](https://beui.dev/components/motion/alert) | 模型授权失败、渠道断连、更新失败 | 复用内联提示及关闭后焦点恢复；阻断性错误持续显示并有恢复入口，不只弹短暂通知 |
| 1 | [beUI Animated Collapsible](https://beui.dev/components/motion/collapsible) | 设置高级选项、工具步骤详情 | 候选；保留展开关系与内容高度过渡，需继续核查单组件源码与键盘行为 |
| 2 | [Rare UI Web Search](https://www.rareui.com/components/websearch) | 联网搜索过程、来源列表、引用预览 | 搜索摘要、来源卡和引用组合可复用；补齐失败、取消、零结果，进度未知时不用百分比 |
| 2 | [Rare UI Inline AI Status](https://www.rareui.com/components/aistatus) | 聊天中的当前执行状态 | 可定制状态和耗时；统一为排队/执行/等待确认/完成/失败，避免只有一个持续转圈的状态 |
| 2 | [Beautiful UI Tool Chips / Task Rows](https://www.beautifului.dev/) | 工具调用、专业 Bot 子任务 | 借鉴紧凑工具摘要与任务行层级；按真实事件显示状态与耗时，失败可展开原因 |
| 2 | [Beautiful UI Approval Card / Context Cards](https://www.beautifului.dev/) | 操作确认、资料快照与来源 | 借鉴结构；明确操作对象与范围，确认绑定实际待批准动作；资料卡保留版本信息 |

当前最有价值的试验是完整做通“选择服务商 → 连接 → 验证失败 → 修正 → 成功”一条桌面流程。
用 beUI 的状态按钮、错误提示与折叠细节提高完成感，再评估是否扩展到聊天。
暂不采用装饰性 Orb、磁吸按钮、3D 卡片、全屏换肤动画；它们对当前工作流程收益较小。
不因示例而新增聊天页签、顶栏工具、模型选择入口或第二个侧栏。

## 代码与许可核查

### beUI：最适合先复用源码

官网提供 React / Tailwind / Motion 组件、公开 registry 和源码；免费部分采用
[MIT 许可](https://github.com/starc007/ui-components/blob/main/LICENSE)，Pro 单独提供。
本轮读了 StatefulButton 与 Alert 的页面内实现，未执行组件。

- StatefulButton 接受外部 state，忙碌时禁用并设置 aria-busy；文本状态有 aria-live。
- Alert 根据类别使用 alert/status，支持 returnFocusRef，并调用 useReducedMotion。
- 实际依赖不止一个 TSX：涉及 motion/react、lucide-react、样式合并、动效常量及内部辅助组件。
- 不能原样视作已验收：按钮逐字符动画使用 split("")，组合 Emoji 需核查；加载图标使用 animate-spin，
  接入时仍需验证减少动态效果设置。保留源码许可并登记上游版本。

### Rare UI：搜索呈现值得用，但许可有附加条件

Web Search 文档列出 motion；Inline AI Status 另需 react-use-measure。
本轮核对了 API、依赖说明和仓库许可，尚未审阅完整实现或做键盘实测。

[仓库 LICENSE](https://github.com/swamimalode07/rare-ui/blob/main/LICENSE) 是 MIT + Commons Clause + Attribution，
允许作为应用的一部分使用，并要求可见署名链接及保留源码版权；限制组件本身的销售与再分发。
若接入，在 Dailybot 关于页/README 的第三方致谢登记 Rare UI，不把组件抽出发布成自己的 UI 库。

### Beautiful UI：展示模式匹配度高，源码交付仍待核实

[官网](https://www.beautifului.dev/)的 Agent 组件结构贴合 Dailybot；
[许可页](https://www.beautifului.dev/license)标注 MIT。
本轮确认的是示例和许可，未确认独立组件源码下载/registry 与依赖合同，不能声称已经可以直接安装。
先作为交互结构参考；拿到明确的组件源码后再决定直接复用范围。

## 与现有工程的接法

当前 package.json 是 React 19.1.1 / Vite 7.1.9，尚未配置上述库。
正式界面使用自有 CSS；设计稿中的 Tailwind 样式不等于产品已接入 Tailwind。

1. [shadcn Vite 接入](https://ui.shadcn.com/docs/installation/vite)可用于现有工程；
   [Base UI](https://base-ui.com/react/overview/quick-start)提供无样式基础交互。
   选择一个基础控件体系，逐项评估，避免重复引入多套弹窗/焦点管理。
2. 继续以 web/src/styles.css 的现行 token 为来源，映射到组件的语义色、圆角和间距；
   不覆盖已确认视觉。Tailwind 的 [Preflight](https://tailwindcss.com/docs/preflight)会改变全局默认样式，
   首批接入应隔离影响或按官方方式省略 reset，回归聊天 Markdown 与旧面板。
3. 重点检查 web/src/modal.ts、popover.ts 与 App.tsx 的 dialogOpen() 门禁。
   第三方弹窗不能与现有焦点陷阱重复工作，也不能漏掉应用快捷键抑制和中文输入法 Escape 行为。
4. 按组件引入源码，锁定确切依赖版本并记录上游出处。展示组件只消费 Dailybot 状态，
   不引入另一套 Agent 运行时，也不用演示定时器伪造成功、思考过程或搜索进度。

## 接入后的验收

- 桌面优先对比已确认稿：整屏层级、文字密度、明暗模式、按钮/面板一致性。
- 完整连接流程覆盖取消、错误、重试、关闭再开；结果与后端一致。
- 键盘 Tab / Enter / Escape、中文输入法、焦点返回及减少动态效果。
- 1280 / 1920 整屏验收；375 仅作为现有仓库要求的兼容检查，不扩展手机功能范围。
- 搜索组件额外验证引用链接、零来源、长标题、流中断以及浏览历史时不自动拉到底部。
- 本轮仅完成文档与选型；上述运行验收尚未执行。
