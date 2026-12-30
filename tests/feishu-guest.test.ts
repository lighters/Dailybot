import { expect, it, vi } from 'vitest';
import { allowFeishuRequest, atDocument, guestDocument } from '../src/contracts/feishu-guest.js';
import { workLink } from '../src/contracts/work-link.js';
import { workMaterial } from '../src/contracts/work-material.js';
import { readPublicMaterial } from '../src/connectors/public-material.js';
import { readerExecutable, singleReader } from '../src/connectors/guest-reader.js';

const token = 'T'.repeat(27);
const url = 'https://test.feishu.cn/docx/' + token;
const help = 'https://www.feishu.cn/hc/zh-CN/articles/1234-preview';
const excerpt = { url, title: '交接清单', body: '小周下周一前交付。' };

it('only opens a canonical Feishu document or help page with no shared parameters', () => {
  for (const input of [url, url.replace('docx', 'wiki'), help]) expect(guestDocument(input)).toBe(true);
  for (const input of [url + '?share=test', url + '#secret', url + '/', '看' + url, url.replace('.cn', '.cn.invalid'),
    url.replace('test.', 'user@test.'), url.replace('feishu.cn', 'larksuite.com'), url.replace('/docx/', '/sheet/'),
    url.replace('test.', 'login.'), url.replace('https', 'http'), 'https://doc.weixin.qq.com/doc/w3_example',
    'https://applink.feishu.cn/client/chat/open?openChatId=oc_AAA', help + '?a=b']) {
    expect(guestDocument(input)).toBe(false);
  }
});

it('permits site assets and the normal anonymous interstitial but only reads the exact requested document', () => {
  expect(allowFeishuRequest(url, url, true)).toBe(true);
  expect(atDocument(url, url + '?lang=zh')).toBe(true);
  for (const dest of ['https://login.feishu.cn/login', 'https://accounts.feishu.cn/authorize']) {
    expect(allowFeishuRequest(url, dest, true)).toBe(true);
    expect(atDocument(url, dest)).toBe(false);
  }
  for (const dest of ['https://static.feishucdn.com/file', url.replace('test.', 'other.'), url.replace(token, 'B'.repeat(27))]) {
    expect(allowFeishuRequest(url, dest, false)).toBe(true);
    expect(allowFeishuRequest(url, dest, true)).toBe(false);
    expect(atDocument(url, dest)).toBe(false);
  }
  for (const dest of ['about:blank', 'invalid', 'file:///tmp/log', 'http://test.feishu.cn/public',
    'https://feishu.cn.invalid/', 'https://localhost', url.replace('.cn/', '.cn:444/'), url.replace('test.', 'a@test.')]) {
    expect(allowFeishuRequest(url, dest, false)).toBe(false);
    expect(atDocument(url, dest)).toBe(false);
  }
});

it('keeps guest text visibly partial and rejects wrong-page, login and empty results', async () => {
  const fake = vi.fn(async () => excerpt);
  const result = await readPublicMaterial(url, undefined, undefined, fake);
  expect(fake).toHaveBeenCalledWith(url);
  expect(result).toMatchObject({ ...excerpt, guest: true, truncated: true });
  const saved = workMaterial(workLink(url)!, '交接', result);
  expect(saved.content).toContain('访客');
  expect(saved.content).toContain('未覆盖全文');
  expect(saved.content).toContain(excerpt.body);
  for (const bad of [{ url: help }, { title: '登录' }, { body: ' ' }, { body: 'a'.repeat(10001) }]) {
    await expect(readPublicMaterial(url, undefined, undefined, async () => ({ ...excerpt, ...bad })))
      .rejects.toThrow('公开正文');
  }
  await expect(readPublicMaterial(url, undefined, undefined, async () => { throw new Error('secret'); }))
    .rejects.toThrow('公开正文');
  await expect(readPublicMaterial(url + '?share=test', undefined, undefined, fake)).rejects.toThrow();
  expect(fake).toHaveBeenCalledTimes(1);
});

it('resolves only the paired desktop shell and limits simultaneous guests', async () => {
  const app = '/Applications/Dailybot.app/Contents';
  expect(readerExecutable(app + '/Resources/host/node/bin/node')).toBe(app + '/MacOS/Dailybot');
  for (const exe of ['/bin/node', '/tmp/test.app/Contents/Resources/host/node/bin/node', app + '/Resources/host/node/bin/sh']) {
    expect(readerExecutable(exe)).toBeUndefined();
  }
  let resolve!: (value: typeof excerpt) => void;
  const promise = new Promise<typeof excerpt>(done => { resolve = done; });
  const invoke = vi.fn(async () => promise);
  const reader = singleReader(invoke);
  await expect(reader(url + '?token=secret')).rejects.toThrow();
  const request = reader(url);
  await expect(reader(url)).rejects.toThrow();
  resolve(excerpt);
  expect(await request).toEqual(excerpt);
  expect(await reader(url)).toEqual(excerpt);
  expect(invoke).toHaveBeenCalledTimes(2);
});
