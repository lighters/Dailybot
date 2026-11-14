# C-02：删除账号菜单遗留状态样式

2026-11-14，Rex/agy 实现、Astra复验，基线 `5ed4ded9`。
仅删除 `styles.css` 的 `.account-menu-status`、`.simulation`、`.failed` 三行。
Git `0de652c3` 已移除AccountMenu中相应状态文本DOM；全仓直连、模板前缀和动态类名检索无消费者。
现行 `account-dot` 与菜单动作全部保留，不改入口清单、模型行为或配对/权限。

完整 `TMPDIR=/tmp pnpm check --base 5ed4ded9` 通过：303文件/3378测试及全部构建。
隔离端口4481，IA/sweep均退出0。另以同一合成数据、DOM与尺寸切换两份真实生产CSS，
1280/1920/375的前后PNG字节完全一致，哈希见[精简凭证](../../outputs/audit-account-css-20261114/verification.json)。
本人查看三宽整屏：[1280](../../outputs/audit-account-css-20261114/account-1280.png)、
[1920](../../outputs/audit-account-css-20261114/account-1920.png)、[375](../../outputs/audit-account-css-20261114/account-375.png)。
三问：无重复去处、名称与内容一致、没有同屏两套面板或按钮样式。
独立只读agy核对历史、动态入口、日志与六张账号/Page图，Approve、无阻断；其未自行重跑测试。

仅清理未生效CSS，无产品行为/数据迁移、无发布。revert本提交恢复三条规则即可。
本机完整证据在审计目录 `evidence/c02-*.log` 和 `evidence/css-parity/`，不提交完整运行数据。
