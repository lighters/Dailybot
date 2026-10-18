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
