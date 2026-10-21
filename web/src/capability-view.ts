export type CapabilityState = 'available' | 'off' | 'missing';
export interface CapabilityItem { label: string; state: CapabilityState; note: string }
export const CAPABILITY_STATE_LABELS: Record<CapabilityState, string> = { available: '可用', off: '需开启', missing: '未接入' };

export type WebSearchStatus = { state: 'available' | 'unavailable'; name?: string; lastFailed?: boolean };
type CapabilityInput = { web: boolean; webSearch: WebSearchStatus; isMain: boolean };

const URL_PATTERN = /https?:\/\/\S+/iu;

function searchNote({ name, lastFailed }: WebSearchStatus): string {
  const using = name ? `使用 ${name}` : '可以联网搜索';
  return lastFailed ? `${using}（上次搜索没有成功）` : using;
}

// States what the product actually supports today; nothing here grants a capability.
export function capabilityList({ web, webSearch, isMain }: CapabilityInput): CapabilityItem[] {
  const search: CapabilityItem = webSearch.state === 'unavailable'
    ? { label: '搜索网页', state: 'missing', note: '在设置 → 连接 → 联网搜索里连接一个搜索服务' }
    : web
      ? { label: '搜索网页', state: 'available', note: searchNote(webSearch) }
      : { label: '搜索网页', state: 'off', note: '开启网页读取后可用' };
  return [
    { label: '整理、写作和总结', state: 'available', note: '基于聊天内容和资料' },
    { label: '读取你给出的网页', state: web ? 'available' : 'off', note: '只读公开网页' },
    search,
    { label: '例行任务', state: 'available', note: '在这台电脑运行时按时执行' },
    ...(isMain ? [{ label: '交给专业 Bot', state: 'available' as const, note: '把目标交给已有助手' }] : []),
    { label: '日历、文档、邮件', state: 'missing', note: '可以把内容粘贴或作为资料添加' },
    { label: '操作电脑和浏览器', state: 'missing', note: '需要你自己操作后把结果发给助手' },
  ];
}

export function linkNeedsWeb(draft: string, web: boolean): boolean {
  return !web && URL_PATTERN.test(draft);
}
