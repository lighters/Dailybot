# 主题配置实施计划

日期：2026-11-16。用户要求参考 pingdotgg/t3code 的 Appearance 页面，增加 Dailybot 主题配置。

## 交付范围

- 唯一入口为设置目录的“外观”，从通用页移除原明暗选择，通用保留助手列表与手机配对。
- 用三张布局预览卡选择跟随系统、浅色或深色；保留原 `dailybot.theme` 偏好。
- 六套内置主题提供浅色与深色预览，分别记住各模式的主题，点击即时应用。
- 支持命名自定义主题、验证颜色、导入/导出主题 JSON、删除后回退默认主题。
- 主题仅影响已有颜色 token，不修改模型、预算、权限、布局密度或字体。
- 只在当前设备保存，与原外观偏好一致；存储失败给出“本次已应用但未保存”的真实状态。

## 参考与数据合同

T3 参考冻结于 `222288b00f9ed392e1e7352ad929c9ae9ac10cef`：
[ThemeSettings](https://github.com/pingdotgg/t3code/blob/222288b00f9ed392e1e7352ad929c9ae9ac10cef/apps/web/src/components/settings/ThemeSettings.tsx)，
[useTheme](https://github.com/pingdotgg/t3code/blob/222288b00f9ed392e1e7352ad929c9ae9ac10cef/apps/web/src/hooks/useTheme.ts)。
参考模式与主题分开、两套配色独立分配、整卡同时采用与本地保存的行为；Dailybot 沿用自己的组件和颜色合同。

保留旧 `dailybot.theme`，新增 `dailybot.appearance = {version:1,light,dark,custom}`；
默认浅深都为 `dailybot`。自定义主题保存 `id/name/light/dark`，每种配色只有 `background/accent`，
导出为 `{version:1,name,light,dark}`，导入分配新的本地身份。名称上限 40 字符、文件 16 KiB、自定义主题 20 个。
颜色算法只输出既有颜色 token，正文／辅助字 4.5:1，交互边界与焦点 3:1；默认 Dailybot 不覆盖原 token。
损坏旧数据回退默认，保存失败保留本次选择并提示；其他标签页通过 storage、系统通过 matchMedia 同步。
没有后端数据迁移：回退版本会忽略新增键，原明暗选择仍可读取；清除该键或选默认即可恢复原配色。

## 共享合同与分工

协调者负责设置入口清单、App/context 接线、外观组件、样式和集成验证。
只读研究代理检查 T3 Code 的主题配置合同及参考源码，不修改仓库。
实现前冻结主题数据结构、颜色校验与 token 应用边界；不接受任意 CSS 或外部资源。
保留其他任务的工作台设计稿与文档索引改动，上一项窗口间距修复单独提交。

## 验证

先验证偏好恢复、无效导入拒绝、浅深独立选择、系统切换与默认恢复的失败用例。
真实组件验证键盘、agent 可发现性、创建/取消/导入/导出/删除、刷新与存储失败。
查看 1280 / 1920 / 375 浅深截图，检查对比度、触控尺寸、无横滚与唯一入口。
运行完整检查、IA/sweep 和独立只读审阅；不将浏览器视口称为原生安装或实体手机验收。
