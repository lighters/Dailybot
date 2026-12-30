import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { TaskRecord } from '../src/contracts/domain.js';
import type { ListedDelegation } from '../src/tasks/delegation-report.js';
import { delegationProgress } from '../web/src/Delegation.js';
import { DelegationReport } from '../web/src/DelegationReport.js';

const parent = { status: 'succeeded' } as TaskRecord;
const child = (prompt: string, web: boolean, sources: string[] = []) => ({
  prompt, capabilities: { web }, status: 'succeeded', response: '风险分析已整理。', report: { sources },
}) as ListedDelegation;

it('distinguishes returned text from a checked web source on the delegation card', () => {
  const prompt = '列出风险并附网页来源';
  for (const enabled of [false, true]) {
    const delegated = child(prompt, enabled);
    expect(delegationProgress(parent, delegated)).toContain('网页待核');
    const html = renderToStaticMarkup(createElement(DelegationReport, { child: delegated, name: '研究助手' }));
    expect(html).toContain(enabled ? '未找到可核对的网页读取记录' : '交办时未开启网页读取');
  }
  expect(delegationProgress(parent, child(prompt, true, ['https://example.org/review']))).toBe('已完成');
  for (const text of ['请分别附网页来源', '识别风险并附网页来源', '附来源链接', '别猜测并提供官网链接', '请附上可点击的原文链接']) {
    expect(delegationProgress(parent, child(text, true))).toContain('网页待核');
  }
  for (const text of ['整理风险', '不需要附网页来源', '引用纪要原文，不要附网页来源', '说明网页来源的定义',
    '请别给出网络来源', '不要再附上来源链接', '无需另外提供网站地址', '不要提供相关的原文链接']) {
    expect(delegationProgress(parent, child(text, false))).toBe('已完成');
  }
});
