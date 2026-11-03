# Magpie 价格分档缺陷修复

基线 `bbf0a031`，用户截图：经济档错误选中 `cursor/claude-fable-5-1@1m`。

## 原因与修复

Magpie Provider 丢弃全部目录价格、填 Pi 零占位；router 将零占位变成未知，而旧 policy 把未知非订阅归经济。
本轮先写失败回归，实际得到两项失败：价格应为5/25却为0/0；Fable未知应strong却为economy。

- 解析目录 `pricing.prompt` / `completion` 的非负十进制字符串（USD/token），乘一百万映射 Pi 单位。
- 缺失、partial、非法/非有限/过长值保持未知，不猜 Fable 或其他变体价格，不以模型名称补价格。
- 标记已知输出基础价，区分显式0与未知占位；输入价缺失不抹掉已知输出价，防止超限partial绕过排除；只用于目录基础价，缓存/长上下文及订阅账单并非完整已知。
- policy **8**：Magpie 未知价归 strong，已知输出>15且<=80归 strong，不依赖缺失 reasoning；>80沿原规则排除。
- 同档优先已知价，未知不按0排序。其他provider旧逻辑不顺手改变；用户连接/预算不改。
- 已有已知经济模型时经济首选不再被未知/昂贵Fable抢走。仍沿原cross-tier降级；不承诺失败后永不调用高档候选。

## 验证

Provider真实假HTTP验证单位换算、未知/partial/NaN/Infinity/负数/显式0；policy验证用户同款Fable与MiniMax经济首选。
真实宿主连接/刷新验证已知价与未知价Fable均不替代已知低价模型，强力档保留高价候选。
完整 `pnpm check --base bbf0a031` 通过：273文件/3069测试、类型检查、Web/桌面构建。Magpie专项E2E退出0。
独立审阅发现partial目录可能抹掉已知100美元输出价，已修并补所有档位排除的真实宿主回归；最终只读复审可合，无剩余P0/P1。
Lead已在允许监听环境实际跑过上述Provider/集成回归；子代理环境的EPERM不计业务失败或通过。
本机安装完成（`0.20261103.0` / `b4fde4cf`），宿主健康；只读核对真实三档：
强力 `yuncheng-openai/gpt-6-astra · magpie`、快速 `MiniMax-M2.7-highspeed · minimax-cn`、
经济 `yuncheng-openai/gpt-6-luna · magpie`，Fable 不再是经济首选。
预算仍100/12、今日请求仍0，没有发模型推理；代码已合入并推送私有main，旧应用已备份。

## 来源、兼容与限制

[Magpie固定源码价格导出](https://github.com/yetone/magpie/blob/ae060550b9d01b7126a43d6b8a902a96227d92ea/internal/catalog/openrouter.go#L5-L45)。
导出基础价格不含全部长上下文tiers，不等于账单上限。Fable真实变体目录价本轮不猜测。
无SQL迁移；旧任务保留已冻结policy/candidates，新任务使用8；回退会恢复错误分类，先结束/取消任务、停机备份整个目录。
