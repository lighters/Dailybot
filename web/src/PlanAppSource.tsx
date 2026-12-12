import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { sameAppSource, type AppSource, type AppSourceReceipt } from '../../src/contracts/app-source';
import { appChoices, grantedChoices, type AppChoice } from './app-source-picker';
import { loadCatalog } from './connector-catalog';
import { Icon } from './icons';
import { useMarketRevision } from './market-changes';
import { escapeField } from './modal';
import { settingsHash } from './settings-hash';
import './plan-app-source.css';

type Props = {
  botId: string;
  disabled: boolean;
  value?: AppSource;
  receipt?: AppSourceReceipt;
  inherited: boolean;
  canManage: boolean;
  open: boolean;
  onOpen: (value: boolean) => void;
  onChange: (value: AppSource | undefined) => void;
};

export function planSourceLabel(value: AppSource, receipt?: AppSourceReceipt) {
  return receipt ? `${receipt.service} · ${receipt.title}` : `${value.connectorId} · ${value.resource}`;
}

/** Select from this assistant's grants. The saved account revision is never silently replaced, even for the same title. */
export function PlanAppSource(props: Props) {
  const { botId, disabled, value, receipt, inherited, canManage, open, onOpen, onChange } = props;
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<AppChoice[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const revision = useMarketRevision('source');
  const read = open || !!value;
  const box = useRef<HTMLFieldSetElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const previous = useRef(open);
  useEffect(() => {
    if (!read) return;
    let live = true;
    setFailed(false);
    setItems(undefined);
    void loadCatalog(botId).then(catalog => {
      if (live) setItems(appChoices(catalog).filter(item => item.source));
    }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [botId, read, revision, attempt]);
  useLayoutEffect(() => {
    if (open) {
      box.current?.querySelector('input')?.focus({ preventScroll: true });
      box.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    } else if (previous.current) trigger.current?.focus();
    previous.current = open;
  }, [open]);
  const chosen = value && items?.find(item => sameAppSource(item.source, value));
  const matching = grantedChoices(items ?? [], query);
  const label = chosen ? `${chosen.app} · ${chosen.title}` : value && planSourceLabel(value, receipt);
  function finish() {
    setQuery('');
    onOpen(false);
  }
  function choose(next: AppSource) {
    onChange(next);
    finish();
  }
  return (
    <fieldset className="plan-app" ref={box} disabled={disabled} onKeyDown={event => {
      if (open) escapeField(event, finish);
    }}>
      <legend>应用资料</legend>
      {!open && <div className="plan-app-row">
        <span>
          {value ? <><Icon name="link"/>每次只读 · <bdi>{label}</bdi></> : '使用助手的常规权限'}
        </span>
        {!inherited && (
          <button type="button" ref={trigger} onClick={() => onOpen(true)}>{value ? '更换资料' : '限定资料'}</button>
        )}
      </div>}
      {open && (
        <>
          <input
            type="search" placeholder="按应用或资料名搜索" aria-label="搜索计划可用的资料"
            autoComplete="off" value={query} onChange={e => setQuery(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }}
          />
          <div className="plan-app-list" role="group" aria-label="选择计划每次只读的资料">
            {matching.map(item => (
              <button key={JSON.stringify(item.source)} type="button"
                aria-pressed={sameAppSource(item.source, value)} onClick={() => choose(item.source)}>
                <span className="app-mark" data-app={item.appId} aria-hidden="true"/>
                <span><bdi>{item.app}</bdi> · <bdi>{item.title}</bdi></span>
                <Icon name={sameAppSource(item.source, value) ? 'check' : 'forward'}/>
              </button>
            ))}
          </div>
          {items && !matching.length && <p>{query ? '找不到匹配的资料。' : '这个助手还没有获准读取的应用资料。'}</p>}
        </>
      )}
      {failed ? <p role="alert">暂时无法核对授权。<button type="button" onClick={() => setAttempt(n => n + 1)}>重新读取</button></p>
        : read && !items ? <p role="status">正在核对应用授权…</p>
          : value && !chosen && <p role="alert">原账号或授权已变化，请检查授权{!inherited && '或重新选择资料'}。</p>}
      {!open && value && <p>
        {inherited && '沿用来源成果的限定。'}每次运行前都会核对授权，失效时暂停计划。不会读取其他应用或发消息。
      </p>}
      {canManage && (open || (value && items && !chosen)) &&
        <a href={settingsHash('connections')}>在插件市场调整授权</a>}
      {open && <div className="plan-app-actions">
        {value && <button type="button" onClick={() => { onChange(undefined); finish(); }}>恢复助手常规权限</button>}
        <button type="button" onClick={finish}>收起</button>
      </div>}
    </fieldset>
  );
}
