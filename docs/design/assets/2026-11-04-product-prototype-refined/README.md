# workspace-next 04 原型验收

全部使用合成资料与隔离 Chromium；无真实模型、账号、系统权限或外部发送。

- `design-checks.json`：本轮视觉合同、键盘与三宽检查。
- `interaction-checks.json`：本轮第一次集成回归的 72 项结果。
- `verify-design.cjs`：可复现本轮针对性检查与截图。
- `verify-flows.cjs`：可复现既有模型、Page、计划和设置路径；重跑输出至 `regression/`，避免覆盖同尺寸对照图。
- `style-contract.json`：布局及共享控件 CSS 中的 literal 检查；生成的生产 token 快照不纳入零 literal 断言。

在仓库根目录启动独立静态服务：

```sh
python3 -m http.server 4388 --bind 127.0.0.1 --directory docs/design
```

另一个终端执行（先按仓库规则检查 `pw-local info`）：

```sh
node docs/design/directions/workspace-next-tokens.mjs --check
PLAYWRIGHT_MODULE="$(~/.local/bin/pw-local --project "$PWD" module-path)" node docs/design/assets/2026-11-04-product-prototype-refined/verify-design.cjs
PLAYWRIGHT_MODULE="$(~/.local/bin/pw-local --project "$PWD" module-path)" node docs/design/assets/2026-11-04-product-prototype-refined/verify-flows.cjs
```

截图：1280×820（对齐用户复核尺寸）、1920×1080、375×900。测试脚本不加载日常 Chrome profile。

原始复核截图保留在用户给定的 `/tmp/dailybot-ws-review/`；上一轮证据仍在相邻 `2026-11-04-product-prototype/`。
不覆盖已确认的设置视觉基线。本目录是原型证据，不是客户端 E2E。
