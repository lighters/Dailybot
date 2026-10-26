import type { DigestItem } from '../../src/contracts/digest';

type DigestCardProps = {
  items: DigestItem[];
  /** Quotes the reply and starts a message about this item. */
  onDiscuss: (item: DigestItem) => void;
  /** Starts a message asking for less of this topic; the plan changes only through its own card. */
  onLessLike: (item: DigestItem) => void;
};

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** 动态 (R7-02 direction C, branch): one run's items under its reply, each with its source and how sure it is. */
export function DigestCard({ items, onDiscuss, onLessLike }: DigestCardProps) {
  return (
    <section className="digest-card" aria-label="动态">
      {items.map((item, index) => {
        const label = [
          item.source.firsthand ? '一手' : '二手',
          item.source.verified ? '已核实' : '未核实',
          item.source.date,
        ].filter(Boolean).join(' · ');
        return (
          <article className="digest-item" key={index}>
            <span className="digest-topic">{item.topic}</span>
            <h4>{item.title}</h4>
            <p>{item.body}</p>
            <p className="digest-why">{`与你有关：${item.why}`}</p>
            <p className="digest-source">
              来源：<a href={item.source.url} target="_blank" rel="noopener noreferrer">{hostOf(item.source.url)}</a>
              <span>{` · ${label}`}</span>
            </p>
            <div className="digest-actions">
              <button type="button" aria-label={`讨论「${item.title}」`} onClick={() => onDiscuss(item)}>讨论这一条</button>
              <button type="button" aria-label={`少一点「${item.topic}」这类`} onClick={() => onLessLike(item)}>少一点这类</button>
            </div>
          </article>
        );
      })}
    </section>
  );
}
