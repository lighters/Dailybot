// The token is only ever sent to the shell; the page learns nothing but whether one is set.
const CONFIGURED = '已设置';
const NOT_CONFIGURED = '未设置';
const READ_FAILED = '无法读取令牌状态';
const EMPTY_TOKEN = '请先粘贴令牌';

const invoke = window.__TAURI__.core.invoke;
const byId = (id) => document.getElementById(id);

function render(configured) {
  byId('state').textContent = `令牌状态：${configured ? CONFIGURED : NOT_CONFIGURED}`;
  byId('clear').hidden = !configured;
}

function showError(message) {
  const element = byId('error');
  element.textContent = message ?? '';
  element.hidden = !message;
}

async function refresh() {
  try {
    render(await invoke('token_configured'));
  } catch (error) {
    showError(`${READ_FAILED}：${error}`);
  }
}

byId('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = byId('token');
  if (!input.value.trim()) {
    showError(EMPTY_TOKEN);
    return;
  }
  try {
    showError('');
    render(await invoke('save_token', { token: input.value }));
  } catch (error) {
    showError(String(error));
  } finally {
    input.value = '';
  }
});

byId('clear').addEventListener('click', async () => {
  try {
    showError('');
    render(await invoke('clear_token'));
  } catch (error) {
    showError(String(error));
  }
});

refresh();
