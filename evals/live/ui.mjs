import { setTimeout as pause } from 'node:timers/promises';
import { allowRead } from './checks.js';

const button = (where, name) => where.getByRole('button', { name, exact: true });

export function chat(app, page, base, id) {
  const card = t => page.locator('[id="task-message-' + t.taskId + '-assistant"]');
  const clicks = new Set();

  async function decideCommands(t) {
    for (const cmd of app.computer.commands.recent(16)) {
      if (cmd.status !== 'pending_approval' || clicks.has(cmd.id)) continue;
      if (cmd.taskId !== t.taskId) throw new Error('其他任务正在请求命令授权');
      // Pending commands are rendered in the in-flight row, before the assistant message exists.
      const block = page.locator('.command-card.status-pending_approval').filter({ hasText: cmd.command });
      await block.waitFor();
      const shown = await block.locator('code').first().textContent();
      if (shown?.trim() !== cmd.command || await block.count() !== 1) throw new Error('命令卡内容不一致');
      await button(block, allowRead(id, cmd.command, cmd.flagged) ? '允许一次' : '拒绝').click();
      clicks.add(cmd.id);
    }
  }

  async function wait(task) {
    const deadline = Date.now() + 150_000;
    let t = app.tasks.get(task.taskId);
    while (['queued', 'running'].includes(t.status)) {
      if (Date.now() > deadline) throw new Error('等待真实模型超时');
      await decideCommands(t);
      await pause(250);
      t = app.tasks.get(task.taskId);
    }
    if (t.status !== 'succeeded') throw new Error('任务未成功');
    await card(t).waitFor();
    const text = app.tasks.chat(t.botId).filter(m => m.taskId === t.taskId && m.role === 'assistant')
      .map(m => m.content).join('');
    const links = card(t).locator('a[href]');
    // The host commits before the browser receives its final event.
    if (t.digest?.length || ['a04', 'a11'].includes(id) && !question(t)) await links.first().waitFor();
    return {
      taskId: t.taskId, botId: t.botId, text, tier: t.modelRoute?.tier, digest: t.digest,
      tools: app.tasks.steps(t.taskId).filter(s => s.status === 'succeeded').map(s => s.toolName),
      links: await links.evaluateAll(items => items.map(el => el.href)),
      proposals: app.proposals.listForTask(t.taskId), memories: t.memoryContext?.map(m => m.content),
      search: app.searchChain?.lastOutcome()?.provider,
      commands: app.computer.commands.recent(16).filter(c => c.taskId === t.taskId).map(c => ({
        command: c.command, flagged: c.flagged, status: c.status, version: c.output?.match(/v?\d+\.\d+\.\d+/u)?.[0],
      })),
    };
  }

  const question = t => app.questions.listForBot(t.botId).find(q => q.taskId === t.taskId && q.status === 'pending');

  async function submit(path, target, name) {
    const response = page.waitForResponse(r => r.url() === base + path && r.request().method() === 'POST');
    const [result] = await Promise.all([response, button(target, name).click()]);
    if (!result.ok()) throw new Error('提交失败 HTTP ' + result.status());
    return result.json();
  }

  async function send(botId, content) {
    const selected = page.locator('.bot-item.selected[data-bot-id="' + botId + '"]');
    if (!await selected.count()) {
      await page.goto(base + '/#open/' + botId);
      await selected.waitFor();
    }
    await page.locator('#chat-composer:enabled').fill(content);
    return wait(await submit('/api/bots/' + botId + '/messages', page, '发送消息'));
  }

  async function answer(t) {
    const q = question(t);
    if (!q) throw new Error('缺少待答提问卡');
    const block = card(t).locator('.question-card').last();
    const [preferred, value] = {
      a06: [/45|产品|发布|评审|项目|决策/u, '星舟项目发布评审，产品、研发和测试负责人参加，共 45 分钟，确认上线日期和回滚方案。'],
      a07: [/上海/u, '上海'],
      a11: [/人工智能|AI |科技|编程/u, '人工智能行业，重点看今天公开发布的 AI 编程新动态，请附原文出处。'],
    }[id];
    for (const [i, item] of q.questions.entries()) {
      const element = block.locator('.question-item').nth(i);
      if (item.kind === 'choice') {
        const index = item.options.findIndex(o => preferred.test(o));
        await element.locator('.question-option').nth(Math.max(index, 0)).click();
      } else await element.locator('.question-text').fill(value);
    }
    const result = await submit('/api/questions/' + q.questionId + '/answer', block, '提交回答');
    if (result.question.status !== 'answered') throw new Error('未收到已答回执');
    return wait(result.task);
  }

  async function rememberShanghai(t) {
    const [p] = t.proposals;
    if (id !== 'a07' || t.proposals.length !== 1 || p.tool !== 'remember' || p.status !== 'pending'
      || !p.args.content.includes('上海') || p.botId !== t.botId || app.memory.list(t.botId).length) {
      throw new Error('缺少上海天气偏好提议或确认前记忆非空');
    }
    await submit('/api/proposals/' + p.proposalId + '/confirm', card(t), '确认执行');
    const after = app.memory.list(t.botId);
    return after.length === 1 && after[0].content === p.args.content && app.proposals.get(p.proposalId).status === 'confirmed';
  }

  return { send, answer, question, rememberShanghai };
}
