// Isolated host for connection E2E. Providers and keys are synthetic; product HTTP/storage/runtime stay real.
import { openApplication } from '../../src/app/bootstrap.js';
import { createHttpServer } from '../../src/api/routes.js';
import { createVerificationProvider } from '../../tests/fixtures/model-key-provider.js';

const dataDir = process.argv[2];
if (!dataDir) throw new Error('Expected an isolated data directory');
let release: (() => void) | undefined;
let held = false;
let failAnswer = false;
const fixture = createVerificationProvider({
  id: 'deepseek',
  respond: async request => {
    const verification = request.options?.maxTokens === 16;
    if (verification && request.key === 'synthetic-held-valid') {
      held = true;
      await new Promise<void>(resolve => { release = resolve; });
      held = false;
    }
    if (request.key === 'synthetic-invalid-401') return { status: 401, message: 'upstream secret must stay hidden' };
    if (request.key === 'synthetic-quota-402') return { status: 402 };
    if (request.key === 'synthetic-network') return { network: true };
    if (!verification && failAnswer) return { status: 503 };
    return { status: 200, content: [{
      type: 'text',
      text: verification ? 'OK' : '已根据原始合成资料整理出三项重点工作。这是离线合成验收回复。',
    }] };
  },
});
const kimi = createVerificationProvider({ id: 'moonshotai-cn' });
const app = await openApplication({
  dataDir, delayMs: 1,
  testProviders: [{ ...fixture.provider, name: 'DeepSeek' }, { ...kimi.provider, name: 'Kimi' }],
});
const server = await createHttpServer(app);
server.get('/__e2e/state', async () => ({
  held,
  verifications: fixture.requests.filter(request => request.options?.maxTokens === 16).length,
  answers: fixture.requests.filter(request => request.options?.maxTokens !== 16).length,
  liveCalls: app.metrics().liveRequests,
}));
server.post('/__e2e/release', async () => { release?.(); release = undefined; return { released: true }; });
server.post('/__e2e/fail-answer', async () => { failAnswer = true; return { enabled: true }; });
await server.listen({ host: '127.0.0.1', port: Number(process.env.DAILYBOT_PORT ?? '4391') });
const close = async () => { release?.(); await server.close(); await app.close(); };
process.once('SIGTERM', () => { void close(); });
process.once('SIGINT', () => { void close(); });
