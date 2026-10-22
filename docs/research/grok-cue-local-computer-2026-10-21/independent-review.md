# 独立只读证据核对

2026-10-21；子代理 verify_native_comparison，只读已提取包内容和指定应用。

结论：主链路成立；未发现需要推翻的核心结论。已在正文保留以下限定：

- Grok 主电脑工具路径为 MCP stdio；generic Cursor socket 实现不能替代当前接线。
- Grok 另有 gateway 的 SSE request stream / POST response 实现，不能把所有远端通道归为单一协议。
- Cue 的 MCP manifest 和 Swift helper 启动由 Electron 宿主准备；operator 可在 helper 不可用时继续运行，不能以 operator 在线代表电脑控制可用。
- Cue Electron↔Go 为 fd3；Go/MCP↔Swift 为 Unix socket；ScreenLive 为独立协议和 Rust 进程。
- 不是所有本机能力都经过 Swift helper，文件与终端有独立执行路径。
- 静态权限/签名逻辑不等于当前 TCC 授权，也不证明运行成功。
- 品牌和包名证据不能用来推断商业合作或代码来源授权。

复查位置：Grok local-exec-daemon 中 sessionFor、m3e.start、Gst；
Cue main.cjs 的 42788–43045、41809–41835、37050–37174、41050–41122 行。
