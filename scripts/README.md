# 工作区性能复测

使用 Node 24.19+，在各自的本地检出目录运行 `pnpm build`。浏览器测试沿用
[E2E 前提](e2e/README.md#前提)，需要已安装的 Playwright 配套 Chromium。
项目外的 `playwright-core/index.js` 可通过 `DAILYBOT_E2E_PLAYWRIGHT` 指定绝对路径。

```sh
# 单份生产构建冒烟
node --import tsx scripts/browser-bench.mjs --samples 2
# 从含本脚本的版本启动，传入可信的旧、新仓库根目录
node --import tsx scripts/browser-bench.mjs --samples 20 ../baseline . > startup.json
node --import tsx scripts/browser-bench.mjs --samples 20 --history ../baseline . > history.json
# 单独量宿主启动、数据库迁移与页面接口
node --import tsx scripts/refresh-bench.ts 4000 25 10
```

浏览器工具复制同一份 v12 合成快照，含 10 个助手、4000 个已完成任务、8000 条消息和 4000 个步骤。
每组在临时目录启动模拟宿主，校验随机回环端口的实例标识，预热一次。每次导航使用全新的 1280×800 无头上下文。
每个版本至少 4 次时分两组，第二组反序，输出按参数顺序列出构建、原始样本和最近秩 p50/p95。
小样本仅用于确认流程。计时不含宿主启动和模型生成。

- `bootVisible`、`switchVisible` 从导航、点击助手开始，量到最新回复完整进入视口。`*Steps` 量到该条步骤摘要可见。
- `catalog` 从进入 `#settings/connections` 到企微配置入口可用。`*ChatMs` 为各自第一次聊天请求耗时。
- `--history` 在切换前分三次加载至 800 条。`historyN` 量到消息和步骤到齐后的下一帧，阅读锚点丢失或偏移超过 1 CSS 像素会报错。
  `typeN`、`typeFrameN` 从输入一个字符量到第一、第二次动画帧回调。
- 耗时单位为毫秒。`driftPxN` 为像素，`*Requests` 为从导航到市场打开的请求数，含事件流。只比较参数相同的运行。

## 空闲调度与模型输入

新旧检出使用相同的 Node、依赖和脚本，分别在各自根目录运行。旧版本若缺文件，在干净的临时副本中补入两个脚本与 `tests/fixtures/repository-pair.ts`，保留原业务代码。两项都使用独立临时存储，不读取个人工作区。

```sh
node --import tsx scripts/idle-scheduler-bench.ts
node --import tsx scripts/context-bench.ts
```

- 空闲调度每版独立量 5 段 30 秒，再交办 100 次，以任务提交至本地运行时入口的耗时计 P50 和 P95。等待结果不主动触发调度。进程 CPU 时间只供同机参考，不推算耗电或模型响应。
- 输入对照用两个模拟仓库、20 个助手，先预热，每个助手提交两次同题。建议按旧、新、新、旧的顺序运行。比较共同前缀、工具清单和首段文本的等待时间。字符长度按 JavaScript 字符串长度计算。Faux 用量是合成值，实际缓存与计费需要服务商回执。
- 恢复与授权边界可单独运行 `pnpm test tests/idle-scheduler.test.ts tests/app-tools-recovery.test.ts tests/recall-cancel-recovery.test.ts`。
