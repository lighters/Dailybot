# 聊天里的网址自动变成链接：验收

日期：2026-10-22 · 分支：`feat/autolink-urls`（从 `origin/main` `e578f96` 拉出）

## 改动

`web/src/MessageContent.tsx`：消息正文里直接贴的 `http://`、`https://` 网址渲染成链接（新窗口打开，`rel="noopener noreferrer"`）。只认 ASCII 网址字符，紧跟的中文不算进网址；句末的 `. , ; : ! ? ' "` 和网址自己没有开头的右括号留在链接外，网址内部成对的括号保留（如 Wikipedia 的 `Foo_(bar)`）。行内代码、`[文字](网址)` 链接照旧；`javascript:`、`ftp:`、`file:` 等其他协议不变成链接，只有协议头没有主机的 `https://` 也不变。用户消息和助手回复都经过同一个函数。Mac 客户端里点链接由外壳交给系统浏览器（Electron 外壳验收第 5 项）。

## 验证

- `tests/message-content.test.ts` 新增 4 个测试（先失败后通过），覆盖上面各条。
- `pnpm check`：代码规则、typecheck、build 通过；`pnpm test` 中 `tests/recovery.e2e.test.ts` 的 SIGKILL 演练超时失败，在同一工作树撤掉本改动、用干净的 `origin/main` 重跑也同样超时，当时系统负载约 57（本机有其他构建与会话在跑）；与本改动无关，其余 169 个测试文件通过。
- 隔离宿主（种子数据、4391 端口、模拟模型）：`scripts/e2e/e2e-ia.mjs` 通过（3 个宽度，[ia-e2e.json](../../outputs/autolink-20261022/ia-e2e.json)）；`scripts/e2e/e2e-sweep.mjs` 通过（24 个状态无控制台错误、无横向滚动、无小于 11px 的文字，[sweep-20261021.json](../../outputs/autolink-20261022/sweep-20261021.json)）。
- 发一条带两个网址（一个在全角括号里、后接句号）的消息，1280、1920、375 三个宽度截图并亲自看过：[桌面](../../outputs/autolink-20261022/autolink-chat-desktop.png)、[宽屏](../../outputs/autolink-20261022/autolink-chat-wide.png)、[手机](../../outputs/autolink-20261022/autolink-chat-phone.png)。两个链接的 `href` 都不含括号和句号；青色用户气泡里链接是深色带下划线，助手回复里是绿色带下划线，都看得清；没有横向滚动。
- 240 多个字符、中间没有断点的网址在 375 宽下折行，气泡右边缘 358px，没有横向滚动（[截图](../../outputs/autolink-20261022/autolink-long-phone.png)）。

## 界面改动三个问题

没有新增控件或入口，入口清单不变；链接文字就是网址本身，点开的就是它；链接沿用已有 Markdown 链接的样式，没有第二套样式。

## 限制

- 只识别带 `http://` 或 `https://` 的网址，`github.com/x` 这种不带协议的写法不变成链接。
- 含非 ASCII 字符的网址（如中文路径）只链接到第一个非 ASCII 字符之前。
