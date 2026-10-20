# 工具注册表（R1-07）与离线回归集

日期：2026-10-20 · 分支 `feat/tool-registry` · 依据：[ROADMAP](../../ROADMAP.md) R1-07、“用户决定（2026-10-20）”

## 目标

1. **离线回归集**：把真实模型在验收中的实际调用与回复录成用例，用 Faux 按原样回放，经过真实宿主、守卫、提议、计划与投影。用户不设定期真实模型预算，回归集必须完全离线；真实模型只在具体验收时按次授权。
2. **工具注册表**：每个工具在一处声明名称、步骤标签、副作用类别、可见条件和守卫动作。`pi-adapter` 的可见性分支、`step-projection` 的标签表都从注册表读取；未登记的工具在启动时失败。

先做 1，再做 2：回归集在重构前锁定现有行为，重构后结果必须不变。

## 现状

- 可见性：`pi-adapter.run()` 里按工具名逐个 `if`（来源、是否主助手、真实/模拟、web 能力、搜索服务）。
- 守卫：`decideAction` 先要求指令摘自本轮消息、再看否定/仅建议，最后用中文意图规则决定“直接执行”还是“提议卡”。规则已经只是辅助信号，不决定工具是否可见。
- 标签：`step-projection.ts` 的 `LABELS` 单独维护一份。

## 回归集

- 夹具 `tests/fixtures/real-model-turns.json`：每条是一轮真实对话的录制，字段：
  - `id`、`source`（来自哪次验收、哪个模型）、`prompt`、可选 `history`（之前几轮的用户消息与录制回复）、可选 `setup`（资料、执行设置）；
  - `turns`：模型的实际输出序列，每项是工具调用 `{ tool, args }` 或最终文字 `{ text }`；
  - `expect`：用户可见或持久的结果——可见工具集合包含/不包含、每次工具结果是 proposed / rejected / 执行、步骤状态、提议卡数量与类型、计划是否创建、是否显示为成果、可见回复不含/包含的文字、本轮指令包含的文字。
- 运行器 `tests/real-model-turns.test.ts`：每条用例开新的临时数据目录、Faux provider 按 `turns` 回放，断言 `expect`。
- 首批用例取自 2026-10-20 issue 验收的真实 MiniMax 运行（#9 M1/M2、#10 C1、#11 R2/R3、#12 D1、#5 L1/L2），以及已修复的漏洞形态（引号改写、短卡片、`</think>` 泄漏、`---` 分隔线、被否定分句）。
- 增加用例的方法写入 runbook：从验收实例的 `runtime.sqlite` 取出该任务的工具调用与回复，按格式加入夹具。

## 工具注册表

```ts
type ToolEffect = 'read' | 'internal_write' | 'local_exec' | 'external_send';
interface ToolSpec {
  name: string;
  label: string;                 // 步骤显示名
  effect: ToolEffect;
  origins: TaskOrigin[];         // 哪些来源的任务能看到；reply/summary 永远没有工具
  mainOnly?: boolean;            // 只有主助手
  runs: 'live' | 'offline' | 'any';  // 真实模型 / Faux / 都可
  needs?: 'web' | 'search';      // 需要的能力开关或服务
  guard?: GuardedAction | 'routine';  // decideAction 使用的动作（routine 由参数决定子动作）
}
```

- `local_exec` 是对原合同的补充：`run_command` 改动用户本机，但由本机执行设置与命令卡审批，不走 `decideAction`。
- `external_send`：目前没有工具；`decideAction` 对这一类一律拒绝，直到 R4-02 外部动作协议完成。
- 交办与例行任务（`delegation`、`routine`）看不到 `internal_write` 工具，和现在一致（当前只有用户聊天能看到 create_bot / manage_routine / delegate_to_bot / propose_memory）。
- 启动时校验：工具集合里每个工具都必须登记，登记了却没有实现也报错；两者都在打开应用时抛出，测试覆盖。

## 不做

- 不改变哪些工具在什么情况下可见（回归集与现有测试保证）；不改守卫判断结果（`intent-cases.json` 不回退）。
- 不新增工具、不接 Connector、不改模型或预算设置。R1-08 循环检测、R1-10 工具计量是后续卡片，会读取这里的元数据。

## 验收

- `pnpm check` 通过；回归集全部用例在重构前后都通过；意图评测结果不变。
- 工具清单快照（名称、标签、类别、可见条件）写入验收记录。
- 独立只读审阅（涉及运行时与权限）。
