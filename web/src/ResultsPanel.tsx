import type { DeliverableListing } from '../../src/contracts/deliverable';

type ResultsPanelProps = {
  deliverables: DeliverableListing[];
  query: string;
  onQuery: (value: string) => void;
  onOpen: (deliverable: DeliverableListing) => void;
};

function when(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

/** Every result across Bots, newest first; opening one goes back to the chat message that produced it. */
export function ResultsPanel({ deliverables, query, onQuery, onOpen }: ResultsPanelProps) {
  const needle = query.trim().toLocaleLowerCase();
  const matches = (d: DeliverableListing) => d.title.toLocaleLowerCase().includes(needle) || d.botName.toLocaleLowerCase().includes(needle);
  const shown = needle ? deliverables.filter(matches) : deliverables;
  return (
    <aside className="task-panel results-panel">
      <h3>成果 <span>{shown.length}</span></h3>
      <input
        className="results-search"
        type="search"
        placeholder="按名称或助手搜索"
        aria-label="搜索成果"
        value={query}
        onChange={e => onQuery(e.target.value)}
      />
      {shown.length === 0
        ? (
          <div className="task-empty">
            <span>▤</span>
            <p>{deliverables.length === 0 && !needle ? '还没有成果。' : '没有匹配的成果。'}</p>
          </div>
        )
        : shown.map(d => (
          <button key={d.id} className="result-entry" onClick={() => onOpen(d)}>
            <strong>{d.title}</strong>
            <span>{d.botName} · 第 {d.version} 版 · {when(d.createdAt)}</span>
          </button>
        ))}
    </aside>
  );
}
