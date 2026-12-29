import { useState } from 'react';
import { pageFacts, pageNotices, pageVersionLabel } from '../../src/contracts/page-facts';
import { DELIVERABLE_LIST_LIMIT, type DeliverableListing } from '../../src/contracts/deliverable';
import { shanghaiTime } from './shanghai-time';
import { panelEntry } from './panel-entry';

const { Panel: WeeklyReport } = panelEntry(() => import('./WeeklyResults').then(module => module.WeeklyReport));

export type ResultFilters = { botId: string; from: string; to: string };

type ResultsReadState = {
  status: 'loading' | 'ready' | 'unavailable';
  hasSnapshot: boolean;
  error?: string;
};

type ResultsPanelProps = {
  readState?: ResultsReadState;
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

type VersionEntry = { id: string; version: number; createdAt: string };

/**
 * Option labels for a result's versions. Two replies can continue the same version, so two branches can share a
 * number and minute; those get seconds, and an ordinal if even that is the same.
 */
export function versionLabels(versions: readonly VersionEntry[]): Map<string, string> {
  const label = (v: VersionEntry, seconds: boolean) => `${pageVersionLabel(v.version)} · ${shanghaiTime(v.createdAt, seconds)}`;
  const count = (labels: string[], value: string) => labels.filter(other => other === value).length;
  const short = versions.map(v => label(v, false));
  const precise = versions.map((v, i) => (count(short, short[i]) > 1 ? label(v, true) : short[i]));
  return new Map(versions.map((v, i) => {
    const same = precise.slice(0, i + 1).filter(other => other === precise[i]).length;
    return [v.id, count(precise, precise[i]) > 1 ? `${precise[i]} · 第 ${same} 份` : precise[i]];
  }));
}

/** Saved results lead the workspace; automatic candidates remain available without being counted as saved. */
export function ResultsPanel({
  deliverables, query, onQuery, onOpen, onReview, bots = [], filters, onFilter, onRefresh,
  readState = { status: 'ready', hasSnapshot: true },
}: ResultsPanelProps) {
  const needle = query.trim().toLocaleLowerCase();
  const matches = (d: DeliverableListing) =>
    d.title.toLocaleLowerCase().includes(needle) || d.botName.toLocaleLowerCase().includes(needle)
    || (d.groupName ?? '').toLocaleLowerCase().includes(needle);
  const shown = deliverables.filter(d => !d.excluded && (!needle || matches(d)));
  const saved = shown.filter(d => d.excluded === false);
  const candidates = shown.filter(d => d.excluded === undefined);
  const activeFilters = filters ? Object.values(filters).filter(Boolean).length : 0;
  const [week, setWeek] = useState(false);
  const { status, hasSnapshot } = readState;
  const stale = hasSnapshot && status !== 'ready' ? '当前展示上次结果，可能未更新。' : '';
  const entry = (d: DeliverableListing) => (
    <article key={d.id} className="result-entry">
      <button className="result-open" onClick={() => onOpen(d)}>
        <strong>{d.title}</strong>
        <span>
          {d.botName}{d.groupName ? ` · 群聊《${d.groupName}》` : ''} · {pageVersionLabel(d.version)} · {shanghaiTime(d.createdAt)}
          {' · '}{[d.savedByRoutine ? '计划自动保存' : d.excluded === false ? '已保存' : '候选',
            ...pageNotices(d.facts ?? pageFacts(d))].join(' · ')}
        </span>
      </button>
      {onReview && <button className="result-review-link" onClick={() => onReview(d)}>历史与管理</button>}
    </article>
  );
  return (
    <section className="task-panel results-panel" aria-label="已保存成果">
      <h3>已保存 <span>{hasSnapshot ? saved.length : '—'}</span></h3>
      <input
        className="results-search"
        type="search"
        placeholder="按名称、助手或群聊搜索"
        aria-label="搜索成果"
        value={query}
        onChange={e => onQuery(e.target.value)}
      />
      <div className="results-tools">
        {filters && onFilter && (
          <details className="results-filter-disclosure">
            <summary>筛选{activeFilters > 0 ? ` · ${activeFilters} 项已选` : ''}</summary>
            <div className="results-filters">
              <label>助手
                <select value={filters.botId} onChange={e => onFilter({ ...filters, botId: e.target.value })}>
                  <option value="">全部助手</option>
                  {bots.map(bot => <option key={bot.botId} value={bot.botId}>{bot.name}</option>)}
                </select>
              </label>
              <label>起始日期
                <input type="date" value={filters.from} onChange={e => onFilter({ ...filters, from: e.target.value })}/>
              </label>
              <label>截止日期
                <input type="date" value={filters.to} onChange={e => onFilter({ ...filters, to: e.target.value })}/>
              </label>
              <p>日期按上海时间，包含所选当天。</p>
            </div>
          </details>
        )}
        {onRefresh && <button className="results-refresh" onClick={onRefresh}>刷新成果</button>}
      </div>
      {status === 'loading' && <p className="results-note" role="status">正在读取成果。{stale}</p>}
      {status === 'unavailable' && (
        <p className="details-error results-read-error" role="alert">暂时无法读取成果。{readState.error}</p>
      )}
      {status === 'unavailable' && stale && <p className="results-note">{stale}</p>}
      <details className="results-week" onToggle={event => setWeek(event.currentTarget.open)}>
        <summary>本周交付与采用</summary>
        {week && <WeeklyReport />}
      </details>
      <p className="results-note">每类最多显示最近 {DELIVERABLE_LIST_LIMIT} 项匹配内容。</p>
      {hasSnapshot && (saved.length > 0 ? saved.map(entry) : (
        <p className="results-empty">
          {status !== 'ready' ? '上次读取时没有匹配的已保存成果。' : needle || activeFilters > 0
            ? '没有匹配的已保存成果。'
            : '还没有已保存的成果。普通回复可保存为成果，也可在候选的“历史与管理”中保存。'}
        </p>
      ))}
      <details className="results-candidates">
        <summary>候选 <span>{hasSnapshot ? candidates.length : '—'}</span></summary>
        <p className="results-note">这些回复由助手自动识别，保存后才进入上方成果列表。</p>
        {hasSnapshot && (candidates.length > 0 ? candidates.map(entry) : (
          <p className="results-empty">{status === 'ready' ? '没有匹配的候选。' : '上次读取时没有匹配的候选。'}</p>
        ))}
      </details>
    </section>
  );
}
