# 换电脑代码交接 · 2026-11-08

## 主干

仓库是 [lighters/Dailybot](https://github.com/lighters/Dailybot)，默认分支 `main`。
本地原基点 `1de4ea2a` 落后 GitHub 11 个提交；已快进至 `e0f152e8`，保留远端更新的实现与文档，
再提交记忆设计提案 `ea94e91`。本次没有修改产品代码、连接、模型、预算或运行数据，也没有发布应用。

新电脑先登录有权限的 GitHub 账号，安装 Node.js 24.19+ 和 pnpm 10.13.1，然后：

```sh
git clone https://github.com/lighters/Dailybot.git
cd Dailybot
git checkout main
git pull --ff-only
pnpm install --frozen-lockfile
```

后端与前端开发分别运行 `pnpm dev`、`pnpm dev:web`；完整验证运行 `pnpm check`。
实际运行方式与宿主锁要求见 [runbook](runbook.md)。不要同时启动两个指向同一数据目录的宿主。

## 未合入的本地工作

备份分支 [`backup/computer-transfer-20261108`](https://github.com/lighters/Dailybot/tree/backup/computer-transfer-20261108)
提交 `2943972` 曾保存 286 个恢复材料文件。
这条清理后的历史不再包含 `docs/transfer-20261108/`。那个备份分支仍在远端，公开仓库前不要把它带出来。

包含主工作区旧设计及独有截图、Muse 工作页方向与计划、首次使用体验调整、飞书 CLI / 原生窗口开发、
历史界面审阅工作区，以及一份未验证的 scroll stash。不同基点的工作不混合应用，不覆盖主干更新。
这些只是源码备份，不因已推送而成为功能验收或允许发布的实现。

可在新电脑同时检出备份说明：

```sh
git fetch origin
git worktree add ../Dailybot-transfer origin/backup/computer-transfer-20261108
```

按备份 README 在对应原始基点创建工作树、应用 patch、复制未跟踪文件，再与最新主干集成。
清单记录基点、SHA-256、删除与文件归属；恢复已验证，不恢复原暂存区划分。
原独立工作区和原 stash 仍留在旧电脑，没有删除或切换它们。

三条此前仅本地可达的历史分支也已按原名推送，只用于保留，不合入 main：

| 分支 | 提交 |
|---|---|
| `claude/peaceful-tu-12ba6d` | `0934348c` |
| `design/single-icon-panel` | `f41bfe7b` |
| `integration/2026-10-27` | `b260eef7` |

## 验证与边界

- 与 GitHub 逐文件比较：246 个本地未跟踪文件与远端字节一致，208 个本地独有，11 个与远端不同；
  原始 465 个未跟踪文件及四个已修改文档均已先在仓库外逐字节备份，再同步主干。
- 六份恢复 patch 均已在独立临时 Git index 上应用到各自基点，已跟踪文件恢复哈希与快照全部一致。
- 备份材料做了敏感字面量检查与截图拼图范围检查；新主干文档检查了内容、索引和本地链接。
- 快照保留原始空白和 Markdown 硬换行；旧 WIP 未重新运行全套测试，不声称新的业务、界面或运行时验收。
- 本次仅提交文档与隔离恢复材料，未部署、安装或重启正式宿主。

**GitHub 只同步代码，不迁移应用数据。** 没有上传 `.dailybot/`、SQLite、聊天、Bot、计划、资料、
模型/应用凭据、Cookie、账号设置、依赖或构建产物。若还需要延续旧电脑里的助手和聊天，
必须另做安全的数据备份与凭据重新授权；不能靠 checkout 恢复这些状态。
