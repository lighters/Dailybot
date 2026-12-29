// Two synthetic documents and a scripted model. Product HTTP, task, grant and CLI paths are unchanged.
import assert from 'node:assert/strict';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { createHttpServer } from '../../src/api/routes.js';
import { openApplication } from '../../src/app/bootstrap.js';
import { wecomCliPlugin } from '../../src/connectors/plugins/wecom/index.js';

const dir = await realpath(process.argv[2]);
assert.equal(dirname(dir), await realpath(tmpdir()));
assert(basename(dir).startsWith('dailybot-e2e-'));
const state = join(dir, 'connector-state', 'wecom');
await mkdir(state, { recursive: true });
const previous = '由小禾在周三前提交清单。';
const current = '清单顺延至周四，仍由小禾负责。';
const files = [
  { docid: 'doc_1', type: 'word', file_name: '上周例会' },
  { docid: 'doc_2', type: 'word', file_name: '本周例会' },
];
function scenario(changed = false) {
  return writeFile(join(state, 'scenario.json'), JSON.stringify({ responses: {
    'disk files list': { files, has_more: false },
    'doc contents get': { byDoc: {
      doc_1: { docid: 'doc_1', version: 4, content: previous },
      doc_2: {
        docid: 'doc_2', version: changed ? 6 : 5,
        content: changed ? '改稿后的保密内容。' : '无需展示的段落。' + current + '预算仍需讨论。决定：先试点。',
      },
    } },
  } }));
}
await scenario();

const provider = fauxProvider({ provider: 'fake-minutes', models: [{ id: 'm1', reasoning: false, contextWindow: 128_000 }] });
const call = (name: string, args: Record<string, string>) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: 'toolUse' });
const body = '# 本周例会纪要\n\n- 行动项：清单｜负责人：小禾｜期限：周四\n- 行动项：预算｜负责人：待核｜期限：待核\n- 决定：先试点';
provider.appendResponses([
  call('wecom_read_doc', { page: 'page:doc_1' }),
  context => {
    assert(JSON.stringify(context.messages.at(-1)).includes(previous));
    return fauxAssistantMessage('- 行动项：清单｜负责人：小禾｜期限：周三');
  },
  call('wecom_read_doc', { page: 'page:doc_2' }),
  context => {
    assert(JSON.stringify(context.messages.at(-1)).includes(current));
    return call('publish_page', { instruction: '写一份本周例会纪要', title: '本周例会纪要', content: body });
  },
  fauxAssistantMessage('本周例会纪要已整理，预算还需核对。'),
]);

const app = await openApplication({
  dataDir: dir, delayMs: 1, testProviders: [provider.provider], connectorPlugins: [wecomCliPlugin],
  connectorFetch: async () => { throw Error('Unexpected network request'); },
});
const main = app.bots.list().find(bot => bot.isMain)!;
const program = fileURLToPath(new URL('../../tests/fixtures/wecom/fake-wecom-cli.mjs', import.meta.url));
await app.connectors.install('wecom', { program });
await app.connectors.setGrant(main.botId, 'wecom', files.map(file => 'page:' + file.docid));
const server = await createHttpServer(app);
server.post('/__e2e/change-doc', async () => { await scenario(true); return { changed: true }; });
server.post('/__e2e/restore-doc', async () => { await scenario(); return { changed: false }; });
await server.listen({ host: '127.0.0.1', port: Number(process.env.DAILYBOT_PORT) });
async function close() {
  await server.close();
  await app.close();
  process.exit(0);
}
process.once('SIGTERM', () => void close());
process.once('SIGINT', () => void close());
