import { useCallback, useEffect, useRef, useState } from 'react';
import type { Deliverable } from '../../src/contracts/deliverable';
import type { ActionProposal } from '../../src/contracts/domain';
import type { PageFacts } from '../../src/contracts/page-facts';
import type { PracticeChange, ResultPractice as Practice } from '../../src/contracts/result-practice';
import { api, ApiError } from './api';
import { coalesced, subscribeProductEvents } from './events';
import { ProposalCard } from './ProposalCard';
import { newRequestId } from './request-id';
import { SettingsButton } from './SettingsButton';
import './result-practice.css';

export function ResultPractice({ result, facts }: { result: Deliverable; facts: Partial<PageFacts> }) {
  if (result.groupId || result.excluded || result.truncated || facts.simulated !== false || facts.truncated) return null;
  return <PracticePanel key={result.id} result={result} />;
}

function PracticePanel({ result }: { result: Deliverable }) {
  const { botId, taskId, version } = result;
  const path = `/api/deliverables/${encodeURIComponent(result.id)}/practice`;
  const [state, setState] = useState<Practice>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const preview = useRef<HTMLDivElement>(null);

  const read = useCallback(async () => {
    const token = ++sequence.current;
    try {
      const current = await api<Practice>(path);
      if (token !== sequence.current) return;
      setState(current);
      setError('');
    } catch (e) {
      if (token !== sequence.current) return;
      setState(undefined);
      if (!(e instanceof ApiError && [403, 404].includes(e.status))) setError('未能核实采用记录。');
    }
  }, [path]);

  useEffect(() => {
    let active = true;
    let disconnected = false;
    void read();
    const refresh = coalesced(async () => { if (active) await read(); });
    const unsubscribe = subscribeProductEvents({
      onEvents(events) {
        if (events.some(e => e.botId === botId && (
          e.type === 'message.recalled' || e.type === 'bot.updated' || e.type === 'proposal.updated'
          || (e.type === 'task.updated' && (e.data.deliverableId || e.taskId === taskId))
        ))) refresh();
      },
      onReset: refresh,
      onConnection(connected) {
        if (connected && disconnected) refresh();
        disconnected = !connected;
      },
    });
    return () => {
      active = false;
      sequence.current++;
      unsubscribe();
    };
  }, [botId, taskId, read]);

  async function change(action: PracticeChange['action']) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const next = await api<Practice>(path, { action, version });
      sequence.current++;
      setState(next);
      if (action === 'draft') requestAnimationFrame(() => preview.current?.querySelector<HTMLElement>('.proposal-card')?.focus());
    } catch (e) {
      sequence.current++;
      setState(undefined);
      setError(e instanceof ApiError ? e.message : '未能确认操作结果，请重新核实。');
    } finally {
      setBusy(false);
    }
  }

  async function settle(id: string, action: 'confirm' | 'dismiss') {
    setBusy(true);
    try {
      const body = action === 'confirm' ? { requestId: newRequestId() } : {};
      const proposal = await api<ActionProposal>(`/api/proposals/${encodeURIComponent(id)}/${action}`, body);
      sequence.current++;
      setState(previous => previous && { ...previous, proposal });
    } finally {
      setBusy(false);
    }
  }

  if (error) return (
    <div className="task-artifact-actions">
      <span role="alert">{error}</span>
      <SettingsButton type="button" onClick={() => void read()}>重新核实</SettingsButton>
    </div>
  );
  if (!state?.eligible) return null;
  const { adopted, suggestion, proposal } = state;
  return (
    <section className="result-practice" aria-label="成果采用与技能" aria-busy={busy}>
      <div className="task-artifact-actions">
        <span className="results-note" role="status">
          {adopted ? '已采用这份成果' : '实际使用过这份成果？'}
        </span>
        <SettingsButton type="button" disabled={busy} onClick={() => void change(adopted ? 'undo' : 'adopt')}>
          {adopted ? '撤销采用' : '标记已采用'}
        </SettingsButton>
      </div>
      {suggestion && (
        <div className="task-artifact-actions">
          <span>你连续采用了两份同格式成果。可以预览并保存“{suggestion}”的做法，不带入原文。</span>
          <SettingsButton className="primary" type="button" disabled={busy} onClick={() => void change('draft')}>
            保存做法
          </SettingsButton>
        </div>
      )}
      {proposal && (
        <div ref={preview}>
          <ProposalCard key={proposal.proposalId} proposal={proposal} busy={busy}
            onConfirm={id => settle(id, 'confirm')} onDismiss={id => settle(id, 'dismiss')} />
        </div>
      )}
    </section>
  );
}
