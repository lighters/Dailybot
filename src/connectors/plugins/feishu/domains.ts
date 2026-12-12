import { feishuDocxToken } from '../../../contracts/work-link.js';
import { ConnectorError, type ConnectorHttp } from '../../framework/contract.js';

export const FEISHU = {
  name: '飞书',
  value: 'feishu.cn',
  label: '飞书（feishu.cn）',
  apiBase: 'https://open.feishu.cn/open-apis',
  tokenUrl: 'https://open.feishu.cn/app',
  chatUrl: 'https://applink.feishu.cn/client/chat/open',
} as const;
export const DOMAINS = [
  FEISHU,
  {
    name: 'Lark',
    value: 'larksuite.com',
    label: 'Lark（larksuite.com）',
    apiBase: 'https://open.larksuite.com/open-apis',
    tokenUrl: 'https://open.larksuite.com/app',
    chatUrl: 'https://applink.larksuite.com/client/chat/open',
  },
] as const;

/** The framework has already chosen the API base. A link or tool argument can never switch it. */
export function deployment(http: ConnectorHttp) {
  const domain = DOMAINS.find(item => item.apiBase === http.apiBase);
  if (!domain) throw new ConnectorError('invalid', '服务域无效，请重新连接');
  return domain;
}

export function serviceLink(input: string) {
  if (!/^https:\/\//iu.test(input) || input.includes('\\') || !URL.canParse(input)) return undefined;
  const url = new URL(input);
  if (url.username || url.password || url.port || url.hostname.split('.').some(label => !label)) return undefined;
  const domain = DOMAINS.find(({ value }) => url.hostname === value || url.hostname.endsWith(`.${value}`));
  return domain && { url, domain };
}

/** Canonical document links omit copied query parameters and fragments, and must match the resource id. */
export function documentLink(input: string) {
  const link = serviceLink(input);
  if (!link) return undefined;
  const token = feishuDocxToken(link.url.pathname);
  return token ? { domain: link.domain, token, url: `${link.url.origin}/docx/${token}` } : undefined;
}
