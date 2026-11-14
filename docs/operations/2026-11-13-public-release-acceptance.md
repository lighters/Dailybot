# 固定自签名与公开发行 · 分支与首发验收

日期：2026-11-13。基线 `85ef2848`，分支 `feat/public-release`。Owner 选择免费固定自签名、公开下载和应用内更新。
前半部分保留证书就绪前的分支阶段证据；首包发布、匿名安装及原生升级结果见下方「首个固定签名公开版」。

## 分支阶段交付事实（首发前）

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

## 首个固定签名公开版

Owner 创建并信任 `Dailybot Local Signing` 后，代理核验有效身份并调用 codesign，未创建、读取或导出私钥。
证书 SHA-1 为 `82AB7E94B0921BD238BC9CE68AF0CD1025501289`，有效期至 `2027-11-13T14:06:17Z`。

PR #115 已合入，发布从干净且已推送的 main `5ed4ded9cd5a5d824c72580c92e26b9c4ea4b9fb` 执行 `pnpm release`。
主干 `TMPDIR=/tmp`、Node 26.13.0 的完整检查通过：303 文件、3378 项测试、类型检查、Web 与桌面构建。
生产包使用默认时间戳，运行载荷仍是 Node 24.19.0，没有模型档位、预算或数据结构变更。

- [公开版本 v0.20261113.0](https://github.com/lighters/Dailybot-Releases/releases/tag/v0.20261113.0) 已正式发布，非草稿。
- [固定下载地址](https://github.com/lighters/Dailybot-Releases/releases/latest/download/Dailybot-mac-arm64.dmg) 已实际匿名返回 200，
  下载完整 195545006 字节的 DMG；SHA-256 为 `a7d7d50ecae7479875deac4b716c765fd595bed45db3dfe1de4bad0a186a1c02`。
- 四项公开资产为固定 DMG、`Dailybot-0.20261113.0-arm64-mac.zip`、其 blockmap 与 `latest-mac.yml`。
  匿名读取 GitHub 元数据后，将每项服务端 SHA-256 digest、大小与本地已发布文件逐项比对，全部一致。
- 源码仓库再次确认 PRIVATE，发行仓库 PUBLIC；私有 `v0.20261113.0` tag 指向上述源码提交，
  公开同名 tag 指向发行仓库自身的 `475b2c25def244ab0c3f51e8b08206ab5e8d811a`，没有公开源码。
- 下载到本机的公开 DMG 通过 `hdiutil verify` 和应用 `codesign --verify --deep --strict`，
  designated requirement 的叶证书哈希与上述固定身份一致，包内包含 `app-update.yml`。
- 从这份匿名下载的 DMG 手动替换 `/Applications/Dailybot.app`，完成 ad-hoc 到固定身份的一次性切换。
  客户端与应用内宿主已重新启动，HTTP 健康、版本 `0.20261113.0`、源码 SHA 正确、`dirty=false`、schema 12；
  数据目录、宿主 instance 与 LAN 设置前后一致。旧应用保留在标准 `previous-app` 备份位置。

## 同机隔离的真实原生升级

从相同源码提交构建 `0.20261113.600` → `0.20261113.601`，两包均使用上述固定证书，均通过 deep/strict 校验。
验收包用独立 appId、写死的验收 HOME、独立 `com.dailybot.host.acceptance` 服务和本机 generic HTTP 更新源；
只在这些验收包使用 `mac.timestamp=none`。生产包没有这些隔离字段，保留默认时间戳与公开 GitHub 源。

通过真实 Electron 的更新提示窗口点击「立即更新」，实际执行 ZIP 下载、Squirrel.Mac 签名身份核对、应用替换和重启。
B 的 HTTP 健康与目标版本正确，升级前创建的合成 Bot 保留；数据快照存在，`previous-app` 为 A，pending marker 已清理，
前后应用指定要求的叶证书哈希相同；未触发真实模型调用。验收服务和客户端已退出，正式宿主继续健康。
[精简原生凭证](../../outputs/public-release-20261113/signed-native-upgrade.json)与
[本人已查看的真实提示窗口](../../outputs/public-release-20261113/signed-native-prompt.png)仅包含合成数据。

前两次夹具尝试分别暴露 requirement 读取 stdout 的解析问题、`--dir` 未生成 `app-update.yml` 的打包问题；
修正为读取正确输出并以 ZIP 目标构建后，上述原生升级通过。未把失败尝试算作成功，也未改变产品代码掩盖它们。
`--local` 同样使用目录目标，其后续更新配置需单独补齐验证，已记入 ROADMAP；本次公开 ZIP/DMG 包含该文件。

## 剩余验收与兼容性

另一台 Mac 的首次安装、Gatekeeper 放行和跨电脑连续升级尚未实测。
本机隔离升级走本机更新源，不能声称已验证跨电脑或公开网络中的完整 A→B 升级。
公开下载已通过独立匿名请求并实际安装；本轮没有数据结构迁移，也未读取或修改用户模型连接及预算配置。
后续发布沿用同一证书及私钥；签名身份变化需安排手动安装。证书备份仍由 Owner 自行保管。
