# Cue 与 Grok Bot 的连接器 / 插件实现（REA 静态分析）

日期：2026-10-20 · 对象：本机 `/Applications/Cue.app` **1.1.0**（`ai.manus.agents`）与 `/Applications/Grok Bot.app` **0.72.0** · 前置：[Cue 与 Grok Bot 对比](2026-10-17-cue-vs-grokbot.md)、[Grok Bot 架构与差距](2026-10-16-grokbot-architecture-and-gap.md)

## 方法与证据

- REA 6.4.0 `extract-artifact` 与 `analyze-javascript-application`（`record-and-continue`）分别处理两个应用的 `app.asar`，均成功退出：Cue 有 135 个 IPC 操作、55 个主进程 handler；Grok Bot 有 5 个原生扩展、2 个 utility 进程。
- Cue：解码 bundle 中内嵌的 178 个 protobuf 文件描述，取出 `connectors/v1/*`、`app_oauth/v1`、`addon/v1`、`apiproxy/v1`。另外读取了 `addons/*/addon.json`。
- Grok Bot：协调进程 `dist/node-agent-coordinator/main.cjs` 用紧凑字符串描述每条消息（`"名称|编号 字段 类型|…"`），提取了与插件、MCP、连接器授权、密钥相关的约 200 条消息和枚举；界面代码里有工具权限的取值。
- 没有抓包、没有登录、没有读取两个应用的用户数据目录。凡是只从接口名和字段推出的结论，都标为“推断”。

## Cue：一个 Connector 对象，三种接入方式

`connectors.v1.Connector` 是统一对象，`type` 区分三种接入：

| 类型 | 配置 | 用途 |
|---|---|---|
| `BUILTIN` | `BuiltinConfig { built_in: BuiltinID, github_repo[], workspace_services[] }` | 官方内置连接器。`BuiltinID` 有 GITHUB、GMAIL、GOOGLE_CALENDAR、NOTION、FIGMA 等约 30 个；**没有 Gitee**（只在图标库里出现）。 |
| `BYOK` | `ByokConfig { env: VariableItem[], extra_config: UserFormItem[], note }` | 用户自带 Key：表单字段描述输入项。 |
| `MCP` | `MCPConfig { transport: stdio/http/sse, stdio_config, http_config, extra_config }` | 远程或本地 MCP 服务器，支持 OAuth 自动发现与动态注册（DCR）。 |

其他要点：

- **表单字段**：`UserFormItem { key, label, placeholder, is_required, get_link_label, get_link_url, is_sensitive, variable_type: ARGS/ENV/HEADER/SERVER_URL }`。界面按它渲染输入框，敏感项遮蔽，旁边给“去哪里拿”的链接。
- **安装与授权**：`InstallOrConfigureConnector` 统一入口（带 BYOK/MCP/内置配置，或返回 `oauth_url`），`CompleteOAuthBinding`（state + PKCE `code_verifier`）完成绑定，`UninstallConnector`、`ClearToken`、`EnableConnector`。一个连接器可有多个账号（`ConnectorAccount`，可选中、可停用）。
- **GitHub 专门接口**：`GetGithubOauthURL`、`GetGithubRepoList`（分页，带 `check_repo_full_name` 校验某个仓库是否可访问），`BuiltinConfig.github_repo` 保存用户选中的仓库；`ConnectorMeta.github_status`。
- **会话级选择**：`UserUpdateSessionConnectors` 指定本次会话用哪些连接器和账号——连接器装了不等于每个任务都能用。
- **令牌不进沙箱**：沙箱拿到的 `SandboxConnectorRuntimeConfig` 里只有 `fake_token` 与 `token_replacement` 引用；`ReplacementNetworkMatch { schemes, domains, path_prefix, methods }` 与 `ReplacementCredentialMatch { location, name, format, fake_token_prefix }` 描述在哪个请求、哪个请求头里把假令牌换成真令牌。真令牌只在网络代理里出现（推断：由 `apiproxy` 实现）。
- **计量**：`PrecheckToolCredit`（调用前按工具与参数预检）、`ChargeToolCredit`、`RecordConnectorUsage`（工具名、请求、错误）。
- **连接器自带 Skill**：`Connector.skill_config { skill_id }`、`prompt`、`example_prompts`——每个连接器附带一份“怎么用”。
- **插件（Addon）**：`addons/<id>/<version>/addon.json`，`schemaVersion: 1`，按平台声明 helper 程序与 MCP 入口（`transport: socket/stdio`）。目前用于电脑操作和演示录制，不是 GitHub 这类连接器。

