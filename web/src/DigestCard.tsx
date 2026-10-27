import type { DigestItem } from '../../src/contracts/digest';

type DigestCardProps = {
  items: DigestItem[];
  /** Quotes the reply and adds a line about this item to the composer. */
  onDiscuss: (item: DigestItem) => void;
  /** Only a plan run's card: adds a line asking for less of this topic; the plan changes only through its own card. */
  onLessLike?: (item: DigestItem) => void;
  /** A plan run's card: when the plan's instructions it was made from were last set. */
  preferenceAt?: string;
};

const preferenceDay = (iso: string) =>
  new Date(iso).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric' });

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** 动态 (R7-02 direction C, branch): one run's items under its reply, each with its source and how sure it is. */
export function DigestCard({ items, onDiscuss, onLessLike, preferenceAt }: DigestCardProps) {
  return (
    <section className="digest-card" aria-label="动态">
      {items.map((item, index) => {
        const host = hostOf(item.source.url);
        const label = [
          item.source.firsthand ? '原始来源' : '转述',
          item.source.verified ? '助手已对照原文' : '未核实',
          item.source.date ? `发布于 ${item.source.date}` : '',
        ].filter(Boolean).join(' · ');
        return (
          <article className="digest-item" key={index}>
            <span className="digest-topic">{item.topic}</span>
            <p className="digest-title"><strong>{item.title}</strong></p>
            <p>{item.body}</p>
            <p className="digest-why">{`与你有关：${item.why}`}</p>
            <p className="digest-source">
              来源：
              <a
                href={item.source.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`${host}，${item.title}，在新窗口打开`}
              >
                {host}
              </a>
              <span>{` · ${label}`}</span>
            </p>
            {/* Each name starts with the button's visible words, so a voice command finds it. */}
            <div className="digest-actions">
              <button type="button" aria-label={`讨论这一条：${item.title}`} onClick={() => onDiscuss(item)}>讨论这一条</button>
              {onLessLike && (
                <button type="button" aria-label={`少一点这类：${item.topic}`} onClick={() => onLessLike(item)}>少一点这类</button>
              )}
            </div>
          </article>
        );
      })}
      {preferenceAt && <p className="digest-basis">{`按 ${preferenceDay(preferenceAt)} 的偏好生成`}</p>}
    </section>
  );
}
