// The update prompt: shows what the shell found and sends back the answer. Closing the window counts as "稍后".
const SUB_STOPS = '更新时后台服务会短暂停止';

const invoke = window.__TAURI__.core.invoke;
const byId = (id) => document.getElementById(id);

function item(highlight) {
  const li = document.createElement('li');
  const title = document.createElement('strong');
  title.textContent = highlight.summary ? `${highlight.title}。` : highlight.title;
  li.append(title, highlight.summary);
  return li;
}

function render(info) {
  byId('title').textContent = `Dailybot ${info.version} 可以更新`;
  byId('sub').textContent = `当前 ${info.current} · ${SUB_STOPS}`;
  // The release always writes at least one line; notes in an older shape have none, and then the list is left out.
  byId('notes-heading').hidden = !info.highlights.length;
  byId('highlights').replaceChildren(...info.highlights.map(item));
  byId('more').hidden = !info.changesUrl;
  byId('failed').hidden = !info.failedBefore;
  const tasks = byId('tasks');
  tasks.hidden = !info.activeTasks;
  if (info.activeTasks) tasks.textContent = `正在运行的 ${info.activeTasks} 个任务会在重启后从原处继续。`;
}

function answer(accept) {
  void invoke('answer_update_prompt', { accept });
}

byId('now').addEventListener('click', () => answer(true));
byId('later').addEventListener('click', () => answer(false));
byId('more').addEventListener('click', () => void invoke('open_update_notes'));
// Like a macOS default button: Return updates and Escape is "稍后", without parking the focus ring on a button.
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') answer(false);
  if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) answer(true);
});

invoke('update_prompt').then((info) => {
  if (info) render(info);
});
