# Issue #5 第一步 · 导入 PDF 与 Word 文档（2026-10-18）

来源：[issue #5](https://github.com/lighters/Dailybot/issues/5)。本步只做“PDF/DOCX 进入资料库并可追溯”；“仅本次使用”附件与发送前选择范围留到第二步（backlog）。

## 改动

| 部分 | 内容 |
|---|---|
| 依赖 | `unpdf 1.8.1`（pdf.js 的无依赖封装，提取文本型 PDF 文字与页数）、`mammoth 1.13.0`（DOCX 原始文字）。两者纯 JS；`@napi-rs/canvas` 只是 unpdf 的可选 peer，未安装。考虑过 `pdf-parse`（长期未维护）与直接使用 `pdfjs-dist`（需自行处理 worker/legacy 构建）。 |
| 提取（`src/bots/document-extract.ts`） | 去掉控制字符、统一换行；加密 PDF、损坏文件、没有文字（扫描件/空文档）分别给出中文原因，不生成空资料。 |
| 资料服务（`src/bots/library.ts`） | `importDocument`：校验 .pdf/.docx 文件名、8 MiB 上限、base64；提取后保留前 60,000 字，记录 `document { kind, pages?, characters, truncated, bytes }`；原文件写入 `<dataDir>/library-files/<资料 id>`（0600），与资料记录在同一 `once` 中保存；同一 requestId 重放返回同一资料，内容不同则 409。`original()` 读取原文件；`delete()` 同时删除原文件；文档资料的编辑上限为 60,000 字，普通资料仍为 12,000 字 / 64 KiB。 |
| 列表与读取 | `GET /details` 中文档资料的 `content` 只含前 1,200 字预览，`document` 完整；新增 `GET /api/bots/:id/library/:entryId` 读取全文；任务准入直接读存储，快照不受预览影响。 |
| HTTP（`src/api/routes.ts`） | `POST /api/bots/:id/library/import-document`（该路由 bodyLimit 12 MiB，base64 ≤ 11 MiB）；过大请求返回 413 并提示 8 MiB；`/download` 对文档资料返回原文件与正确 content-type；DELETE 改走资料服务以同时删文件。 |
| 界面 | 资料页与聊天“添加资料”接受 .pdf/.docx；选中后预览“PDF 文档 · 导入时提取文字，并保留原文件”；资料卡显示“PDF · 2 页 · 146 字 / Word · 58 字”，截断时追加“只保留前 60,000 字”；“下载原文件”；编辑文档资料时读取全文；输入框资料行按文档总字数判断“超过 2,000 字的部分不会发送”。 |

兼容：旧资料没有 `document` 字段，行为不变；数据库结构不变（资料记录多一个 JSON 字段，版本记录照常生成）。新增目录 `library-files/` 随数据目录备份；缺失时资料文字仍在，“下载原文件”提示原文件不存在。回滚：检出 `6c8b704`、`pnpm install --frozen-lockfile`、`pnpm build`、`pnpm service restart`；已导入的文档资料在旧版本中作为普通资料显示（内容可能超过旧的编辑上限，编辑会被拒绝）。

## 验证

| 检查 | 结果 |
|---|---|
| 单元（先写失败测试，`tests/library-documents.test.ts`，夹具为脚本生成的两页英文 PDF、无文字 PDF、中文 DOCX、空 DOCX、69,300 字 DOCX） | PDF：两页文字、`pages: 2`、原文件字节一致、content-type；DOCX：中文段落顺序；无文字/空/损坏/错误类型/非法 base64 各自报错且不落库；超长文档截断到 60,000 字并标记 `truncated`、文档可编辑到 60,000 字而普通资料仍限 12,000；同一 requestId 重放、内容变化 409；详情列表为 1,200 字预览、单条读取完整；HTTP 上传、详情、全文、原文件下载、过大请求 413。界面：PDF/DOCX 文件转为 base64、超过 8 MiB 拒绝；资料卡摘要与“下载原文件”；资料行按文档字数提示截断。 |
| 全量 | `pnpm check --base 6c8b704` 通过（703 项测试） |
| 独立审阅 | 另一个代理只读审阅：通过，附意见。采纳：编辑文档资料时文本框上限随资料类型（原来固定 12,000 会让提交静默失败）、冲突时“最新资料”改读单条全文而不是列表预览、删除 `workspace.deleteLibrary` 死代码、编辑后重算 `document.characters/truncated`、过大请求断言精确 413、恢复 package.json 顺序、runbook 说明自动备份不含原文件。未采纳：加密 PDF 夹具（无法手工生成，列为限制）。审阅确认：任务准入与资料工具直接读存储，预览不进快照；只能读同一助手的文件；文件名为服务端 UUID，无路径穿越；8 MiB 的 base64 在 11 MiB schema 与 12 MiB bodyLimit 内。已知：`put` 失败时原文件会留下孤儿文件（无引用，无害）。 |
| 端到端（Faux，临时数据目录，真实 Chromium headless，端口 4391） | 资料页导入 `sample.pdf`：预览文案、资料卡“PDF · 2 页 · 146 字”、“下载原文件”；导入无文字 PDF：红色提示“这个 PDF 没有可提取的文字，可能是扫描件；暂不支持识别图片中的文字”，保留“重试导入/取消”；聊天“添加资料”上传 `sample.docx`：资料卡“Word · 58 字”，输入框资料行“下次发送会附带 2 篇资料”；下载原文件 200、`application/pdf`、975 字节与上传一致；发送一条消息，任务 `libraryContext` 与 `librarySnapshot` 含两份文档（146 / 58 字，未截断）；编辑 PDF 资料时文本框为全文 146 字；375px 资料页无横向滚动。记录：[library-documents-e2e-20261018.json](../../outputs/library-documents-e2e-20261018.json)。 |

截图：[PDF 资料卡](../../outputs/library-document-pdf-desktop-20261018.png)、[扫描件提示](../../outputs/library-document-scan-error-desktop-20261018.png)、[手机资料页](../../outputs/library-document-mobile-20261018.png)。

## 限制

- 夹具是脚本生成的最小 PDF/DOCX；没有用真实业务文档、复杂排版（表格、多栏、脚注）或大文件验证提取质量与耗时。
- 没有 OCR；没有按页引用（任务上下文只知道文字，不知道页码）；没有“仅本次使用”附件。
- 全程 Faux，未验证真实模型对长文档的引用质量。
- 加密 PDF 的报错路径只按 pdf.js 的异常名映射，没有加密夹具。

## 第二步 a · 发送前选择这次附带的资料（2026-10-18）

| 部分 | 内容 |
|---|---|
| 合同（`src/contracts/library-context.ts`） | `selectContextNotes(notes, noteIds?)`：不传沿用“最新 6 篇”；传入则精确取这些资料（忽略不存在的 id），超过 6 篇报错。 |
| 准入（`src/tasks/service.ts`） | `send()` 新增 `options.noteIds`；校验为字符串数组、去重后不超过 6；写入 `once` 签名；显式选择时 `libraryContext` 与 `librarySnapshot`（资料工具可检索的范围）都只含所选资料；未选择时行为不变。 |
| HTTP | `POST /api/bots/:id/messages` 接受 `noteIds`（数组 schema）。 |
| 界面 | 资料行末尾“调整”打开清单：全部资料（最新在前、字数），勾选/取消，已选达 6 篇时其余禁用，显示“已选 N 篇，最多 6 篇”；全部取消时资料行写“这次不附带资料”；选择只对下一条消息有效，发送后和切换助手时恢复默认；同一文本不同选择视为不同请求，不会重放上一次。 |

| 检查 | 结果 |
|---|---|
| 单元（先写失败测试，`tests/library-selection.test.ts`） | 默认最新 6 篇；显式选择按创建顺序、忽略未知 id、空选择为空、超过 6 篇报错；任务只带所选资料且排除别的助手的资料、快照与之一致、无选择沿用默认；HTTP 接受 `noteIds`、非数组 400；清单渲染全部资料、勾选态、上限提示与禁用。 |
| 全量 | `pnpm check --base c83a575` 通过（707 项测试） |
| 独立审阅 | 另一个代理只读审阅：通过，附意见。采纳：复用一次计算的所选资料、schema 上限改用 `LIBRARY_MAX_NOTES`、“调整”按钮 `aria-expanded` 与 Escape 关闭清单。审阅确认：超过 6 篇在 `once` 之前就按 400 拒绝；同一 requestId 换一组资料得到 409 而不是重放；来源绑定的定时执行仍用冻结快照；交办子任务沿用父任务缩小后的快照。接受的缺口：发送中途刷新页面会丢失本次选择，重复发送保护不覆盖带选择的那一次；选中后被删除的资料会被静默跳过（只能从返回的任务看出）。 |
| 端到端（Faux，临时数据目录，真实 Chromium） | 研究助手有 3 篇资料：资料行“下次发送会附带 3 篇资料…调整”；打开清单显示 3 行与“已选 3 篇，最多 6 篇”；取消“合成资料 2”后资料行变为 2 篇；发送后任务 `libraryContext` 与 `librarySnapshot` 都只有资料 1 和 3；发送后资料行恢复 3 篇；全部取消显示“这次不附带资料”；375px 清单无横向滚动。记录：[library-selection-e2e-20261018.json](../../outputs/library-selection-e2e-20261018.json)，截图：[清单](../../outputs/library-chooser-desktop-20261018.png)、[不附带](../../outputs/library-chooser-none-desktop-20261018.png)、[手机](../../outputs/library-chooser-mobile-20261018.png)。 |

限制：选择只能在当前助手的资料里做，不能临时加入“仅本次使用”的文件（第二步 b）；没有真实模型验证“只带所选资料”对回复的影响。

## 第二步 b · 仅本次使用的附件（2026-10-18）

| 部分 | 内容 |
|---|---|
| 合同 | `BotAttachment { id, botId, title, content, fileName, createdAt, document? }`（存储 kind `bot-attachment`）；任务 `libraryContext` 条目新增 `attachment: true`。 |
| 资料服务（`src/bots/library.ts`） | `attach()`：文本或 PDF/DOCX（复用文档解析），写入附件记录与 `bot-library-rev` `<id>:1`（让 `library_search / library_read` 能读到），原文件同样放在 `library-files/<id>`；`attachments()` 列出待发送附件；`keep()` 在事务里把附件转成同 id 的资料（原文件与版本记录继续有效）；`discard()` 删记录、版本记录与原文件；`sweepAttachments()` 在宿主启动时清理 24 小时未发送的附件。 |
| 准入（`src/tasks/service.ts`） | `options.attachmentIds`：在 `once` 内解析（必须存在且属于本助手，否则 400）、与所选资料合计不超过 6 篇、追加到 `libraryContext`（标 `attachment: true`）与 `librarySnapshot`，并删除附件记录（已消费）；同一 requestId 重放返回同一任务，不再次解析。 |
| HTTP | `GET/POST /api/bots/:id/attachments`、`POST .../attachments/:id/keep`、`DELETE .../attachments/:id`；`messages` 接受 `attachmentIds`。 |
| 界面 | 聊天“添加资料”与拖放改为本次附件：输入框上方出现芯片“文件名 · PDF · 2 页 · 146 字 · 仅本次 [保存为资料] [移除]”；资料行写“附带 N 篇资料 + M 个本次附件”；发送后芯片清空；刷新页面后待发送附件仍在（随助手上下文读取）；任务的输入资料快照把附件标为“本次附件”。长期资料仍从详情“资料”页导入。 |

| 检查 | 结果 |
|---|---|
| 单元（先写失败测试，`tests/attachments.test.ts`） | 附件不进资料库但有版本记录、同一请求幂等、错误类型拒绝；保存为资料保留 id 与原文件，再次保存 404；发送时附件进入快照并被消费、别的助手的附件 400、重放同一任务、再次使用 400；附件计入 6 篇上限、5 篇资料 + 1 附件可发；24 小时清理；HTTP 添加/列表/保存/移除/带附件发送；芯片、资料行计数、快照标记渲染。 |
| 全量 | `pnpm check --base 21f0e34` 通过。 |
| 独立审阅 | 另一个代理只读审阅：通过，附意见。采纳：未显式选择时默认资料让出名额给本次附件（原来 6 篇资料 + 1 个附件会报错）、按成果重做的计划拒绝附件、`discard` 放进事务。审阅确认：`once` 内的附件删除随任务写入一起回滚；发送后附件记录消失，`keep/discard` 404；清理只看未发送附件；工具只能通过携带它的任务读到附件；交办子任务沿用父任务的附件条目。 |
| 端到端（Faux，临时数据目录，真实 Chromium） | 见 [attachments-e2e-20261018.json](../../outputs/attachments-e2e-20261018.json)：聊天里上传 PDF 出现芯片、资料不增加；刷新后芯片仍在；发送后任务快照含“本次附件”、芯片清空、待发送附件为 0、资料数不变；“保存为资料”后资料数 +1、芯片消失；“移除”后待发送附件为 0；375px 无横向滚动。截图：[芯片](../../outputs/attachment-chip-desktop-20261018.png)、[快照](../../outputs/attachment-snapshot-desktop-20261018.png)、[手机](../../outputs/attachment-chip-mobile-20261018.png)。 |

限制：附件在准入时被消费，同一文件要再用需重新添加（或先“保存为资料”）；24 小时未发送的附件会被清理；没有真实模型验证。issue #5 剩余：按页/段引用、“关键信息在 2,000 字之后”与“超过 6 份”的真实模型核验、OCR。

## 补充：PDF 页码标记（2026-10-19）

- 提取 PDF 时按页保留文字，每页前加“[第 N 页]”标记（空白页跳过），页数照旧记录；模型指令说明该标记是页码、引用时注明。
- 验证：单元（两页夹具的内容以“[第 1 页]”开头、第二页前有“[第 2 页]”）；`pnpm check`；端到端重跑文档导入脚本，资料卡预览可见页码标记（[library-documents-e2e-20261018.json](../../outputs/library-documents-e2e-20261018.json) 重新生成）。
- 限制：标记计入字数与 60,000 字上限；DOCX 没有页的概念，不加标记；真实模型是否按页引用未验证。

## 真实模型小型验证：按页引用（2026-10-19 00:28，本机正式服务，`体验审计助手 1017`）

记录：[pages-live-20261019.json](../../outputs/pages-live-20261019.json)。把两页合成 PDF 导入该助手（2 页、163 字，正文以“[第 1 页]”开头），只选这一篇资料发送“第 2 页写了谁负责帮助页上线？只回答一句，并注明页码”：MiniMax-M2.7-highspeed 1 次成功、无降级；回复“林宁负责帮助页上线（资料《sample-pages.pdf》v1[第 2 页]）。”——引用了正确页码与资料版本。随后删除该资料。共用 1 次真实请求（5/100）。未验证：超过 2,000 字之后的关键信息与超过 6 份材料的用例。

