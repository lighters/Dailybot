import { useEffect, useId, useRef, useState } from 'react';
import { ModelConnectionStatus } from './ModelConnectionStatus';
import { SettingsButton } from './SettingsButton';
import { SettingsGroup, SettingsNotice, SettingsRow } from './SettingsGroup';
import { api, type FreeModelStatus } from './api';

const PRIVACY = '启用后，使用企业模型的对话和所选资料会经过企业授权服务，发送至企业配置的模型服务。';
const DIRECT_PRIVACY = '使用企业模型的对话和所选资料将直接发送至企业配置的模型服务。';
const FIXED_NOTICE = '当前为临时固定码模式，不提供动态撤销或到期验证。';
const ROUTING = '你自行配置的模型优先；没有可用的自配模型时，才使用企业模型。';
const STATUS = { disconnected: '未启用', connected: '已启用', needs_reauth: '授权已失效' };

export function EnterpriseModel({ state, onChanged }: {
  state: FreeModelStatus & { mode?: 'gateway' | 'fixed' };
  onChanged: (connected?: boolean) => void;
}) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const helpId = useId();
  const active = useRef(false);
  const operation = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; operation.current?.abort(); };
  }, []);
  async function change(disconnect = false) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const controller = new AbortController();
      operation.current = controller;
      await api('/api/models/enterprise', disconnect ? undefined : { code: code.trim() },
        disconnect ? 'DELETE' : 'POST', controller.signal);
      if (!active.current || controller.signal.aborted) return;
      setCode('');
      onChanged(!disconnect);
    } catch (failure) {
      if (active.current) setError(failure instanceof Error ? failure.message : '企业授权未完成，请重试。');
    } finally {
      if (active.current) setBusy(false);
    }
  }
  return (
    <SettingsGroup title="企业授权" padded>
      <SettingsRow className="model-service-heading" title="企业模型">
        <ModelConnectionStatus
          status={state.available ? state.status : 'unconfigured'}
          label={state.available ? STATUS[state.status] : '未配置'}
        />
      </SettingsRow>
      {!state.available ? <p className="settings-note">企业模型连接未配置，你仍可添加自己的模型服务。</p> : <>
        <p id={helpId} className="details-caption">{state.mode === 'fixed' ? DIRECT_PRIVACY : PRIVACY}</p>
        {state.mode === 'fixed' && <p className="settings-note">{FIXED_NOTICE}</p>}
        {state.status !== 'connected' ? <form className="api-key-form connector-form" onSubmit={event => {
          event.preventDefault();
          void change();
        }}>
          <label>
            企业授权码
            <input
              type="password" autoComplete="off" placeholder="粘贴管理员提供的授权码"
              aria-describedby={helpId} value={code} disabled={busy}
              onChange={event => { setCode(event.target.value); setError(''); }}
            />
          </label>
          <SettingsButton type="submit" className="primary" disabled={busy || !code.trim()}>
            {busy ? '正在验证…' : '验证并启用'}
          </SettingsButton>
        </form> : <p className="settings-note">{ROUTING}</p>}
        {state.status !== 'disconnected' && <SettingsButton
          type="button" disabled={busy} onClick={() => void change(true)}
        >停用企业模型</SettingsButton>}
      </>}
      {error && <SettingsNotice error>{error}</SettingsNotice>}
    </SettingsGroup>
  );
}
