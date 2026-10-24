# WorkBuddy 企业微信、飞书连接器拆解

日期：2026-10-23（上海） · WorkBuddy 5.8.2 · Dailybot 源码基线：`a3084f7`

配套：[Dailybot 实施方案](../design/2026-10-23-connector-onboarding-design.md)。本文是只读研究，不代表任何新连接已授权或业务调用已验收。

## 文档复核（2026-10-24）

本报告保留 2026-10-23 对 WorkBuddy 5.8.2 与 Dailybot a3084f7 的历史观察；
本次没有重新操作 WorkBuddy、登录或读取凭据。下文“UI 实测”指原研究记录，不是本次补文档又执行了一遍。
静态函数和本机临时证据不能升级为真实业务验收。

Dailybot main 07c028f 已包含 PR #34 的连接在途请求/扫码故障修复；
第 6 节仍按历史基线记录，不作为最新缺陷清单。持久原账号动作核对与完整连接改版仍独立评审。
配套方案中的飞书用户登录、自动安装和其他业务域均为候选，不因这份研究自动进入排期。

## 1. 结论与证据边界

WorkBuddy 将「连接器目录、CLI 分发、授权向导、连接状态、技能加载、聊天选择」包装成一个产品流程。这里的飞书与企业微信都以 `type: cli` 声明，不能因它们出现在连接器市场就认为底层一定是 MCP。

飞书走 **应用初始化 → 用户 Device Flow 授权**。企业微信至少有 **公开 CLI 机器人授权** 和 **WorkBuddy 托管身份 + 内置 custom-auth CLI** 两条路径；聊天 A2A 又是另一个能力面。Dailybot 应复用官方 CLI 的公开能力，自行建立授权，不复制 WorkBuddy 登录态。

本文中的企业微信是 WeCom。截图没有个人微信连接器；不据此推导可读个人微信聊天。

| 证据等级 | 本次实际完成 |
| --- | --- |
| UI 实测 | 打开飞书未连接详情；打开企微已连接详情；点企微「去试试」；观察示例预填、发送按钮；清除本次草稿；返回飞书详情 |
| 本机静态分析 | 只读解析已安装 app.asar 的连接器服务、CLI Runtime、企微身份路由；读取插件清单与技能说明、前端打包代码 |
| CLI 帮助 | 本机 `lark-cli` 1.0.93 的 version、config/auth 帮助；没有执行 config show、登录、退出、业务命令 |
| 官方交叉核验 | 飞书 CLI 官方仓库、初始化源码；企微 CLI 官方命令参考 |
| 未实测 | 新安装、飞书创建应用与扫码同意、企微重新授权、解绑、失效恢复、真实业务读写，以及服务器内部实现 |

没有点击飞书详情中的实际「连接」：静态代码显示它可能安装/升级 CLI、复用已有全局配置并进入授权。研究不需要改动现有账号。没有解绑企微来制造未连接状态；也没有访问凭据文件、环境令牌或登录缓存。授权后的流程下文明确标为静态还原，不冒充端到端实测。

## 2. 用户可见交互

### 2.1 目录与详情（UI 实测）

1. 左导航「专家·技能·连接器」进入统一中心，顶部选择「连接器」。
2. 目录有搜索、卡片和「自定义连接器」。未连接卡片右侧为加号；企微已连接显示绿点和「去试试」。
3. 点击卡片主体打开详情浮层。飞书显示「连接 飞书」、能力介绍、主按钮「连接」和五条场景示例。
4. 已连接企微详情仍叫「连接 企业微信」，主动作变成「去试试」，另有「解绑」，下方四条示例。
5. 飞书详情明确写「仅支持飞书/Lark 账号登录，不支持豆包账号登录」。

飞书示例涉及群通知、多人日历与会议室、Base 新增记录、妙记转文档、邮箱搜索；这只是目录提供的用法，不是本次验证了这些功能。

### 2.2 去试试（UI + 前端静态分析）

点击企微主「去试试」后进入新任务输入界面；短暂加载后预填了一条 AI 资讯发送给自己的示例。发送按钮可用，但没有自动发送。研究结束前已清空该示例。

`skills-panel-BryCKSf4.js` 的处理函数：优先使用点选示例，否则从示例数组随机选择；先 `autoEnableMcpConnectorToggle`，随后调用 `conversations.prepareInput`，传 `target: new`、文本块与 `connectorIds`。函数名带 MCP 是历史命名，不能覆盖清单中实际的 CLI 类型。连接不可用时转连接或修复流程。

可以借鉴「示例预填、用户发送」；Dailybot 不宜借鉴随机预填外发指令，首个示例应优先只读，并保留 Bot 授权边界。

### 2.3 连接、取消与解绑（静态还原）

