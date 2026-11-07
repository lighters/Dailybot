# PR #93 独立审阅意见修复

日期：2026-11-07。审阅基线：base `840dca69`、head `0c3d9109`。
状态：Owner已授权修复并提交原PR；完整检查通过后推送，保持Draft，不合入、部署或发布。

## 独立审阅来源与结论

Owner在PR #93提交独立审阅，报告另两位未参与实现的代理只读核查模型/凭据/预算/服务接线及网关/UI。
审阅逐项检查生产diff、294文件/3263测试、固定/动态E2E、IA/Sweep及三宽浅深截图；结论为两个P2修后复核，暂不合并。
本次修复由实现者完成，不把本人复核称为再次独立审阅。

- [P2：非法网关不能回落固定授权](https://github.com/lighters/Dailybot/pull/93#discussion_r4501600902)
- [P2：重装/接管保留企业网关](https://github.com/lighters/Dailybot/pull/93#discussion_r4501600912)
- 审阅总评附带：fixed→gateway后的enterpriseUsage仍发旧固定码，违反兼容合同。

## 复现与修复

1. **配置存在与配置缺省分开**：bootstrap保留原始输入；显式提供的畸形地址、非HTTPS远程地址和空值都拒绝启动，
   不读取直连Key、不构造固定provider。配置修正后可重试，同数据目录宿主锁已释放。
2. **继承安装配置**：ServiceManager未提供override（undefined）时继承installed plist的地址；字符串显式替换，null显式清除。
   空字符串仍作为配置保存并由bootstrap拒绝，CLI/桌面环境转交与plist读写不再把空字符串压成缺省。
   重复安装不重启服务；仓库→桌面payload接管只更新载荷，保留网关和原数据目录。
3. **一致的凭据兼容检查**：模型auth、状态与enterpriseUsage复用同一守卫；动态模式下旧固定码返回需重新授权，
   在发网络请求前停止。合成服务捕获收到的令牌为空列表，不再出现oldFixedCodeSent。

## 回归证据

先新增回归，在旧实现定向套件9项失败（6个非法配置输入、重装、桌面接管、旧码额度请求）；
修后原63项通过，再补显式空地址安装保持测试。全部使用mkdtemp、合成Key/网关和注入launchctl runner。
没有调用真实launchctl、没有读取用户数据或真实上游Key，没有真实s2api请求。

- `enterprise-fixed.test.ts`：option/environment分别覆盖not-a-url、非HTTPS远程地址、空字符串，及失败释放锁后正常重试。
- `service-manager.test.ts`：重装、桌面接管、显式替换、null清除、空字符串保留。
- 额度查询：真实本地HTTP记录，fixed→gateway状态needs_reauth且收到的请求数为0。
- 完整 `pnpm check --base 840dca692b6a976908279b23b830c61bf510ae9d`通过：294文件 / 3275测试、类型、规则与构建。
- 固定/动态企业E2E、IA与Sweep重跑通过；读回最终Sweep JSON无布局/控制台问题。
  UI没有改动，沿用原截图与独立UI审阅；不伪称新增视觉验收。

## 兼容、备份与回滚

无schema迁移或新依赖。已有合法地址/固定码行为保持；非法地址由静默降级改为明确拒绝启动，管理员需修正配置。
重装不再移除已有地址；若确需清除，用明确的null管理操作而非遗漏环境变量。
部署前备份产品目录、企业私密配置与plist；回滚会重新引入上述配置缺陷，因此回滚前修正地址且避免无覆盖值重装。
原企业任务/凭据回滚限制继续适用，真实上线仍需部署/费用授权和复核。

日志：`/tmp/dailybot-pr93-review-red.log`、`/tmp/dailybot-pr93-review-green.log`、
`/tmp/dailybot-pr93-fix-check-final.log`、`/tmp/dailybot-pr93-fix-e2e.log`。
