# M1 真实工作底座验收记录

日期：2026-10-15 · 阶段：M1 · 基线：`f0d952b` / `d307ab4`。

本文档记录 M1（真实工作底座）各项能力验收证据。

---

## 性能基准验收（R1-01 · Task 3）

### 验收目标
在 10,000 任务 / 100,000 消息合成数据目录下，验证索引化后的空闲 CPU 与热路径接口延迟：
- `tickP95Ms < 5`
- `chatP95Ms < 50`
- `idleCpuPercent < 2`

### 测试环境
- **操作系统**: macOS (Darwin arm64)
- **Node.js**: v26.11.1
- **TypeScript**: 5.9.3
- **SQLite**: node:sqlite (WAL 模式)
- **命令**: `pnpm exec tsx scripts/store-bench.ts <emptyDir> --tasks 10000 --messages 100000`

### 测试结果
```json
{
  "seedMs": 3032,
  "tickP95Ms": 0.47,
  "chatP95Ms": 4.07,
  "statusP95Ms": 0.14,
  "idleCpuPercent": 0.51
}
```

### 指标分析
1. **调度器轮询延迟 (`tickP95Ms = 0.47ms`)**: 远优于 5ms 阈值。通过 `records_kind_status` 索引精确过滤活跃任务（`queued` / `running`），彻底消除了原 75ms 定时器对全量任务的扫描。
2. **聊天分页延迟 (`chatP95Ms = 4.07ms`)**: 远优于 50ms 阈值。通过倒序限制结合反转，只抓取最近 200 条消息及关联任务，避免了随着消息增长而增加全量序列化开销。
3. **空闲 CPU 占用 (`idleCpuPercent = 0.51%`)**: 远优于 2% 阈值。在 10,000 任务与 100,000 消息的规模下，单宿主空闲调度 CPU 占用保持在 0.5% 左右，满足长期常驻运行的基础要求。

---

## Pi 历史压缩（Compaction）与滚动摘要评估（R1-05 · Task 16）

### 评估背景
针对超长上下文管理，评估了 Pi Durable 框架自带的 Compaction 机制与产品层滚动摘要（Rolling Summary）方案。

### 评估结论
1. **Compaction 兼容性风险**:
   - Pi Durable 的底层压缩机制会改写或折叠会话历史 Entry，这与 Dailybot 当前依赖的 `RunResult`、精确步长投影（`projectSteps`）以及故障重放幂等性存在不兼容风险。
   - 强行开启 Pi compaction 会破坏基于固定事件流和会话重放的确定性核对。
2. **决策结果**:
   - **本任务不开启 Pi compaction**。
   - 采用产品层解耦的滚动摘要（`SummaryService`）方案：由产品层管理 `autoSummary` 开关（默认关闭，避免额外消耗模型调用预算），当未总结消息超过 40 条时，提交独立的 `origin: 'summary'` 后台任务提炼摘要。
   - 新任务通过 `summarySnapshot` 冻结当前摘要版本，并将上下文历史消息裁切为最近 10 条，且在系统提示词中注入显式免责声明（“摘要仅为对话回顾，事实以原文和资料为准”），确保事实以原文和资料为准。

