import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ModelConnectionStatus } from './ModelConnectionStatus';
import { SettingsButton } from './SettingsButton';
import { SettingsNotice, SettingsRow } from './SettingsGroup';
import type { ConnectionInfo, ModelState } from './ModelPanel';

const DEFAULT_BASE_URL = 'http://127.0.0.1:3425/v1';
const PRIVACY_NOTICE = '先启动这台电脑上的 Magpie；对话和资料会交给 Magpie，再转发至其中配置的模型服务。'
  + '不会读取 Magpie 或其他应用的凭据。';
const CHECK_NOTICE = '只检查服务与模型目录，不测试模型回复。';
const CANCEL_NOTICE = '已取消检查；如果连接此前已经保存，取消不会撤销保存。';
const OPERATION_ERROR = 'Magpie 操作未完成，请检查本机服务、地址与网关密钥后重试；'
  + '连接状态以已保存的结果为准。';

type Props = {
  connection: ConnectionInfo;
  magpie?: ModelState['magpie'];
  busy: boolean;
  onBusyChanged?: (busy: boolean) => void;
  onStateChanged?: (state: ModelState, connected?: boolean) => void;
};

export function MagpieConnection({ connection, magpie, busy, onBusyChanged, onStateChanged }: Props) {
  const [baseUrl, setBaseUrl] = useState(magpie?.baseUrl ?? DEFAULT_BASE_URL);
  const [key, setKey] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);
  const active = useRef(false);
  const running = useRef(false);
  const generation = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const releaseBusy = useRef<(() => void) | null>(null);
  const connected = connection.status === 'connected';
  const disabled = busy || pending;
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      generation.current += 1;
      controller.current?.abort();
      releaseBusy.current?.();
      releaseBusy.current = null;
    };
  }, []);

  async function run(url: string, body?: unknown, method = 'POST') {
    if (busy || running.current) return;
    running.current = true;
    const requestGeneration = ++generation.current;
    setPending(true);
    setError('');
    setNotice('');
    onBusyChanged?.(true);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      onBusyChanged?.(false);
    };
    releaseBusy.current = release;
    const operation = new AbortController();
    controller.current = operation;
    try {
      const response = await fetch(url, {
        method, credentials: 'same-origin', signal: operation.signal,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!response.ok) throw new Error(OPERATION_ERROR);
      const state = await response.json() as ModelState;
      if (!active.current || requestGeneration !== generation.current) return;
      setKey('');
      onStateChanged?.(state, url === '/api/models/magpie' && method === 'POST');
    } catch {
      if (active.current && requestGeneration === generation.current) {
        setError(OPERATION_ERROR);
      }
    } finally {
      if (controller.current === operation) {
        running.current = false;
        controller.current = null;
        if (active.current) setPending(false);
        releaseBusy.current = null;
      }
      release();
    }
  }

  function connect(event: FormEvent) {
    event.preventDefault();
    if (!baseUrl.trim()) return;
    const body = key ? { baseUrl: baseUrl.trim(), key } : { baseUrl: baseUrl.trim() };
    void run('/api/models/magpie', body);
  }

  function cancel() {
    generation.current += 1;
    controller.current?.abort();
    controller.current = null;
    running.current = false;
    setPending(false);
    releaseBusy.current?.();
    releaseBusy.current = null;
    setKey('');
    setError('');
    setNotice(pending ? CANCEL_NOTICE : '已清空网关密钥，尚未提交的连接不会保存。');
  }

  return (
    <li className="connection-row" aria-busy={pending}>
      <SettingsRow className="model-service-heading" title="Magpie">
        <ModelConnectionStatus status={connection.status} />
      </SettingsRow>
      <p className="small muted">{PRIVACY_NOTICE}</p>
      <p className="small muted">连接后请主动发送消息，不会自动重新回答之前的模拟消息。</p>
      {connected ? (
        <>
          <p className="small muted">{magpie?.baseUrl ?? DEFAULT_BASE_URL}</p>
          {magpie && <p className="small muted">目录中有 {magpie.modelCount} 个模型</p>}
          <div className="connection-actions">
            <SettingsButton type="button" disabled={disabled} onClick={() => void run('/api/models/magpie/refresh', {})}>
              刷新模型
            </SettingsButton>
            <SettingsButton
              type="button"
              disabled={disabled}
              onClick={() => void run('/api/models/connections/magpie', undefined, 'DELETE')}
            >
              断开
            </SettingsButton>
          </div>
          {magpie?.catalogError && <SettingsNotice error>{magpie.catalogError}</SettingsNotice>}
          {error && <SettingsNotice error>{error}</SettingsNotice>}
        </>
      ) : (
        <form className="api-key-form connector-form" onSubmit={connect}>
          <label>
            Magpie 地址
            <input
              type="url"
              required
              autoComplete="off"
              spellCheck={false}
              value={baseUrl}
              disabled={disabled}
              onChange={event => setBaseUrl(event.target.value)}
            />
          </label>
          <label>
            网关密钥（可选）
            <input
              type="password"
              autoComplete="off"
              value={key}
              disabled={disabled}
              onChange={event => setKey(event.target.value)}
            />
          </label>
          <p className="small muted">留空使用 magpie-dailybot 本机应用标识。</p>
          <p className="small muted">{CHECK_NOTICE}</p>
          <div className="connection-actions">
            <SettingsButton type="submit" className="primary" busy={pending} disabled={disabled || !baseUrl.trim()}>检查并连接</SettingsButton>
            <SettingsButton type="button" onClick={cancel}>取消</SettingsButton>
          </div>
          {pending && <SettingsNotice>正在检查服务与模型目录…</SettingsNotice>}
          {notice && <SettingsNotice>{notice}</SettingsNotice>}
          {(error || magpie?.catalogError) && <SettingsNotice error>{error || magpie?.catalogError}</SettingsNotice>}
        </form>
      )}
    </li>
  );
}
