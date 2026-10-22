import { Type } from '@earendil-works/pi-ai';
import {
  asArray,
  asNumber,
  asRecord,
  asString,
  ConnectorError,
  markerComment,
  type ConnectorPlugin,
} from '../../src/connectors/framework/contract.js';
import type { ConnectorFetch } from '../../src/connectors/framework/http.js';

/** A minimal connector with a fake service, for framework tests; no real network. */
export const DEMO_TOKEN = 'demo-token-xyz';
export const DEMO_REPOS = ['acme/widgets', 'acme/gears', 'acme/bolts'];

/** The body limit of both demo writes; an edit on the card is held to it too. */
export const DEMO_BODY_CHARACTERS = 200;
const demoBody = Type.String({ minLength: 1, maxLength: DEMO_BODY_CHARACTERS });
const demoSchema = Type.Object({ repo: Type.String(), number: Type.Integer(), body: demoBody });
const noteSchema = Type.Object({ repo: Type.String(), body: demoBody });
const NOTE_PATH = (repo: string) => `/repos/${repo}/issues/1/comments`;

export const demoPlugin: ConnectorPlugin = {
  manifest: {
    id: 'demo',
    name: 'Demo',
    description: '演示连接器',
    version: 1,
    apiBase: 'https://api.demo.test',
    auth: {
      kind: 'token',
      fields: [{ key: 'token', label: '令牌', sensitive: true, required: true }],
      tokenField: 'token',
      placement: { kind: 'header', name: 'Authorization', prefix: 'Bearer ' },
      tokenUrl: 'https://demo.test/tokens',
      scopesHint: '只读',
    },
    resource: { kind: 'repository', label: '仓库' },
  },
  verify: async http => ({ login: asString(asRecord(await http.getJson('/user')).login) }),
  listResources: async (http, page) => {
    const items = asArray(await http.getJson('/user/repos', { page })).map(value => {
      const repo = asString(asRecord(value).full_name);
      return { id: repo, name: repo, private: false, url: `https://demo.test/${repo}` };
    });
    return { items, hasMore: false };
  },
  // A repository outside the list (acme/hidden) that the token can still open, given by link or by name.
  checkResource: async (http, input) => {
    const repo = input.replace(/^https:\/\/demo\.test\//u, '');
    if (!/^[a-z]+\/[a-z]+$/u.test(repo)) return undefined;
    try {
      const found = asString(asRecord(await http.getJson(`/repos/${repo}`)).full_name);
      return { id: found, name: found, private: true, url: `https://demo.test/${found}` };
    } catch (error) {
      if (error instanceof ConnectorError && error.kind === 'not_found') return undefined;
      throw error;
    }
  },
  readTools: [{
    name: 'demo_list_issues',
    label: '列出问题',
    description: '列出问题',
    effect: 'read',
    parameters: Type.Object({ repo: Type.String() }),
    execute: async (_args, { http, repo }) => {
      const items = asArray(await http.getJson(`/repos/${repo}/issues`));
      return { items, urls: items.map(item => asString(asRecord(item).url)), truncated: false };
    },
  }],
  writeTools: [{
    name: 'demo_comment',
    label: '评论',
    description: '在问题下评论',
    effect: 'external_send',
    editable: 'body',
    parameters: demoSchema,
    preview: args => {
      const value = asRecord(args);
      return { target: `${asString(value.repo)} #${asString(value.number)}`, title: '评论', body: asString(value.body) };
    },
    send: async (args, { http, repo, marker }) => {
      const value = asRecord(args);
      const body = `${asString(value.body)}\n\n${markerComment(marker)}`;
      const path = `/repos/${repo}/issues/${asString(value.number)}/comments`;
      const created = asRecord(await http.sendJson('POST', path, { body }));
      return { id: asString(created.id), url: asString(created.url) };
    },
    reconcile: async (args, { http, repo, marker }) => {
      const path = `/repos/${repo}/issues/${asString(asRecord(args).number)}/comments`;
      const comments = asArray(await http.getJson(path)).map(asRecord);
      const found = comments.find(comment => asString(comment.body).includes(markerComment(marker)));
      // The fake lists every comment, so not finding the marker proves it was not created.
      return found ? { id: asString(found.id), url: asString(found.url) } : 'absent';
    },
  }, {
    // Like a chat message: no marker in the text, so a read-back can only match the exact text that was sent.
    name: 'demo_note',
    label: '留言',
    description: '发一条不带标记的留言',
    effect: 'external_send',
    editable: 'body',
    parameters: noteSchema,
    preview: args => ({ target: asString(asRecord(args).repo), title: '留言', body: asString(asRecord(args).body) }),
    send: async (args, { http, repo }) => {
      const created = asRecord(await http.sendJson('POST', NOTE_PATH(repo), { body: asString(asRecord(args).body) }));
      return { id: asString(created.id), url: asString(created.url) };
    },
    reconcile: async (args, { http, repo }) => {
      const comments = asArray(await http.getJson(NOTE_PATH(repo))).map(asRecord);
      const found = comments.find(comment => asString(comment.body) === asString(asRecord(args).body));
      return found ? { id: asString(found.id), url: asString(found.url) } : 'absent';
    },
  }, {
    name: 'demo_label',
    label: '加标签',
    description: '给问题加标签；没有正文，卡片不能修改',
    effect: 'external_send',
    parameters: Type.Object({ repo: Type.String(), label: Type.String() }),
    preview: args => ({ target: asString(asRecord(args).repo), title: '加标签', body: asString(asRecord(args).label) }),
    send: async () => ({ id: 'label', url: 'https://demo.test/label' }),
    reconcile: async () => undefined,
  }],
};

/** A fake Demo service whose comments writes add to; `failNextPost` simulates a send whose answer was lost. */
export class DemoService {
  comments: { id: number; body: string; url: string }[] = [];
  requests: { method: string; path: string; authorization: string | null }[] = [];
  status = 200;
  failNextPost?: 'landed' | 'lost';

  fetch: ConnectorFetch = async (input, init) => {
    const url = new URL(input);
    const method = init?.method ?? 'GET';
    this.requests.push({ method, path: url.pathname, authorization: new Headers(init?.headers).get('Authorization') });
    const reply = (body: unknown, status = this.status) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (this.status !== 200) return reply({ message: 'error' });
    if (url.pathname === '/user') return reply({ login: 'octo' });
    if (url.pathname === '/user/repos') return reply(DEMO_REPOS.map(full_name => ({ full_name })));
    if (url.pathname === '/repos/acme/hidden') return reply({ full_name: 'acme/hidden' });
    if (/^\/repos\/[^/]+\/[^/]+\/issues$/u.test(url.pathname)) {
      return reply([{ number: 1, title: '登录页白屏', url: 'https://demo.test/acme/widgets/issues/1' }]);
    }
    if (url.pathname.endsWith('/comments') && method === 'GET') return reply(this.comments);
    if (url.pathname.endsWith('/comments') && method === 'POST') {
      const body = asString(asRecord(JSON.parse(String(init?.body ?? '{}'))).body);
      const failure = this.failNextPost;
      this.failNextPost = undefined;
      if (failure !== 'lost') {
        const id = (asNumber(this.comments.at(-1)?.id) ?? 0) + 1;
        this.comments.push({ id, body, url: `https://demo.test/acme/widgets/issues/1#comment-${id}` });
      }
      if (failure) return reply({ message: 'bad gateway' }, 502);
      return reply(this.comments.at(-1), 201);
    }
    return reply({ message: 'not found' }, 404);
  };
}

export function demoFetch(status = 200): ConnectorFetch {
  const service = new DemoService();
  service.status = status;
  return service.fetch;
}