## Grok Bot：按 Bot 安装插件，工具分读写授权

- **插件对象** `GrokBotAgentPlugin { plugin_id, name, display_name, description, logo_url, install_mode, variable_names[], mcp_config_json, skills[], mcp_server_names[], connector_type, variables_json, has_configured_variables }`：一个插件 = MCP 服务器配置 + 若干 Skill + 需要用户填写的变量。
- **按 Bot 设置**：`SetGrokBotAgentPlugins { agent_id, plugins[] }`，条目可以是市场插件 id、内联插件（自带 `mcp_config_json`）或配置更新；`SetGrokBotAgentPluginVariables { agent_id, plugin_id, variables, merge_with_stored }` 单独保存变量（Key 等）。
- **工具权限**：`GrokBotToolPermission = ALWAYS_ALLOW / NEEDS_APPROVAL / BLOCKED`，界面还有 `auto_review`。`SetGrokBotMcpToolPermissions { server_id, tools: map<工具,权限>, reads, writes }`：**读和写分别设默认权限**，再按单个工具覆盖；设置页按“reads / writes”两组展示。
- **运行时授权请求**：`ResolveGrokBotConnectorGrant { agent_id, request_id, resolution }` 处理聊天里的“允许访问”卡；`ClearGrokBotConnectorAlwaysAllow` 撤销“总是允许”。
- **密钥**：`SubmitGrokBotSecret { agent_id, entry_id, value }` 与 `ResolveGrokBotCredentialRequest` 是聊天里发起、在单独表单提交的密钥请求；`GrokBotSecret` 只返回名称和说明，不回传值；`CredentialTargetRule { scheme, host, port, registrable_domain }` 限定凭据只能发往哪些主机（与 Cue 的网络匹配同一思路）。另有 1Password 集成。
- **MCP 描述**：`McpDescriptor { server_name, tools[], server_use_instructions, plugin, marketplace }`、`McpToolDescriptor { tool_name, description, input_schema, annotations_json }`；工具结果区分 `McpRejected`、`McpPermissionDenied`（带 `is_readonly`）。
- **GitHub**：没有单独的 GitHub 连接器协议；代码仓库通过 `ConnectScm` 与 MCP 插件接入（2026-10-16 已记录），工具名集合里有 `PrManagement`。

## 两家的共同做法

1. **统一的连接器/插件对象 + 声明式清单**：名称、说明、图标、需要的变量（表单字段）、提供的工具、附带的 Skill。具体连接器只是一份清单加实现。
2. **安装 ≠ 授权给每个任务**：安装一次，按 Bot（Grok）或按会话（Cue）选择启用哪些连接器、哪些资源（Cue 的 GitHub 仓库列表）。
3. **凭据与调用方隔离**：值写入后不回传；只允许发往声明的主机；Cue 更进一步，执行环境里只有假令牌。
4. **工具按读写分级授权**：读默认放行，写默认需要确认或禁止，用户可改为“总是允许”并能撤销。
5. **鉴权方式不止一种**：OAuth（含 PKCE、MCP 自动发现）、用户自带 Key、MCP 服务器自身鉴权。

## 对 Dailybot 的取舍

| 做法 | 是否采用 | 理由 |
|---|---|---|
| 声明式清单 + 内置插件代码 | 采用 | GitHub、Gitee 第一版用内置 TypeScript 插件；与工具注册表（R1-07）同一套元数据。 |
| MCP 插件（stdio/http） | 以后 | 需要外部进程或远程服务器，安全审查与依赖成本更高；清单里预留 `kind`，第一版只实现内置。 |
| 个人访问令牌（BYOK） | 第一版采用 | 本机应用没有可公开的回调地址，GitHub/Gitee 的 OAuth 都要客户端密钥；令牌表单最快且可控。 |
| OAuth / 设备码登录 | 以后 | GitHub 设备码流程不需要回调，适合下一步；Gitee 的 OAuth 需要注册应用。 |
| 令牌只发往声明的主机，插件代码拿不到令牌 | 采用 | 对应 Grok 的 `CredentialTargetRule` 和 Cue 的令牌替换：框架的 HTTP 客户端按清单的主机注入令牌。 |
| 按 Bot 选择仓库 | 采用 | 对应 Cue 的仓库选择和 Grok 的按 Bot 插件；没选的仓库，工具读不到。 |
| 读写分级权限 | 采用读；写以后 | 写入要先有 R4-02 外部动作协议（幂等、回执、结果不确定时核对），第一版只读。 |
| Bot 自己安装插件 | 不采用 | 模型不能扩大自己的权限（AGENTS.md）。 |
