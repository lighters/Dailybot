import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createHttpServer } from '../src/api/routes.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';

const repo = 'acme/widgets';
const issue = `https://gitee.com/${repo}/issues/I987`;
const pr = `https://gitee.com/${repo}/pulls/618`;
const repository = { full_name: repo, private: false };
const row = {
  repository, html_url: issue, number: 'I987', title: '批量导出', state: 'open',
  body: '先对照原件。', updated_at: '2026-10-11T10:00:00+08:00', comments: 2, user: { name: 'not-on-card' },
};
let app: Application;
let server: Awaited<ReturnType<typeof createHttpServer>>;
let dir: string;
let botId: string;
let calls: { url: string; init?: RequestInit }[];
let answer: () => Response;
let articleText: string;
const article = 'https://work.weixin.qq.com/nl/index/updates';
let reads: string[];
const preview = (url: string) => server.inject({
  method: 'POST', url: `/api/bots/${botId}/public-material`, payload: { url },
});

beforeEach(async () => {
  calls = [];
  reads = [];
  articleText = '企业微信更新日志\n' + '现在可以逐项核对记录。'.repeat(10);
  answer = () => Response.json(row);
  dir = await mkdtemp(join(tmpdir(), 'dailybot-public-'));
  app = await openApplication({
    dataDir: dir, testSimulation: true,
    connectorFetch: async (url, init) => { calls.push({ url, init }); return answer(); },
    pageFetch: async (url, options) => {
      reads.push(url);
      expect(options?.maxRedirects).toBe(0);
      return { finalUrl: url, title: '更新日志', text: articleText, contentType: 'text/html', truncated: false, status: 200 };
    },
  });
  server = await createHttpServer(app);
  botId = app.bots.create({ name: '发布跟进' }, 'bot').bot.botId;
});
afterEach(async () => {
  await server?.close();
  await app?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

it('reads just one public Gitee issue with no account and no implicit attachment', async () => {
  const response = await preview(issue);
  expect(response.statusCode).toBe(200);
  expect(calls).toHaveLength(1);
  expect(calls[0].url).toBe('https://gitee.com/api/v5/repos/acme/widgets/issues/I987');
  expect(calls[0].init).toMatchObject({ method: 'GET', redirect: 'manual', credentials: 'omit' });
  const headers = new Headers(calls[0].init?.headers);
  expect(headers.has('authorization') || headers.has('cookie')).toBe(false);
  expect(response.json()).toMatchObject({
    url: issue, title: row.title, state: 'open', body: row.body, updatedAt: row.updated_at, truncated: false,
  });
  expect(response.body).not.toContain('not-on-card');
  expect(app.library.attachments(botId)).toEqual([]);
  expect(response.headers['cache-control']).toContain('no-store');
});

it('accepts static articles only, with no login, tenant discovery or third-party page reader', async () => {
  const publicResponse = await preview(article);
  expect(publicResponse.statusCode).toBe(200);
  expect(publicResponse.json()).toMatchObject({ url: article, title: '更新日志', body: articleText });
  articleText = '只返回标题';
  const help = 'https://www.feishu.cn/hc/zh-CN/articles/1234-history';
  expect((await preview(help)).statusCode).toBe(502);
  for (const link of [article + '?ref=secret', 'https://doc.weixin.qq.com/doc/w3_xx',
    'https://tenant.feishu.cn/docx/' + 'D'.repeat(27), 'https://feishu.cn/user/settings']) {
    expect((await preview(link)).statusCode).toBe(400);
  }
  expect(reads).toEqual([article, help]);
  expect(calls).toHaveLength(0);
});

it('keeps the public preview valid as a text attachment even with inline control bytes', async () => {
  articleText = '企业微信更新日志\n' + '文档内容」能力\u0005，成员授权后可用。\n'.repeat(5);
  const page = await preview(article);
  expect(page.statusCode).toBe(200);
  expect(page.json().body).toContain('能力 ，成员授权');
  expect(page.json().body).not.toContain('\u0005');
  answer = () => Response.json({ ...row, title: '附件\u0006对照', body: '周一\n\t提交\u0083初稿。' });
  expect((await preview(issue)).json()).toMatchObject({ title: '附件 对照', body: '周一\n\t提交 初稿。' });
});

it('reads only a public Markdown file at the exact path and revision, never the download URL', async () => {
  const url = 'https://gitee.com/' + repo + '/blob/main/meetings/week.md';
  const text = '第 2 次周会\n## 结论\n验收前复查。';
  const record = {
    type: 'file', path: 'meetings/week.md', name: 'week.md', html_url: url, download_url: 'https://example.org/wrong',
    content: Buffer.from(text).toString('base64'), encoding: 'base64', size: Buffer.byteLength(text),
  };
  const respond = (entry: object, info = repository) => {
    calls = [];
    answer = () => Response.json(calls.length === 1 ? info : entry);
  };
  respond(record);
  const result = await preview(url);
  expect(result.statusCode).toBe(200);
  expect(result.json()).toMatchObject({ url, body: text, title: 'week.md', truncated: false });
  expect(calls.map(item => item.url)).toEqual([
    'https://gitee.com/api/v5/repos/acme/widgets',
    'https://gitee.com/api/v5/repos/acme/widgets/contents/meetings/week.md?ref=main',
  ]);
  for (const { init } of calls) {
    expect(init?.credentials).toBe('omit');
    expect(new Headers(init?.headers).has('authorization')).toBe(false);
  }
  respond(record, { ...repository, private: true });
  expect((await preview(url)).statusCode).toBe(502);
  expect(calls).toHaveLength(1);
  for (const bad of [{ encoding: 'hex' }, { html_url: url.replace('main', 'master') }, { path: 'other.md' }, { type: 'dir' },
    { size: 1 }, { content: '!!!!' }, { content: '/w==', size: 1 }]) {
    respond({ ...record, ...bad });
    expect((await preview(url)).statusCode).toBe(502);
  }
  expect(reads).toHaveLength(0);
});

it('binds a PR to its destination repository and marks clipped text', async () => {
  answer = () => Response.json({
    number: 618, base: { repo: repository }, title: '升级依赖', state: 'merged', html_url: pr, body: '甲'.repeat(20000),
  });
  const response = await preview(pr);
  expect(response.statusCode).toBe(200);
  expect(calls[0].url).toBe('https://gitee.com/api/v5/repos/acme/widgets/pulls/618');
  expect(response.json()).toMatchObject({ state: 'merged', url: pr, truncated: true });
  expect(response.json().body.length).toBeLessThan(12000);
});

it('does not send decorated URLs, unrelated links or a request with web reading disabled', async () => {
  for (const value of [issue + '?ref=share', issue + '#note', 'see ' + issue, issue + '/comments', 'https://gitee.com/acme/widgets',
    issue.replace('gitee.com', 'other.example'), issue.replace('acme', '..'), issue.replace('widgets', 'widgets.git')]) {
    expect((await preview(value)).statusCode).toBe(400);
  }
  app.capabilities.update(botId, 0, { web: false });
  expect((await preview(issue)).statusCode).toBe(403);
  expect(calls).toHaveLength(0);
});

it('rejects mismatched items, redirects, private responses, login HTML and provider failures without reflecting them', async () => {
  for (const fixture of [
    () => Response.json({ ...row, html_url: issue + '?ref=secret' }),
    () => Response.json({ ...row, number: 'I988' }),
    () => Response.json({ ...row, repository: { ...repository, private: true } }),
    () => Response.json({ ...row, repository: { ...repository, full_name: 'acme/secret' } }),
    () => Response.json({ ...row, repository: undefined }),
    () => Response.redirect('https://other.example/secret'),
    () => new Response('secret', { headers: { 'Content-Type': 'text/html' } }),
    () => Response.json({ error: 'secret' }, { status: 404 }),
  ]) {
    answer = fixture;
    const response = await preview(issue);
    expect(response.statusCode).toBe(502);
    expect(response.body).not.toMatch(/secret|先对照|令牌|not-on-card/);
  }
  answer = () => Response.json({ error: 'secret' }, { status: 429 });
  expect((await preview(issue)).statusCode).toBe(429);
  expect(calls).toHaveLength(9);
});
