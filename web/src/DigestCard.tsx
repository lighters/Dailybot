import { digestSourceLabel, type DigestItem } from '../../src/contracts/digest';

type DigestCardProps = {
  items: DigestItem[];
  /** When the issue ran, and the plan's name for a plan run: names the card among the chat's other issues. */
  ranAt: string;
  planName?: string;
  /** Quotes the reply and adds a line about this item to the composer; absent where the chat cannot be written to. */
  onDiscuss?: (item: DigestItem, index: number) => void;
  /** Only a plan run's card: adds a line asking for less of this topic; the plan changes only through its own card. */
  onLessLike?: (item: DigestItem, index: number) => void;
  /** A plan run's card: when the plan's instructions it was made from were last set. */
  preferenceAt?: string;
};

const preferenceDay = (iso: string) =>
  new Date(iso).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric' });

const ranTime = (iso: string) => new Date(iso).toLocaleString('zh-CN', {
  timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
});

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** 动态 (R7-02 direction C, branch): one run's items under its reply, each with its source and how sure it is. */
export function DigestCard({ items, ranAt, planName, onDiscuss, onLessLike, preferenceAt }: DigestCardProps) {
  const name = ['动态', planName, ranTime(ranAt)].filter(Boolean).join(' · ');
  return (
    <section className="digest-card" aria-label={name}>
      {items.map((item, index) => {
        const host = hostOf(item.source.url);
        const label = digestSourceLabel(item.source);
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
            {(onDiscuss || onLessLike) && (
              <div className="digest-actions">
                {onDiscuss && (
                  <button
                    type="button"
                    aria-label={`讨论这一条：${item.title}`}
                    onClick={() => onDiscuss(item, index)}
                  >讨论这一条</button>
                )}
                {onLessLike && (
                  <button
                    type="button"
                    aria-label={`少一点这类：${item.topic}`}
                    onClick={() => onLessLike(item, index)}
                  >少一点这类</button>
                )}
              </div>
            )}
          </article>
        );
      })}
      {preferenceAt && <p className="digest-basis">{`按 ${preferenceDay(preferenceAt)} 的偏好生成`}</p>}
    </section>
  );
}
