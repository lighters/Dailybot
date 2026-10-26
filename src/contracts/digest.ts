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
