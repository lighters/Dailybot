import { basename, resolve } from 'node:path';
import { openApplication, type Application } from '../../src/app/bootstrap.js';
import { createHttpServer } from '../../src/api/routes.js';

// Only the simulated assistant and the completion of its stop are held, never admission, events, or projection.
const dataDir = process.argv[2];
if (!dataDir || !basename(resolve(dataDir)).startsWith('dailybot-e2e-')) throw new Error('Expected an isolated E2E data dir');
const waiting = new Map<string, { released: Promise<void>; resume: () => void }>();
const resumed = new Set<string>();
const app: Application = await openApplication({
  dataDir, delayMs: 1, testSimulation: true,
  testHooks: {
    beforeFauxReply: async id => {
      const task = app.tasks.get(id);
      if (!task.prompt.startsWith('暂缓') || task.steerFrom || resumed.has(id)) return;
      let resume!: () => void;
      const released = new Promise<void>(resolveGate => { resume = resolveGate; });
      waiting.set(id, { released, resume });
      await released;
    },
    afterCancelIntent: id => waiting.get(id)?.released,
  },
});
const server = await createHttpServer(app, { dataDir });
server.get('/__e2e/held', async () => [...waiting.keys()]);
server.post<{ Params: { id: string } }>('/__e2e/release/:id', async req => {
  const gate = waiting.get(req.params.id);
  if (gate) resumed.add(req.params.id);
  waiting.delete(req.params.id);
  gate?.resume();
  return { released: Boolean(gate) };
});
await server.listen({ host: '127.0.0.1', port: Number(process.env.DAILYBOT_PORT ?? 4391) });
process.on('SIGTERM', () => {
  for (const gate of waiting.values()) gate.resume();
  void server.close().then(() => app.close());
});
