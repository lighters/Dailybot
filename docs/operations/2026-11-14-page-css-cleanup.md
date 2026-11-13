# C-04：删除 Page 旧说明样式

2026-11-14，Rex/agy 实现、Astra复验，基线 `5ed4ded9`。
仅删除 `page.css` 中 `.page-document-notice` 与其p规则，连空行11行。
Git `8ebbeeff` 将旧DOM替换为 `.page-document-byline`，全仓直连/动态前缀/模板检索无旧消费者。
现行byline、模拟标记、目录、正文、Share和关闭入口全部保留，不改信息架构或内容行为。

完整 `TMPDIR=/tmp pnpm check --base 5ed4ded9` 通过：303文件/3378测试及全部构建。
隔离端口4483，IA/sweep/page-parity均退出0；Page专项含三宽浅深色与目录焦点/无横滚断言。
另以同一合成数据、DOM与尺寸切换两份真实生产CSS，1280/1920/375前后PNG字节完全一致，
哈希见[精简凭证](../../outputs/audit-page-css-20261114/verification.json)。
本人查看三宽整屏：[1280](../../outputs/audit-page-css-20261114/page-1280.png)、
[1920](../../outputs/audit-page-css-20261114/page-1920.png)、[375](../../outputs/audit-page-css-20261114/page-375.png)。
三问：无重复去处、控件名称与内容一致、没有同屏两套面板或按钮样式。
独立只读agy审阅实际diff、历史、动态入口、日志与三宽图，Approve、无阻断；未自行重跑。

无产品行为/数据结构变更，不需数据迁移，revert本提交即可恢复旧CSS。没有发布或部署。
完整本机证据：审计目录 `evidence/c04-*.log`、`evidence/css-parity/`；仓库仅精简合成材料。
