# Magpie 本机网关接入

状态：实现、273 文件/3065 测试与专项/IA/sweep通过，独立运行时/UI复审可合，已装入本机客户端 `0.20261103.0` / `9642dfee`；基线 `3a754439`。用户要求 Dailybot 支持 Magpie，未授权借用其他应用凭据。

## 合同与范围

- Magpie 作为额外 Provider，保留现有连接、模型自动选型与持久请求预算，不改变 Pi 1.1.0 或增加 Agent loop。
- 仅本机 HTTP `127.0.0.1` / `localhost`，默认 `http://127.0.0.1:3425/v1`，可显式改端口。
  不扫描端口、不读取 Magpie 配置/供应商密钥、不自动安装/启动 Magpie；拒绝远程地址、URL 凭据、查询与重定向。
- 本机默认 `magpie-dailybot` 是应用标识而非供应商凭据；可显式填写网关密钥，保存在 Dailybot 自己的 0600 凭据文件。
- 连接只检查 `/api/hello` 身份与 `/v1/models` 目录，不发付费推理，不宣称上游模型已经可用。
- 动态目录原样保留模型 ID，使用 Pi Chat Completions 流式协议。能力不明保守处理；未知价格不显示免费或精确费用。
- Dailybot 请求经过 Magpie 后可能再被转发到其供应商；Magpie 内部分类/降级次数不等于 Dailybot 请求账本计数。
- UI 复用设置 → 用量与预算 → 模型服务一行，不新建导航或面板。首次弹窗不提供无效通用 API-key 按钮。
- 数据仅新增 Dailybot 凭据中的 Magpie entry/env，无 SQL 迁移。取消、迟到返回、重连/断开沿用连接代次守卫。

## 并行分工

Provider 和协议测试：`src/models/magpie.ts` / `tests/magpie-provider.test.ts`。
UI：`web/src/MagpieConnection.tsx`、ModelPanel 接线与静态测试。
集成测试：真实假 HTTP 网关、ModelService、Pi、预算、重启和撤销测试。
浏览器：测试专用 Magpie 网关宿主、现有设置页连接/刷新/聊天/断开、1280/1920/375。
Lead：service/API/router 接线、可信边界审阅、完整检查、文档与交付。

## 验收

先失败回归，真实 Pi 对合成网关文本/工具流、目录失效、鉴权、取消与预算保持；不以模型目录成功冒充真实推理。
完整 check、专项 E2E、IA/sweep、三宽看图、独立运行时/UI审阅。真实 Magpie/上游调用需明确成本范围，不读现有私有令牌接通。

## 来源

[官网整合说明](https://usemagpie.ai/docs/integrate)与
[固定源码 ae060550](https://github.com/yetone/magpie/tree/ae060550b9d01b7126a43d6b8a902a96227d92ea)。
源码版本不等于用户安装版本。官网部分插件/API说明已落后于源码，本轮只依赖核对过的 hello/models/chat 协议。
