// 动态 (R7-02 direction C, branch): one run's structured news items, shown as a card in the assistant's chat.
export const DIGEST_ITEMS_MAX = 8;
export const DIGEST_TOPIC_MAX = 40;
export const DIGEST_TITLE_MAX = 120;
export const DIGEST_TEXT_MAX = 600;
// Each item's text goes out with every chat load, so links stay short enough for a long-running daily plan.
export const DIGEST_URL_MAX = 500;

export type DigestSource = {
  url: string;
  /** The publisher of the fact itself (release notes, a filing), not a report about it. */
  firsthand: boolean;
  /** The assistant checked the claim against the source; otherwise the card says 未核实. */
  verified: boolean;
  /** YYYY-MM-DD, when the source gives one. */
  date?: string;
};

export type DigestItem = {
  topic: string;
  title: string;
  /** What happened. */
  body: string;
  /** Why it matters to the user, naming what it is based on. */
  why: string;
  source: DigestSource;
};

/** Titles and topics are one line: on the card, in a notification and as a Markdown heading. */
export const oneLine = (value: string) => value.replace(/\s*[\r\n]+\s*/gu, ' ');

/**
 * Whether the source reports the fact itself is the assistant's judgement; 本次读过原文 is checked by the product: the run
 * read that page with web_fetch (see TaskService.publishDigest). It does not mean each fact was checked.
 */
export function digestSourceLabel(source: DigestSource): string {
  return [
    source.firsthand ? '助手判断为原始来源' : '助手判断为转述',
    source.verified ? '本次读过原文' : '未核实',
    source.date ? `发布于 ${source.date}` : '',
  ].filter(Boolean).join(' · ');
}

/** The items as Markdown, for a saved result and its download, which otherwise hold only the one-line reply. */
export function digestMarkdown(items: readonly DigestItem[]): string {
  return items.map(item => [
    `### ${oneLine(item.title)}`,
    `${oneLine(item.topic)} · ${item.body}`,
    `与你有关：${item.why}`,
    `来源：<${item.source.url}> · ${digestSourceLabel(item.source)}`,
  ].join('\n\n')).join('\n\n');
}

/** A reply with its 动态 items after it; a reply without a digest is returned as it is. */
export function withDigest(response: string, digest?: readonly DigestItem[]): string {
  return digest?.length ? `${response.trimEnd()}\n\n## 动态\n\n${digestMarkdown(digest)}` : response;
}

/** One line for a notification: how many items and their titles. */
export function digestSummary(digest: readonly DigestItem[]): string {
  return `动态 ${digest.length} 条：${digest.map(item => oneLine(item.title)).join('；')}`;
}