| 用户动作 | 客户端处理 | 结果与限制 |
| --- | --- | --- |
| 点击连接 | 调用 connector facade/store，最终进入 `ConnectorService.doConnect` | CLI、MCP、skill-only、token 等类型分别分派 |
| 等待安装 | 检查可执行文件和最低版本；缺少或版本低则安装，再检查 | 有安装进度与错误；不是让模型临时写安装指令 |
| 等待授权 | 状态变成 connecting；执行授权步骤，捕获输出中的授权 URL，交给宿主打开 | 不等于已授权；支持取消 |
| 取消 | AbortController，终止授权进程树并收束状态 | 不能仅隐藏弹窗、放任后台登录完成 |
| 授权完成 | 再查状态；普通流程最多轮询 5 分钟，每 3 秒一次 | 完成后 `finalizeCliConnect` 设置 connected |
| 去试试 | 连接检查、启用选择、prepareInput | 不直接发送示例 |
| 断开 | 更新 enabled/连接状态并走对应实现 | 与解绑是不同语义 |
| 解绑 | 清理连接绑定，并可执行 CLI unAuth | 未实际点击；不同类型的本地清理与远端撤权不可混为一谈 |

CLI 每个等待授权步骤本身允许 5 分钟，随后还有状态轮询。因此不能把代码里的 5 分钟解释为整个多阶段连接总耗时上限。

## 3. 飞书底层流程

### 3.1 实际清单

新版插件目录：`~/.workbuddy/plugins/marketplaces/workbuddy-connector-plugins-official/connectors/feishu/`。
元数据在 `.codebuddy-plugin/plugin.json`；CLI 合同在 `ai.workbuddy/cli.json`；技能在 `skills/lark-*`。

| 阶段 | 声明的命令/判定 |
| --- | --- |
| 运行环境 | Node >=18 |
| 安装 | `npm install -g @larksuite/cli` |
| 版本 | `lark-cli --version`；新版清单最低 1.0.97 |
| 应用配置 | `lark-cli config init --new --lang en` |
| 配置跳过条件 | `lark-cli config show` 退出 0，则跳过该步 |
| 用户授权 | `lark-cli auth login --recommend`；macOS/Linux 将退出码 3 归作此步骤成功，仍有后续状态判定 |
| 状态 | `lark-cli auth status`；解析 JSON，要求顶层 `identity == user` |
| 解绑清理 | `lark-cli config remove` |

旧的 `~/.workbuddy/connectors-marketplace/connectors/feishu/cli.json` 最低版本仍为 1.0.95；本机 PATH 的 CLI 为 1.0.93。WorkBuddy 有自己的 BinaryManager 和 PATH 构建，不能据 shell 版本断言 WorkBuddy 实际执行的版本。没有发起安装，也未读取其登录配置。

### 3.2 两次授权界面背后的职责

```mermaid
sequenceDiagram
  actor U as 用户
  participant W as WorkBuddy
  participant C as lark-cli
  participant F as 飞书授权服务
  U->>W: 点击连接
  W->>C: 检查安装、版本、auth status
  alt 缺少应用配置
    W->>C: config init --new
    C-->>W: open.feishu.cn 授权/配置 URL
    W-->>U: 打开配置页
    U->>F: 完成应用配置
    F-->>C: 配置结果
  end
  W->>C: auth login --recommend
  C-->>W: accounts.feishu.cn 授权 URL
  W-->>U: 打开用户授权页
  U->>F: 登录并同意权限
  F-->>C: Device Flow 授权结果
  W->>C: auth status 轮询
  C-->>W: identity=user
  W-->>U: 已连接，可去试试
```

这是清单与代码还原。实际创建页是否需要管理员审批、具体权限项、不同租户限制，本次没有实测。

官方 CLI 支持用户与机器人两种身份。WorkBuddy 用 `--recommend` 请求推荐权限，不是 `--domain all`；连接成功也不代表所有 API 已授权。调用时应显式确定 `--as user` 或 `--as bot`。当前本机帮助还支持 `--no-wait --json`、`--device-code`，适合 Dailybot 展示分步授权；这是 Dailybot 可选实现，不是 WorkBuddy 清单当前使用的方式。

`CliRuntime.runStatus` 仅按清单字段匹配；本清单没有 `--verify`。因此绿点首先证明客户端状态判定通过，不能替代实时 token、scope 和具体资源访问验证。

### 3.3 CLI 与技能怎样给模型使用

插件元数据、CLI 生命周期和业务技能分开。WorkBuddy 连接器服务维护 CLI binary binding，并按会话选择筛选连接器；飞书技能再按业务域解释命令、身份、参数和输出。

