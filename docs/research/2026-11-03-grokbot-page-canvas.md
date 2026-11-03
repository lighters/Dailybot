# Grok Bot 0.78.1：Page、Canvas、对话修订与 Share

2026-11-03 · Owner 要求先研究 Grok Bot 实际实现，再做 Dailybot UI；不是继续扩展已否决的 B 原型。
Pi 与既有 agy 会话通过 Rex 分工，只读追踪客户端。本文不复制用户截图中的业务内容，也不收录目标应用源码。

## 1. 方法与证据边界

- 阅读用户指定的 [awesome-reverse-engineering](https://github.com/morluto/awesome-reverse-engineering)
  `36167d66fe97f6d27c4c69c4fde0e6c206000f44`：它是工具索引，不是 Grok Bot 源码或行为证明。
  本轮选择其中适用的 Electron / JavaScript 静态分析路线，不做动态注入或网络拦截。
- 阅读 [REA](https://github.com/morluto/rea) `4b961e3715375971aee6dec848827c9c072d947b` 的 README、JS 工作流与 CLI 帮助。
  在临时目录安装官方 `rea-agents@6.8.0`、`@electron/asar@3.4.1`、`prettier@3.6.2`，均 `--ignore-scripts`；未改项目依赖或 MCP 配置。
- 本机 `/Applications/Grok Bot.app` 版本 **0.78.1**；只读提取 `app.asar` 到临时目录，格式化副本便于逐段阅读。
  ASAR SHA-256：`e8d5e10f94f8b52cd02f696599c8e6503420ad85ceed7b41a27bbff7bff22f4d`。
- REA 对 DocumentPage 与 visualization 两个 chunk 的选择性分析成功：2 文件、0 parse failures；
  **语义图仍 partial / truncated**，719 个其他 JS 文件不在该次语义分析范围。
- REA 主 UI bundle 分析达到 90 秒上限，返回 `provider_timeout` 与 partial evidence；没有把超时说成成功反编译，也未无界重试。
  主 UI 结论来自原始字节、格式化后的调用点与两人交叉核对，不归功于完整 REA 语义恢复。
- 没有运行目标 JS、启动或修改目标应用、读 userData / 私聊 / 凭据、抓取登录流量、请求分享或写服务端。
  分析解包目录不等于验证 ASAR 声明完整性或应用签名；源码能力不等于当前账号开关已启用。

可复核的工具版本、文件摘要、函数字节偏移与 Evidence ID 见[证据清单](2026-11-03-grokbot-page-canvas-evidence.json)。
完整提取与工具输出暂在 `/tmp/dailybot-grok-canvas.m0DxX5/`，不入库；临时文件清理后可按相同应用版本重做。

## 2. 最重要的结论

**Owner 指出的“多 Bot 聊天 → Page 成果卡 → Canvas 阅读 → 继续对话修改”有明确客户端实现支持。**
我们此前将它设计成“工作入口 → 保存为成果 → 进入改稿模式 → 操作页脚”的流程，并不贴近这个模型。

但要纠正两个未经核对的假设：

1. **Canvas 不等于固定的 380px 右栏。** 客户端有由卡片展开的 Stage 阅读层，也有受开关控制的 Stage + 伴随聊天路径。
   Stage 用 fixed / CSS anchor / popover 布局；伴随输入复用当前聊天。不能从一个组件名推导永远是左右分栏。
2. **本版已追到的 Share 是访问权限与链接分享，不是本地文件导出菜单。** 明确出现的是权限档位、Copy link、Open in browser。
   没有在这条菜单链看到 PDF / Markdown / HTML 导出；网页端或其他版本是否提供导出，本轮不能确认。
   用户希望 Dailybot 在右上角导出是有效需求，应标作 Dailybot 的能力适配，而不是声称 Grok 同一路径已有这些选项。

## 3. Page 卡不等于一段长回复

客户端区分 `kind: canvas` 与 `kind: document`，两者可以显示为 Page，不能仅凭用户截图认定底层是哪一种。

| 层次 | 代码中实际做法 | 对体验的影响 |
| --- | --- | --- |
| 消息引用 | 识别 Canvas / Document 地址并解析 locator | 普通回复里可引用文档，文档不是回复文本本身 |
| Canvas 身份 | locator 含 `canvasId`，必要时含 `storeId` | 页面在多轮对话间有稳定身份，不按标题猜是哪份 |
| 预览 | `xIt` 包装预览卡；`JJ` 渲染 iframe；`UJ` 渲染图标、标题和 Page 脚标 | 聊天卡是可打开的成果入口，不需放一排改稿 / 导出按钮 |
| 卡片打开 | 点击 / Enter / Space 调用打开请求；可进入 pageStage 或本地展开 Stage | 同一个页面从缩略预览变成阅读状态 |
| 旧卡 | `CIt` 的 `data-superseded-canvas` 表示被后续更新的旧卡，文案为 Updated below | 减少同一文档在聊天里重复占满屏幕，不等于删除历史 |
| Document | `DocumentPage` 接 Markdown，带目录；可编辑时使用编辑器及 2000ms 防抖回调 | Page 是产品概念，不只一种渲染格式 |

**不能由此推出所有长回复自动生成 Page，或生成即代表用户已采用。** 产物身份 / 发布机制在 Dailybot 仍需明确合同。
旧卡打开最新内容与历史任务的输入证据是不同问题；不能照搬动态刷新而覆盖 Dailybot 的冻结审计快照。

## 4. Canvas 的具体实现

- Canvas frame URL 是 `sand-canvas://frame/user/...` 或 `sand-canvas://frame/store/...`；附带主题、revision、群上下文等参数。
- `JJ → dIt` 创建 iframe：`referrerPolicy: no-referrer`，`sandbox: allow-scripts allow-pointer-lock`。
  这不是简单把 Markdown 画进 HTML `<canvas>`；这里的 Canvas 是包含页面内容与交互的产品阅读层。
- 卡片与展开态使用 `thumbnail` / `stage` presentation。卡片内 iframe 不直接承接普通交互，打开卡片后进入可操作状态。
- `xIt` 的角色由 button 切为 dialog，展开后出现统一顶栏 `qG`；`YJ` 将页面动作与 Share 接到顶栏。
- `VG` 的 fixed + anchor 布局覆盖可用工作区域；背景与焦点有专门管理，并非复用助手详情那种小侧栏。
- `grok_bot_page_stage_chat` 开关控制伴随聊天路径，`hgn` 将 `XJ` 阅读层与 `Uhn` 聊天浮层组合。
  `data-page-stage-chat="docked"`、现有 composer / entries / interactions 的传递是明确证据。

以上仅证明客户端实现，不证明目标账号正在使用哪条分支或最终像素布局。
不将其 iframe sandbox 配置当作安全审计通过；Dailybot 首步应复用安全内容渲染，不为模仿外观放开任意 HTML / JS。

## 5. 为什么继续对话就能修改当前文档

这不是依赖模型“猜用户正在看什么”：

1. Stage 打开时，`pgn` 调用 `holdCanvasReference(zct(locator, title))`。
2. 引用保存 `canvasId / storeId / title`；发送时 `Wct` 将它序列化为富文本中的 `canvasReference` 节点。
3. 提交路径把用户 prompt 与包含该节点的 richText 一起传给 `sendPrompt`。
4. 另有框选 / 批注路径，将局部选择序列化为 `canvasSelection`；它是扩展，不是 Dailybot 首步必须复制的能力。
5. 渲染 revision 与页面更新标记一起参与 frame 刷新；聊天流识别同 canvasId 的后续条目，使旧预览收敛。

因此值得学习的是：**显式“改稿模式”可以不暴露给用户，但可靠的文档上下文绑定不能省。**
服务端如何实际编辑、冲突处理与历史保留本轮未验证；客户端发送了引用不等于模型必然改对或自动完成交付。

## 6. Share 的真实边界

追踪链：`YJ → eFt → MJ → OJ (ArtifactShareMenu)`。

- `MJ` 读取 / 更新页面 share 快照，`OJ` 显示菜单主体。
- `tFt / nFt / QPt` 依据可得权限与团队信息构造访问选择；个人、团队、组织、公开等可用范围受服务返回控制。
- `OJ` 底部明确实现 Copy link（剪贴板）与 Open in browser（打开已有地址），没有把复制链接等同于切换公开权限。
- 已删除 / 不可读 / 缺地址时有禁用或不显示分支，不是一颗无条件可用的按钮。
- 客户端有 `getCanvasShareAccess / updateCanvasShareAccess / setCanvasVisibility` 桥接合同。
  这些说明分享涉及远端访问权限；不代表我们已请求或验证服务端授权。
- Document 的分享与 Canvas 分别有 locator 和权限路径，不能因为都写 Page 就混成一套存储协议。

**Dailybot 可借鉴统一右上动作入口，但现有本地导出与未来公开分享要分清。**
没有公网托管 / 访问控制时不提供假的公开链接，不默认上传文档；Markdown / HTML 等可用格式沿用已实现能力。
打印或原生 PDF 导出若要新增，单独实现验收，不因 Grok 外观而宣称已支持。

## 7. 下一版 Dailybot 设计边界

这不是新一轮自由创作，而是先复现已知路径：

- 多 Bot 窄头像栏、单聊 / 群聊身份、轻量聊天气泡、单输入框与附件入口，参照 Owner 截图；不回到默认标签后台导航。
- 成果在聊天里表现为可打开的 Page 预览，正文与卡片分工，不在卡片底部摆“保存 / 改稿 / 导出”操作流水线。
- 打开成果后进入阅读主视图，继续使用对话提出修改；本轮依据代码选择 Stage + 伴随对话原型，说明开关与布局证据边界。
- 当前文档身份与版本由可信产品状态绑定，切文档 / 切聊天 / 关闭后的绑定生命周期需测试，不能只靠模型提示。
- 右上统一成果动作：本地导出是 Dailybot 适配；公开链接与权限分享未接入就不出现可执行入口。
- 不在这一轮增加富文本直接编辑、局部批注、任意脚本页面、团队分享或完整云电脑。
- 待处理与连接的自创改版已经否决；没有实际参考的部分先保持，不继续借“效率”发明新结构。

需要在新稿中对照实际截图确认视觉，代码分析不能证明“像素级还原”。资料与权限、模拟、截断等真实性边界仍保留。
本报告不修改生产 UI，也不自动批准取消现有成果保存语义；正式替换需先定义显式产物合同与历史兼容。

## 8. 可复现分析命令与结果

工具仅在临时目录安装。以下 `$ROOT` 为临时分析根目录，`$APP` 为从目标 ASAR 提取的目录：

```sh
node "$ROOT/tool/node_modules/rea-agents/scripts/rea.mjs" analyze-javascript-application "$APP" \
  --source-path dist/renderer/assets/chunk-document-page-C2zsWJV9.js \
  --source-path dist/renderer/assets/chunk-visualization-document-DQF12TnQ.js \
  --max-semantic-nodes 6000 --max-semantic-nodes-per-file 3000 \
  --max-semantic-unknowns 2000 --analysis-timeout-ms 60000 --format json
```

另对 `index.eager-app-D1juOWZp.js` 使用 2500 nodes、1000 unknowns、1536 MiB、90000ms：超时，保留 partial evidence。
格式化仅使用 Prettier 解析文本，不加载目标模块。原始函数位置用 UTF-8 字节偏移记录，避免将字符偏移或格式化行号当原始地址。

审阅：agy 独立追踪 Share / Document / 修订引用，Pi 核对主 UI 调用链并收窄“完全无导出”等超出证据的断言。
最终 agy 只读校核 Pass，无必须修改项；双方核验 16 个 UTF-8 函数字节锚点。文件哈希、JSON、链接与 diff 检查通过，
`pnpm check --style-only` 通过；仅研究文档，不把这些检查当产品功能验收。
本次未运行 Grok Bot 业务、未验证真实分享 / 下载 / 服务端写入；没有改变 Dailybot 模型或预算，未提交 / 推送 / 发布。
