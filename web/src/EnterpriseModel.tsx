import { useId, useState } from 'react';
import { api, type FreeModelStatus } from './api';

const PRIVACY = '启用后，使用企业模型的对话和所选资料会经过企业授权服务，发送至企业配置的模型服务。';
const ROUTING = '你自行配置的模型优先；没有可用的自配模型时，才使用企业模型。';
const STATUS = { disconnected: '未启用', connected: '已启用', needs_reauth: '授权已失效' };

export function EnterpriseModel({ state, onChanged }: {
  state: FreeModelStatus;
  onChanged: () => void;
}) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const helpId = useId();
  async function change(disconnect = false) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api('/api/models/enterprise', disconnect ? undefined : { code: code.trim() }, disconnect ? 'DELETE' : 'POST');
      setCode('');
      onChanged();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '企业授权未完成，请重试。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="settings-group">
      <h3>企业授权</h3>
      <div className="settings-card settings-card-padded">
        <div className="connection-row-heading">
          <strong>企业模型</strong>
          <span className="settings-state">{state.available ? STATUS[state.status] : '尚未开放'}</span>
        </div>
        {!state.available ? <p className="settings-note">授权服务尚未开放，你仍可添加自己的模型服务。</p> : <>
          <p id={helpId} className="details-caption">{PRIVACY}</p>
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
            <button type="submit" className="settings-button" disabled={busy || !code.trim()}>
              {busy ? '正在验证…' : '验证并启用'}
            </button>
          </form> : <p className="settings-note">{ROUTING}</p>}
          {state.status !== 'disconnected' && <button
            type="button" className="settings-button" disabled={busy} onClick={() => void change(true)}
          >停用企业模型</button>}
        </>}
        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </section>
  );
}
