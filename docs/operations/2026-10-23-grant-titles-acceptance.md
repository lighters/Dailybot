# 授权列表写名称验收（R2-18）

日期：2026-10-23 夜间 · 分支 `worktree-agent-a0ae9ef055d85e7b8`（未合入、未推送） · 设计见 [连接器合同 v2「授权列表写名称」](../design/2026-10-22-connector-contract-v2.md#授权列表写名称2026-10-23r2-18)

## 做了什么

- 存储：`connector-grant` 记录多一个可选的 `titles`（id → 名称）。`setGrant` 在保存时给新加入的 id 记下这一次列表或检查给出的 `name`，按 `GRANT_TITLE_CHARACTERS`（100 字）截断；已授权的 id 沿用上次的名称，撤销一项时它的名称一起去掉。名称只取宿主自己读到的结果，接口不接受请求里传来的名称。
- 名称只用于显示：授权检查、冻结进任务的授权和工具调用都只看 `resources` 里的 id；任务冻结的授权里没有名称（`tests/permissions.test.ts` 断言 `connectorGrants` 不变）。
- 接口：`GET` 与 `PUT /api/bots/:id/connectors/:connectorId` 返回 `{ resources, titles }`；`GET /api/permissions` 的每个连接器多 `titles`。
- 界面：助手详情 → 连接的授权行（“可读写 1 个群或文档：文档 · 共享来的周报”）、选择框里列表没有的已授权项、设置 → 权限的行标题、读屏名与撤销确认框都写名称；没有名称的写 id。
- 可读写按资源种类（协调者追加，同一分支第二个提交）：`resourceWritable(plugin, id)` 判断有没有写入工具能指向这一项；`grantView` / `grantsFor` 在 `titles` 旁返回 `writable`（可写的已授权 id，宿主计算、不存储）。助手详情的授权行全部相同时写一个词，混合时每项后注“（可读写）/（可读取）”；权限页每行按自己写。飞书授权的文档现在写“可读取”。
- 审阅后修改（2026-10-23，合入 main 898039c 之后的提交）：读名称只认自身属性（服务端 `Object.hasOwn`，写入用 `Object.fromEntries`；界面 `grantTitle` 同样），`constructor`、`toString`、`__proto__` 这类 id 不读原型；保存时这次为新 id 读到的列表里出现的已授权 id 也换成列表里的当前名称（补齐旧授权、跟上改名），只缩小授权时不读任何东西；混合授权按词分组写“可读写 1 个：…；可读取 1 个：…”；权限页名称已带种类前缀（“群 · ”“文档 · ”）时说明不再重复资源名；Design.md 写明“发送前先确认”只在权限页是有意的。
- 旧数据：不迁移。之前保存的授权没有 `titles`，照常读取，页面写 id；之后再加入新项时只给新项记名称。回退到之前的代码时 `titles` 被忽略，授权不受影响。

## 验证

| 证据 | 结果 |
| --- | --- |
| `tests/connector-service-v2.test.ts`「keeps the listed or checked title…」：列表给的名称与检查给的名称都存下、超长名称截到 100 字加“…”、服务不可用时缩小授权仍保留剩下那项的名称、去掉的一项名称也去掉、`grantsFor` 带同样的名称 | 先失败后通过 |
| `tests/connector-service.test.ts`：`grantsFor` 带 `titles`；直接写入一条没有 `titles` 的旧记录，`grantView` / `grantsFor` 读出 `titles: {}`，冻结授权不变 | 先失败后通过 |
| `tests/connector-integration.test.ts`：经 HTTP 保存与读取授权都返回 `{ resources, titles }` | 先失败后通过 |
| `tests/connector-ui.test.ts`：授权行写名称、没有名称的写 id；选择框打开时，列表里没有的已授权项写保存的名称 | 先失败后通过 |
| `tests/permissions.test.ts`：权限页行标题与读屏名写名称，没有名称的写 id；每行按自己写可读写 / 可读取 | 先失败后通过 |
| 可读写按种类：`tests/connector-feishu.test.ts`（飞书群可写、文档不可写）、`tests/connector-service-v2.test.ts`（群与文档两类的本机程序连接器，`writable` 只含群）、`tests/connector-ui.test.ts`（混合时逐项标注、全部只读时写可读取） | 先失败后通过 |
| `scripts/e2e/e2e-permissions.mjs`（隔离宿主 4408，种子 `seed-permissions.mts`：飞书一项带名称，GitHub 两项是没有名称的旧记录） | 退出码 0，4 次运行；行里有“飞书：群 · 项目周会群”，没有任何行含 `oc_synthetic_weekly`；飞书群一行写“群或文档 · 可读写，发送前先确认”；GitHub 写 id；撤销流程照旧 |
| `scripts/e2e/e2e-grant-by-link.mjs`（隔离宿主 4408，拦截接口假装飞书已连接） | 退出码 0，`failures: []`；三个宽度保存后授权行都是“可读取 1 个群或文档：文档 · 共享来的周报”（文档没有写入工具），再打开选择框第一项写名称且勾选，没有 label 含文档 id |
| `e2e-ia.mjs`、`e2e-sweep.mjs`（`DAILYBOT_E2E_BASE=http://127.0.0.1:4408`，种子 `seed.mts`） | 都退出码 0；sweep 没有横向滚动、过小文字、露出的文件框和控制台错误 |
| 审阅后修改：`tests/connector-service-v2.test.ts`（没有名称与改过名的已授权项在下一次加入新项时换成列表名称；`constructor` / `toString` / `__proto__` 作 id 时名称只来自自身属性、缩小授权不崩）、`tests/connector-ui.test.ts`（按词分组、`grantTitle({}, 'constructor')` 写 id）、`tests/permissions.test.ts`（带种类前缀的名称不重复资源名） | 先失败后通过 |
| 审阅后 e2e（隔离宿主 4408，重新种子；`seed-permissions.mts` 的会议助手授权了飞书一个群和一篇文档） | e2e-ia、e2e-sweep、e2e-grant-by-link、e2e-permissions 都退出码 0；权限页飞书两行说明分别是“可读写，发送前先确认”“可读取”；375 宽度助手详情的飞书行是“可读写 1 个：群 · 项目周会群；可读取 1 个：文档 · 项目周报”（`permissions-mixed-details-phone.png`，本人看过，两行折行正常、按钮不挤） |
| `pnpm typecheck`、`pnpm check --style-only`、`pnpm build`；`pnpm check --base main`（含飞书读回修正在内的三个提交的全部改动） | 通过；205 个测试文件、2050 个测试。审阅修改与合入 main 898039c 后再跑一次 `pnpm check --base main`：206 个测试文件、2076 个测试通过 |

浏览器：`playwright-core`（`~/.npm/_npx` 里的副本）+ 本机 Google Chrome 的无头模式，全新临时配置。宿主数据目录都在会话临时目录，不碰用户数据目录与 4317。

没有真实飞书应用验收：需要用户连接飞书后授权一个群和一篇文档，确认两处页面写的是群名与文档标题。

## 截图与「界面改动」三个问题

`outputs/grant-titles-20261023/`：`permissions-{desktop,phone}.png` 与 `permissions-phone-end.png`（设置 → 权限，1280 / 375，后者是滚到底、会议助手的混合授权）、`permissions-mixed-details-phone.png`（会议助手详情 → 连接，375）、`grant-by-link-saved-{desktop,phone}.png`（保存后再打开选择框，1280 / 375），以及两份 e2e JSON。本人看过这四张图。

1. **有没有两个控件去同一个地方？** 没有。这次只改文字，没有新增控件或入口；e2e-ia 通过。
2. **控件名字和它打开的东西是否一致？** 一致。权限页每行“撤销”的读屏名现在写名称（“撤销会议助手的飞书群或文档“群 · 项目周会群””），与行标题一致；选择框的勾选项名称与授权行写的是同一个名称。
3. **同一屏上有没有两套样式的面板或按钮？** 没有。名称沿用原来显示 id 的同一处文字样式；375 宽度下“飞书：群 · 项目周会群”一行放得下，选择框三项对齐，无横向滚动。

## 审阅要点

- 名称来自宿主读到的列表或检查结果，不是请求体；接口 schema 不变，`PUT` 仍只收 `resources` 与 `expected`。
- `writable` 只决定页面上的词，不参与授权；写入仍走确认卡与工具自身的种类检查（`resourceFits`）。
- 名称不进入授权判断：`grantedNow`、`frozenConnectorGrants`、`setGrant` 的 409 比较都只用 id。
- 名称是授权时的快照，群或文档之后改名不会自动更新。
