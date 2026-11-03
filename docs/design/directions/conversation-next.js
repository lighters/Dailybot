const $ = selector => document.querySelector(selector);
const escapeText = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const paths = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrow: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  grid: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/>'
    + '<rect x="4" y="14" width="6" height="6" rx="1"/><path d="M17 13v8m-4-4h8"/>',
  page: '<path d="M5 2h10l4 4v16H5zM14 2v5h5"/><path d="M8 17v2m4-6v6m4-9v9"/>',
  file: '<path d="M6 2h8l4 4v16H6zM14 2v5h4M9 12h6M9 16h6"/>',
  share: '<path d="M7 9H4v12h16V9h-3M12 16V2m-5 5 5-5 5 5"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[name] || paths.file}</svg>`;
const conversations = {
  daily: { name: 'Daily', title: 'Daily', color: 'amber' },
  meeting: { name: '会议助手', title: '会议助手', color: 'orange' },
  research: { name: '研究助手', title: '研究助手', color: 'blue' },
  group: { name: '项目周会群', title: '项目周会 · Daily、会议助手、研究助手', color: 'mint' },
};
function initialDocuments() {
  return {
    report: { id: 'report', title: '四项目汇报 · 本周例会', owner: 'group', snapshots: [
      { version: 1, risk: true, concise: false, request: '' },
    ] },
    notes: { id: 'notes', title: '例会议程 · 下次讨论', owner: 'meeting', snapshots: [
      { version: 1, risk: true, concise: false, request: '' },
    ] },
  };
}
function initialMessages() {
  return {
    group: [
      { role: 'user', text: '把四个项目的进展汇总成一页报告。先讲结论，再列行动项，没确认的地方保留待核。' },
      { role: 'assistant', author: 'Daily', text: '整理好了。报告里分开列出了本期进展、下周安排和需要确认的事项。' },
      { role: 'assistant', author: 'Daily', text: '你可以打开这份报告查看，也可以接着告诉我需要改哪里。', page: 'report' },
      { role: 'page', doc: 'report', version: 1 },
    ],
    meeting: [
      { role: 'user', text: '准备一份下次例会的议程，留出讨论未决事项的时间。' },
      { role: 'assistant', author: '会议助手', text: '已整理成这份议程，会议时间与参会人仍需你确认。', page: 'notes' },
      { role: 'page', doc: 'notes', version: 1 },
    ],
    research: [
      { role: 'assistant', author: '研究助手', text: '把要核对的材料发给我。我会区分资料中的事实、建议和待核项。' },
    ],
    daily: [
      { role: 'assistant', author: 'Daily', text: '想推进哪件事？直接告诉我，或打开左边的项目周会群看已有报告。' },
    ],
  };
}
let docs = initialDocuments();
let messages = initialMessages();
const drafts = {};
const attached = {};
let chat = 'group';
let activeDocument = null;
let returnScroll = 0;
let returnFocus = null;
let toastTimer;
function latest(id) { return docs[id].snapshots.at(-1); }
function toast(text) {
  clearTimeout(toastTimer);
  $('#toast').textContent = text;
  $('#toast').hidden = false;
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 3200);
}
function groupMark() {
  return '<span class="group-avatar small"><i class="amber">//</i><i class="orange">//</i>'
    + '<i class="blue">//</i><i class="mint">M</i></span>';
}
function identity() {
  const c = conversations[chat];
  $('#identity').innerHTML = (chat === 'group' ? groupMark() : `<span class="avatar ${c.color}">//</span>`)
    + `<span id="chat-title">${c.title}</span>`;
  $('#identity').setAttribute('aria-label', chat === 'group' ? '群聊详情' : '助手详情');
  document.querySelectorAll('[data-chat]').forEach(button => {
    button.classList.toggle('selected', button.dataset.chat === chat);
    button.setAttribute('aria-current', button.dataset.chat === chat ? 'true' : 'false');
  });
  $('#prompt').placeholder = `给${c.name}发消息…`;
  $('#attachment').hidden = !attached[chat];
}
function summaryFor(id, snapshot) {
  if (id === 'notes') return snapshot.concise
    ? '先核对行动项，再讨论未决事项。会议时间待确认。'
    : '本次例会围绕行动项完成情况和待确认问题展开，先回顾，再决定下一步。具体时间与参会人待确认。';
  return snapshot.concise
    ? '四个项目按计划推进，两项期限仍待确认。'
    : '四个项目本期完成了核心准备工作。内容整理与资料迁移继续推进；两项交付期限尚未确认，需要负责人补充。';
}
function sections(id, snapshot) {
  return id === 'report'
    ? ['执行总览', '帮助中心', '资料迁移', '通知体验', '移动端适配', ...(snapshot.risk ? ['风险与待核'] : []), '下周行动']
    : ['会议目标', '讨论议程', ...(snapshot.risk ? ['风险与待核'] : []), '会前准备'];
}
function documentBody(id, snapshot) {
  const doc = docs[id];
  const headings = sections(id, snapshot);
  const toc = `<details class="contents" open><summary>On this page</summary>${headings.map((name, index) =>
    `<a href="#section-${id}-${index}">${name}</a>`).join('')}</details>`;
  const body = id === 'report'
    ? `<h2 id="section-${id}-0">执行总览</h2><p class="summary">${summaryFor(id, snapshot)}</p>
      <h2 id="section-${id}-1">帮助中心</h2><p>核心流程说明已完成初稿。下一步补齐配图，并核对示例与真实操作是否一致。</p>
      <h2 id="section-${id}-2">资料迁移</h2><p>已整理资料目录和版本清单；重复文件与缺失来源分别保留待核。</p>
      <h2 id="section-${id}-3">通知体验</h2><p>已梳理需要用户决定的场景，接下来核对通知点击后的返回位置。</p>
      <h2 id="section-${id}-4">移动端适配</h2><p>先保证阅读与回复顺畅，再验证附件、长表格和网络切换。实体设备验证尚未完成。</p>
      ${snapshot.risk ? `<h2 id="section-${id}-5">风险与待核</h2><ul><li>资料迁移的最终验收日期待核。</li>
      <li>移动端实体设备测试时间待核。</li></ul>` : ''}
      <h2 id="section-${id}-${snapshot.risk ? 6 : 5}">下周行动</h2>
      <div class="table-wrap"><table><thead><tr><th>事项</th><th>负责</th><th>期限</th></tr></thead>
      <tbody><tr><td>核对帮助内容</td><td>林宁</td><td>周三</td></tr>
      <tr><td>补充资料来源</td><td>周岚</td><td>待核</td></tr>
      <tr><td>验证手机操作</td><td>陈一</td><td>待核</td></tr></tbody></table></div>`
    : `<h2 id="section-${id}-0">会议目标</h2><p class="summary">${summaryFor(id, snapshot)}</p>
      <h2 id="section-${id}-1">讨论议程</h2><ol><li>回顾上次行动项与实际交付。</li>
      <li>确认资料缺口与影响范围。</li><li>明确下一步负责人和期限。</li></ol>
      ${snapshot.risk ? `<h2 id="section-${id}-2">风险与待核</h2><p>参会人、会议时间与资料清单尚未确认。</p>` : ''}
      <h2 id="section-${id}-${snapshot.risk ? 3 : 2}">会前准备</h2><p>提供上次纪要，标出需要讨论的事项；没有证据的结论保持待核。</p>`;
  return `<h1>${doc.title}</h1><p class="byline">设计演示 · 合成人物与项目 · 第 ${snapshot.version} 版 · 非真实业务成果</p>`
    + toc + body + '<p class="byline" style="margin-top:32px">来源：本原型合成资料。所有内容仅用于交互评选。</p>';
}
function card(id, version) {
  const doc = docs[id];
  const current = latest(id);
  if (version < current.version) {
    return `<button class="old-page" data-page="${id}" aria-label="打开最新的${doc.title}">${icon('page')}
      <span>${doc.title}<span>下方已更新 · Updated below</span></span></button>`;
  }
  return `<button class="page-card" data-page="${id}" aria-label="打开${doc.title}">
    <div class="page-preview" aria-hidden="true"><h2>${doc.title}</h2>
      <p class="byline">设计演示 · 合成资料 · 第 ${version} 版<br>本期进展、下周安排与待确认事项。</p>
      <div class="page-outline"><div class="outline-label">On this page</div>
        ${sections(id, current).map((name, index) => `<p class="${index ? 'sub' : ''}">${name}</p>`).join('')}
      </div><p style="margin-top:16px;font-size:12px">${summaryFor(id, current)}</p>
    </div>
    <div class="page-footer"><span class="page-glyph">${icon('page')}</span>
      <span><strong>${doc.title}</strong><small>Page</small></span></div>
  </button>`;
}
function renderMessages() {
  $('#messages').innerHTML = messages[chat].map(message => {
    if (message.role === 'page') return card(message.doc, message.version);
    return `<div class="message ${message.role}">
      ${message.role === 'assistant' ? `<div class="message-name">${escapeText(message.author)}</div>` : ''}
      <div class="message-text"><p>${escapeText(message.text)}${message.page
        ? ` <button class="inline-page" data-page="${message.page}">${docs[message.page].title}</button>` : ''}</p>
      ${message.attachment ? '<p>附件：合成会议记录.txt · 仅本次</p>' : ''}</div></div>`;
  }).join('');
}
function renderDocument() {
  if (!activeDocument) return;
  $('#stage-title').textContent = docs[activeDocument].title;
  $('#document').innerHTML = documentBody(activeDocument, latest(activeDocument));
}
function openDocument(id, opener) {
  if (docs[id].owner !== chat) return;
  returnScroll = $('#chat-scroll').scrollTop;
  returnFocus = opener;
  activeDocument = id;
  $('#stage').hidden = false;
  $('.workspace').classList.add('reading');
  $('#chat-scroll').inert = true;
  $('#identity').disabled = true;
  $('#companion').hidden = false;
  $('#companion').innerHTML = `<span class="speaker">${chat === 'group' ? 'Daily' : conversations[chat].name}</span>`
    + '可以接着告诉我怎么改。原型可试：“隐藏风险章节”“恢复风险章节”或“精简结论”。';
  renderDocument();
  $('#document-scroll').scrollTop = 0;
  $('[data-action="close-stage"]').focus();
}
function closeShare(focus = true) {
  $('#share-menu').hidden = true;
  $('#share-trigger').setAttribute('aria-expanded', 'false');
  if (focus) $('#share-trigger').focus();
}
function closeDocument(focus = true) {
  closeShare(false);
  activeDocument = null;
  $('#stage').hidden = true;
  $('.workspace').classList.remove('reading');
  $('#chat-scroll').inert = false;
  $('#identity').disabled = false;
  $('#companion').hidden = true;
  $('#chat-scroll').scrollTop = returnScroll;
  if (focus) {
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    else $('#identity').focus();
  }
}
function switchChat(id) {
  drafts[chat] = $('#prompt').value;
  closeDocument(false);
  chat = id;
  $('#prompt').value = drafts[id] || '';
  resizePrompt();
  identity();
  renderMessages();
  $('#chat-scroll').scrollTop = 0;
}
function showInfo(title, body) {
  $('#info-title').textContent = title;
  $('#info-body').innerHTML = body;
  $('#info-dialog').showModal();
}
function resizePrompt() {
  $('#prompt').style.height = 'auto';
  $('#prompt').style.height = Math.min($('#prompt').scrollHeight, 110) + 'px';
}
function parseEdit(text) {
  if (text.includes('隐藏风险章节') || text.includes('删除风险章节')) return { risk: false };
  if (text.includes('恢复风险章节')) return { risk: true };
  if (text.includes('精简结论')) return { concise: true };
  return null;
}
function send(event) {
  event.preventDefault();
  const text = $('#prompt').value.trim();
  if (!text) { $('#prompt').focus(); return; }
  const bound = activeDocument;
  messages[chat].push({ role: 'user', text, attachment: Boolean(attached[chat]), documentId: bound });
  const author = chat === 'group' ? 'Daily' : conversations[chat].name;
  let reply;
  const change = parseEdit(text);
  if (bound && change) {
    const previous = latest(bound);
    const next = { ...previous, ...change, version: previous.version + 1, request: text };
    docs[bound].snapshots.push(next);
    reply = `已在演示中更新《${docs[bound].title}》。你正在看的就是更新后的内容。`;
    messages[chat].push({ role: 'assistant', author, text: reply, page: bound });
    messages[chat].push({ role: 'page', doc: bound, version: next.version });
    renderDocument();
  } else if (bound) {
    reply = '这条消息已绑定当前文档，但原型没有调用模型，也没有改动正文。可试“隐藏风险章节”“恢复风险章节”或“精简结论”。';
    messages[chat].push({ role: 'assistant', author, text: reply });
  } else {
    reply = change
      ? '你想改哪份文档？请先打开对应的 Page，再继续说。当前没有绑定文档，也没有修改任何内容。'
      : '已收到演示消息。本原型不调用模型，不会执行真实工作。';
    messages[chat].push({ role: 'assistant', author, text: reply });
  }
  $('#prompt').value = '';
  drafts[chat] = '';
  attached[chat] = false;
  $('#attachment').hidden = true;
  resizePrompt();
  renderMessages();
  if (bound) {
    $('#companion').innerHTML = `<span class="speaker">${author}</span>${escapeText(reply)}`;
  } else $('#chat-scroll').scrollTop = $('#chat-scroll').scrollHeight;
}
function markdown(id, snapshot) {
  const tree = new DOMParser().parseFromString(documentBody(id, snapshot), 'text/html');
  tree.querySelector('.contents')?.remove();
  return [...tree.body.children].map(node => {
    if (/^H[1-3]$/.test(node.tagName)) return '#'.repeat(Number(node.tagName[1])) + ' ' + node.textContent;
    if (node.tagName === 'UL' || node.tagName === 'OL') {
      return [...node.children].map((item, index) =>
        (node.tagName === 'UL' ? '- ' : `${index + 1}. `) + item.textContent).join('\n');
    }
    const table = node.querySelector('table');
    if (table) {
      const rows = [...table.rows].map(row => '| ' + [...row.cells].map(cell => cell.textContent).join(' | ') + ' |');
      rows.splice(1, 0, '| ' + [...table.rows[0].cells].map(() => '---').join(' | ') + ' |');
      return rows.join('\n');
    }
    return node.textContent;
  }).join('\n\n') + '\n';
}
function exportDocument(format) {
  if (!activeDocument) return;
  const id = activeDocument;
  const snapshot = latest(id);
  const content = format === 'md' ? markdown(id, snapshot)
    : '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>' + docs[id].title + '</title>'
      + '<style>body{max-width:800px;margin:48px auto;padding:0 24px;font:16px/1.8 system-ui;color:#222}'
      + 'table{border-collapse:collapse;width:100%}td,th{padding:10px;border-bottom:1px solid #ddd}</style>'
      + '<body>' + documentBody(id, snapshot) + '</body></html>';
  const blob = new Blob([content], { type: format === 'md' ? 'text/markdown;charset=utf-8' : 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${docs[id].title}-合成-v${snapshot.version}.${format}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  closeShare();
  toast('已导出到本机，没有公开分享或上传');
}
const actions = {
  share() {
    const open = $('#share-menu').hidden;
    $('#share-menu').hidden = !open;
    $('#share-trigger').setAttribute('aria-expanded', String(open));
    if (open) $('#share-menu button').focus();
  },
  'close-stage'() { closeDocument(); },
  'close-info'() { $('#info-dialog').close(); },
  attach() {
    showInfo('添加附件', '<p>本原型不读取你的文件。使用一份合成资料体验附件随消息发送。</p>'
      + '<button class="dialog-action" data-action="sample">添加合成会议记录.txt</button>');
  },
  sample() { attached[chat] = true; $('#attachment').hidden = false; $('#info-dialog').close(); $('#prompt').focus(); },
  'remove-attachment'() { attached[chat] = false; $('#attachment').hidden = true; $('#prompt').focus(); },
  identity() {
    showInfo(chat === 'group' ? '群聊详情' : '助手详情', `<p>${conversations[chat].title}</p>`
      + '<p>此原型只调整聊天与 Page 路径。详情、目标、计划和连接沿用产品现状，不在本稿重新设计。</p>');
  },
  new() { showInfo('新建', '<p>新建助手与群聊沿用现行入口；本稿不增加创建步骤，也不创建真实对象。</p>'); },
  account() {
    showInfo('账户与设置', '<p>原型支持切换外观。模型连接、预算与权限没有改动。</p>'
      + '<button class="dialog-action" data-action="theme">切换浅色 / 深色</button>');
  },
  theme() {
    document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    $('#info-dialog').close();
  },
  about() {
    showInfo('Grok 对齐预览', '<p>本稿只验证：聊天 Page 卡 → 阅读 → 继续对话修改 → Share 导出。</p>'
      + '<ul><li>在群聊打开报告，输入“隐藏风险章节”或“精简结论”。</li>'
      + '<li>关闭阅读层，再输入修改要求：不会默认改上一份文档。</li>'
      + '<li>切到会议助手，打开另一份议程，确认两份文档互不影响。</li></ul>'
      + '<p>Stage 与文档引用有客户端代码依据；本地导出与移动布局是 Dailybot 适配，不是假称 Grok 已开放相同选项。</p>'
      + '<button class="dialog-action" data-action="reset">重置合成演示</button>');
  },
  reset() {
    docs = initialDocuments();
    messages = initialMessages();
    Object.keys(drafts).forEach(key => delete drafts[key]);
    Object.keys(attached).forEach(key => delete attached[key]);
    $('#prompt').value = '';
    closeDocument(false);
    chat = 'group';
    identity();
    renderMessages();
    $('#info-dialog').close();
    $('#chat-scroll').scrollTop = 0;
  },
};
document.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!event.target.closest('.share-wrap') && !$('#share-menu').hidden) closeShare(false);
  if (!button) return;
  if (button.dataset.chat) switchChat(button.dataset.chat);
  if (button.dataset.page) openDocument(button.dataset.page, button);
  if (button.dataset.action) actions[button.dataset.action]?.();
  if (button.dataset.format) exportDocument(button.dataset.format);
});
document.addEventListener('keydown', event => {
  if (event.isComposing || event.key !== 'Escape' || $('#info-dialog').open) return;
  if (!$('#share-menu').hidden) { event.preventDefault(); closeShare(); }
  else if (activeDocument) { event.preventDefault(); closeDocument(); }
});
$('#share-menu').addEventListener('keydown', event => {
  const buttons = [...$('#share-menu').querySelectorAll('button')];
  const current = buttons.indexOf(document.activeElement);
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    buttons[(current + delta + buttons.length) % buttons.length].focus();
  }
});
$('#composer').addEventListener('submit', send);
$('#prompt').addEventListener('input', () => { drafts[chat] = $('#prompt').value; resizePrompt(); });
$('#prompt').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $('#composer').requestSubmit();
  }
});
document.querySelectorAll('[data-icon]').forEach(node => { node.innerHTML = icon(node.dataset.icon); });
identity();
renderMessages();
resizePrompt();
const dockObserver = new ResizeObserver(entries => {
  const height = entries[0].target.getBoundingClientRect().height;
  $('.workspace').style.setProperty('--dock-clearance', `${Math.ceil(height + 34)}px`);
});
dockObserver.observe($('#compose-dock'));
