import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Context } from '@earendil-works/pi-ai';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type FauxProviderHandle,
  type FauxResponseFactory,
} from '@earendil-works/pi-ai/providers/faux';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { ActionProposal, BotDefinition } from '../src/contracts/domain.js';
import { EXTERNAL_ACTION, type ExternalAction } from '../src/connectors/framework/actions.js';
import { editableField, type EditableTool } from '../src/connectors/framework/contract.js';
import { CONNECTOR_PLUGINS } from '../src/connectors/plugins/index.js';
import { DEMO_BODY_CHARACTERS, DEMO_TOKEN, demoPlugin, DemoService } from './fixtures/demo-connector.js';

const WAIT_MS = 10_000;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const PROMPT = '在 acme/widgets #1 下评论：已在 1.4.2 修复，请验证';
const DRAFT = '已在 1.4.2 修复，请验证';
const EDITED = '已在 1.4.3 修复，请周五前验证';

let dir: string;
let app: Application | undefined;
let service: DemoService;
let seq = 0;
const seen: string[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-edit-send-'));
  service = new DemoService();
  seen.length = 0;
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

function fake(): FauxProviderHandle {
  return fauxProvider({
    provider: 'fake-edit',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { ...ZERO_COST, input: 1, output: 1 } }],
  });
}

function turn(message: ReturnType<typeof fauxAssistantMessage>): FauxResponseFactory {
  return async (context: Context) => {
    seen.push(JSON.stringify(context.messages));
    return message;
  };
}
const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
  turn(fauxAssistantMessage(fauxToolCall(name, args, { id: `e-${seq++}` }), { stopReason: 'toolUse' }));
const say = (text: string) => turn(fauxAssistantMessage(fauxText(text)));

/** Opens a host whose model proposes one write, then returns the card waiting for the user. */
async function cardFor(tool: string, args: Record<string, unknown>, after: FauxResponseFactory[] = []) {
  const handle = fake();
  handle.appendResponses([call(tool, { ...args, instruction: PROMPT }), say('已生成确认卡'), ...after]);
  app = await openApplication({
    dataDir: join(dir, 'app'),
    delayMs: 1,
    testProviders: [handle.provider],
    connectorPlugins: [demoPlugin],
    connectorFetch: service.fetch,
  });
  const server = await createHttpServer(app);
  const main = app.bots.list().find(bot => bot.isMain) as BotDefinition;
  await app.connectors.install('demo', { token: DEMO_TOKEN });
  await app.connectors.setGrant(main.botId, 'demo', ['acme/widgets']);
  const task = app.tasks.send(main.botId, PROMPT, `edit-${seq++}`);
  await app.waitForTask(task.taskId, WAIT_MS);
  const [card] = app.proposals.listForTask(task.taskId);
  expect(card).toMatchObject({ tool: 'connector_write', status: 'pending' });
  const confirm = (payload: Record<string, unknown>) =>
    server.inject({ method: 'POST', url: `/api/proposals/${card.proposalId}/confirm`, payload: { requestId: 'r1', ...payload } });
  return { application: app, server, main, card, confirm };
}

const posts = () => service.requests.filter(r => r.method === 'POST');
const action = (application: Application, proposal: ActionProposal) =>
  application.store.get<ExternalAction>(EXTERNAL_ACTION, proposal.actionId ?? '');

