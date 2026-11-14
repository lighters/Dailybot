import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { BotService } from '../../src/bots/service.js';
import { WorkspaceService } from '../../src/bots/workspace.js';
import { ProductStore } from '../../src/storage/product-store.js';
import { TaskService } from '../../src/tasks/service.js';

const dir = realpathSync(resolve(process.argv[2] ?? '.'));
const inside = relative(realpathSync(tmpdir()), dir);
if (!process.argv[2] || !inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
  console.error('seed-inbox.mts 只能写入临时目录');
  process.exit(2);
}

const store = new ProductStore(join(dir, 'product.sqlite'));
const bots = new BotService(store);
const tasks = new TaskService(store, bots, 12, 0, () => ({
  mode: 'simulation',
  providerId: 'faux',
  modelId: 'faux-1',
}));
const workspace = new WorkspaceService(store, tasks, bots);

try {
  const main = bots.list().find(bot => bot.isMain);
  if (!main) throw new Error('Main assistant not found');
  const meeting = bots.create({ name: '会议助手', purpose: '整理会议纪要与行动项' }, 'seed-inbox-meeting').bot;
  const research = bots.create({ name: '研究助手', purpose: '整理项目资料与来源' }, 'seed-inbox-research').bot;

  const specs = [
    { key: 'main', bot: main, name: '项目晨报', offsetMs: 180_000, reply: '合成项目晨报：已完成今日进度汇总，关键里程碑正常推进。' },
    { key: 'meeting', bot: meeting, name: '周会纪要', offsetMs: 120_000, reply: '合成周会纪要：确定发布节奏，周岚跟进导出修复，林宁跟进文案。' },
    { key: 'research', bot: research, name: '行业简报', offsetMs: 60_000, reply: '合成行业简报：梳理了三条公开动态，核心来源链接已附在正文末尾。' },
  ] as const;

  const baseNow = Date.now();
  const seeded: Record<string, { botId: string; botName: string; routineId: string; routineName: string; taskId: string }> = {};
  for (const spec of specs) {
    const routine = workspace.createRoutine(spec.bot.botId, {
      name: spec.name,
      prompt: `${spec.name}：整理今天的进展（合成验收）`,
      schedule: { kind: 'interval', intervalMinutes: 60 },
      requestId: `seed-inbox-plan-${spec.key}`,
    });
    const dueAt = baseNow - spec.offsetMs;
    store.put('bot-routine', routine.id, { ...routine, nextRunAt: new Date(dueAt).toISOString() });
    workspace.tick(dueAt);
    const updated = store.get<typeof routine>('bot-routine', routine.id);
    if (!updated?.lastTaskId) throw new Error(`Scheduled routine ${spec.name} did not admit a task`);
    tasks.finish(updated.lastTaskId, 'succeeded', spec.reply);
    seeded[spec.key] = {
      botId: spec.bot.botId,
      botName: spec.bot.name,
      routineId: routine.id,
      routineName: routine.name,
      taskId: updated.lastTaskId,
    };
  }
  console.log(JSON.stringify(seeded));
} finally {
  workspace.close();
  store.close();
}
