import type { AppSourceReceipt } from './app-source.js';
import type { AppReadProof } from './events.js';

/** A point-in-time read of an existing grant, with no message or model call. Never returns the original content. */
export type ReadCheck = { proof: AppReadProof; checkedAt: string };

export function readCheckKind(connector: string, resource: string, page?: AppSourceReceipt['wecomPage']) {
  if (connector === 'gitee') return 'issues';
  if (connector === 'feishu') {
    if (resource.startsWith('page:')) return 'doc';
    if (resource.startsWith('chat:')) return 'messages';
  }
  if (connector === 'wecom' && resource.startsWith('page:')) return page;
}
