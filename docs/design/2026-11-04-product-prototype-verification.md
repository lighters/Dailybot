# Dailybot 整体交互稿 04 · 修订与验证

日期：2026-11-04。状态：独立高保真原型已修订、本地保存，待 Owner 视觉审阅。
没有修改客户端、真实数据或模型配置；没有提交、推送或发布。

## 交付入口

- [完整交互稿 04](directions/workspace-next.html) · [整体设计方案 · 提案 4](2026-11-04-product-experience-design.md)
- 本机预览：<http://127.0.0.1:4388/directions/workspace-next.html>，独立静态服务。
- [可复现验收方法与脚本](assets/2026-11-04-product-prototype-refined/README.md)

顶部切换首次使用、回访、工作中、阅读修订、恢复、失败、群聊部分完成、结果待核。
窄屏点击右上“评审”展开这些工具；工具不是客户端功能。刷新重置合成状态。

## 本批反馈的处理

| 问题 | 04 的实际改动 | 证据 |
|---|---|---|
| 三套样式系统 | `workspace-next-tokens.mjs` 从生产 token 区逐字生成快照；[共用控件样式](directions/workspace-next-components.css) | 快照 `--check` 通过；[样式合同检查](assets/2026-11-04-product-prototype-refined/style-contract.json) |
| 字号、字重、圆角散落 | 文字 12 / 13 / 14 / 17 / 26，字重 400 / 500 / 600；保留确认的 26 / 17；圆角使用既有语义值 | [逐文件检查结果](assets/2026-11-04-product-prototype-refined/style-contract.json) |
| 按钮、开关、卡片不统一 | 主 / 次 / 轻按钮共用 44px 命中区；开关统一轨道与开启色 | [计算样式与交互检查](assets/2026-11-04-product-prototype-refined/design-checks.json) |
| 卡片颜色抢注意 | Page、责任摘要、待处理、设置实体、起步任务共用中性表面；注意力留给小状态标签 | [待处理](assets/2026-11-04-product-prototype-refined/pending-1280.png)、[详情](assets/2026-11-04-product-prototype-refined/details-1280.png) |
| 核对与停止太重 | “核对保存结果”使用次要按钮；“停止”使用轻量文字动作，保留 44px 点击区 | [结果待核](assets/2026-11-04-product-prototype-refined/unknown-1280.png)、[工作中](assets/2026-11-04-product-prototype-refined/work-1280.png) |
| 账户模态框过重 | 头像旁两项原生 Popover；方向键导航、Tab / Shift+Tab 退出、Esc 返回、外部点击关闭 | [账户](assets/2026-11-04-product-prototype-refined/account-1280.png) |
| 设置空而重 | 外观收为紧凑选择组；字段最大 480px；长提示块改为一句辅助文字；目录 244px，品牌副标题不折字 | [通用设置](assets/2026-11-04-product-prototype-refined/settings-1280.png) |
| 群头像和品牌 | 2×2 网格完整落入 36px 容器；不压标题；主助手统一薄荷圆形 SVG，移除顶部重复 logo | [群聊](assets/2026-11-04-product-prototype-refined/partial-1280.png)、[首次使用](assets/2026-11-04-product-prototype-refined/first-1280.png) |
| 导航难辨认 | 同一入口清单支持展开文字态、收起时悬停 / 键盘提示 | [展开态](assets/2026-11-04-product-prototype-refined/navigation-1280.png)、[键盘提示](assets/2026-11-04-product-prototype-refined/navigation-tip-1280.png) |
| 375 正文被挤压 | 隐藏常驻导航，用带文字的抽屉；评审工具折叠；面板与抽屉焦点隔离并可返回 | [375 聊天](assets/2026-11-04-product-prototype-refined/return-375.png)、[抽屉](assets/2026-11-04-product-prototype-refined/navigation-375.png) |
| 气泡描边不一致 | 用户与助手均无描边，由对齐、角色与中性表面区分 | 计算样式断言通过 |
| 状态误导 | 未确认计划只显示“待你确认”，不画开启开关；能力开关仍表示真实的演示开关状态 | 详情截图及三宽断言 |
| 文档混版 | 正文统一为提案 4；v1–v3 放入沿革；D1/D3/D4/D9 仅原型采纳，D5 保留 26/17，生产实施未获批准 | 方案 §11 / §15 / 修订沿革 |

这轮不是在三个文件末尾叠一层覆盖：已移除旧颜色定义、深色覆盖及重复的按钮 / 开关实现，
共有规则集中维护；生产源文件没有改变。生成快照可用 `--check` 防止漂移。

## 前一份实践建议如何采用

