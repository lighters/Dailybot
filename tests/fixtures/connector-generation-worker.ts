import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProcessConnectorPlugin } from '../../src/connectors/framework/contract.js';
import { ConnectorService } from '../../src/connectors/framework/service.js';
import { FileCredentials } from '../../src/models/credentials.js';
import { ProductStore } from '../../src/storage/product-store.js';

const [mode, directory] = process.argv.slice(2);
if (!directory) throw new Error('test directory required');
await mkdir(directory, { recursive: true });
const store = new ProductStore(join(directory, 'product.sqlite'));
let argumentsForLogin: string[] = [];
const plugin: ProcessConnectorPlugin = {
  transport: 'process',
  manifest: {
    id: 'scan', name: 'Scan', description: '', version: 1,
    auth: { kind: 'local_process', fields: [], tokenUrl: '', scopesHint: '' },
    resource: { kind: 'page', label: 'page' },
    process: { command: process.execPath, stateEnv: [], login: { args: [], qrArgs: () => argumentsForLogin } },
  },
  verify: async client => {
    const result = await client.run(['-e', 'process.stdout.write(require("node:fs").readFileSync("account", "utf8"))']);
    return { login: result.stdout, principalKey: result.stdout };
  },
  listResources: async () => ({ items: [], hasMore: false }), readTools: [], writeTools: [],
};
const service = new ConnectorService(store, new FileCredentials(join(directory, 'credentials.json'), 'error'), [plugin], fetch,
  { stateDir: join(directory, 'state'), loginPollMs: 10 });
if (mode === 'recover') {
  const account = await (await service.connection('scan')).verify();
  process.send?.({ event: 'recovered', account, binding: service.binding('scan') });
  await service.close();
  store.close();
  process.disconnect?.();
} else {
  argumentsForLogin = ['-e', 'require("node:fs").writeFileSync("account", "account-a")'];
  await service.startLogin('scan', {});
  while (service.loginView('scan').state !== 'done') {
    if (service.loginView('scan').state === 'failed') throw new Error('fixture login failed');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const binding = service.binding('scan');
  const boundary = join(directory, 'boundary.json');
  argumentsForLogin = ['-e', [
    'const fs = require("node:fs");',
    'fs.writeFileSync("account", "account-b");',
    'fs.writeFileSync("login-qr.png", "stale");',
    `fs.writeFileSync(${JSON.stringify(boundary)}, JSON.stringify({ pid: process.pid, directory: process.cwd() }));`,
    'setInterval(() => {}, 1000);',
  ].join('\n')];
  await service.startLogin('scan', {});
  let marker: string | undefined;
  while (!marker) {
    marker = await readFile(boundary, 'utf8').catch(() => undefined);
    if (!marker) await new Promise(resolve => setTimeout(resolve, 10));
  }
  process.send?.({ event: 'boundary', ...JSON.parse(marker), binding });
}
