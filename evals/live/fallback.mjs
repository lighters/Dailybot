import { once } from 'node:events';
import { createServer } from 'node:http';
import { createProvider } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { magpieProvider } from '../../src/models/magpie.js';

// A05 uses one local 401, then a real reply. Never invalidate or send a user's key to the fixture.
export async function localRefusal(model) {
  const id = 'expired-example', marker = 'expired-local-test';
  let refused = 0;
  const http = createServer((req, res) => {
    req.resume();
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions' || req.headers.authorization !== 'Bearer ' + marker) {
      res.writeHead(400).end();
      return;
    }
    refused++;
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Expired test authorization', type: 'authentication_error', code: 'invalid_api_key' } }));
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const first = createProvider({
    id, name: '临时失效候选', api: openAICompletionsApi(),
    auth: { apiKey: { name: 'Test', resolve: async ({ credential }) => credential?.type === 'api_key'
      ? { auth: { apiKey: credential.key }, source: 'stored credential' } : undefined } },
    models: [{ id: 'test-chat', provider: id, name: '本地失效候选', api: 'openai-completions',
      baseUrl: 'http://127.0.0.1:' + http.address().port + '/v1', input: ['text'], reasoning: false,
      cost: { input: 0.1, output: 2.1, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 2048 }],
  });
  const real = magpieProvider();
  const onlySelected = hook => (...args) => hook(...args).filter(m => m.id === model);
  return {
    providers: [first, { ...real, filterModels: onlySelected(real.filterModels), filterAllModels: onlySelected(real.filterAllModels) }],
    async prepare(app) {
      await app.models.credentials.modify(id, async () => ({ type: 'api_key', key: marker }));
      await app.models.refreshCatalog();
      const main = app.bots.list().find(b => b.isMain);
      const { candidates } = app.router.route({ prompt: '再聊两句', origin: 'chat', botId: main.botId, botSnapshot: main, history: [] });
      if (candidates.length !== 2 || candidates[0].providerId !== id || candidates[1].providerId !== 'magpie'
        || candidates[1].modelId !== model) throw new Error('候选顺序或目标模型不一致');
    },
    async confirmed(app) {
      const state = await app.models.status();
      return refused === 1 && state.connections.some(c => c.providerId === id && c.status === 'needs_reauth')
        && state.routing.fast?.providerId === 'magpie';
    },
    close() { http.close(); http.closeAllConnections(); },
  };
}