采用适合个人工作助手的部分：4px 间距节奏、受控排版、状态语义、共享表面、键盘焦点、空态与失败路径、
长名称、深色模式，以及模型能力读取的[静态骨架等待态](assets/2026-11-04-product-prototype-refined/model-loading-1280.png)。
模型等待明确标为模拟，由评审选择结果，不按计时器伪造验证完成。

原文把 Dailybot 当成 Slack 团队打卡产品，因此没有加入团队 KPI、邀请团队、打卡表单或团队模板库。
Command Palette、复杂表格库及新的组件依赖也没有为了“显得专业”而加入本轮原型。
真人首次使用测试仍未进行，不把脚本验证当作用户研究。

## 实际验证与修复记录

- 隔离 Chromium：桌面 1280×820、1920×1080，兼容 375×900；未使用日常浏览器资料。
- [集成回归](assets/2026-11-04-product-prototype-refined/interaction-checks.json)：72 项，覆盖模型验证与草稿返回、计划原卡确认、Page 修订 / 恢复 / 导出、助手职责与草稿隔离、渠道待核、快照单次附加、电脑停止核对、更新保护、13 个设置目的地三宽检查。
- [本轮设计回归](assets/2026-11-04-product-prototype-refined/design-checks.json)：60 项，覆盖头像边界、共享控件计算样式、设置宽度、气泡、账户菜单、导航提示、抽屉 / 面板键盘、长名称及三宽截图。浏览器异常和外部请求均为 0。
- 三个应用原型脚本通过 `node --check`；生产 token 快照逐字检查通过；文档链接及本轮文件差异已检查。
- 独立只读审阅实际复验了账户、群头像、计划状态、窄屏抽屉 / 面板、设置字段及键盘提示。

验证中发现并修复：间距收敛使群头像网格超出 2px；账户最后一项 Tab 未退出；窄屏评审按钮挡住面板关闭；
未确认计划显示淡绿色开启开关。修复后重新验证相关路径。原型仍手动推进合成执行事件。

本人查看整屏后的三个检查：

1. **两个控件去同一全局目的地？** 没有重复全局目的地。展开 / 收起共用同一导航清单；回访芯片定位原聊天中的事实。
2. **入口与目的地名称一致？** 助手详情、群聊详情、成果、待处理、目标、设置一致；待处理只有“回到原聊天”。
3. **同屏两套冲突面板或按钮？** 本轮统一了共享控件及卡片表面。右栏仍只有一个面板；独立复核同意这一结论。

未验证：真实模型、外部认证与消息、系统通知、真实电脑操作、客户端升级、生产恢复、实体手机、跨网络、读屏软件及真人可用性。
这些仍以 ROADMAP 及对应真实验收为准。

## 视觉证据与历史

- 回访：[1280](assets/2026-11-04-product-prototype-refined/return-1280.png) · [1920](assets/2026-11-04-product-prototype-refined/return-1920.png) · [375](assets/2026-11-04-product-prototype-refined/return-375.png)
- 模型设置：[1280](assets/2026-11-04-product-prototype-refined/models-1280.png) · [1920](assets/2026-11-04-product-prototype-refined/models-1920.png) · [375](assets/2026-11-04-product-prototype-refined/models-375.png)
- [阅读修订](assets/2026-11-04-product-prototype-refined/revision-1280.png) · [深色设置](assets/2026-11-04-product-prototype-refined/dark-settings-1280.png) · [长助手名](assets/2026-11-04-product-prototype-refined/long-name-1280.png)

[03 历史交互结果](assets/2026-11-04-product-prototype/interaction-checks.json)与历史截图保留，未覆盖。
03 当时“同屏未见不协调”的观察不足以证明底层样式统一；用户复核指出了这一差距，本轮以共享规则和计算样式补证。
已确认设置视觉基准也保持原样。当前修改仅在设计原型、方案、验收和文档索引，未迁移到客户端。

## 工作状态的后续视觉微调

根据 Owner 的截图反馈，状态标签改为正文层级，停止改为视觉轻量、44px 命中区的文字操作；
说明与工具步骤按状态正文左侧对齐，步骤移除额外描边容器。

隔离 Chromium 下检查 1280、1920、375 宽度：状态与停止的垂直中心对齐，
实际按钮为 46×44px；步骤可展开，键盘焦点可见，停止可触发，未发现横向溢出或页面异常。
Impeccable 检测未报告问题。
[1280 截图](assets/2026-11-04-work-status-refined/dailybot-steer-1280.png) ·
[1920 截图](assets/2026-11-04-work-status-refined/dailybot-steer-1920.png) ·
[375 截图](assets/2026-11-04-work-status-refined/dailybot-steer-375.png)。
旧截图和其 manifest 保留为先前版本的历史记录。仅验证静态交互稿，未修改客户端。

