// fetch() rejects with a browser-specific message when the host cannot be reached.
const CONNECTION_ERRORS = [/^Failed to fetch$/u, /^Load failed$/u, /^NetworkError/u];
const CONNECTION_MESSAGE = '连接不到 Dailybot，请确认它在这台电脑上运行。';

export function isConnectionError(message: string): boolean {
  return CONNECTION_ERRORS.some(pattern => pattern.test(message));
}

type ErrorBannerProps = { message: string; onReconnect: () => void; onDismiss: () => void };

export function ErrorBanner({ message, onReconnect, onDismiss }: ErrorBannerProps) {
  const lost = isConnectionError(message);
  return (
    <div className="error-banner" role="alert">
      {lost ? CONNECTION_MESSAGE : message}
      {lost ? <button onClick={onReconnect}>重新连接</button> : <button onClick={onDismiss}>关闭</button>}
    </div>
  );
}
