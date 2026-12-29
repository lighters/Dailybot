import { basename, dirname, resolve } from 'node:path';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { openApplication, type Application } from '../../src/app/bootstrap.js';
import { createHttpServer } from '../../src/api/routes.js';

// Gate only the simulated specialist's answer and cancellation, leaving other work and the product events live.
const dataDir = realpathSync(resolve(process.argv[2]));
if (dirname(dataDir) !== realpathSync(tmpdir()) || !basename(dataDir).startsWith('dailybot-e2e-')) {
  throw new Error('Only an isolated E2E directory is supported');
}
const waiting = new Map<string, { pending: Promise<void>; release: () => void }>();
const app: Application = await openApplication({
  dataDir, delayMs: 1, testSimulation: true, maxRequests: 5,
  pageFetch: async url => ({
    finalUrl: url, status: 200, contentType: 'text/html', title: '合成网页', text: '合成核对材料', truncated: false,
  }),
  testHooks: {
    beforeFauxReply: async id => {
      const task = app.tasks.get(id);
      if (task.origin !== 'delegation') return;
      if (task.botSnapshot.name === '核对助手') {
        await app.web.invoke('web.fetch', { url: 'https://example.org/review' }, id);
      }
      let release!: () => void;
      const pending = new Promise<void>(resolveGate => { release = resolveGate; });
      waiting.set(id, { pending, release });
      await pending;
    },
    afterCancelIntent: id => waiting.get(id)?.pending,
  },
});
const meeting = app.bots.create({ name: '会议助手', purpose: '整理会议纪要' }, 'meeting').bot;
app.capabilities.update(meeting.botId, 0, { web: false });
app.bots.create({ name: '核对助手', purpose: '核实材料' }, 'review');
const server = await createHttpServer(app, { dataDir });
server.get('/__e2e/held', async () => [...waiting.keys()]);
server.get('/__e2e/calls', async () => app.tasks.list().map(task => ({
  id: task.taskId, parent: task.parentTaskId, count: app.store.calls(task.taskId), max: task.maxRequests,
})));
server.post<{ Params: { id: string } }>('/__e2e/release/:id', async request => {
  const id = request.params.id;
  const target = waiting.get(id);
  waiting.delete(id);
  target?.release();
  return { released: !!target };
});
await server.listen({ host: '127.0.0.1', port: Number(process.env.DAILYBOT_PORT ?? 4391) });
process.on('SIGTERM', () => {
  for (const gate of waiting.values()) gate.release();
  void server.close().then(() => app.close());
});
