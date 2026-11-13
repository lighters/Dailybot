const READ_FAILED = '无法读取版本，请关闭后重试';
const OPEN_FAILED = '无法打开下载页，请稍后重试';
const invoke = window.dailybotShell.invoke;
const byId = (id) => document.getElementById(id);

function showError(message) {
  const element = byId('error');
  element.textContent = message;
  element.hidden = !message;
}

async function refresh() {
  try {
    const channel = await invoke('update_channel');
    if (!channel || typeof channel.version !== 'string') throw new Error(READ_FAILED);
    byId('state').textContent = `当前版本：${channel.version}`;
    byId('download').disabled = false;
  } catch {
    byId('state').textContent = '版本暂时无法读取';
    showError(READ_FAILED);
  }
}

byId('download').addEventListener('click', async () => {
  const button = byId('download');
  button.disabled = true;
  showError('');
  try {
    await invoke('open_download');
  } catch {
    showError(OPEN_FAILED);
  } finally {
    button.disabled = false;
  }
});

refresh();
