import './details.css';

const CONNECT_COPY = '连接任意模型账号后获得真实回复，Dailybot 会自动选用合适的模型；也可以先体验模拟模式。';
const CONNECTED_COPY = '已连接模型，Dailybot 会为每个任务自动选用合适的模型。';

type OnboardingProps = { connected?: boolean; onCreate: () => void; onConnect: () => void; onDismiss: () => void };

// `connected` is undefined until /api/status answers, so the intro stays neutral instead of guessing.
export function Onboarding({ connected, onCreate, onConnect, onDismiss }: OnboardingProps) {
  const simulation = connected === false;
  return (
    <div className="modal-backdrop onboarding-backdrop">
      <section
        className="onboarding-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        onKeyDown={e => {
          if (e.key === 'Escape') onDismiss();
        }}
      >
        <button className="onboarding-close" onClick={onDismiss} aria-label="关闭入门介绍">
          ×
        </button>
        <div className="onboarding-mark" aria-hidden="true">
          ✳
        </div>
        <p className="onboarding-eyebrow">欢迎使用 Dailybot</p>
        <h1 id="onboarding-title">把日常工作交给你的助手</h1>
        <p className="onboarding-intro">从一个小任务开始，让每位助手有明确的职责。</p>
        <ol className="onboarding-steps">
          <li>
            <span className="onboarding-number">1</span>
            <div>
              <strong>选择你的助手</strong>
              <p>使用现有 Dailybot，或创建一位专属助手。</p>
              <button onClick={onCreate}>
                创建助手 <span aria-hidden="true">↗</span>
              </button>
            </div>
          </li>
          <li>
            <span className="onboarding-number">2</span>
            <div>
              <strong>连接模型</strong>
              {simulation && <span className="onboarding-status">未连接 · 当前是模拟模式</span>}
              <p>{connected ? CONNECTED_COPY : CONNECT_COPY}</p>
              <button onClick={onConnect}>
                模型设置 <span aria-hidden="true">↗</span>
              </button>
            </div>
          </li>
          <li>
            <span className="onboarding-number">3</span>
            <div>
              <strong>开始第一件事</strong>
              <p>在聊天框描述目标，在右侧查看执行进展。</p>
            </div>
          </li>
        </ol>
        {simulation ? (
          <button className="onboarding-start" autoFocus onClick={onConnect}>
            连接模型 <span aria-hidden="true">→</span>
          </button>
        ) : (
          <button className="onboarding-start" autoFocus onClick={onDismiss}>
            进入工作台 <span aria-hidden="true">→</span>
          </button>
        )}
        <button className="onboarding-skip" onClick={onDismiss}>
          {simulation ? '先用模拟模式进入工作台' : '跳过介绍'}
        </button>
        <p className="onboarding-footnote">跳过不会更改当前模型连接。模拟输出会明确标注。</p>
      </section>
    </div>
  );
}
