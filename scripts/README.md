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
