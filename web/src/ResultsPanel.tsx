import type { DeliverableListing } from '../../src/contracts/deliverable';

export type ResultFilters = { botId: string; from: string; to: string };

type ResultsPanelProps = {
  deliverables: DeliverableListing[];
  query: string;
  onQuery: (value: string) => void;
  onOpen: (deliverable: DeliverableListing) => void;
  onReview?: (deliverable: DeliverableListing) => void;
  bots?: { botId: string; name: string }[];
  filters?: ResultFilters;
  onFilter?: (filters: ResultFilters) => void;
  onRefresh?: () => void;
};

function when(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

/** Every result across Bots, newest first; opening one goes back to the chat message that produced it.
 * The panel it sits in is already titled 成果, so the list shows only its count. */
export function ResultsPanel({
  deliverables, query, onQuery, onOpen, onReview, bots = [], filters, onFilter, onRefresh,
}: ResultsPanelProps) {
  const needle = query.trim().toLocaleLowerCase();
  const matches = (d: DeliverableListing) => d.title.toLocaleLowerCase().includes(needle) || d.botName.toLocaleLowerCase().includes(needle);
  const shown = needle ? deliverables.filter(matches) : deliverables;
  return (
    <section className="task-panel results-panel">
      <input
        className="results-search"
        type="search"
        placeholder="按名称或助手搜索"
        aria-label="搜索成果"
        value={query}
        onChange={e => onQuery(e.target.value)}
      />
      {filters && onFilter && (
        <div className="results-filters">
          <label>助手
            <select value={filters.botId} onChange={e => onFilter({ ...filters, botId: e.target.value })}>
              <option value="">全部助手</option>
              {bots.map(bot => <option key={bot.botId} value={bot.botId}>{bot.name}</option>)}
            </select>
          </label>
          <label>起始日期<input type="date" value={filters.from} onChange={e => onFilter({ ...filters, from: e.target.value })}/></label>
          <label>截止日期<input type="date" value={filters.to} onChange={e => onFilter({ ...filters, to: e.target.value })}/></label>
          <p>日期按上海时间，包含所选当天；最多显示最近 50 项匹配成果。</p>
        </div>
      )}
      <div className="results-toolbar">
        <span className="results-count">{shown.length} 项</span>
        {onRefresh && <button className="results-refresh" onClick={onRefresh}>刷新成果</button>}
      </div>
      {shown.length === 0
        ? (
          <div className="task-empty">
            <span>▤</span>
            <p>{deliverables.length === 0 && !needle ? '还没有成果。' : '没有匹配的成果。'}</p>
          </div>
        )
        : shown.map(d => (
          <article key={d.id} className="result-entry">
            <button className="result-open" onClick={() => onOpen(d)}>
              <strong>{d.title}</strong>
              <span>{d.botName} · 第 {d.version} 版 · {when(d.createdAt)} · {d.excluded === false ? '已保存' : '候选'}</span>
            </button>
            {onReview && <button className="result-review-link" onClick={() => onReview(d)}>预览与版本</button>}
          </article>
        ))}
    </section>
  );
}
