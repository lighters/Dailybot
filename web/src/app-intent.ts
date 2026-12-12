import type { WorkLink } from '../../src/contracts/work-link';

export type ServiceDomain = WorkLink['domain'];
type Target = { id: string; name: string; domain?: ServiceDomain };

const wecom = { id: 'wecom', name: '企业微信' };
const gitee = { id: 'gitee', name: 'Gitee' };
const feishu: Target = { id: 'feishu', name: '飞书', domain: 'feishu.cn' };
const lark: Target = { id: 'feishu', name: 'Lark', domain: 'larksuite.com' };
const inbox = { id: 'imap', name: '邮箱' };
const targets = new Map<string, Target>([
  ['企业微信', wecom], ['企微', wecom], ['wecom', wecom],
  ['飞书', feishu], ['feishu', feishu], ['lark', lark], ['飞书国际版', lark],
  ['gitee', gitee], ['码云', gitee], ['github', { id: 'github', name: 'GitHub' }],
  ['notion', { id: 'notion', name: 'Notion' }], ['邮箱', inbox], ['imap', inbox],
]);

export function serviceRequest(name: string) {
  return targets.get(name.normalize('NFKC').trim().toLowerCase());
}

/** Exact, standalone phrases only. A match can offer a shortcut, never send or start a login. */
export function connectRequest(text: string): Target | undefined {
  if (text.length > 64 || /[\r\n]/u.test(text)) return;
  const line = text.normalize('NFKC').toLowerCase().trim().replace(/[?!.。]$/u, '').trim();
  const match = /^(?:请问|请)?(?:帮我|我想|怎么|如何|怎样)?(?:添加|连接|接入|绑定|关联|配置|登录)(?:一下)?(?:我的)? *(\S+?)(?:应用|插件|账号)?$/u.exec(line)
    ?? /^(\S+?) *(?:怎么|如何|怎样)(?:添加|连接|接入|绑定|配置|登录)$/u.exec(line)
    ?? /^(?:please +)?(?:add|connect) +(?:the +)?(\S+?)(?: +app)?$/u.exec(line);
  return match ? serviceRequest(match[1]) : undefined;
}
