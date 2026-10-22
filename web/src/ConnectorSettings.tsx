import { useCallback, useEffect, useState } from 'react';
import type { ConnectorCatalogEntry } from '../../src/connectors/framework/service';
import { api } from './api';
import { SearchSettings } from './SearchSettings';

const INTRO = '连接后，可以在每个助手的详情里选择它能用哪些内容，例如仓库、群、页面或邮箱文件夹。密钥只保存在这台电脑上，不会发给模型。';
const WRITE_NOTE = '助手要在这些应用里发送或新建内容时，都会先生成确认卡，你确认后才发送。';
const NEEDS_REAUTH = '密钥已失效或权限不足，请重新填写';

export function connectorStatus(entry: ConnectorCatalogEntry): { text: string; warn: boolean } {
  if (!entry.install) return { text: '未连接', warn: false };
  if (entry.install.status === 'needs_reauth') return { text: NEEDS_REAUTH, warn: true };
  return { text: `已连接 · ${entry.install.account.login}`, warn: false };
}

type ConnectorSettingsViewProps = {
  connectors: ConnectorCatalogEntry[];
  editing?: string;
  busy: boolean;
  error: string;
  onEdit: (id?: string) => void;
  onInstall: (id: string, fields: Record<string, string>) => void;
  onUninstall: (id: string) => void;
};

function TokenForm({ entry, busy, onCancel, onSubmit }: {
  entry: ConnectorCatalogEntry;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (fields: Record<string, string>) => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const ready = entry.fields.every(field => !field.required || values[field.key]?.trim());
  return (
    <form
      className="connector-form"
      onSubmit={event => {
        event.preventDefault();
        if (ready) onSubmit(values);
      }}
    >
      {entry.fields.map(field => (
        <label key={field.key}>
          <span>{field.label}</span>
          <input
            type={field.sensitive ? 'password' : 'text'}
            autoComplete="off"
            spellCheck={false}
            placeholder={field.placeholder}
            value={values[field.key] ?? ''}
            onChange={event => setValues({ ...values, [field.key]: event.target.value })}
          />
        </label>
      ))}
      <small>
        {entry.scopesHint}{' '}
        <a href={entry.tokenUrl} target="_blank" rel="noreferrer">去获取密钥</a>
      </small>
      <div className="connector-form-actions">
        <button type="button" className="settings-button" onClick={onCancel}>取消</button>
        <button type="submit" className="settings-button primary" disabled={!ready || busy}>
          {busy ? '正在验证…' : '验证并连接'}
        </button>
      </div>
    </form>
  );
}

export function ConnectorSettingsView(props: ConnectorSettingsViewProps) {
  const { connectors, editing, busy, error, onEdit, onInstall, onUninstall } = props;
  return (
    <section className="settings-group">
      <h3>工作应用</h3>
      <p className="settings-note">{INTRO}</p>
      <div className="settings-card">
        {connectors.map(entry => {
          const status = connectorStatus(entry);
          return (
            <div className="settings-row connector-row" key={entry.id}>
              <div className="settings-row-text">
                <strong>{entry.name}</strong>
                <small className={status.warn ? 'settings-warning' : undefined}>{status.text}</small>
              </div>
              {editing !== entry.id && (
                <div className="settings-row-control">
                  {entry.install && (
                    <button className="settings-button" disabled={busy} onClick={() => onUninstall(entry.id)}>断开</button>
                  )}
                  <button className="settings-button" disabled={busy} onClick={() => onEdit(entry.id)}>
                    {entry.install ? '重新填写' : '连接'}
                  </button>
                </div>
              )}
              {editing === entry.id && (
                <TokenForm
                  entry={entry}
                  busy={busy}
                  onCancel={() => onEdit(undefined)}
                  onSubmit={fields => onInstall(entry.id, fields)}
                />
              )}
            </div>
          );
        })}
      </div>
      <p className="settings-note">{WRITE_NOTE}</p>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

/** Settings → 连接. Tokens are typed here and sent once to the host; they never come back. */
export function ConnectorSettings() {
  const [connectors, setConnectors] = useState<ConnectorCatalogEntry[]>([]);
  const [editing, setEditing] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    try {
      setConnectors((await api<{ connectors: ConnectorCatalogEntry[] }>('/api/connectors')).connectors);
    } catch (e) {
      setError(`读取连接状态失败：${(e as Error).message}`);
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  // The form closes only after the host accepted the token, so a rejected token stays editable.
  async function run(action: () => Promise<unknown>, done?: () => void) {
    setBusy(true);
    setError('');
    try {
      await action();
      done?.();
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
    <ConnectorSettingsView
      connectors={connectors}
      editing={editing}
      busy={busy}
      error={error}
      onEdit={setEditing}
      onInstall={(id, fields) => void run(() => api(`/api/connectors/${id}/install`, { fields }), () => setEditing(undefined))}
      onUninstall={id => void run(() => api(`/api/connectors/${id}`, undefined, 'DELETE'))}
    />
    <SearchSettings />
    </>
  );
}
