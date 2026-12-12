import { useMemo } from 'react';
import { compareResultLines } from './result-diff';

const MAX_VISIBLE_CHANGES = 200;

export function ResultChanges({ before, after, periods = false }: { before: string; after: string; periods?: boolean }) {
  const changes = useMemo(() => compareResultLines(before, after).filter(line => line.kind !== 'same'), [before, after]);
  return (
    <section className="result-diff" aria-label={periods ? '两期文字变化' : '版本文字变化'}>
      <h4>文字变化</h4>
      <p>{periods ? '从上期交付到本次所选版本，逐行比较。' : '从所选对比版本到当前版逐行比较。'}文字差异不代表结论已核验。</p>
      {changes.length === 0 && <p>没有文字变化。</p>}
      {changes.slice(0, MAX_VISIBLE_CHANGES).map((line, index) => (
        <div className={`result-diff-line ${line.kind}`} key={index}>
          <span>{line.kind === 'added' ? '新增' : '移除'}</span><pre>{line.text || '（空行）'}</pre>
        </div>
      ))}
      {changes.length > MAX_VISIBLE_CHANGES && <p>仅展示前 {MAX_VISIBLE_CHANGES} 行变化，请打开对应版本核对全文。</p>}
    </section>
  );
}
