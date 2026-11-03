# 持续委托恢复可靠性验收 · 2026-11-02

状态：集成验收通过，本机客户端已更新（2026-11-03，`0.20261103.0` / `617a0bb8`）。基线 `783ea112`，隔离分支 `feat/grokbot-iteration-20261102`。
环境：macOS Apple Silicon，Node 26.13.0（项目要求 >=24.19），pnpm 10.13.1，锁定 Pi 1.1.0。
模型：Faux/RuntimePort 合成故障；不使用用户真实资料、凭据或模型预算。官方竞品分析另见[研究](../research/2026-11-02-grokbot-product-priorities.md)。

## 交付范围与失败回归

- Dispatcher 持久恢复次数/下次时间/阶段，1 秒指数退避至 60 秒；到期前不重入，重启不重置。
- 独立恢复链一槽；等待活跃后代的祖先不占槽，避免父等子死锁；普通新任务继续准入。
- 正常模型失败仍为终态；执行结果可能成功也可能失败，投影等待不提前声称成功。
- 原聊天/交办/群聊/工作记录显示结构化阶段与上海绝对时间；保留停止，无新增入口/面板。
- finish、取消清除字段；存储退避落盘失败不热循环，健康明确异常，关闭失败仍释放 store/lock。

测试先红证据：旧 Dispatcher 将 deadline 未到的任务由 queued 变 running；父子同到期时父占槽导致子不执行。
UI 原实现真实静态组件 13 项失败；补审再发现计划回执默认路径错误地同时显示“生成中”和“结果待同步”。
健康回归先红：故障任务已隔离但 hostHealth.ok=true，且 close 抛错会跳过资源清理。
这些问题均先以行为测试复现，再修复；不以模拟成功替换产品失败。

## 独立审阅

运行时代理只读审阅及独立复现发现三项 P1：健康假正常、关闭泄漏锁、父子恢复单槽死锁，均已修复并复审。
最终结论：限定本轮 Dispatcher 重入退避范围可合，未发现遗留 P0/P1；14 项定向测试通过。
审阅还在隔离真实 ProductStore 内注入 finish 保存消息失败，确认终态 patch 回滚，随后恢复只投影一条回复。

UI 代理只读审阅确认任务归属、上海时间、停止与终态守卫；发现计划已保存后的“生成中”及父等待却写“正在汇总”，
已补回归修复，最终视觉审阅结论可合，详见下方三宽验收。

## SIGKILL 证据

新增 worker 在真实 Pi/Faux 已存 RunResult、ProductStore 已存 retry 后发 IPC，由测试父进程 SIGKILL。
重启注入 deadline−1ms，tick 不进入投影；到期原 Task/Run/Conversation 恢复，回复/成果/通知各一份，模型 calls 不增。
再次重启事实快照不变。第二场在退避中取消，到期/重启不复活，不生成回复/成果/通知或额外调用。
这是已存执行结果的产品投影证据，不等于所有 Pi 内部执行被 deadline 冻结。

## 集成命令记录

- `pnpm install --frozen-lockfile`：通过。
- `pnpm typecheck`：最终完整检查通过。
- `pnpm exec vitest run tests/dispatcher-retry.test.ts`：11 项通过。
- `pnpm exec vitest run tests/dispatcher-retry-recovery.test.ts`：2 项通过，真实 SIGKILL。
- `pnpm exec vitest run tests/recovery-health.test.ts tests/host-health.test.ts`：12 项通过。
- 首次 `pnpm check --base 783ea112`：268 文件通过、1 文件失败；失败为既有 computer-recovery 的 orphan 存活断言。
  独立代理在未改主干上复现同一失败，原因是沙箱拒绝 `ps` 身份查询（EPERM），代码安全拒绝误杀。
  获准更宽权限后原命令完整复跑：**269 文件 / 3031 项全部通过**，含既有孤儿命令停止、全部强杀演练、类型检查、Web 与桌面构建；未跳过或放宽测试。
- `pnpm check --style-only --base 783ea112` / `git diff --check`：通过。
- UI detector：TSX 无发现；完整 CSS 扫描退出 2，5 处提示均为既有 diff/quote 的侧边框，非本轮新增。
  本轮 CSS 仅停止按钮 `flex-shrink:0; white-space:nowrap`，不为消除旧提示扩大重设计。

## E2E 与三宽视觉

专项 `pnpm e2e e2e-recovery-retry.mjs --keep` 退出 0；真实产品 HTTP、Pi/Faux 与测试专用故障宿主，非路由拦截伪造成功。
[JSON](../../outputs/persistent-recovery-20261102/recovery-retry-e2e.json)：投影 calls 2→2、回复 0→1；停止 calls 2→2、无回复且不复活；
runtime 等待 calls 0，恢复正常完成；普通模型失败 calls 1→1、未创建 retry。浏览器 pageErrors 为空。
IA 与 sweep 在独立 4397 端口、各自临时数据目录退出 0；没有启动或改动正式宿主。

Lead 实际看过投影等待 1280/1920/375 三张整屏，独立 UI 代理看过两阶段六张，专项代理看过刷新前后全部九张。
[1280](../../outputs/persistent-recovery-20261102/recovery-projection-waiting-1280.png) ·
[1920](../../outputs/persistent-recovery-20261102/recovery-projection-waiting-1920.png) ·
[375](../../outputs/persistent-recovery-20261102/recovery-projection-waiting-375.png)。

三问共同结论：①没有重复导航入口，各任务停止是各自动作；②可见名称与含义一致，右栏对应由入口清单/IA实际脚本补证；
③沿用既有状态行和按钮，没有第二套面板或按钮样式。375 长文案自然两行，停止单行可见，无横向溢出；恢复期间无“回复中”假气泡。
独立 UI 最终结论可合；群/交办通过真实组件静态测试，未冒称本专项有群/交办截图或实体手机证据。
Ego 人工复验尝试发现隔夜原 TaskSpace 已失效，未另开 Space 绕过；以可重跑 Chromium 专项与 Lead 看图为本轮浏览器证据。

## 兼容、备份、回退与限制

- 可选 Task JSON 字段，无 SQL schema 迁移；旧数据缺字段立即按原身份恢复。
- 升级/回退先等活动任务结束或取消。备份按 runbook 停机复制整个目录；应用回退沿用 previous-app。
- 旧版忽略 deadline，回退会失去退避，未修故障可能再次热循环。
- runtime stage 只限制 Dispatcher 重入，Pi 已准入的后台执行可能继续；实际模型并发由已有 RequestBudget 控制。
- 无依赖的长期挂起恢复仍可占独立恢复槽；大任务树扫描性能未压测，后续单独评估。
- 存储故障是受控注入，不代表真实磁盘满/硬件故障；未做真实模型、外部账号、实体手机、云宿主或合盖验收。

## 本机发布

2026-11-03 执行 `pnpm release --local` 成功（退出 0），正式环境完整复跑 269 文件 / 3031 测试通过后签名安装。
本机已由 `0.20261029.0` / `783ea112` 更新为 **`0.20261103.0` / `617a0bb85d12a6cb93ad188c986ff00d22c2c790`**。
随后实际读取 service status 与应用 Info.plist：版本一致，source=app，health.ok=true、activeTasks=0、restartNeeded=false，
数据环境与 installation instance 保持原值。旧应用已保存到更新器 previous-app，未改模型或预算设置。
本次仅本地安装，未创建 tag 或 GitHub Release；代码已推送私有仓库 main，远端 SHA 核对一致。
安装后证据文档的后续 docs 提交不改变已安装载荷 SHA；版本追溯仍用上述实际构建提交。
