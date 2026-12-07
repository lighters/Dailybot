# workspace-next 04 原型验收

全部使用合成资料与隔离 Chromium；无真实模型、账号、系统权限或外部发送。

- `design-checks.json`：本轮视觉合同、键盘与三宽检查。
- `interaction-checks.json`：本轮第一次集成回归的 72 项结果。
- `style-contract.json`：布局及共享控件 CSS 中的 literal 检查；生成的生产 token 快照不纳入零 literal 断言。

从仓库根目录检查原型 token 与当前生产样式的差异。2026-12-05 复核时报告旧快照缺少现行的 `--ui-background` 等变量；历史截图对应旧快照。

```sh
node docs/design/directions/workspace-next-tokens.mjs --check
```

截图尺寸：1280×820、1920×1080、375×900。历史浏览器检查以本目录保存的 JSON 和截图为据。

原始复核截图保留在用户给定的 `/tmp/dailybot-ws-review/`；上一轮证据仍在相邻 `2026-11-04-product-prototype/`。
不覆盖已确认的设置视觉基线。本目录是原型证据，不是客户端 E2E。
