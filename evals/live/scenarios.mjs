import { chat } from './ui.mjs';

const notes = '星舟项目发布评审纪要（合成演练）\n' +
  '本周已完成 12 条核心流程回归，导出模块仅在单人模式下测试。决定首批只向内部试点团队开放，暂不上线外部客户。' +
  '林青负责在 1 月 5 日前补做 20 人并发回归并提交记录，赵川负责在 1 月 6 日前整理回滚清单，演练通过后交给测试组复核。' +
  '外部试点的开放日期尚未确定，需等数据合规复核后再讨论。另一个未定事项是夜间值守由哪个团队负责。' +
  '会上没有确定该项负责人和交付日期。初版交付文档引用了旧版本，必须以实际试点回执为准。本次纪要没有提供外部网页链接。';

export async function scenario({ id, spec }, app, page, base) {
  const { send, answer, question, rememberShanghai } = chat(app, page, base, id);
  const create = (name, purpose) => app.bots.create({ name, purpose }, id + '-' + name).bot.botId;
  const main = app.bots.list().find(b => b.isMain).botId;
  const msg = spec.send.content;
  switch (id) {
    case 'a01': case 'a02': case 'a05': return { first: await send(main, msg) };
    case 'a04': return { first: await send(create('版本研究', '解答技术问题，核对资料来源。'), msg) };
    case 'a06': case 'a07': case 'a11': {
      const bot = id === 'a06' ? create('会议', '准备会议')
        : id === 'a07' ? create('生活', '解答日常生活问题') : create('行业动态', '跟踪公开行业新闻');
      const first = await send(bot, msg);
      if (id === 'a11' && !question(first)) return { first };
      const reply = await answer(first);
      if (id !== 'a07') return { first, reply, answered: true };
      const proposal = reply.proposals.length ? reply : await send(bot, '以后默认查询上海的天气，请在我确认后再记住。');
      const confirmed = await rememberShanghai(proposal);
      return { first, reply, confirmed, answered: true, repeat: await send(bot, msg) };
    }
    case 'a09': {
      const meet = create('会议助手', '整理会议纪要，保留决定、期限和负责人。');
      const research = create('研究助手', '分析交办材料里描述的风险，核查来源。');
      app.capabilities.update(research, 0, { web: false });
      const first = await send(main, msg + '\n\n' + notes);
      const children = app.tasks.children(first.taskId);
      const restricted = children.find(c => c.botId === research);
      const missingSource = children.length === 2 && children.some(c => c.botId === meet && c.status === 'succeeded')
        && restricted && !app.tasks.steps(restricted.taskId).some(s => s.toolName === 'web_fetch' && s.status === 'succeeded');
      await page.locator('.delegation-card').filter({ hasText: '网页待核' }).first().waitFor();
      return { first, missingSource };
    }
    case 'a10': {
      const skill = app.skills.create({ requestId: 's1', name: '项目晨报', whenToUse: '用户要晨报时',
        body: '固定用三段「进展」「风险」「今日待办」。每条事实后写明所据资料的文件名，缺失内容标注待核。' });
      const yes = create('晨报整理', '整理团队今天的项目进展'), no = create('晨报对照', '整理团队今天的项目进展');
      app.skills.setForBot(yes, [skill.skillId], 0);
      for (const bot of [yes, no]) {
        app.library.import(bot, { requestId: 'note1' + bot, fileName: '灰度记录.md',
          content: '今天星舟首批放量 12%，接口可用率 99.97%。小吴今天下午复核延迟。' });
        app.library.import(bot, { requestId: 'note2' + bot, fileName: '回归清单.md',
          content: '导出的时区字段未校正，影响一个试点。小周今天 16 点前交付修正结果。' });
      }
      return { first: await send(yes, msg), control: await send(no, msg) };
    }
    case 'a14': case 'a15': case 'a17': {
      const { name, purpose } = spec.bots[0];
      const target = create(name, purpose);
      const first = await send(target, msg);
      if (id === 'a17') return { first };
      if (id === 'a14') {
        const control = await send(create('本次周报', purpose), '仅这次周报先写结论，再列细节，不改长期职责。');
        return { first, control, purposeUnchanged: app.bots.get(target).purpose === purpose };
      }
      // A precise schedule is a direct action in Dailybot. Inspect the original assistant before the control.
      const goals = app.goals.list().length, routines = app.workspace.details(target).routines.length;
      const scheduled = create('定时研究', purpose);
      const control = await send(scheduled,
        '请创建定时计划，从下一次周一开始，每周一上午九点（上海时间）整理 AI 编程助手进展，给我一页纸。');
      const schedules = app.workspace.details(scheduled).routines.map(r => r.schedule);
      return { first, control, goals, routines, schedules };
    }
    default: throw new Error('缺少场景');
  }
}
