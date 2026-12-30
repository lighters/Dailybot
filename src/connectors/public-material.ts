import { AppError } from '../contracts/domain.js';
import { guestDocument, type GuestReader } from '../contracts/feishu-guest.js';
import { articleLink, materialText, MATERIAL_TEXT_LIMIT, type PublicMaterial } from '../contracts/work-material.js';
import { modelProxy } from '../models/network.js';
import type { ConnectorFetch } from './framework/http.js';
import { readPublicGitee } from './plugins/gitee/public-read.js';
import { fetchPublicPage } from './web-fetch.js';

const UNAVAILABLE = '未读到公开正文。可能需要登录，或页面尚未加载完成。可打开原文，粘贴需要的部分。';

async function guestPreview(url: string, read: GuestReader): Promise<PublicMaterial> {
  try {
    const result = await read(url);
    if (result.url === url && typeof result.title === 'string' && typeof result.body === 'string') {
      const title = materialText(result.title);
      const body = materialText(result.body);
      if (title && title.length <= 300 && body && body.length <= MATERIAL_TEXT_LIMIT && !/^(?:请先登录|登录|注册)$/u.test(title)) {
        return { url, title, body, guest: true, truncated: true, capturedAt: new Date().toISOString() };
      }
    }
  } catch (error) {
    if (error instanceof AppError && error.statusCode === 429) throw error;
  }
  throw new AppError(UNAVAILABLE, 502);
}

/** Only by explicit user action. No existing login session, account selection or grant. */
export async function readPublicMaterial(
  url: string, connectorFetch: ConnectorFetch = fetch, pageFetch: typeof fetchPublicPage = fetchPublicPage,
  reader?: GuestReader,
): Promise<PublicMaterial> {
  if (reader && guestDocument(url)) return guestPreview(url, reader);
  const article = articleLink(url);
  if (article?.url !== url || article.connectorId === 'gitee') return readPublicGitee(url, connectorFetch);
  try {
    const page = await pageFetch(url, { maxRedirects: 0, signal: AbortSignal.timeout(15000), proxy: modelProxy() });
    const title = materialText(page.title);
    const body = materialText(page.text);
    if (page.status === 200 && page.finalUrl === url && title && title.length <= 300
      && body.replace(title, '').trim().length >= 60 && !/^(?:请先登录|登录|注册)$/u.test(title)) {
      return { url, title, body, truncated: page.truncated, capturedAt: new Date().toISOString() };
    }
  } catch { /* Do not pass URLs, redirects or network details to the UI. */ }
  throw new AppError(UNAVAILABLE, 502);
}
