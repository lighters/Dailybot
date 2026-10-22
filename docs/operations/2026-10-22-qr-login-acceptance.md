# 扫码登录会话验收记录（R2-18）

日期：2026-10-22 · 待办：[R2-18](../plans/roadmap-backlog.md) · 合同：[连接器合同 v2 · 扫码登录会话](../design/2026-10-22-connector-contract-v2.md#扫码登录会话r2-182026-10-22) · 插件：[企业微信验收](wecom-connector-acceptance.md)

**没有运行真实的 wecom-cli、dayuan 或任何真实登录。** 下面的证据全部来自假程序：`tests/fixtures/connector-program.mjs login`（框架测试）与 `tests/fixtures/wecom/fake-wecom-cli.mjs`（企业微信插件、HTTP 与浏览器），二维码是 `tests/fixtures/fake-qr.mjs` 生成的图案，扫不出任何内容。

## 交付

- 框架：`src/connectors/framework/login.ts`（`LoginSession`），`service.ts` 的 `startLogin / loginView / loginQr / cancelLogin / close`，清单可选字段 `process.login`。
- 接口（只接受本机请求）：`POST|GET|DELETE /api/connectors/:id/login`、`GET /api/connectors/:id/login/qr`；`GET /api/connectors` 只对本机请求带真实状态目录与终端命令。
- 企业微信插件：`login: { args: ['auth', 'init'], qrArgs: f => ['--noninteractive', '--no-browser', '--output-qrcode', f] }`。三个参数来自官方 `docs/cli-reference.md`（`--output-qrcode <PATH>`：二维码输出为 PNG），本机 1.3.4 二进制里也有这三个参数名；扫码过程的输出与退出码文档没有写明，按通用约定（0 成功，1 运行错误，2 用法错误）处理。
- 界面：设置 → 连接 → 企业微信的连接表单内（没有新入口或面板）：“扫码登录”、二维码与替代文字、状态行、一个“取消”；`useFocusRescue` 交接焦点。

## 验证

| 命令 | 结果 |
| --- | --- |
| `vitest run tests/connector-login.test.ts`（10：二维码出现→扫码→验证并保存、并发启动只成功一个、取消杀掉子进程与孙进程、首次失败删自己建的目录、非 0 退出的可读原因、0 退出但验证不通过、超时杀整组、符号链接 / 超大 / 不完整的 PNG 不提供且刷新后版本加一、卸载与宿主关闭结束登录、本机才给路径） | 通过 |
| `vitest run tests/connector-wecom-integration.test.ts`（含 HTTP：配对过的局域网手机调用四个登录接口均 403、目录不出现在它的连接列表；本机启动、重复启动 409、二维码 `image/png` + `no-store` + `nosniff`、参数正是上面四个、扫码后 `done` 且安装保存程序路径、之后二维码 404） | 通过 |
| `vitest run tests/connector-ui.test.ts`（静态渲染：空闲时“扫码登录”与真实目录、等待时二维码 / alt / `role="status"` / 有效时间 / 只有一个“取消”、失败原因与重新开始） | 通过 |
| 其余连接器测试（wecom、process、process-integration、service、service-v2） | 通过 |
| `tsc --noEmit`、`pnpm check --style-only` | 通过 |
| 完整 `pnpm check --base main` | 见交付说明 |

### 浏览器（隔离宿主 4407，假 wecom-cli，`DAILYBOT_E2E_BASE`）

种子 `scripts/e2e/seed.mts` 写入临时目录，状态目录预置 `scenario.json` 为未授权，`pnpm build` 后启动 `dist/server/app/server.js`。顺序：`e2e-ia.mjs`（`ok: true`，3 个宽度，退出码 0）→ `e2e-sweep.mjs`（退出码 0，无横向滚动、无过小文字、无控制台错误）→ `e2e-qr-login.mjs`（会改数据，最后跑；全部检查通过，退出码 0）。

`e2e-qr-login.mjs` 检查：表单写出真实状态目录；按 Enter 启动后二维码加载完成、状态行“请用手机上的企业微信扫码…前有效”、按钮只剩“取消”、焦点在“取消”、无横向滚动；375 宽度按 Enter 取消后状态行“已取消扫码登录”、二维码消失、焦点回到“扫码登录”、宿主报告 `cancelled`；1280 宽度写入 `scanned` 后行内显示“已连接 · zhangsan”。

截图与结果在 `outputs/qr-login-20261022/`：`qr-login-form-1280/375`、`qr-login-waiting-1280/375`、`qr-login-cancelled-375`、`qr-login-connected-1280`、`qr-login-e2e.json`（1920 也跑了，截图未收录：与 1280 同一布局）。截图本人逐张看过。

第一次运行发现一个问题并已修正：取消后焦点停在表单自己的“取消”上（React 复用了同位置的按钮），改为登录中的“取消”单独 `key`，焦点回到“扫码登录”（见经验教训）。

### 界面改动的三个问题

1. **有没有两个控件去同一个地方**：没有。扫码登录只在该连接器自己的表单里；等待时只剩一个“取消”（结束登录），表单的“取消”（收起表单）此时不显示，不会出现两个“取消”。
2. **控件名字和它打开的东西是否一致**：一致。“扫码登录”启动登录并显示二维码；“取消”在等待时结束登录、空闲时收起表单，状态行写明“已取消扫码登录”；对本机程序，原来的“去获取密钥”链接改为“查看安装说明”（它本来指向 CLI 的安装页，没有密钥可取）。
3. **同一屏上有没有两套样式**：没有。按钮沿用 `settings-button` / `primary`，状态行与说明沿用表单小字；二维码在深色模式下也保持白底黑码（为了能被扫），是唯一的固定颜色。终端命令和路径用等宽字体显示，与表单其他说明同字号、同颜色。

## 已知限制

- 真实 wecom-cli 未验证：PNG 是否在扫码前写出、扫码后是否以 0 退出、过期后是否重新生成二维码，都要在用户首次真实验收时核对（清单见[企业微信验收](wecom-connector-acceptance.md#用户要完成真实验收需提供)）。
- 会话只在内存里：宿主重启后进行中的登录结束（程序随宿主退出），设置页显示空闲，需重新点“扫码登录”。
- `verifying` 阶段（程序已退出，正在验证并保存）不能取消。
- 关闭设置会取消等待中的登录；在另一个标签页打开设置看不到已在进行的登录（启动会返回“已经在等待扫码”）。
- dayuan-lite 还没合入，也未确认它写二维码文件的方式。

## 独立审阅要点

- **进程控制**：登录命令由插件清单写死（`args` + 框架给的二维码路径），表单只能改程序路径（必须是 `/` 开头的绝对路径，与安装相同）；`spawn` 参数数组、`shell: false`、`detached` 独立进程组；取消 / 超时 / 卸载 / 宿主关闭都 `SIGKILL -pgid`，正常退出时也清理整组；进程超时设为会话超时的两倍作为后备；每个连接器最多一个会话（`startingLogins` 防并发）。
- **文件读取**：只读框架指定的 `<状态目录>/login-qr.png`；`lstat` 判普通文件、`O_NOFOLLOW` 打开再 `fstat`，大小 ≤ 512 KiB，PNG 签名 + IEND 结尾才接受；会话结束删除文件与内存中的图。stdout/stderr 不转给界面（失败原因只有退出码或框架自己的文案）。
- **只限本机**：四个登录接口都先检查 `devices.local(request)`（回环地址 + 回环 Host），二维码只作为 `image/png` 返回，带 `no-store`、`nosniff`、`default-src 'none'`；状态目录路径只给本机请求。二维码不进入聊天、模型、日志或事件，也不发往任何外部地址。
- **保存**：登录成功后走与“验证并连接”相同的 `install()`（先验证后保存，换账号清授权）；首次失败只删本次会话新建的状态目录。
