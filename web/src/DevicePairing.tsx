import { useEffect, useState, type ReactNode } from 'react';
import { api } from './api';
import { startEventsAfter } from './events';
import './pairing.css';

export default function DevicePairing({ children }: { children: ReactNode }) {
  const [paired, setPaired] = useState<boolean>();
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function check() {
    try {
      type Status = { paired: boolean; localAuthorization: boolean; requiresPairing: boolean; eventCursor?: number };
      const status = await api<Status>('/api/devices/status');
      if (status.paired) startEventsAfter(status.eventCursor);
      if (!status.paired && status.localAuthorization && status.requiresPairing) {
        await api('/api/devices/invite', {});
        setPaired(true);
      } else setPaired(status.paired);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }
  useEffect(() => {
    void check();
  }, []);
  if (paired) return children;
  return (
    <main className="pairing-screen">
      <section className="pairing-card" aria-labelledby="pairing-title">
        <div className="pairing-symbol" aria-hidden="true">
          <svg viewBox="0 0 32 32" fill="none">
            <rect x="5" y="8" width="22" height="18" rx="7" stroke="currentColor" strokeWidth="1.7" />
            <path d="M16 4v4M12 19h8M3 15v4m26-4v4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            <circle cx="11.5" cy="14" r="1.3" fill="currentColor" />
            <circle cx="20.5" cy="14" r="1.3" fill="currentColor" />
          </svg>
        </div>
        <span className="pairing-brand">Dailybot</span>
        <h1 id="pairing-title">让你的 Bot，随手可用</h1>
        {paired === undefined ? (
          <div className="pairing-connection">
            <p role="status">
              <span className="pairing-spinner" aria-hidden="true" />
              正在检查设备连接…
            </p>
            {error && (
              <>
                <p className="pairing-error" role="alert">
                  {error}
                </p>
                <button className="pairing-submit" onClick={() => void check()}>
                  重新连接
                </button>
              </>
            )}
          </div>
        ) : (
          <>
            <p className="pairing-copy">
              连接宿主电脑，继续同一段对话。
              <br />
              Bot、资料和任务都会在这里。
            </p>
            <form
              className="pairing-form"
              aria-busy={busy}
              onSubmit={async event => {
                event.preventDefault();
                setBusy(true);
                setError('');
                try {
                  await api('/api/devices/pair', { secret });
                  setSecret('');
                  await check();
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <label htmlFor="device-secret">设备配对码</label>
              <input
                id="device-secret"
                type="password"
                value={secret}
                onChange={event => setSecret(event.target.value)}
                autoComplete="off"
                required
                placeholder="粘贴电脑上显示的配对码"
                aria-invalid={!!error}
                aria-describedby={error ? 'pairing-error pairing-hint' : 'pairing-hint'}
                disabled={busy}
              />
              <p id="pairing-hint" className="pairing-hint">
                在电脑的 Computer 面板中获取配对码。
              </p>
              {error && (
                <p id="pairing-error" className="pairing-error" role="alert">
                  {error}
                </p>
              )}
              <button className="pairing-submit" disabled={busy || !secret} type="submit">
                {busy && <span className="pairing-spinner" aria-hidden="true" />}
                {busy ? '正在连接…' : '连接此设备'}
                {!busy && <span aria-hidden="true">↗</span>}
              </button>
            </form>
            <p className="pairing-footnote">同一可信 Wi-Fi · 配对保留 90 天</p>
          </>
        )}
      </section>
    </main>
  );
}