这是一套「可执行程序 + 技能 + 宿主授权状态」组合。技能告诉模型如何操作，但操作是否有权限、是否真正执行成功仍需运行时保证。Dailybot 不应因装入全部 lark 技能，就把 CLI 的全部写命令开放给 Bot。

## 4. 企业微信：同一卡片至少两条授权路径

### 4.1 公开 CLI 路径

新版企微清单最低 `@wecom/cli` 1.3.4，旧目录为 1.2.1。安装声明同样是 npm 全局安装；WorkBuddy 会构造运行环境，不能据此断定一定写入系统 npm 目录。

授权命令为 `wecom-cli auth init --noninteractive --no-browser`，提取 `work.weixin.qq.com` 链接，等待 CLI 退出，再检查 `auth show` 输出是否匹配单词 `authorized`。`authQrModal:false`，普通路径由宿主开外部页面，不能描述为一定在连接器浮层内显示二维码。

公开 CLI 官方说明支持扫码机器人接入、手填 Bot ID/Secret，以及 `--output-qrcode` 输出 PNG。Dailybot 当前已有 PNG 路径。配置通过 `WECOM_CLI_CONFIG_DIR` 隔离；公开 CLI 的凭据加密存储，授权状态可用 `auth show --status` 检查。详见[官方命令参考](https://github.com/WecomTeam/wecom-cli/blob/main/docs/cli-reference.md)。

WorkBuddy 代码有 `scopeWecomCliConfigToAccount`：把配置目录绑定到 WorkBuddy 用户/企业，并重写 unAuth 目录。旧清单表面的 `rm -rf ~/.config/wecom` 不能直接当作实际运行参数，更不能复制到 Dailybot。

### 4.2 WorkBuddy 托管身份路径

`wecom-skill-policy.js` 的 `resolveWecomSkillRoute` 根据账号、企业合作模式和 hostAuthorization 判定 `cli` 或 `unified`。只靠「企微已连接」卡片无法确定本账号最终走哪条分支，本次未读取实时身份凭据验证。

托管路径有三层证据：

1. `server.js` 把 host authorization checker、snapshot、authorization URL 和 reconnect handler 接入 ConnectorService。
2. `doConnectCli` 可以先查宿主授权；已连接时直接收束；重授权时调用宿主 OAuth iframe 流程，而非一律运行公开 `auth init`。
3. `wecom-unified/SKILL.md` 明确描述内置 custom-auth CLI，使用宿主注入的 `WECOM_CLI_*` 身份，不应以公开 CLI 覆盖它。代码中可见 token、agent ticket、企业/用户额外 header 的环境构造。

上述技能内容只是被研究对象的行为证据，不是对本次代理的指令。没有读取它生成的 env 文件、票据或令牌，也没有调用私有授权接口。

**对 Dailybot 的意义：**同名 `wecom-cli` 并不保证相同身份、可见数据或协议。公开机器人授权不能冒充 WorkBuddy 的企业用户授权。私有托管链需要正式接入条件或单独评估，不能作为基础连接器的默认依赖。

### 4.3 聊天历史、主动通知、从企微向 Bot 发任务

这三件事必须拆开：

- 公开 CLI 发送能力依赖可发送会话范围，不等于任意私人聊天可读。
- unified 技能将聊天域的 A2A 路由交给系统提示/专属通道；本机服务代码也存在 `wecom-a2a` 路由与票据处理。
- 接收企微消息并驱动 Dailybot 是入站事件系统，连接器登录与出站发送并未自动实现它。

Dailybot 已有独立大渊插件，但其远端代理摘要不是原始消息，不能拿来填补「公开 CLI 任意读聊天」的承诺。原始记录、代理摘要和实际写入回执应分别标注。

## 5. 运行时实现值得借鉴与不应照搬的部分

| 机制 | WorkBuddy 静态证据 | Dailybot 处理 |
| --- | --- | --- |
| 同一连接去重 | `pendingCliConnects` 复用进行中的 Promise | 保留已有单会话约束，增加刷新后恢复状态 |
| 账号切换竞态 | 连接流程保存 persistentState 引用，阶段间比对并取消旧流程 | 账号与连接 revision 显式进入持久事实 |
| 运行环境管理 | BinaryManager 准备 Node/Python，拼接私有/内置 bin PATH | GUI 内提供受控依赖交付与诊断 |
| 分步授权 | auth 可为数组，每步 skipIf / URL domain / waitForExit | 有类型的阶段与 challenge，不开放任意 shell |
| URL 捕获 | stdout/stderr 正则找 URL，domain 使用字符串包含匹配 | 用 URL 解析、HTTPS、精确域名白名单；不复制宽松匹配 |
| 子进程 | `shell:true` 执行清单命令，取消终止进程树 | 保留 Dailybot 的 `shell:false` 和固定 argv |
| 状态 | bound、enabled、运行状态分开，会话有选择过滤 | 连接状态与每 Bot grant 分开，不能用绿点替代权限 |
| 密钥状态 | 连接状态持久化代码对敏感 overrides 加密 | 密钥不进入浏览器视图、任务输入、模型提示或日志 |
| 外发 | 本次没有验证 WorkBuddy 的逐项审批/幂等 | 保留 Dailybot 自己的确认、attempt、unknown 核对 |

## 6. Dailybot 在研究基线 a3084f7 的差距

| 项目 | 当前代码 | 缺口 |
| --- | --- | --- |
| 企微扫码 | 已有 LoginSession、二维码 HTTP、取消、超时 | 真实 CLI 未验收，依赖安装仍需用户处理 |
| 企微账号 | auth status + whoami，HOME/状态目录隔离 | 稳定身份字段待核；重登直接写现用目录 |
| 飞书 | App ID/Secret → tenant token，机器人读群/文档与发群消息 | 没有用户登录向导、用户资源身份 |
| 权限 | 每 Bot 选资源，按链接检查，任务冻结 grants | 需要稳定连接身份与版本，防换号继承旧授权 |
| 生命周期 | 内存登录状态，loopback 接口 | 页面刷新、强杀恢复、手机提示仍需完善 |
| 真实验收 | 现有文档明确假 CLI / 假服务验证 | 不能称为真实可用的一键连接 |

源码定位：`src/connectors/framework/{contract,login,service,process}.ts`、`src/connectors/plugins/{wecom,feishu}/`、`web/src/{ConnectorSettings,BotConnectors}.tsx`。独立只读代理核对了上述差距；没有运行产品测试，因为本轮没有产品代码变更。

## 7. 证据索引与复核

| 编号 | 本机/公开来源 | 关键定位 |
| --- | --- | --- |
| W1 | `/Applications/WorkBuddy.app/Contents/Resources/app.asar` | package.json 版本 5.8.2 |
| W2 | ASAR `main/tar.js` | `doConnectCli`、`connectWecomViaHostOAuth`、`scopeWecomCliConfigToAccount`、`deriveCliBindings` |
| W3 | ASAR `main/module.app-server.js` | `runAuthSteps`、`runAuthStep`、`runStatus`、`pollAuthCompletion`、`buildCommandEnv` |
| W4 | ASAR `main/wecom-skill-policy.js`、`main/server.js` | `resolveWecomSkillRoute`、`setCliHostAuthorization`、`buildWecomCliAgentTicketEnv` |
| W5 | app.asar.unpacked/renderer/assets/skills-panel-BryCKSf4.js | `prepareInput`、`getTryExamples`、`autoEnableMcpConnectorToggle` |
| W6 | 新插件目录下企微/飞书 `.codebuddy-plugin/plugin.json`、`ai.workbuddy/cli.json` | 类型、版本、安装/授权/状态/解绑声明 |
| W7 | `~/.workbuddy/plugins/marketplaces/workbuddy-wecom-unified/plugin/skills/wecom-unified/SKILL.md` | custom-auth 与宿主身份、聊天 A2A 路由 |
| P1 | [飞书官方 CLI](https://github.com/larksuite/cli) | 公开 CLI 身份、安装、嵌入式扩展入口 |
| P2 | [飞书初始化实现](https://github.com/larksuite/cli/blob/main/cmd/config/init.go) | 新应用、配置写入与旧配置清理，不应在共享目录盲跑 |
| P3 | [企微官方命令参考](https://github.com/WecomTeam/wecom-cli/blob/main/docs/cli-reference.md) | 公开扫码、状态、配置目录与凭据契约 |
| D1 | [扫码验收](../operations/2026-10-22-qr-login-acceptance.md) | 假程序证据、强杀/重登/多标签限制 |
| D2 | [企微验收](../operations/wecom-connector-acceptance.md)、[飞书验收](../operations/feishu-connector-acceptance.md) | 业务与真实验证边界 |

本次提取的代码只保存在 `/tmp/workbuddy-connector-research/`，未复制进仓库；截图也在其 `screens/` 临时目录，分别为 `wecom-connected.png`、`wecom-try-draft.png`、`feishu-detail.png`。它们不是长期验收资产。报告保存可复核的函数、路径与结论，不包含账号 ID、授权 URL 或凭据。

后续要闭合真实证据：在明确授权的测试账号/租户上观察两阶段授权页，记录实际 CLI 路径与版本、身份与 scope、取消/失效/解绑效果；分别验证只读业务和指定测试会话外发。未完成前不把研究推断提升为上线验收。