describe('editing a connector card before it is sent (R4-09)', () => {
  it('every built-in write tool that offers editing names a bounded text parameter', () => {
    const tools = CONNECTOR_PLUGINS.flatMap((plugin): readonly EditableTool[] => plugin.writeTools);
    const editable = tools.map(tool => [tool.name, editableField(tool)?.name]);
    expect(Object.fromEntries(editable)).toEqual({
      github_create_issue: 'body',
      github_comment_issue: 'body',
      gitee_create_issue: 'body',
      gitee_comment_issue: 'body',
      feishu_send_message: 'text',
      notion_create_page: 'body',
      notion_append_text: 'body',
      wecom_send_message: 'text',
    });
  });

  it('the card says which text it lets the user edit and how long it may be', async () => {
    const { card, server } = await cardFor('demo_comment', { repo: 'acme/widgets', number: 1, body: DRAFT });
    expect(card.args.edit).toEqual({ maxLength: DEMO_BODY_CHARACTERS, minLength: 1 });
    await server.close();
  });

  it('confirming with an edit sends the edited text once, keeps both versions and says it was edited', async () => {
    const { application, server, confirm } = await cardFor('demo_comment', { repo: 'acme/widgets', number: 1, body: DRAFT });
    const reply = await confirm({ editedText: EDITED });
    expect(reply.statusCode, reply.body).toBe(200);
    const proposal = reply.json<ActionProposal>();
    expect(proposal).toMatchObject({
      status: 'confirmed',
      edit: { draftText: DRAFT, finalText: EDITED },
      result: { summary: expect.stringMatching(/^已按你的修改发送/u), url: expect.stringContaining('#comment-1') },
    });
    expect(service.comments).toHaveLength(1);
    expect(service.comments[0].body).toMatch(/^已在 1\.4\.3 修复，请周五前验证\n\n<!-- dailybot:[0-9a-f-]{36} -->$/u);
    expect(action(application, proposal)).toMatchObject({
      status: 'succeeded',
      draftText: DRAFT,
      finalText: EDITED,
      args: { body: EDITED },
    });
    // A repeated confirm (lost answer, double click) neither resends nor applies a different edit.
    expect((await confirm({ editedText: '别的文字' })).json()).toMatchObject({ edit: { finalText: EDITED } });
    expect(posts()).toHaveLength(1);
    await server.close();
  });

  it('refuses an edit over the tool limit with 400 and sends nothing; the card stays open', async () => {
    const { application, server, card, confirm } = await cardFor('demo_comment', { repo: 'acme/widgets', number: 1, body: DRAFT });
    const tooLong = await confirm({ editedText: '长'.repeat(DEMO_BODY_CHARACTERS + 1) });
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json().error).toContain(String(DEMO_BODY_CHARACTERS));
    const empty = await confirm({ editedText: '   ' });
    expect(empty.statusCode).toBe(400);
    expect(posts()).toHaveLength(0);
    expect(application.proposals.get(card.proposalId)).toMatchObject({ status: 'pending' });
    await server.close();
  });

  it('an uncertain send of an edited message is read back by the edited text, never resent', async () => {
    const { application, server, confirm } = await cardFor('demo_note', { repo: 'acme/widgets', body: DRAFT });
    service.failNextPost = 'landed';
    const reply = await confirm({ editedText: EDITED });
    expect(reply.statusCode, reply.body).toBe(200);
    const proposal = reply.json<ActionProposal>();
    expect(proposal).toMatchObject({
      status: 'confirmed',
      result: { summary: expect.stringMatching(/^已按你的修改发送/u), url: expect.stringContaining('#comment-1') },
    });
    expect(action(application, proposal)).toMatchObject({ status: 'succeeded', finalText: EDITED });
    expect(service.comments.map(c => c.body)).toEqual([EDITED]);
    expect(posts()).toHaveLength(1);
    await server.close();
  });

  it('without an edit, or with the draft unchanged, the card sends the draft as before', async () => {
    const { application, server, confirm } = await cardFor('demo_comment', { repo: 'acme/widgets', number: 1, body: DRAFT });
    const proposal = (await confirm({ editedText: `${DRAFT}\n` })).json<ActionProposal>();
    expect(proposal.edit).toBeUndefined();
    expect(proposal.result?.summary).toMatch(/^已发送：/u);
    const saved = action(application, proposal);
    expect(saved?.draftText).toBeUndefined();
    expect(saved?.finalText).toBeUndefined();
    expect(service.comments[0].body.startsWith(`${DRAFT}\n\n<!--`)).toBe(true);
    await server.close();
  });

  it('a write without an editable text refuses an edit with 409 and sends nothing', async () => {
    const { server, confirm } = await cardFor('demo_label', { repo: 'acme/widgets', label: 'bug' });
    const reply = await confirm({ editedText: 'feature' });
    expect(reply.statusCode).toBe(409);
    expect(posts()).toHaveLength(0);
    await server.close();
  });

  it('the next request tells the model what was actually sent, marked as the user\'s edit', async () => {
    const { application, server, main, confirm } = await cardFor(
      'demo_comment',
      { repo: 'acme/widgets', number: 1, body: DRAFT },
      [say('好的')],
    );
    expect((await confirm({ editedText: EDITED })).statusCode).toBe(200);
    const next = application.tasks.send(main.botId, '刚才发出去的是什么？', 'edit-next');
    await application.waitForTask(next.taskId, WAIT_MS);
    const history = application.tasks.get(next.taskId).history;
    expect(history.at(-2)).toEqual({ role: 'assistant', content: '已生成确认卡' });
    const note = history.at(-1)?.content ?? '';
    expect(note).toContain('用户在确认卡上修改');
    expect(note).toContain(EDITED);
    // The card's summary is written by the model; it must not be put in the user's mouth.
    expect(note).not.toContain('Demo · acme/widgets');
    expect(seen.at(-1)).toContain(EDITED);
    await server.close();
  });

  it('counts the edit in characters as the schema does, so emoji the draft could hold are not refused', async () => {
    const { server, confirm } = await cardFor('demo_comment', { repo: 'acme/widgets', number: 1, body: DRAFT });
    // 150 emoji: 150 characters, 300 UTF-16 units; the limit is 200.
    const emoji = '\u{1F600}'.repeat(150);
    const reply = await confirm({ editedText: emoji });
    expect(reply.statusCode, reply.body).toBe(200);
    expect(service.comments[0].body.startsWith(emoji)).toBe(true);
    await server.close();
  });

  it('a call replayed after an upgrade lands on the card it made before, not on a second card', async () => {
    const args = { repo: 'acme/widgets', number: 1, body: DRAFT };
    let legacyId = '';
    // Before R4-09 the card had no `edit`; the same call replayed afterwards must find that card.
    const seedLegacy: FauxResponseFactory = async context => {
      const application = app as Application;
      const task = application.tasks.list().find(t => t.prompt === PROMPT) ?? application.tasks.list()[0];
      legacyId = application.proposals.create({
        runId: task.runId, taskId: task.taskId, botId: task.botId, tool: 'connector_write',
        args: {
          connectorId: 'demo', tool: 'demo_comment', repo: 'acme/widgets', args,
          preview: { target: 'acme/widgets #1', title: '评论', body: DRAFT },
        },
        instruction: PROMPT, summary: 'Demo · acme/widgets #1：评论',
      }).proposalId;
      seen.push(JSON.stringify(context.messages));
      return fauxAssistantMessage(fauxToolCall('demo_comment', { ...args, instruction: PROMPT }, { id: 'e-replay' }), {
        stopReason: 'toolUse',
      });
    };
    const handle = fake();
    handle.appendResponses([seedLegacy, say('已生成确认卡')]);
    app = await openApplication({
      dataDir: join(dir, 'app'), delayMs: 1, testProviders: [handle.provider],
      connectorPlugins: [demoPlugin], connectorFetch: service.fetch,
    });
    const main = app.bots.list().find(bot => bot.isMain) as BotDefinition;
    await app.connectors.install('demo', { token: DEMO_TOKEN });
    await app.connectors.setGrant(main.botId, 'demo', ['acme/widgets']);
    const task = app.tasks.send(main.botId, PROMPT, 'edit-replay');
    await app.waitForTask(task.taskId, WAIT_MS);
    expect(app.proposals.listForTask(task.taskId).map(p => p.proposalId)).toEqual([legacyId]);
  });
});
