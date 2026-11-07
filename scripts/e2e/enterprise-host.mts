import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createGatewayServer } from '../../src/gateway/server.js';
import { GatewayStore } from '../../src/gateway/store.js';
import { FIXED_ENTERPRISE_CODE } from '../../src/models/enterprise.js';
import { openApplication } from '../../src/app/bootstrap.js';
import { createHttpServer } from '../../src/api/routes.js';
import type { AddressInfo } from 'node:net';

const dir = process.argv[2];
assert(dir && dir.includes('dailybot-e2e-'), 'Enterprise fixture requires its own temporary directory');
const store = new GatewayStore(join(dir, 'enterprise.sqlite'));
const code = store.issueEnterpriseCode('合成企业设备');
let calls = 0;
const gateway = createGatewayServer({
  store, upstreamUrl: 'https://upstream.invalid/v1', upstreamKey: 'synthetic-upstream-only', openAIModel: 'gpt-6.1-terra',
  fetch: async () => {
    calls++;
    const chunk = {
      id: 'synthetic', object: 'chat.completion.chunk', model: 'gpt-6.1-terra',
      choices: [{ index: 0, delta: { role: 'assistant', content: '企业模型合成回复' }, finish_reason: null }],
    };
    const stop = { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(stop)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  },
});
await gateway.listen({ host: '127.0.0.1', port: 0 });
const url = `http://127.0.0.1:${(gateway.server.address() as AddressInfo).port}`;
const fixed = process.env.DAILYBOT_E2E_ENTERPRISE_FIXED === '1';
const app = await openApplication({
  dataDir: join(dir, 'product'), delayMs: 0,
  ...(fixed ? { enterpriseApiKey: 'synthetic-direct-key' } : { enterpriseGatewayUrl: url }),
});
const server = await createHttpServer(app);
server.get('/__e2e/enterprise', () => ({ code: fixed ? FIXED_ENTERPRISE_CODE : code.code, fixed, calls }));
server.post('/__e2e/enterprise/revoke', () => ({ revoked: store.revokeDevice(code.deviceId) }));
await server.listen({ host: '127.0.0.1', port: Number(process.env.DAILYBOT_PORT ?? 4502) });
async function close() {
  await server.close();
  await app.close();
  await gateway.close();
  store.close();
  process.exit(0);
}
process.on('SIGTERM', () => void close());
process.on('SIGINT', () => void close());