## 按钮体量的后续调整

此前将 44px 命中区直接渲染成同高的按钮表面，导致 Page 工具栏和计划卡的按钮过大。
现将普通动作的可见表面改为 36px，保留至少 44×44px 命中区；
图标为 16px，主 / 次 / 轻操作保持各自的色彩层级。生产 token 的 28 / 36 / 44 是可复用尺寸，
并非要求所有可见按钮都为 44px；这里的 44px 命中区来自本项目已确认的视觉基线。

隔离 Chromium 验证 1280 / 1920 / 375：卡片操作和 Share 的命中高度为 44px、表面为 36px，
键盘打开编辑、分享菜单打开和关闭通过；窄屏 Page 关闭按钮同一行。
同时修复通知设置卡片在 375px 下的横向溢出；既有 72 项交互回归通过。
[计划卡截图](assets/2026-11-04-button-refined/decision-1280.png) ·
[Page 截图](assets/2026-11-04-button-refined/page-1280.png) ·
[三宽测量](assets/2026-11-04-button-refined/checks.json)。
本次仍仅调整静态交互稿，旧截图和尺寸检查保留为历史证据。

## 2026-11-05 · 起步任务重复边框

上轮将普通操作统一为 36px 可见按钮时，起步任务复用了普通按钮类，
而任务行本身已有卡片边框，两层叠加形成重影。现将任务行明确作为卡片行，
不再生成普通按钮的伪元素边框；保留独立的点击区和键盘操作。

隔离 Chromium 检查 1280 / 1920 / 375 三宽起步状态与键盘触发，并检查
13 个设置页、成果 / 目标 / 待处理 / 助手详情及 Page 中可见按钮的重复边框，
共 51 个检查通过、无页面异常。范围限于本轮实际覆盖的原型状态。
[修复后截图](assets/2026-11-05-starter-surface/first-1280.png) ·
[检查结果](assets/2026-11-05-starter-surface/checks.json) ·
[复现脚本](assets/2026-11-05-starter-surface/verify.cjs)。
客户端未修改。

## 2026-11-05 · 全稿样式复查

针对按钮重影反馈，重新检查 8 种聊天预设状态、13 个设置目的地、4 类面板，
分别在 1280、1920、375 宽度查看；还检查模型新增 / 密钥 / 测试与新建助手对话框，
共记录 80 个页面状态。浅色与深色另选代表场景查看。

修正的问题：

1. 设置页的“添加服务 / 添加记忆 / 新建技能”与右上角关闭按钮的命中区域相交；
   为页标题操作保留关闭按钮空间。
2. 窄屏设置实体卡片强制换行，使开关和操作掉到孤立的第二行；改为有空间时同行，
   内容较长时仍可自然换行。
3. 模型连接失败时出现绿色状态点、红底中的次要恢复按钮继承错误色；
   状态点与标题统一错误色，恢复按钮采用普通次要操作色。
4. 浅色头像的字母与背景对比度约 4.47:1，改用现有更深的文字 token。

回归：80 个页面状态的截图及扫描无重复边框、实际可见控件相交、横向溢出或页面异常；
另有 35 项针对关闭按钮、窄屏开关对齐、失败色、头像对比、起步卡与深色主按钮的检查通过，
既有 72 项交互回归通过。对比度脚本对使用伪元素绘制背景的按钮曾产生误报；
针对深色主按钮按其实际背景重新测得约 10.32:1，不将抽样结果当成全站 WCAG 认证。

[复查结果](assets/2026-11-05-full-visual-review/sweep/audit.json) ·
[截图与复查脚本](assets/2026-11-05-full-visual-review/sweep/) ·
[针对性检查](assets/2026-11-05-full-visual-review/checks.json) ·
[1280 模型设置](assets/2026-11-05-full-visual-review/models-1280.png) ·
[375 通知](assets/2026-11-05-full-visual-review/notifications-375.png) ·
[失败状态](assets/2026-11-05-full-visual-review/failure-1280.png)。
检查为合成交互稿的当前可达状态；不是实体手机、真实服务、生产客户端或读屏器验收，
也没有穷举所有可能的内容、交互顺序和主题组合。

## 2026-11-05 · 设置页标题操作对齐

Owner 指出“添加服务”没有和任何内容对齐。原因是上一轮只为防止标题动作与关闭按钮重叠，
给 `.ws-head` 加了 56px 右内边距，使动作相对正文与下方卡片右边缘缩进；
之前的“不重叠”检查没有验证视觉对齐，复查不充分。

