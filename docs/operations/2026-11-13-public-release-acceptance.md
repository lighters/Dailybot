# 固定自签名与公开发行 · 分支验收

日期：2026-11-13。基线 `85ef2848`，分支 `feat/public-release`。Owner 选择免费固定自签名、公开下载和应用内更新。

## 交付事实

- 公开发行仓库 [lighters/Dailybot-Releases](https://github.com/lighters/Dailybot-Releases) 已创建，只提交公开说明。
  源码 `lighters/Dailybot` 实际仍为 PRIVATE。当前没有 Release 或安装包；固定下载 URL 尚不可用。
- 桌面更新改用匿名公开 GitHub provider，不读取旧更新令牌，也不把发布机 GH_TOKEN/GITHUB_TOKEN 发送给用户请求。
  旧令牌文件留在本机、不自动删除；没有模型/连接/预算变更。
- 原“更新设置”保留同一入口，显示当前版本与更新说明，只有一个下载安装包按钮。
  旧令牌表单和保存/清除 IPC 已删除；旧命令被拒绝。下载 IPC 仅打开代码内固定地址，不接受页面传入 URL。
- 发布默认同时上传固定名 DMG、版本化 ZIP、blockmap、latest-mac.yml；源码 tag 留在私有 origin，公开 tag 只指向公开仓库说明提交。
  发布前后检查源码冻结 SHA、构建版本、PUBLIC 可见性，版本号考虑两仓库既有 tag；`--local` 不依赖公开仓库。

## 验证

先将控制器测试改为没有 loadToken 的公开客户端，在旧实现复现 `this.deps.loadToken is not a function`，再实现匿名检查。
公开 feed 测试替换 Electron/网络端口，实际调用 adapter；覆盖无 Authorization、环境残留凭据不传递、404/403/503、离线、
本机验收源无需令牌、真实“无新版”与清单解析失败。控制器另覆盖旧令牌路径无法读取和残留令牌仍能检查。
发布 CLI 测试仅替换外部命令与文件端口，核对公开/私有仓库操作归属、源 SHA 变化、版本避碰、缺资产和失败清理。
这些是合成边界验证，不代表真实签名、公开下载或安装更新成功。

浏览器专项 `e2e-public-release-ui.mjs` 使用实际本地 HTML/JS 与合成 shell IPC，三宽浅深色、44px、键盘、读取失败及下载打开失败通过。
`e2e-ia.mjs`、`e2e-sweep.mjs` 在独立 Faux 宿主运行并均退出 0。本人逐张查看十张留档图；它们不包含原生窗口外框，
不能替代真实 Electron、第二台 Mac 或 Gatekeeper 的验证。

| 尺寸 | 原表单 | 新页面 |
|---|---|---|
| 1280×900 | [旧](../../outputs/public-release-20261113/before-light-1280.png) | [新](../../outputs/public-release-20261113/after-light-1280.png) |
| 1920×900 | [旧](../../outputs/public-release-20261113/before-light-1920.png) | [新](../../outputs/public-release-20261113/after-light-1920.png) |
| 375×812 | [旧](../../outputs/public-release-20261113/before-light-375.png) | [新](../../outputs/public-release-20261113/after-light-375.png) |

三问本人核验：没有新建重复去处，页面只有一个下载动作；按钮名称与固定安装包下载去处一致；沿用原 token、字号与按钮样式，
没有混入第二套面板。移除令牌表单是公开渠道行为的必要变化，没有新增入口、页签或用户授权项。
完整 `TMPDIR=/tmp pnpm check --base origin/main` 在 Node 26.13.0 / pnpm 10.32.1 上通过：
303 文件、3378 项测试、代码规则、类型检查、Web 与桌面构建全部通过。
另一个仅开放 read/grep/find/ls 的 Pi 代理独立审阅代码与十张整屏图，结论“未发现阻断性 correctness/security 回归”；
[审阅原文](../../outputs/public-release-20261113/review.md)保留其读取时完整检查尚未汇总的边界。
[最终精简凭证](../../outputs/public-release-20261113/verification.json)分别记录最终检查、浏览器及实际公开仓库状态。
匿名请求确认发行仓库 HTTP 200 且 private=false，latest Release HTTP 404；这证明发行页公开、首包确实尚未发布。

## 尚未完成

钥匙串当前没有有效签名身份。按 runbook“证书由用户自己创建，开发代理不创建也不导出它”，
Owner 需创建并信任 `Dailybot Local Signing`，备份证书与私钥；代理只检查公开身份和调用 codesign。
证书就绪后还需合入主干、生成首个固定签名包、核验匿名下载，并在另一台 Mac 实测首次安装及连续两版更新。
现有 ad-hoc 版需手动替换一次。当前应用和服务未因本轮分支实现被更换或重启，未发布 GitHub Release。
无数据结构迁移；回滚代码恢复私有更新方式，但旧 token 文件需用户仍有有效权限。发布后的签名变更必须安排手动切换，不能假定自动升级可跨身份。
