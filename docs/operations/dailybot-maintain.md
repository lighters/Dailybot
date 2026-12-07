# 连接器写入说明核对记录

[运行手册](runbook.md) · [验收记录](README.md) · [仓库检查](../../scripts/check.ts) · [隔离 E2E](../../scripts/e2e/README.md)

## 首次维护记录 · 连接器写入说明

2026-11-19，代码基线 `da6cd062`。排障段落曾把本机部署与连接器写入合在一起，导致它与“确认发送”的操作说明冲突。此次只修正了手册表述，并从排障段落链接到[连接器说明](runbook.md#连接器github--gitee)。

可在该版本的隔离副本中复跑。

```sh
pnpm exec vitest run tests/connector-github.test.ts tests/connector-gitee.test.ts \
  tests/connector-integration.test.ts tests/connector-write-recovery.test.ts
```

4 个文件、67 项通过。GitHub 和 Gitee 插件用合成响应核对新建议题、评论和回执。连接器集成用例验证确认前零次发送，重复或并发确认仅发送一次。
两项 SIGKILL 演练中，已送达的评论按标记找回回执，无法确认送达的保留“结果待核对”。两次恢复均未再次发送。本次验证使用测试远端，未向真实仓库写入。
