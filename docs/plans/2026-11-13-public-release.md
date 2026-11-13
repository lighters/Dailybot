# 免费公开分发与固定自签名 · 实施合同

日期：2026-11-13。Owner 已选择固定自签名证书、公开下载地址与应用内更新；源码保持私有。
基线：`85ef2848`。实施分支 `feat/public-release`；未发布。

- 发布端使用固定 `Dailybot Local Signing` 证书。证书由 Owner 在钥匙串创建和备份，代理只读取公开身份和使用 codesign，不创建、导出或打印私钥。
- 公开发行仓库为 `lighters/Dailybot-Releases`，只存公开说明、安装包和更新元数据；源代码仍在私有 `lighters/Dailybot`。
- `src/contracts/release.ts` 冻结发行仓库、GitHub API 和固定 `Dailybot-mac-arm64.dmg` 下载名；桌面客户端与发布脚本共同引用。
- 客户端读取公开 GitHub Release，无需用户令牌；删除旧令牌读写和输入框。旧令牌文件不读取、不迁移，用户可自行撤销。
- 首次从固定 URL 下载 DMG；更新使用版本化 ZIP、blockmap 与 latest-mac.yml。每次远端发布同时提供 DMG；本地安装仍不上传。
- 保留现有更新前任务检查、数据备份、用户确认安装、失败回退和只读验收隔离，不增加模型请求或更改预算。
- 当前 ad-hoc 安装需在固定证书就绪后手动替换一次；未经第二台干净 Mac 验证，不称为跨设备公开分发验收完成。

文件归属：协调者负责桌面、共享合同、文档、浏览器验收与集成；并行代理仅修改 `scripts/release.ts`、
`scripts/release/bridge.ts` 和相关 `tests/release-*.test.ts`，不操作远端、证书、用户应用或服务。

验收：先失败测试，再实现；公开更新在无令牌和残留旧令牌场景都准入检查，外部失败不冒充最新，下载/备份/回退回归。
本地原生更新说明页三宽截图、IA/sweep、完整检查及独立只读审阅；证书存在后才打固定签名包，发布再验证匿名下载和连续升级。
