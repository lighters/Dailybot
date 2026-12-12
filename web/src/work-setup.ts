import { withMaterial } from './starters';

/** A local choice for this visit to the market. A task always needs a separately confirmed app grant. */
export interface WorkTask {
  kind: 'development' | 'meeting' | 'prep' | 'chat';
  name: string;
  prompt: string;
}

export const taskHint = {
  development: '选一个代码仓库，按 Issue、合并请求和提交整理进展。',
  meeting: '选一份会议记录，或用企业微信里的「我的会议」。',
  prep: '选一份会前材料，或用企业微信里的「我的日程」。',
  chat: '选一个飞书或 Lark 群。企微群消息需要单独配置大渊。',
} satisfies Record<WorkTask['kind'], string>;

/** Market suggestions only. The host rechecks the grant and connection on each read. */
export function taskFits(kind: WorkTask['kind'], app: string, resource?: string): boolean {
  if (kind === 'development') return app === 'gitee' || app === 'github';
  if (kind === 'chat') return app === 'wecom-dayuan' ||
    (app === 'feishu' && (resource === undefined || resource.startsWith('chat:')));
  if (app !== 'wecom' && app !== 'feishu') return false;
  if (resource === undefined || resource.startsWith('page:')) return true;
  return app === 'wecom' && resource === (kind === 'meeting' ? 'account:meetings' : 'account:calendar');
}

export function taskDraft(text: string, request: string): string {
  const existing = withMaterial(text).trimEnd();
  if (!existing) return request;
  if (existing === request || existing.endsWith(`\n${request}`)) return existing;
  return `${existing}\n\n${request}`;
}
