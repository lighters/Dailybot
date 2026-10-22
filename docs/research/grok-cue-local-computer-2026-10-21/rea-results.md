# REA 使用与覆盖范围

使用官方 npm 包 `rea-agents@6.7.0`，安装在 `/tmp/rea-app-comparison/tool`，没有全局安装或修改 MCP 配置。
安装使用 `--ignore-scripts`；本次只使用静态分析能力，未安装 Hopper、Ghidra 或动态注入组件。
官方项目：[morluto/rea](https://github.com/morluto/rea)。

## 确认成功的分析

| 操作 | 目标 | Evidence ID |
| --- | --- | --- |
| inspect-go-binary | Cue manus-computer-operator | `ev_7ab16469233327b3e943f168a31a0e68332fda226006580f9136d76a7a6e631a` |
| inspect-go-binary | Cue sidecar | `ev_cf60b9225128df04abfa54dfefbdfeb0a90a255ab8d39979ed33495ab136a99d` |

完整结果：[operator](rea-cue-go.json)、[sidecar](rea-cue-sidecar.json)。
两者均为 arm64 Mach-O，嵌入 Go 1.26.4 构建元数据。

## 安装样本完整性

初次默认 JavaScript/ASAR 分析对两个样本都返回 `artifact_integrity_mismatch`：
[Grok 原始结果](rea-grok-js.json)、[Cue 原始结果](rea-cue-js.json)。

归档外的原生模块声明摘要与实际摘要不同。REA 提及签名/strip 等后处理可能造成差异，
但本次没有证据确定原因；另外保留了[本机 codesign 验证失败结果](signature-check.txt)。
没有改变 ASAR、原生模块、签名、授权或目标应用配置。

后续指定 `--integrity-policy record-and-continue`，仅记录不匹配并继续读取实际字节，不将样本改标为可信。

## 实际兼容性与环境修复

- 官方仓库当前文档介绍 `inspect-desktop-application`，但下载到的 6.7.0 CLI 不公布此命令；调用返回 COMMAND_NOT_FOUND。
  因此包结构/Info.plist/Frameworks 使用 Python 标准库、文件清单和 macOS 工具检查，没有假称 REA 完成该命令。
- 初次 JS worker 启动因沙箱阻止 clang 缓存写入而失败，返回带包清单的 partial_observation。
  后续将 clang/Swift 缓存放到临时目录，并经执行环境批准运行 REA 自有编译/进程所有权辅助工具。
- 没有运行目标应用的 JavaScript；REA 的 static worker 执行的是分析器。

## JavaScript 分析选择范围

选择整个 ASAR 做归档清单和完整性检查，但只解析以下源码成员，不声称语义分析了全部应用：

- Grok：`dist/local-exec-daemon/main.cjs`、`dist/electron-preload/preload.cjs`。
- Cue：`dist/main.cjs`、`dist/preload.cjs`。

限制为总 semantic nodes 5,000、每文件 3,000、总 unknowns 3,000、每个源文件 90 秒。
主要业务结论同时通过实际 bundle 调用链与原生导入表人工核对；不是仅靠模块命名推断。

## 可复现命令

```sh
node /tmp/rea-app-comparison/tool/node_modules/rea-agents/scripts/rea.mjs \
  inspect-go-binary '/Applications/Cue.app/Contents/Resources/bin/manus-computer-operator' --json

CLANG_MODULE_CACHE_PATH=/tmp/rea-app-comparison/clang-cache \
SWIFT_MODULECACHE_PATH=/tmp/rea-app-comparison/swift-cache \
node /tmp/rea-app-comparison/tool/node_modules/rea-agents/scripts/rea.mjs \
  analyze-javascript-application '/Applications/Grok Bot.app/Contents/Resources/app.asar' \
  --source-path dist/local-exec-daemon/main.cjs \
  --source-path dist/electron-preload/preload.cjs \
  --max-semantic-nodes 5000 --max-semantic-nodes-per-file 3000 \
  --max-semantic-unknowns 3000 --analysis-timeout-ms 90000 \
  --integrity-policy record-and-continue --json
```

Cue 使用相同命令，目标改为 Cue ASAR，source-path 改为其两个已列出的成员。
临时安装和提取文件可以被系统清理；长期证据在本文所在目录。

## 最终 JavaScript 结果

| 样本 | CLI 结果 | 实际覆盖 |
| --- | --- | --- |
| Cue | 成功返回 Evidence | 2 个选定 JS 文件解析成功，0 parse failures；205 个静态恢复模块；语义图 partial/truncated |
| Grok | provider_timeout | 90 秒边界到达，返回 partial_observation；1 个文件解析、1 个跳过；不是完整语义图 |

Cue Evidence ID：`ev_4be524930feeb388e3f820cbc34cec6d2328d96a296361b1d35782b7d412439f`。
Grok partial Evidence ID：`ev_f2105f7ba9c1b95576ad693497f85391225809845cfcc6fed94a95728981aa64`。

可复查的[派生摘要](rea-js-summary.json)保留原 Evidence ID、完整输出文件哈希、统计和局限；它本身不是完整 canonical Evidence。
完整大型图仍位于 `/tmp/rea-app-comparison/rea-{grok,cue}-js-final.json`，未复制进入仓库。
这些临时文件可能被系统清理；可按本文命令和样本摘要重新生成。

Cue 恢复到 76 个字面 IPC channel、55 个 main handler、6 个 contextBridge API；这些是所选文件的静态观察，
不是运行时暴露面审计，也不能据未配对通道推断漏洞。Grok 的主链结论由实际归档代码的逐段读取、
调用方接线和独立代理核对支撑，没有把超时结果说成完整反编译。
