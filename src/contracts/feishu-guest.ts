import { feishuLink, RESOURCE_INPUT_CHARACTERS } from './work-link.js';
import { articleLink } from './work-material.js';

export const READER_SWITCH = '--dailybot-public-reader';
export type GuestExcerpt = { url: string; title: string; body: string };
export type GuestReader = (url: string) => Promise<GuestExcerpt>;

const INTERSTITIALS = ['accounts.feishu.cn', 'login.feishu.cn'];

/** The host and the isolated reader both validate their input. No share parameters, invitations or chat links. */
export function guestDocument(url: string) {
  if (url.length > RESOURCE_INPUT_CHARACTERS) return false;
  const link = feishuLink(url);
  if (!link) {
    const article = articleLink(url);
    return article?.connectorId === 'feishu' && article.url === url;
  }
  return link.domain === 'feishu.cn' && link.url === url && !INTERSTITIALS.includes(new URL(url).hostname);
}

function secureUrl(value: string) {
  const url = URL.parse(value);
  if (url?.protocol === 'https:' && !url.port && !url.username && !url.password) return url;
}

/** Never take content from an intermediate page, a different tenant or a different document. */
export function atDocument(source: string, current: string) {
  const url = secureUrl(current);
  return !!url && url.origin + url.pathname === source;
}

export function allowFeishuRequest(source: string, target: string, navigation: boolean) {
  const url = secureUrl(target);
  if (!url) return false;
  if (navigation) return atDocument(source, target) || INTERSTITIALS.includes(url.hostname);
  return /(?:^|\.)(?:feishu\.cn|feishucdn\.com|larksuitecdn\.com)$/u.test(url.hostname);
}
