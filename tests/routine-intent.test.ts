import { expect, test } from 'vitest';
import { routineIntent } from '../src/routines/intent.js';
test.each([
  ['每天上午9点帮我准备会议','create'],['每个工作日10:26和16:26检查UAT反馈并汇总','create'],
  ['创建一个定时计划，明天下午三点提醒我开会','create'],['列出我的例行任务','list'],
  ['暂停会前准备计划','pause'],['恢复会前准备计划','resume'],['把会前准备计划改到每天10点','update'],
  ['删除会前准备计划','delete'],
  ['暂停会前准备','pause'],['恢复刚才的计划','resume'],
  ['把会前准备计划改到每天9点，保持暂停','update'],['创建一个定时计划，每天9点帮我暂停某项提醒','create'],
])('admits explicit current routine instruction %s', (prompt, action) => expect(routineIntent(prompt)).toBe(action));
test.each(['如何创建一个定时计划？','不要创建定时任务','润色：“每天9点帮我准备会议”','创建一个例行任务，只给方案','每天9点需要安排会议吗？','你好','请总结这段计划','暂停当前任务',
 '这个计划可以暂停吗？','为什么这个计划被删除了？','不要停止这个计划','帮我润色：“每天9点帮我准备会议”','帮我总结这段计划：每天9点帮我整理摘要'])(
 'does not admit discussion %s', prompt => expect(routineIntent(prompt)).toBeUndefined());
