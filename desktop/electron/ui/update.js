// Polls the shell for the progress of the update the user accepted. Closing the window does not stop it.
const POLL_MS = 250;
const BYTES_PER_MB = 1048576;
const STAGES = ['download', 'verify', 'stopHost', 'backup', 'install', 'restart'];
const LABELS = {
  verify: '校验签名',
  stopHost: '停止后台服务',
  backup: '备份数据',
  install: '安装新版本',
  restart: '重新启动',
};
const MARKS = { done: '✓', active: '•', failed: '✕', pending: '' };
const TITLE_RUNNING = '正在更新到 ';
const TITLE_FAILED = '更新失败';
const TITLE_CANCELLED = '已取消更新';
const NOTE_PREPARING = '正在准备更新…';
const NOTE_CANCELLABLE = '下载期间可以取消，不会改动任何东西。关闭这个窗口不会中断更新。';
const NOTE_LOCKED =
  '后台服务已停止，更新必须完成或自动回退，所以不能再取消。关闭这个窗口不会中断更新。';
const NOTE_VERIFYING = '下载已完成，正在校验，已不能取消。';
const NOTE_RESTARTING = 'Dailybot 即将重新启动，并在启动页确认新版本。';
const NOTE_CANCELLED = '没有做任何改动，可以关闭这个窗口；从 Dailybot 应用菜单可再次更新。';
const NOTE_FAILED = '这个结果也会显示在 Dailybot 应用菜单中。';
const NOTE_CANCELLING = '正在取消，下载会在片刻内停止…';
const NOTE_CANCEL_REFUSED = '下载刚好完成，已开始校验，不能再取消。';
const UNREACHABLE = '无法读取更新进度';

const invoke = window.dailybotShell.invoke;
const byId = (id) => document.getElementById(id);
// The shell's answer to the last cancel press: 'accepted', 'refused' or null.
let cancelAnswer = null;

function megabytes(bytes) {
  return (bytes / BYTES_PER_MB).toFixed(1);
}

function downloadLabel(state) {
  if (state.total) {
    const percent = Math.min(100, Math.floor((state.received * 100) / state.total));
    return `下载更新（${megabytes(state.received)} / ${megabytes(state.total)} MB，${percent}%）`;
  }
  return `下载更新（已下载 ${megabytes(state.received)} MB）`;
}

function stepStatus(index, current, state) {
  if (index < current) return 'done';
  if (index > current) return 'pending';
  if (state.error) return 'failed';
  if (state.cancelled) return 'pending';
  return 'active';
}

function renderSteps(state) {
  const current = STAGES.indexOf(state.stage);
  const list = byId('steps');
  list.replaceChildren(
    ...STAGES.map((stage, index) => {
      const status = stepStatus(index, current, state);
      const item = document.createElement('li');
      item.className = status;
      const mark = document.createElement('span');
      mark.className = 'mark';
      mark.setAttribute('aria-hidden', 'true');
      mark.textContent = MARKS[status];
      const label = document.createElement('span');
      label.textContent = stage === 'download' ? downloadLabel(state) : LABELS[stage];
      item.append(mark, label);
      return item;
    }),
  );
}

function renderBar(state) {
  const bar = byId('bar');
  const fill = byId('fill');
  const determinate = state.stage === 'download' && Boolean(state.total) && !state.error;
  bar.classList.toggle('indeterminate', !determinate && !state.error && !state.cancelled);
  bar.classList.toggle('failed', Boolean(state.error));
  if (determinate) {
    const percent = Math.min(100, Math.floor((state.received * 100) / state.total));
    fill.style.width = `${percent}%`;
    bar.setAttribute('aria-valuenow', String(percent));
  } else {
    fill.style.width = state.error ? '100%' : '';
    bar.removeAttribute('aria-valuenow');
  }
}

function note(state) {
  if (state.error) return NOTE_FAILED;
  if (state.cancelled) return NOTE_CANCELLED;
  if (cancelAnswer === 'accepted') return NOTE_CANCELLING;
  if (cancelAnswer === 'refused' && state.stage === 'verify') return NOTE_CANCEL_REFUSED;
  // 'prepare' is not a listed step: every step stays pending, and a failure there marks none of them.
  if (state.stage === 'prepare') return NOTE_PREPARING;
  if (state.stage === 'download') return NOTE_CANCELLABLE;
  if (state.stage === 'verify') return NOTE_VERIFYING;
  if (state.stage === 'restart') return NOTE_RESTARTING;
  return NOTE_LOCKED;
}

function render(state) {
  if (!state) return;
  // The window lives on between updates in one run; a finished one must not colour the next.
  if (state.cancelled || state.error) cancelAnswer = null;
  byId('title').textContent = state.error
    ? TITLE_FAILED
    : state.cancelled
      ? TITLE_CANCELLED
      : `${TITLE_RUNNING}${state.version}`;
  renderBar(state);
  renderSteps(state);
  const error = byId('error');
  error.textContent = state.error ?? '';
  error.hidden = !state.error;
  byId('note').textContent = note(state);
  byId('cancel').hidden =
    !state.cancellable || Boolean(state.error) || state.cancelled || cancelAnswer === 'accepted';
}

async function poll() {
  try {
    render(await invoke('update_progress'));
  } catch (error) {
    byId('note').textContent = `${UNREACHABLE}：${error}`;
  }
  setTimeout(poll, POLL_MS);
}

byId('cancel').addEventListener('click', async () => {
  byId('cancel').disabled = true;
  try {
    cancelAnswer = (await invoke('cancel_update')) ? 'accepted' : 'refused';
  } catch (error) {
    byId('note').textContent = `${UNREACHABLE}：${error}`;
  } finally {
    byId('cancel').disabled = false;
  }
});

poll();
