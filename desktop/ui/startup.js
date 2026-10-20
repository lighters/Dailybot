// Polls the shell for the startup state; the shell navigates the window away once the host is healthy.
const POLL_MS = 500;
const TITLES = {
  starting: '正在启动 Dailybot',
  failed: 'Dailybot 没有启动',
  blocked: '无法从这里打开 Dailybot',
  updating: '正在更新 Dailybot',
  ready: '正在打开 Dailybot',
};
const LOGS_PREFIX = '日志目录：';
const UNREACHABLE = '无法读取启动状态';

const invoke = window.__TAURI__.core.invoke;
const byId = (id) => document.getElementById(id);

function show(id, text) {
  const element = byId(id);
  element.textContent = text ?? '';
  element.hidden = !text;
}

function render(state) {
  byId('title').textContent = TITLES[state.phase] ?? TITLES.starting;
  // An update in progress uses the same bar as the update window.
  byId('spinner').hidden = ['failed', 'blocked', 'updating'].includes(state.phase);
  byId('bar').hidden = state.phase !== 'updating';
  show('message', state.message);
  show('error', state.error);
  show('logs', state.logDir ? `${LOGS_PREFIX}${state.logDir}` : '');
  byId('retry').hidden = state.phase !== 'failed';
}

async function poll() {
  try {
    render(await invoke('host_state'));
  } catch (error) {
    render({ phase: 'failed', error: `${UNREACHABLE}：${error}` });
  }
  setTimeout(poll, POLL_MS);
}

byId('retry').addEventListener('click', async () => {
  render({ phase: 'starting' });
  await invoke('retry_startup');
});

poll();
