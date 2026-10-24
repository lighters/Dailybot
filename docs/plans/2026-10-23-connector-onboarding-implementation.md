# 企微与飞书用户连接实施记录

依据：../design/2026-10-23-connector-onboarding-design.md。用户已授权直接实施，真实扫码由用户完成。

## 交付顺序与职责

1. 企微真实 CLI 协议探测：独立目录扫码、身份结构、资源读取与重启，根代理负责。
2. 凭据 generation、连接 revision、授权与不确定写入绑定：generation 子代理负责 framework/service、actions、contract、tools、Task 合同及后端回归。
3. 登录页面刷新恢复与文案：login_ui 子代理负责 ConnectorSettings 和相关 UI 测试。
4. 官方 CLI 发现与版本验证：cli_runtime 子代理负责独立模块与测试，根代理接线。
5. 根代理集成、完整检查、隔离宿主实际界面截图及只读独立审阅。
6. 企微闭环通过后再开发 feishu-user；不改变现有飞书机器人连接。

## 共享合同

- LoginView 暂保持现有字段；GET login 用于重连已有会话，不重复 POST。
- ConnectorAccount 新增可选 principalKey；企微必须由真实身份字段生成，不能从显示名猜测。
- ConnectorInstall 保存 principalKey、connectionRevision、credentialGeneration；任务和写入冻结连接绑定。
- generation 目录不可重命名，旧不确定写入只用原身份对账。
- 本轮已获提交与草稿 PR 授权，不合入或发布；不读取用户现有其他应用授权；所有真实探测使用本任务独立目录。

## 初始探测记录（后续结果见本轮收尾）

- 基线：155e422；隔离工作树 connector-onboarding，复用主仓库依赖。
- 官方 wecom-cli 1.3.4；独立目录 auth show --status 返回 unauthorized。
- 受限网络首次获取二维码失败；有网络权限重试成功，二维码已展示用户，等待扫码。
- 测试、真实闭环、UI 验收、飞书用户连接：进行中，尚未完成。

## 2026-10-23 本轮收尾

- 任务 2–4 完成，独立审阅发现的身份/撤权竞态已修复；主代理集成。
- Task 1 真实扫码/身份通过；真实文件读取返回 851008，用户已申请能力、等待管理员审批。
- 最终 pnpm check：225 文件 / 2,273 测试通过。UI 43 项浏览器检查通过；IA、sweep 与三宽度人工看图通过。
- 官方 CLI 实测裁定：配置目录不能写二维码，采用 generation/auth；whoami 实际为带标签身份文本，已改适配。
- 飞书用户连接依照用户指定先后顺序，待企微真实读取闭环后开始。
- 用户已授权提交并创建草稿 PR；本次不合入、不发布，继续保留隔离工作树与本机验收宿主。