现在关闭按钮单独留在弹层上方，标题区下移避开它，不再缩进标题区右侧；
桌面下主操作与卡片右边缘对齐，并与标题行垂直居中；窄屏仍在标题说明下方左对齐。
同一规则适用于模型服务、共用记忆、技能。

隔离 Chromium 对 1280 / 1920 / 800 / 375 检查三个页面：
桌面按钮和卡片右边缘误差不大于 1px，与标题中心误差不大于 2px；
四宽均不压关闭按钮，键盘可触发对应操作，无页面异常或横向溢出。
既有 72 项交互回归通过。
[模型设置截图](assets/2026-11-05-setting-alignment/models-1280.png) ·
[窄屏截图](assets/2026-11-05-setting-alignment/models-375.png) ·
[测量结果](assets/2026-11-05-setting-alignment/checks.json) ·
[复现脚本](assets/2026-11-05-setting-alignment/verify.cjs)。
仅验证静态交互稿，未修改客户端。

## 2026-11-05 · 输入框对齐

Owner 指出输入提示相对加号偏上：此前单行 textarea 为 45px 高，
行高和 8px 上下内边距没有填满高度，文字行相对旁边 44px 图标没有居中。
现在统一为 44px 单行高度、24px 行高与 10px 上下内边距；
自动扩展从同一高度开始，多行时最后一行与图标对齐。
同时修正回访“新交付”提示误叠普通按钮表面导致的双边框。

在隔离 Chromium 下，1280 / 1920 / 375 宽度的占位、已输入、三行输入、
清空和 Page 输入框都检查了文字行与两侧图标中心位置（误差不大于 1 CSS px）；
多行扩展、发送可用状态及同屏提示单层边框通过。
[空态截图](assets/2026-11-05-composer-alignment/empty-1280.png) ·
[多行截图](assets/2026-11-05-composer-alignment/multiline-1280.png) ·
[测量记录](assets/2026-11-05-composer-alignment/checks.json) ·
[复现脚本](assets/2026-11-05-composer-alignment/verify.cjs)。
截图是隔离浏览器的原型，未测试实体手机、系统字体差异或生产客户端。

## 2026-11-05 · 文字、图标与按钮对齐复查

按 Owner 要求，对聊天预设、13 个设置入口和主要面板在 1280 / 1920 / 375 宽度重新检查；
再在 1280 / 375 宽度操作 18 组深层流程，覆盖模型验证 / 授权、渠道、窗口快照、电脑授权、
搜索、记忆、技能、权限、更新、助手与计划、资料、能力、目标、成果历史及群聊编辑。
另查看两种宽度的浅色和深色代表场景。

实际修正：

1. 窄屏右侧面板打开时，底层导航按钮仍以更高层级显示，和面板“返回”箭头叠在一起；
   现在底层工作区不可操作时同步隐藏该按钮，关闭面板后恢复并返回焦点。
2. 权限卡片“当前工作区”会被拆成最后一个单字；将短语作为一个不可拆分单位。
   较长尾部操作换行时与卡片右侧对齐，其他卡片有足够空间仍同行。
3. 设置说明和面板段落使用更均衡的换行，减少末行仅余单字；浏览器不支持时回退正常换行。

复核：主页面 75 个宽度 / 场景组合及 76 个深层页面状态的自动检查未发现所覆盖的
按钮图标与单行文字中心明显偏离、卡片行图标与内容错位、双层按钮边框或横向溢出；
检查范围和截图见同目录脚本与结果。另独立针对这次改动做了 24 项检查，
已有聊天流程 72 项、输入框对齐 46 项、设置标题对齐 70 项回归通过。
上述脚本按盒子和文本行测量，不能证明每种字体的字形光学对齐，也不能替代本人看图；
本次还逐组查看桌面 / 窄屏截图及深色代表页。

[整改与检查](assets/2026-11-05-comprehensive-alignment/checks.json) ·
[主页面测量](assets/2026-11-05-comprehensive-alignment/report.json) ·
[深层流程测量](assets/2026-11-05-comprehensive-alignment/deep-report.json) ·
[全部截图及脚本](assets/2026-11-05-comprehensive-alignment/sweep/) ·
[权限窄屏](assets/2026-11-05-comprehensive-alignment/permissions-375.png) ·
[目标详情窄屏](assets/2026-11-05-comprehensive-alignment/goal-detail-375.png)。
仍只覆盖原型中本轮操作到的合成状态，不代表对所有数据、字体、主题组合、
实体手机、读屏器或真实客户端完成验收；未修改客户端。

Impeccable 静态检测对现有版本对比的 3px 修订标记报出一项风格提醒；
该标记承载已确认的修订语义，本轮对齐调整保留，未把提醒当成对齐错误。
