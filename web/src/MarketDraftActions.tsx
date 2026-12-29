import { useLayoutEffect, useRef, useState } from 'react';
import type { AppSource, AppSourceReceipt } from '../../src/contracts/app-source';
import { readCheckKind, type ReadCheck } from '../../src/contracts/read-check';
import { validAppReadUrl } from '../../src/contracts/work-link';
import { api, ApiError } from './api';
import { linkLabel, readLabel } from './app-read';
import { SettingsButton } from './SettingsButton';
import { ReadLink } from './TaskSteps';

type Props = {
  botId: string;
  appId: string;
  source?: AppSource;
  receipt: AppSourceReceipt;
  disabled: boolean;
  hasDraft: boolean;
  onPrepare?: () => void;
  onReload: (intent?: 'reconnect') => void;
};
const labels = { doc: '试读正文', sheet: '试读表目录', messages: '试读群消息', issues: '试读 Issue' };
const empty = { doc: '正文为空', sheet: '未找到工作表', messages: '暂无可见群消息', issues: '未找到 Issue' };
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

/** Keyed by the selected resource. Switching or leaving cannot reuse a late answer, even on A → B → A. */
export function MarketDraftActions({ botId, appId, source, receipt, disabled, hasDraft, onPrepare, onReload }: Props) {
  const inflight = useRef<AbortController | null>(null);
  const controls = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(false);
  const [check, setCheck] = useState<ReadCheck>();
  const [error, setError] = useState<Error>();
  const kind = source && readCheckKind(source.connectorId, source.resource, receipt.wecomPage);
  useLayoutEffect(() => () => {
    inflight.current?.abort();
    inflight.current = null;
  }, []);
  useLayoutEffect(() => {
    if (!check && !error) return;
    const actions = controls.current;
    const pane = actions?.closest('.settings-pane')?.getBoundingClientRect();
    if (!actions || !pane) return;
    // Make feedback visible when a button was near the bottom, without pulling someone back after scrolling away.
    const rect = actions.getBoundingClientRect();
    if (rect.bottom > pane.top && rect.top < pane.bottom) {
      actions.closest('.market-access')?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    }
  }, [check, error]);

  async function testRead() {
    if (!source || !kind || disabled || inflight.current) return;
    const request = new AbortController();
    inflight.current = request;
    setLoading(true);
    setCheck(undefined);
    setError(undefined);
    try {
      const result = await api<ReadCheck>(`/api/bots/${encodeURIComponent(botId)}/connectors/read-check`,
        source, 'POST', request.signal);
      if (request === inflight.current) setCheck(result);
    } catch (reason) {
      if (request === inflight.current) {
        setError(reason instanceof ApiError ? reason : new Error('无法连接本机服务，请稍后再试。'));
      }
    } finally {
      if (request === inflight.current) {
        inflight.current = null;
        setLoading(false);
      }
    }
  }

  const status = error instanceof ApiError && error.status;
  const reload = status === 401 || status === 409;
  const proof = check?.proof;
  const url = proof?.status === 'read' && validAppReadUrl(proof.url, source, receipt) ? proof.url : undefined;
  return (
    <>
      <div className="market-draft-actions" ref={controls}>
        {kind && (reload
          ? <SettingsButton disabled={disabled} onClick={() => {
              setError(undefined);
              onReload(status === 401 ? 'reconnect' : undefined);
            }}>
              {status === 401 ? '重新连接' : '刷新授权'}
            </SettingsButton>
          : <SettingsButton busy={loading} disabled={disabled} onClick={() => void testRead()}
              title="读取所选资料以核对权限，不调用模型">
              {loading ? '正在试读…' : check || error ? '再次试读' : labels[kind]}
            </SettingsButton>)}
        {onPrepare && <SettingsButton className="primary" data-market-prepare={appId}
          disabled={disabled || !source || loading || reload} onClick={onPrepare}>
          {hasDraft ? '附到草稿' : '起草任务'}
        </SettingsButton>}
      </div>
      {error && <div className="market-read-check" role="alert">{error.message}</div>}
      {check && kind && proof && (
        <div className="market-read-check" role="status" data-read={proof.status}>
          <time dateTime={check.checkedAt}>{clock.format(new Date(check.checkedAt))}</time>
          <span>{proof.status === 'empty' ? `查询成功 · ${empty[kind]}`
            : proof.status === 'failed' ? '未读到正文，请检查原文或重试' : readLabel(proof)}</span>
          {url && <ReadLink link={{ url, label: linkLabel(url) }}/>}
        </div>
      )}
    </>
  );
}
