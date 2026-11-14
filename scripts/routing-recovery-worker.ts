import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Provider } from '@earendil-works/pi-ai';
import { fauxAssistantMessage, fauxProvider, fauxText, type FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux';
import { openApplication } from '../src/app/bootstrap.js';

const WORKER_DELAY_MS = 30;
const CONTEXT_WINDOW = 128_000;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const RATE_LIMITED = 429;
const OK = 200;
const [mode, dataDir] = process.argv.slice(2);

const server = createServer((req, res) => {
  res.writeHead(Number(req.url?.slice(1)));
  res.end();
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

function fake(provider: string, modelId: string, outputPrice: number) {
  return fauxProvider({
    provider,
    models: [{ id: modelId, reasoning: false, contextWindow: CONTEXT_WINDOW, cost: { ...ZERO_COST, input: 1, output: outputPrice } }],
  });
}

// Going through the traced fetch makes the budget layer classify the status and fire the response-headers hook.
function viaFetch(status: number, onRequest?: () => void): FauxResponseFactory {
  return async (_context, options) => {
    onRequest?.();
    await options?.fetch?.(`${baseUrl}/${status}`);
    if (status >= RATE_LIMITED) throw new Error(`upstream status ${status}`);
    return fauxAssistantMessage(fauxText('来自 b 的恢复回复'));
  };
}

const a = fake('fake-a', 'a1', 3);
const b = fake('fake-b', 'b1', 5);
const providers: Provider[] = mode === 'seed' ? [a.provider, b.provider] : [b.provider];
let inFakeB = false;
if (mode === 'seed') {
  a.appendResponses([viaFetch(RATE_LIMITED)]);
  b.appendResponses([
    viaFetch(OK, () => {
      inFakeB = true;
    }),
  ]);
  setInterval(() => {}, 1000); // Keep the deliberately paused worker alive until SIGKILL.
} else {
  b.appendResponses([viaFetch(OK)]);
}

const app = await openApplication({
  dataDir,
  delayMs: WORKER_DELAY_MS,
  testSimulation: true,
  testProviders: providers,
  testHooks: {
    // fake-b's reservation is already durable when its headers arrive; fake-a's 429 headers must not pause.
    afterModelResponseHeaders: async () => {
      if (mode !== 'seed' || !inFakeB) return;
      process.send?.({ event: 'boundary', modelRoute: app.tasks.list()[0].modelRoute });
      await new Promise(() => {});
    },
  },
});
try {
  if (mode === 'seed') {
    const main = app.bots.list().find((bot) => bot.isMain);
    if (!main) throw new Error('main bot missing');
    app.tasks.send(main.botId, '强杀后继续原任务', 'routing-drill-input');
  } else {
    const task = app.tasks.list()[0];
    await app.waitForTask(task.taskId);
    const calls = app.store.db.prepare('SELECT provider, status FROM calls ORDER BY rowid').all();
    process.send?.({ event: 'recovered', task: app.tasks.get(task.taskId), calls });
    await app.close();
    server.close();
    process.disconnect?.();
  }
} catch (error) {
  await app.close();
  throw error;
}
