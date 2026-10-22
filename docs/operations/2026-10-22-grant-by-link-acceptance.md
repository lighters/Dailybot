# 按链接或 ID 授权验收（R2-18 第一项）

日期：2026-10-22 夜间 · 分支 `worktree-agent-a7adb1a3fc5842a78`（未合入、未推送） · 设计见 [连接器合同 v2「按链接或 ID 授权」](../design/2026-10-22-connector-contract-v2.md#按链接或-id-授权2026-10-22r2-18)

## 做了什么

- 合同：插件可选的 `checkResource(client, input)`，拿只读客户端，用一次读取证明打得开，返回规范的 `ConnectorResource` 或 `undefined`。
- 框架：`ConnectorService.checkResource(connectorId, input)`（去空白、最长 500 字、不带种类前缀的结果按访问不到；失败原因不回显粘贴原文）；`setGrant` 对列表里没有、且这个助手还没授权的 id 再检查一次，结果 id 必须与它完全相同才授权，只存规范 id；一个被拒不中断其余，报错一次列出全部打不开的 id；同一连接器同时只有一次保存在检查（第二次 409）。没有 `checkResource` 的插件不变。
- 接口：`POST /api/connectors/:id/resources/check`，body `{ input }`（schema 校验，`maxLength` 取 `RESOURCE_INPUT_CHARACTERS`）。不限本机，与列出资源、保存授权一致（不涉及令牌）。
- 飞书：docx 链接（只认 `https://`、不带用户名或密码、域名是 `feishu.cn` 或其子域、路径 `/docx/<27 位 id>`）、`page:<id>`、裸 id → `GET /docx/v1/documents/:id` → `page:<id>`；`oc_…`、`chat:oc_…` → `GET /im/v1/chats/:id` → `chat:oc_…`。不存在为 `undefined`；被拒时写明“添加文档应用”或“把机器人拉进群”。知识库 `/wiki/` 链接与国际版 Lark（`larksuite.com`）不支持（不发请求）。
- 界面：助手详情 → 连接 → “选择群或文档”展开的同一个选择框里，列表下多一行“粘贴链接或 ID”输入框与“加入列表”。检查时按钮写“检查中…”、“保存”不可点；通过后这一项排到列表第一并勾选、输入清空，仍需“保存”；失败时原因用 `role="alert"` 写在输入框下并由 `aria-describedby` 关联，输入保留，改动输入时原因消失。手机宽度（≤800px）下输入框 16px，避免 iOS 聚焦放大。没有新入口、新面板。

## 验证

| 证据 | 结果 |
| --- | --- |
| `tests/connector-service-v2.test.ts`「grant by link or id」6 条：链接解析为规范 id 并授权、链接本身不能授权、检查拿到的客户端没有 `sendJson`；打不开的拒绝且不保存、失败原因不含粘贴原文里的分享令牌、空输入；没有 `checkResource` 的插件不变；多类资源仍要 `<kind>:<id>`；已授权的不重复检查、一个被拒时列出全部打不开的 id；同一连接器第二次保存在检查期间被拒 | 先失败后通过（审阅后新增与改动的断言也先失败） |
| `tests/connector-feishu.test.ts`「feishu check a pasted link or id」4 条（假 HTTP）：链接 / `page:` / 裸 id、群 id、其他域名 / 仿冒域名 `acme.feishu.cn.evil.com` / 带 `u:p@` 或 `u@` 的链接 / `http:` / wiki / 格式错误不发请求、不存在为 undefined、未加入文档与不在群里的可读原因 | 先失败后通过 |
| `tests/connector-integration.test.ts`：经 HTTP 检查链接、访问不到的 400 中文原因、超长输入 400、检查过的 id 能保存授权 | 先失败后通过 |
| `tests/connector-ui.test.ts`：选择框静态渲染只有一个 `.connector-picker`，带有标签的输入框、“加入列表”“保存” | 先失败后通过 |
| `scripts/e2e/e2e-grant-by-link.mjs`（隔离宿主 4405，拦截 `/api/connectors`、授权、列表与检查接口假装飞书已连接；界面是真实页面） | 退出码 0，`failures: []`；另核对检查中按钮“检查中…”且“保存”不可点、错误由 `aria-describedby` 关联、改动输入后错误消失、手机输入框 16px（桌面 13px）。见 `outputs/grant-by-link-20261022/grant-by-link-e2e.json` |
| `e2e-ia.mjs`（`DAILYBOT_E2E_BASE=http://127.0.0.1:4405`） | 退出码 0，`ok: true`，3 个宽度 |
| `e2e-sweep.mjs`（第一轮用改端口的临时副本，审阅修改后用 main 上的 `DAILYBOT_E2E_BASE`） | 退出码 0，没有横向滚动、过小文字、露出的文件框和控制台错误 |
| `pnpm typecheck`、`pnpm check --style-only`、`pnpm build`、`pnpm check` | 全部通过；首个提交时 `pnpm check` 201 个测试文件、1973 个测试通过；审阅修改后重跑连接器相关 18 个文件 261 个测试、typecheck、`--style-only`、build |

浏览器：`playwright-core`（`~/.npm/_npx` 里的副本）+ 本机 Google Chrome 可执行文件的无头模式，每次用全新的临时配置，不用日常配置与登录状态（这台机器上没有 Chromium headless shell）。

没有真实飞书应用验收：需要用户在设置里填写 App ID / Secret，把一篇文档通过“添加文档应用”加入应用后，在选择框里粘贴它的链接，确认能添加、保存，再让助手读取它。

## 截图与「界面改动」三个问题

`outputs/grant-by-link-20261022/`：`grant-by-link-{picker,refused,checking,added}-{desktop,wide,phone}.png`（1280 / 1920 / 375），审阅修改后重新生成，本人看过。

1. **有没有两个控件去同一个地方？** 没有。“加入列表”只在选择框里，作用是检查并加入列表；“保存”仍是唯一的授权动作；顶栏、左栏和详情里的入口没有变化（e2e-ia 通过）。
2. **控件名字和它打开的东西是否一致？** 一致。行尾“选择群或文档”打开的就是群与文档的选择框；输入框的读屏名是“粘贴群或文档的链接或 ID”，占位“粘贴链接或 ID”；按钮名“加入列表”与作用一致：只把一项加进这个列表，不会直接授权。
3. **同一屏上有没有两套样式的面板或按钮？** 没有。输入框沿用设置里连接表单的输入样式（圆角 10px、`--line-strong` 边框），“加入列表”是与“取消”相同的 `settings-button`，错误沿用选择框原有的 `.error`；375 宽度下输入框与按钮同一行、无横向滚动。观察到的一点：错误文字较长时在 375 宽度下折成三行，可读，不影响布局。

## 安全要点（供独立审阅）

- 授权表只会存插件检查返回、且与请求 id 完全相同的规范 id；粘贴的链接文字不进入授权表，也不传给模型。
- 保存授权时对不在列表里的 id 重新检查一次，检查后被撤走访问的资源保存时会被拒。
- 检查只拿到只读客户端（测试断言没有 `sendJson`）；飞书只对 `https://*.feishu.cn/docx/…` 链接发请求，请求路径中的 id 先过格式校验再 `encodeURIComponent`，所以任意输入不能改变请求的主机或路径。
- 接口用 POST，链接不进 URL 和访问日志；长度在 schema 与服务里各限 500 字。
- 多类资源插件的 `<kind>:<id>` 规则对检查结果同样适用，检查不能用来绕过种类隔离。
- 检查失败的原因不回显粘贴原文（可能带分享令牌、查询参数）；保存时的“令牌访问不到：…”只列请求里的 id。
- 保存只检查这个助手还没授权、列表里又没有的 id；同一连接器同时只有一次保存在检查，重复点击不会堆积请求。已授权的不重复检查，读取时仍以服务实际答复为准。
- 带用户名 / 密码的链接与仿冒域名不发请求（测试覆盖）。
