'use strict';
(function () {
  const paths = {
    search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
    menu:'<path d="M4 6h16M4 12h16M4 18h16"/>',
    brand:'<path d="m9 5-5 14M19 5l-5 14" stroke-width="3"/>',
    settings:'<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3" fill="var(--bg)"/><circle cx="15" c\
y="17" r="3" fill="var(--bg)"/>',
    close:'<path d="m6 6 12 12M18 6 6 18"/>', plus:'<path d="M12 5v14M5 12h14"/>',
    chevron:'<path d="m9 5 7 7-7 7"/>',arrow:'<path d="M12 19V5m-6 6 6-6 6 6"/>',back:'<path d="M20 12H4m6-6-6 6 6 6"/>',
    check:'<path d="m5 12 4 4L19 6"/>', clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    file:'<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M8 13h8M8 17h6\
"/>',
    users:'<circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6M18 15a5\
 5 0 0 1 3 4v2"/>',
    link:'<path d="m10 13 4-4m-6 7-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m2 4a4 4 0 0 0 6 0l3-3a4 4 0 0\
 0-6-6l-1 1"/>',
    shield:'<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6z"/><path d="m8 12 3 3 5-6"/>',
    download:'<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
    globe:'<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/\
>',
    monitor:'<rect x="3" y="3" width="18" height="13" rx="2"/><path d="M8 21h8M12 16v5"/>',
    bell:'<path d="M5 16h14l-2-3V9a5 5 0 0 0-10 0v4zM10 20h4"/>',
    brain:'<path d="M12 4c-4-5-8 1-6 4-5 1-4 8 0 8-1 5 5 6 6 3 1 3 7 2 6-3 4 0 5-7 0-8 2-3-2-9-6-4zM1\
2 4v15M6 8l3 2M18 8l-3 2M6 16l3-2M18 16l-3-2"/>',
    sparkles:'<path d="m12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4z"/>',
    moon:'<path d="M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11z"/>',sun:
      '<circle cx="12" cy="12" r="4"/><path d="M12 1v2M12 21v2M1 12h2M21 12h2M4 4l2 2M18 18l2 2M4\
 20l2-2M18 6l2-2"/>',
    more:'<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"\
/>',
    stop:'<rect x="6" y="6" width="12" height="12" rx="2"/>',
    goal:'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1\
"/>',
    inbox:'<path d="m6 3-3 12v6h18v-6L18 3zM3 15h5l2 3h4l2-3h5"/>',
    copy:'<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V3H3v13h5"/>',
    pencil:'<path d="m4 16 12-12 4 4L8 20H4zM13 7l4 4"/>',
  };
  const P = window.DailyPrototype = {
    state: {
      navExpanded:false,navOpen:false,hasPage:true,chatHasPage:true,customBotDetails:{},modelProviders:[{name:'DeepSeek',
        verified:true},{name:'MiniMax',verified:false}],scenario:'return',chat:'daily',panel:null,mode:'chat',connected:
          true,draft:'',attachment:false,theme:'light',
      version:2,readVersion:2,saved:true,pending:true,goalCreated:true,goalStatus:'active',planEnabled:true,
      phase:'idle',away:true,awayCollapsed:false,viewed:false,share:false,revision:false,revisionDone:false,
      planName:'项目周会简报',planTime:'09:00',pageKinds:{1:'list',2:'list'},queue:[],latestPrompt:'',goalDecision:false,
        decisionResult:'',focusDecision:false,customBots:[],stageReply:'',
    },
    escape(value) {
      return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    },
    icon(name) {
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-l\
inejoin="round" aria-hidden="true">${paths[name] || paths.file}</svg>`;
    },
  };
  const S = P.state;
  const e = P.escape;
  const ic = P.icon;
  let dialogAction;
  let returnFocus;
  let toastTimer;
  let conversations={};
  const chatKeys=['draft','attachment','attachmentLabel','sentAttachment','latestPrompt','phase','queue','chatHasPage'];
  const snapshotChat=()=>Object.fromEntries(chatKeys.map(key=>[key,S[key]]));
  const emptyChat=()=>({draft:'',attachment:false,attachmentLabel:'',sentAttachment:false,latestPrompt:'',phase:'idle',
    queue:[],chatHasPage:false});
  const baseNames = {daily:'Daily',meeting:'会议助手',research:'研究助手',group:'项目周会'};
  const names = new Proxy(baseNames, { get: (target, key) => S.assistantNames?.[key] || (key === 'group' ? S.groupName :
     null) || target[key] || S.customBots[Number(String(key).replace('custom',''))] });
  const avatar = (who,extra='') => who === 'group'
    ? `<span class="group-avatar">${avatar('daily')}${avatar('meeting')}${avatar('research')}<span class="avatar user">M</span></span>`
    : `<span class="avatar ${who === 'meeting' ? 'green' : who === 'research' ? 'purple' : ''} ${extra}">${ic('brand')}</span>`;
  P.avatar = avatar;
  const btn = (label,action,cls='',attrs='') => `<button class="${['','primary','quiet','danger'].includes(cls) ?
     'action-button ':''}${cls}" data-action="${action}" ${attrs}>${label}</button>`;
  const iconbtn = (name,label,action) => btn(ic(name),action,'icon-button',`aria-label="${label}" title="${label}"`);
  const field = (id,label,value,placeholder='') =>
     `<div class="field"><label for="${id}">${label}</label><input id="${id}" value="${e(value)}" placeholder="${placeholder}"></div>`;
  const compact = () => matchMedia('(max-width:760px)').matches;
  function rail() {
    const initial = S.scenario === 'first' && !S.groupCreated;
    const tasks = ['sending','queued','running','recovery'].includes(S.phase);
    const expanded = S.navExpanded || compact();
    const item = (label, content, action, extra='', selected=false) =>
      `<button class="rail-item ${selected ? 'active' : ''}" data-action="${action}" ${extra}
       aria-label="${e(label)}" data-tooltip="${e(label)}">${content}<span class="nav-label">${e(label)}</span></button>`;
    return `${S.navOpen && compact() ? '<div class="nav-scrim" data-action="nav-close"></div>' : ''}
    <aside id="workspace-nav" class="rail ${expanded ? 'expanded' : ''} ${S.navOpen ? 'is-open' : ''}"
      aria-label="助手与工作" ${compact() ? `role="dialog" aria-modal="true" ${S.navOpen ? '' : 'inert'}` : ''}>
      ${item(compact() ? '关闭导航' : expanded ? '收起导航' : '展开导航',ic(compact() ? 'close' : 'menu'),'nav-toggle',
        `id="nav-toggle" aria-expanded="${expanded}"`)}
      ${item('Daily',avatar('daily',!tasks && S.pending ? 'avatar-decision' : tasks && S.chat === 'daily'
        ? `avatar-ring ${S.phase === 'running' ? '' : S.phase === 'queued' ? 'queued' : 'wait'}` : ''),
        'chat','data-id="daily"',S.chat==='daily')}
      ${!initial ? `<div class="rail-divider"></div>${['meeting','research',...(!S.groupArchived?['group']:[])]
        .map(id=>item(names[id],avatar(id),'chat',`data-id="${id}"`,S.chat===id)).join('')}` : ''}
      ${S.customBots.map((b,i)=>item(b,avatar('research'),'chat',`data-id="custom${i}"`,S.chat==='custom'+i)).join('')}
      <div class="rail-spacer"></div>${item('新建助手或群聊',ic('plus'),'new')}
      ${[['pending','inbox','待处理'],['goals','goal','目标'],['results','file','成果']].map(([id,icon,label])=>
        item(label,ic(icon)+(id==='pending' && S.pending && !initial ? '<span class="count">1</span>' : ''),
        'panel',`data-id="${id}"`,S.panel===id)).join('')}
      <div class="rail-divider"></div>${item('账户与设置','<span class="avatar user">M</span>','account',
        'id="account-trigger" aria-haspopup="menu" aria-expanded="false" aria-controls="account-men\
u"')}
    </aside>`;
  }
  function closeNavigation() {
    S.navOpen=false;P.render();document.querySelector('#nav-open')?.focus();
  }
  function accountMenu() {
    const menu=document.querySelector('#account-menu');
    if(menu.matches(':popover-open')) {menu.hidePopover();return;}
    const trigger=document.querySelector('#account-trigger');
    const rect=trigger.getBoundingClientRect();
    menu.innerHTML=btn(`${ic('settings')}设置`,'account-settings','quiet','role="menuitem"')
      +btn(`${ic(S.theme==='light'?'moon':'sun')}${S.theme==='light'?'切换深色':'切换浅色'}`,
        'theme','quiet','role="menuitem"');
    menu.style.left=Math.min(rect.right+8,innerWidth-224)+'px';
    menu.style.top=Math.max(8,Math.min(rect.bottom-104,innerHeight-120))+'px';
    menu.showPopover();trigger.setAttribute('aria-expanded','true');menu.querySelector('button').focus();
  }
  function message(content,who='daily',time='10:32') {
    if (who === 'user') return `<div class="message user"><div class="message-meta">你 <time>${time}</time></div><div cla\
ss="bubble">${content}</div></div>`;
    return `<div class="message"><div class="message-meta">${S.chat === 'group' ? avatar(who,'tiny') : ''}${names[
      S.chat === 'group' ? who : S.chat] || names.daily}<time>${time}</time></div>${content}</div>`;
  }
  function preview() {
    return `<button class="page-card" data-action="open-page" aria-label="阅读项目周会会前简报">
      <div class="page-preview"><h3>项目周会 · 会前简报</h3><p>2026 年 11 月 4 日 · 根据本次提供的会议记录整理</p>\

      <div class="preview-label">本次需要对齐的三件事</div><table class="preview-table"><thead><tr><\
th>议题</th><th>当前进展</th><th>本次要决定</th></tr></thead><tbody>
      <tr><td>资料接入</td><td>只读验证已完成</td><td>确认验收资料范围</td></tr><tr><td>会议纪要</td><td>首版已整理</t\
d><td>补齐行动项负责人</td></tr><tr><td>后续跟进</td><td>等待你的确认</td><td>是否每周整理一次</td></tr></tbody></ta\
ble></div>
      <div class="page-card-foot"><span class="file-tile">${ic('file')}</span><span><strong>项目周会 · 会前简报</strong><small>P\
age · 第 ${S.version} 版 · 含 2 项待核</small></span></div></button>`;
  }
  function decision() {
    if (!S.pending && !S.goalDecision) return S.decisionResult ? `<div class="notice">${ic('check')} ${e(S.decisionResult)}</div>` : '';
    return `<section class="decision" id="decision-card" aria-label="待确认的跟进计划"><span class="tag warn">\
等你决定</span>
      <p class="muted">${e(S.planName)}</p><h3>${S.goalDecision ? '持续跟进项目周会' : '把这份简报按周准备好？'}</h3>
      <p>每周一 ${e(S.planTime)}（上海时间），由会议助手根据你提供的资料准备会前简报，回到这个聊天。</p>
      <p>先检查未完成行动项，缺少负责人或期限的继续标为待核。仅在本机宿主运行时执行。</p>
      <div class="actions">${btn('确认计划','confirm-plan','primary')}${btn('先修改','edit-plan')}${btn('暂不安排','decline-plan',
        'quiet')}</div></section>`;
  }
  function taskStatus() {
    const phases = {
      sending:['正在核对是否送达','没有收到提交确认前，不会重复发送。'],
      queued:['已提交，等待开始','当前任务已经保存，正在等待前面的工作完成。'],
      running:[S.revision ? '正在修改风险章节' : '正在阅读 2 份资料','输入与资料已冻结；追加消息会作为新的任务排队。'],
      recovery:['等待恢复执行','已保存的部分保留；本轮只恢复原任务，不新增一次模型请求。'],
      stopped:['已停止','已完成的部分保留，尚未开始的步骤不会继续。'],
      failed:['模型连接需要处理','模型授权已失效。修复连接后，可以回到这里重试。'],
      unknown:['正在核对文档保存结果','回执未返回不代表保存失败，先核对原任务。'],
    };
    const row = phases[S.phase];
    if (!row) return '';
    const err = S.phase === 'failed';
    return `<div class="${err ? 'notice error' :
       ''}" id="task-state"><div class="task-status"><span class="status-dot" aria-hidden="true"></s\
pan>
      <span class="task-status-label" role="status">${row[0]}</span>${['running','queued','recovery'].includes(S.phase) ?
         btn('停止','stop','stop') : ''}</div>
      <p class="muted">${row[1]}</p>${err ? `<div class="actions">${btn('检查模型连接','settings-models')}${S.connected ?
         btn('重试这次回复','retry','primary') : ''}</div>` : ''}
      ${S.phase === 'unknown' ? `<div class="actions">${btn('核对保存结果','reconcile')}</div>` : ''}
      ${['running','recovery'].includes(S.phase) ?
         `<details class="task-detail"><summary>查看工具步骤 · 已完成 1 项</summary><ol><li>读取《项目周会记录》第 4 版 · \
已完成</li><li>${S.revision ? '对照第 2 版修改风险章节' : '核对未完成行动项'} · ${S.phase === 'recovery' ? '等待恢复' : '进行中'}</li></ol></details>` : ''}</div>`;
  }
  function welcome() {
    return `<section class="welcome">${avatar('daily','large')}<h1>今天，想推进哪件事？</h1><p>给我一份资料，或先说说你的想法。我们从这里开始。</p>
      <div class="starter-list">${[['brief','file','准备会前简报'],['minutes','pencil','整理会议纪要'],['follow','clock',
        '跟进未完成的行动项']].map(([id,icon,title]) => btn(`${ic(icon)}<span>${title}</span>${ic('chevron')}`,'starter',
          'starter-item',`data-id="${id}"`)).join('')}</div>
      ${!S.connected ? `<div class="connect-invite"><span>连接一个模型，就能开始真实工作。</span>${btn('连接模型','settings-models',
        'primary')}</div>` : '<div class="muted">模型已连接 · 从一件具体的事开始</div>'}</section>`;
  }
  function messages() {
    if (!S.chatHasPage && !S.latestPrompt) return welcome();
    let html = '';
    if (S.away && S.chat === 'daily') {
      html += `<section class="away" aria-label="你离开后"><div class="away-head">${ic('clock')}<span>你离开后</span\
>${btn(S.awayCollapsed ? '展开摘要' : '收起摘要','toggle-away','quiet')}</div>
      ${!S.awayCollapsed ? `<div class="away-items">${btn(`${ic('file')}${S.viewed ? '已查看 1 份交付' : '新交付 1 份'}`,'locate-page','away-chip')}
      ${S.pending ? btn(`${ic('inbox')}等你决定 1 件`,'locate-decision','attention') : '<span class="tag neutral">没有待决定事项</span>'}
      ${S.planEnabled && !S.pending ? `<span class="tag neutral">下次：周一 ${e(S.planTime)}</span>` : ''}</div>` : ''}</section>`;
    }
    html += '<div class="date-divider">今天 · 11 月 4 日</div>';
    const prompt = S.latestPrompt || '根据这两份资料准备项目周会简报。列出需要我拍板的事，缺负责人和期限的保留待核。';
    html += message(e(prompt),'user','10:30');
    if (S.sentAttachment ||
       !S.latestPrompt) html += '<div class="muted" style="text-align:right;margin-top:-14px">本次资料 · 项目周会记录、行动项清单</div>';
    if (['sending','queued','running','recovery','stopped','failed','unknown'].includes(S.phase)) {
      html += message(taskStatus());
      if (S.phase === 'stopped') html += message('<div class="bubble">本次工作已停止。你可以修改要求后再交代。</div>');
      return html;
    }
    if (S.chat === 'group') {
      html += message('<div class="bubble"><p>我会先整理本次议题，研究助手再补充风险检查。</p></div>','daily','10:31');
      html += message(`<div class="bubble"><p>已整理出 3 个议题。资料接入的范围需要在会上确认，另有 2 项行动项缺少负责人或期限。</p></div>${preview()}`,'meeting','10:32');
      if (S.scenario === 'partial') html += message(`<div class="notice error"><strong>补充研究未完成</strong><p>搜索服务暂不可用。已经完成的\
简报仍可阅读。</p>${btn('检查联网搜索','settings-search')}</div>`,'research','10:33');
      else html += message('<div class="bubble">风险项已核对。资料没有给出上线日期，简报中保留待核，不推断时间。</div>','research','10:33');
      html += message(`<div class="bubble">${S.scenario === 'partial' ? '会议助手的交付已保留；本次缺少研究助手的补充，正文已说明。' :
         '简报已准备好。你可以直接打开阅读，或告诉我还需要怎么调整。'}</div>`,'daily','10:34');
    } else {
      html += message(`<div class="bubble"><p>会前简报准备好了。我把需要拍板的事放在前面，另外保留了 <strong>2 项待核</strong>。</p><p>你可以直接打开看，\
也可以继续告诉我怎么改。</p></div>${preview()}<div class="message-foot">演示模型 · 本次 2 个请求 ${btn(`${ic('copy')}复制回复`,'copy','quiet')}</div>`);
      if (S.chat === 'daily' && (S.goalDecision || (S.scenario === 'return' && S.pending))) html += message(decision(),'daily','10:34');
      else if (S.chat === 'daily' && S.decisionResult) html += message(`<div class="notice">${e(S.decisionResult)}</div>`);
    }
    return html;
  }
  function composer(stage=false) {
    return `<div class="composer-dock ${stage ? 'stage-composer' : ''}">
      ${stage && S.stageReply ? `<div class="stage-feedback" role="status">${e(S.stageReply)}</div>` : ''}
      ${stage && ['sending','queued','running'].includes(S.phase) ? `<div class="stage-feedback" role="status">${{sending:
        '正在核对提交结果',queued:'已提交，等待开始',running:'正在修订'}[S.phase]}。第 ${S.readVersion} 版仍可阅读。${S.phase !== 'sending' ?
           btn('停止修订','stop','quiet') : ''}</div>` : ''}
      ${S.queue.length ? `<div class="context-chip">待开始 ${S.queue.length} 件 · ${e(S.queue[0])}</div>` : ''}
      ${stage ?
         `<div class="context-chip">${ic('file')}<strong>正在看：《项目周会 · 会前简报》第 ${S.readVersion} 版</strong\
>${S.readVersion < S.version ? '<span class="tag warn">历史版本</span>' : ''}</div>` : ''}
      ${S.attachment ? `<div class="attachment-chip">${ic('file')}${e(S.attachmentLabel||
        '项目周会记录.txt')} · 仅本次 ${iconbtn('close','移除本次附件','remove-attachment')}</div>` : ''}
      <form class="composer" id="composer">${iconbtn('plus','添加资料或交办','attach')}<label class="sr-only" for="prompt">交代任务</label>
      <textarea id="prompt" rows="1" placeholder="${stage ? '继续修改这份文档…' : `给${names[S.chat] || '助手'}交代一件事…`}">${e(S.draft)}</textarea>
      <button class="send" type="submit" aria-label="发送演示消息" ${!S.draft.trim() ? 'disabled' : ''}>${ic('arrow')}</button></form>
      <div class="composer-meta">${!S.connected ? '尚未连接模型 · ' : ''}设计演示 · 内容仅保留在当前页面</div></div>`;
  }
  function stage() {
    const updated = S.pageKinds[S.readVersion] === 'table';
    return `<section class="stage" aria-label="文档阅读"><header class="stage-header">${ic('file')}<h1>项目周会 · 会前简报</h1>
      ${btn(`${ic('download')}Share`,'share','',`aria-expanded="${S.share}"`)}${iconbtn('close','关闭文档','close-page')}</header>
      ${S.share ? `<div class="share-menu"><p>导出当前第 ${S.readVersion} 版 · 仅本机</p>${btn(`${ic('download')}下载 Markdown`,
        'export-md')}${btn(`${ic('download')}下载 HTML`,'export-html')}</div>` : ''}
      <div class="stage-scroll"><div class="document-layout"><nav class="toc" aria-label="\
文档目录"><p>本文内容</p><a href="#overview">会议概览</a><a href="#decisions">需要拍板</a><a href="#risks"\
>风险与待核</a><a href="#next">下一步</a><a href="#sources">资料来源</a></nav>
      <article class="document"><h1>项目周会 · 会前简报</h1><div class="byline"><span>第 ${S.readVersion} 版</span><span>11 月 4 日 \
· 10:32</span><span>会议助手整理</span></div>
      <div class="notice warn"><strong>有 2 项需要在会上确认</strong><p>验收资料的具体范围；行动项负责人和截止时间。以下内容均\
为合成演示。</p></div>
      <h2 id="overview">会议概览</h2><p>本次周会聚焦资料接入、纪要质量和后续跟进。先对齐交付边界，再确认负责人，避免把尚未确认的计划当成已完成的工作\
。</p>
      <h2 id="decisions">需要你拍板的事</h2><table><thead><tr><th>议题</th><th>当前情况</th><th>需要确认</t\
h></tr></thead><tbody>
      <tr><td>资料接入</td><td>合成资料已完成只读验证</td><td>本轮验收覆盖哪些文档</td></tr><tr><td>纪要交付</td><td>决策\
和行动项已分开整理</td><td>缺失的负责人及期限</td></tr><tr><td>持续跟进</td><td>尚未确认自动跟进</td><td>是否按周准备简报</td></\
tr></tbody></table>
      <section class="${updated ? 'revision-mark' : ''}"><h2 id="risks">风险与待核</h2>${updated ?
         '<div class="revision-note">已修改 · 风险章节改为表格</div><table><thead><tr><th>待核事项</th><th>影响</th><\
th>下一步</th></tr></thead><tbody><tr><td>资料范围未定</td><td>无法确认验收边界</td><td>会上确认文档清单</td></tr><\
tr><td>负责人、期限缺失</td><td>无法追踪行动项</td><td>逐项补齐，未明确前保留待核</td></tr></tbody></table>' :
   '<ul><li><strong>资料范围未定：</strong>目前只有样例资料，具体验收清单需要在会上确认。</li><li><strong>行动项不完整：</strong>负责\
人及截止时间缺失，不自动补写。</li></ul>'}</section>
      <h2 id="next">下一步</h2><p>带着这两项待核进入会议。会后补充确认信息，再把本次简报整理成决策纪要与行动项清单。</p>
      <div id="sources" class="sources"><strong>依据与来源</strong><p>《项目周会记录》第 4 版 ·《行动项清单》第 2\
 版<br>本次提交时的资料快照，后续编辑不追溯替换。</p>${btn('查看资料快照','source-detail','quiet')}</div>
      </article></div></div>${composer(true)}</section>`;
  }
  P.render = function () {
    const active = document.activeElement;
    const focusId = active?.id;
    const focusAction=active?.dataset?.action;
    const focusDataId=active?.dataset?.id;
    const selection = active?.selectionStart;
    const scroll = document.querySelector('.chat-scroll')?.scrollTop || 0;
    const stageScroll = document.querySelector('.stage-scroll')?.scrollTop || 0;
    const displayName = names[S.chat] || S.customBots[Number(S.chat.replace('custom',''))] || 'Daily';
    document.querySelector('#app').innerHTML = `${rail()}<main class="workspace" ${compact() && (S.navOpen || S.panel) ? 'inert' : ''}>
      ${btn(ic('menu'),'nav-toggle','nav-open icon-button',
        'id="nav-open" aria-label="打开导航" aria-controls="workspace-nav" aria-expanded="false"')}${S.mode === 'page' ? stage() : `
      <header class="chat-header">${btn(`${avatar(S.chat)}<span class="group-title">${e(displayName)}</span>${ic('chevr\
on')}`,'identity','identity',`aria-label="${S.chat === 'group' ? '群聊详情' : '助手详情'}"`)}</header>
      <div class="chat-scroll"><div class="messages">${messages()}</div></div>${composer()}`}</main>
      ${S.panel ? `<aside id="panel" ${compact() ? 'role="dialog" aria-modal="true"' : ''} aria-label="${({assistant:'助手详情',
        group:'群聊详情',results:'成果',pending:'待处理',goals:'目标'})[S.panel]}">${P.panels?.render() || ''}</aside>` : ''}`;
    const settings = document.querySelector('#settings-dialog');
    if (settings.open) document.querySelector('#settings-content').innerHTML = P.settings?.render() || '';
    document.querySelector('#scenario').value = S.scenario;
    const labels = {sending:'模拟提交确认',queued:'模拟开始执行',running:'模拟完成交付',recovery:'模拟恢复原任务',unknown:'核对保存结果',failed:'查看恢复路径'};
    document.querySelector('.review-next').textContent = labels[S.phase] || '演示说明';
    document.querySelectorAll('.settings-close,.dialog-heading .icon-button').forEach(el => el.innerHTML = ic('close'));
    if (document.querySelector('.chat-scroll')) document.querySelector('.chat-scroll').scrollTop = scroll;
    if (document.querySelector('.stage-scroll')) document.querySelector('.stage-scroll').scrollTop = stageScroll;
    if (focusId) {
      const target = document.getElementById(focusId);
      if (target && !target.closest('[hidden]')) {
        target.focus({preventScroll:true});
        if (typeof selection === 'number' && target.setSelectionRange && !['number','email'].includes(target.type)) {
          try {target.setSelectionRange(selection,selection);} catch (_) { /* Selects have no text selection. */ }
        }
      }
    }
    if(!focusId && focusAction) {
      [...document.querySelectorAll('[data-action]')].find(el=>el.dataset.action===focusAction
        && el.dataset.id===focusDataId && !el.closest('[inert]'))?.focus({preventScroll:true});
    }
    if(compact() && S.panel && !settings.open && !document.activeElement?.closest('#panel')) {
      document.querySelector('#panel button')?.focus({preventScroll:true});
    }
    if (S.focusDecision) {
      S.focusDecision = false;
      document.querySelector('#decision-card')?.scrollIntoView({block:'center'});
      document.querySelector('#decision-card button')?.focus({preventScroll:true});
    }
  };
  P.toast = function(text) {
    clearTimeout(toastTimer);
    const el = document.querySelector('#toast');el.textContent=text;el.hidden=false;
    toastTimer=setTimeout(()=>{el.hidden=true;},4200);
  };
  P.dialog = function(title,body,confirmLabel,callback) {
    const dialog=document.querySelector('#action-dialog');returnFocus=document.activeElement;
    document.querySelector('#dialog-title').textContent=title;
    document.querySelector('#dialog-body').innerHTML=body;
    document.querySelector('#dialog-confirm').textContent=confirmLabel;
    document.querySelector('#dialog-confirm').hidden=!confirmLabel;
    dialogAction=callback;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector('input,textarea,button')?.focus();
  };
  P.closePanel = function(){
    const previous=S.panel;S.panel=null;P.render();
    const target=compact()?'#nav-open':['assistant','group'].includes(previous)
      ? '[data-action="identity"]':`.rail [data-action="panel"][data-id="${previous}"]`;
    document.querySelector(target)?.focus({preventScroll:true});
  };
  P.openChat = function(chat){S.navOpen=false;if(chat!==S.chat){conversations[S.chat]=snapshotChat();Object.assign(S,
    conversations[chat]||emptyChat());}S.chat=chat;S.mode='chat';S.panel=null;S.share=false;S.revisionDone=false;P.render();};
  P.openPage = function(version){S.mode='page';S.readVersion=Number(version)||S.version;S.panel=null;S.viewed=true;S.share=
    false;P.render();};
  P.openSettings = function(page='general') {
    S.navOpen=false;
    if (P.settings) P.settings.page=page;
    returnFocus=document.activeElement;
    const dialog=document.querySelector('#settings-dialog');
    if (!dialog.open) dialog.showModal();P.render();
    dialog.querySelector('input,button')?.focus();
  };
  P.closeSettings = function(){document.querySelector('#settings-dialog').close();P.render();document.querySelector('#prompt')?.focus();};
  P.restorePage = function(version) {
    S.version += 1; S.pageKinds[S.version] = S.pageKinds[version] || 'list';
    S.readVersion = S.version; S.saved = true;
  };
  P.download = function(format='md') {
    const article=document.querySelector('.document');
    const text = article.innerText;
    const markdown = '# 项目周会 · 会前简报\n\n' + text.replace(/^项目周会 · 会前简报\n/, '');
    const content=format === 'html'
      ? '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>项目周会简报 · 合成演示</title><style\
>body{max-width:800px;margin:60px auto;font:16px/1.8 system-ui;padding:24px}table{border-c\
ollapse:collapse;width:100%}td,th{padding:12px;border:1px solid #ddd}button{display:none}<\
/style><body>'+article.innerHTML+'</body></html>'
      : markdown;
    const url=URL.createObjectURL(new Blob([content],{type:format==='html'?'text/html;charset=utf-8':'text/markdown;charset=utf-8'}));
    const a=document.createElement('a');a.href=url;a.download=`Dailybot-合成简报-v${S.readVersion}.${format}`;a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
    S.share=false;P.render();P.toast('当前完整版本已导出到本机');
  };
  function guide() {
    P.dialog('从一件工作，走完整个流程',`<p>这是一份可点击的产品交互稿，所有资料、状态、账号和结果均为合成演示，不发送网络请求。</p>
      <div class="notice"><strong>建议这样看</strong><ol><li>从顶部切换“首次使用”，连接模型后回到草稿。</li><li>发送消\
息，用评审栏推进提交、排队、完成状态。</li><li>打开 Page，在原输入框要求修改风险章节。</li><li>从左栏查看目标、待处理和成果，再进入设置。</li></ol>\
</div>
      <div class="notice"><strong>界面基准</strong><p>浅薄荷底色、深色文字；标题 26 / 分区 17。圆角主按钮表示下一步，普通行与\
留白组织内容。</p><div class="actions"><span class="tag">已验证</span><span class="tag neutral">等待开始\
</span><span class="tag warn">等你决定</span><span class="tag error">连接失败</span></div></div><p\
 class="muted">“推进演示”和场景选择只用于评审，不是正式客户端控件。刷新会重置本地演示状态。</p>`, '开始查看',()=>{});
  }
  function scenario(value) {
    conversations={};S.restoredVersions={};S.navOpen=false;
    Object.assign(S,{scenario:value,chat:value === 'partial'?'group':'daily',panel:null,mode:'chat',phase:'idle',draft:'',attachment:false,
      latestPrompt:'',away:value==='return',awayCollapsed:false,pending:true,goalDecision:false,decisionResult:'',revision:
        false,revisionDone:false,
      chatHasPage:value!=='first',hasPage:value!=='first',modelProviders:value==='first'?[]:[{name:'DeepSeek',verified:true}
        ,{name:'MiniMax',verified:false}],queue:[],pageKinds:{1:'list',2:'list'},planName:'项目周会简报',planTime:'09:00',
          connected:value!=='first'&&value!=='failure',version:2,readVersion:2,saved:true,goalCreated:value!=='first',
            goalStatus:'active',planEnabled:value!=='first',stageReply:''});
    if (value==='first') {S.pending=false;S.saved=false;}
    if (value==='work') S.phase='running';
    if (value==='recovery') S.phase='recovery';
    if (value==='failure') S.phase='failed';
    if (value==='unknown') S.phase='unknown';
    if (value==='revision') {S.mode='page';S.draft='把风险那一节改成表格，其他内容保留。';}
    P.render();document.querySelector('.chat-scroll')?.scrollTo(0,0);
  }
  function advance() {
    if (S.phase==='recovery') S.phase='running';
    else if (S.phase==='sending') S.phase='queued';
    else if (S.phase==='queued') S.phase='running';
    else if (S.phase==='running') {
      S.phase='idle';S.saved=true;S.hasPage=true;S.chatHasPage=true;
      if (S.revision) {S.version+=1;S.pageKinds[S.version]='table';S.readVersion=S.version;S.revision=false;S.revisionDone=
        true;S.stageReply='第 '+S.version+' 版已更新。风险章节改为表格，其他内容保留。';}
    } else if (S.queue.length) { S.latestPrompt=S.queue.shift();S.phase='queued';
    } else if (S.phase==='unknown') return reconcile();
    else if (S.phase==='failed') return P.openSettings('models');
    else return guide();
    P.render();
  }
  function reconcile() {S.phase='idle';S.stageReply='已核对：原文档已经保存。恢复第 '+S.version+' 版展示，没有重新生成。';S.hasPage=true;
    S.chatHasPage=true;P.render();P.toast(S.stageReply);}
  function submit() {
    if (!S.draft.trim()) return;
    if (!S.connected) return P.openSettings('models');
    if (['sending','queued','running'].includes(S.phase)) {
      if (S.chat==='group' || S.mode==='page') return P.toast('当前协作尚未结束，草稿保留。可以先停止本轮再发送。');
      S.queue.push(S.draft);S.draft='';P.render();P.toast('新要求已加入演示队列，当前输入没有被替换。');return;
    }
    if (/持续|每周|定时|跟进/.test(S.draft) && S.mode!=='page') {
      S.latestPrompt=S.draft;S.draft='';S.goalDecision=true;S.pending=true;S.phase='idle';P.render();return;
    }
    if (S.mode==='page') {
      if (!/改|调整|表格|精简|补充|删除/.test(S.draft)) {
        S.stageReply='这份合成简报有 2 项待核，来源见文末。普通提问不会新增版本。';S.draft='';P.render();return;
      }
      if (S.readVersion<S.version) return P.dialog('这份文档已有更新',
        `<p>你正在看第 ${S.readVersion} 版，最新为第 ${S.version} 版。修改要求会保留，打开最新版后再提交。</p>`,'打开最新版',()=>P.openPage());
      S.revision=true;S.stageReply='';
    } else S.latestPrompt=S.draft;
    S.sentAttachment=S.attachment;S.attachment=false;S.attachmentLabel='';S.draft='';S.phase='sending';P.render();
  }
  function rootAction(action,el) {
    switch(action) {
      case 'guide': guide();break;
      case 'advance':advance();break;
      case 'chat':P.openChat(el.dataset.id);break;
      case 'panel': S.navOpen=false;S.mode='chat';S.panel=el.dataset.id;P.panels?.reset?.();P.render();break;
      case 'panel:close':P.closePanel();break;
      case 'identity':S.panel=S.chat==='group'?'group':'assistant';P.panels?.reset?.();P.render();break;
      case 'nav-toggle':
        if(compact())S.navOpen=!S.navOpen;else S.navExpanded=!S.navExpanded;
        P.render();document.querySelector(S.navOpen || !compact() ? '#nav-toggle' : '#nav-open')?.focus();break;
      case 'nav-close':closeNavigation();break;
      case 'review-toggle': {
        const open=document.body.classList.toggle('review-open');
        el.setAttribute('aria-expanded',String(open));break;
      }
      case 'account':accountMenu();break;
      case 'account-settings':document.querySelector('#account-menu').hidePopover();P.openSettings();break;
      case 'settings-models':P.openSettings('models');break;
      case 'settings-search':P.openSettings('search');break;
      case 'close-settings':P.closeSettings();break;
      case 'close-dialog':document.querySelector('#action-dialog').close();returnFocus?.isConnected&&returnFocus.focus();break;
      case 'theme':S.theme=S.theme==='light'?'dark':'light';document.documentElement.dataset.theme=S.theme;
        document.querySelector('#account-menu').hidePopover();P.render();document.querySelector('#account-trigger')?.focus();break;
      case 'open-page':P.openPage();break;
      case 'close-page':S.mode='chat';S.share=false;P.render();document.querySelector('.page-card')?.focus();break;
      case 'share':S.share=!S.share;P.render();break;
      case 'export-md':P.download('md');break;
      case 'export-html':P.download('html');break;
      case 'toggle-away':S.awayCollapsed=!S.awayCollapsed;P.render();break;
      case 'locate-page':document.querySelector('.page-card')?.scrollIntoView({block:'center'});
        document.querySelector('.page-card')?.focus({preventScroll:true});break;
      case 'locate-decision':document.querySelector('#decision-card')?.scrollIntoView({block:'center'});
        document.querySelector('#decision-card button')?.focus({preventScroll:true});break;
      case 'confirm-plan':S.pending=false;S.goalDecision=false;S.goalCreated=true;S.planEnabled=true;P.panels?.syncPlan?.();
        S.decisionResult='计划已保存：每周一 '+S.planTime+' · 上海时间。首轮尚未执行，已关联「持续跟进项目周会」。';P.render();break;
      case 'decline-plan':S.pending=false;S.goalDecision=false;S.planEnabled=false;S.decisionResult=
        '本次没有安排自动跟进。已完成的简报仍然保留。';P.render();break;
      case 'edit-plan':P.dialog('修改跟进计划',field('plan-name','计划名称',S.planName)+field('plan-time','每周一时间',S.planTime)+
        '<p class="muted">上海时间 · 保存草稿后返回原卡片确认。</p>','保存草稿',()=>{const time=document.querySelector('#plan-time').value;
          if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)){P.toast('时间应为 00:00–23:59，原草稿保留。');return;}S.planName=
            document.querySelector('#plan-name').value.trim()||S.planName;S.planTime=time;P.render();P.toast('计划草稿已更新，请在原卡片上确认。');});break;
      case 'stop':S.phase='stopped';S.revision=false;S.stageReply='本次修订已停止，原文档没有改变。';P.render();break;
      case 'retry':S.phase='sending';P.render();break;
      case 'reconcile':reconcile();break;
      case 'copy':navigator.clipboard?.writeText('会前简报准备好了，保留了2项待核。合成演示。').then(()=>P.toast('回复已复制')).catch(()=>
        P.toast('浏览器未允许复制，可选择正文复制。'));break;
      case 'starter':S.draft=({brief:'根据本次会议材料准备会前简报：议题、各方立场、需要我拍板的问题。',minutes:'把本次会议记录整理成纪要：决策、行动项、负责人、期限，没写清的标为待核。',
        follow:'对比上次纪要和本次记录，列出没有推进的行动项。'})[el.dataset.id];S.attachment=true;P.render();document.querySelector('#prompt').focus();break;
      case 'attach':P.dialog('添加本次资料',
        `<p class="muted">原型只使用合成资料，不读取你的文件。</p>${btn(`${ic('file')}<span>项目周会记录.txt<small>合成样例 · 仅随下一条消息</small></span\
>${ic('plus')}`,'add-sample','dialog-option')}${btn(`${ic('monitor')}<span>分享应用快照<small>未来能力的交互演示</small></span>${ic('ch\
evron')}`,'open-appshots','dialog-option')}`,null);break;
      case 'add-sample':S.attachment=true;document.querySelector('#action-dialog').close();P.render();break;
      case 'open-appshots':document.querySelector('#action-dialog').close();P.openSettings('appshots');break;
      case 'remove-attachment':S.attachment=false;P.render();break;
      case 'source-detail':P.dialog('本次资料快照',`<p>《项目周会记录》第 4 版</p><p>《行动项清单》第 2 版</p><div class="notice">提交时已冻结。之后的资料修改不会替换这一版成果的依据。此处为合\
成演示。</div>`,'返回阅读',()=>{});break;
      case 'new':S.navOpen=false;P.render();P.dialog('新建',
        `${btn(`${ic('sparkles')}<span>新建助手<small>让一位助手长期负责一件事</small></span>${ic('chevron')}`,'new-bot',
          'dialog-option')}${btn(`${ic('users')}<span>新建群聊<small>让已有助手一起讨论与交付</small></span>${ic('chevron')}`,'new-group',
            'dialog-option')}`,null);break;
      case 'new-bot':P.dialog('新建助手',field('new-name','助手名称','','例如：项目助手')+field('new-role','职责（可选）','','一句话说说希望它负责什么'),
        '创建助手',()=>{const name=document.querySelector('#new-name').value.trim()||'项目助手';S.customBots.push(name);const id=
          'custom'+(S.customBots.length-1);S.customBotDetails[id]={name,duty:
            document.querySelector('#new-role').value.trim()};P.openChat(id);P.toast('助手已创建，尚未授予外部工具权限。');});break;
      case 'new-group':P.dialog('新建群聊',field('new-group-name','群聊名称','项目周会')+
        '<p>主持：Daily</p><div class="field"><label><input id="member-meeting" type="checkbox" checke\
d> 会议助手</label><label><input id="member-research" type="checkbox" checked> 研究助手</label></d\
iv>','创建群聊',()=>{S.groupName=document.querySelector('#new-group-name').value.trim()||'项目周会';S.groupMembers=['daily',...[
  'meeting','research'].filter(id=>document.querySelector('#member-'+id).checked)];if(S.groupMembers.length===1){
    S.groupMembers.push('meeting');P.toast('演示群已加入会议助手，群聊至少需要一位专业助手。');}S.groupArchived=false;S.groupCreated=true;
      conversations.group=emptyChat();P.openChat('group');});break;
      default:return false;
    }
    return true;
  }
  document.addEventListener('DOMContentLoaded',()=>{
    P.render();
    matchMedia('(max-width:760px)').addEventListener('change',()=>{S.navOpen=false;P.render();});
    const menu=document.querySelector('#account-menu');
    menu.addEventListener('toggle',()=>document.querySelector('#account-trigger')?.setAttribute(
      'aria-expanded',String(menu.matches(':popover-open'))));
    const tip=document.querySelector('#nav-tip');
    const showTip=event=>{
      const trigger=event.target.closest('[data-tooltip]');
      if(!trigger || S.navExpanded || compact())return;
      const rect=trigger.getBoundingClientRect();tip.textContent=trigger.dataset.tooltip;
      tip.style.left=rect.right+8+'px';tip.style.top=rect.top+rect.height/2+'px';tip.hidden=false;
    };
    for(const event of ['pointerover','focusin'])document.addEventListener(event,showTip);
    for(const event of ['pointerout','focusout','click'])document.addEventListener(event,()=>tip.hidden=true);
    document.addEventListener('click',event=>{
      const el=event.target.closest('[data-action]');if(!el)return;
      const action=el.dataset.action;
      if (rootAction(action,el)) return;
      if (P.settings?.onAction(action,el)) return;
      if (P.panels?.onAction(action,el)) return;
      P.toast('这个操作还未加入演示。');
    });
    document.addEventListener('submit',event=>{if(event.target.id==='composer'){event.preventDefault();submit();}});
    document.addEventListener('input',event=>{
      if(event.target.id==='prompt'){S.draft=event.target.value;document.querySelector('.send').disabled=!S.draft.trim();
        event.target.style.height='44px';event.target.style.height=Math.min(event.target.scrollHeight,120)+'px';return;}
      P.settings?.onInput?.(event.target);P.panels?.onInput?.(event.target);
    });
    document.addEventListener('change',event=>{
      if(event.target.id==='scenario')return scenario(event.target.value);
      P.settings?.onChange?.(event.target);P.panels?.onInput?.(event.target);
    });
    document.addEventListener('keydown',event=>{
      if(event.isComposing || event.keyCode===229)return;
      if(menu.matches(':popover-open') && event.key==='Tab') {
        const items=[...menu.querySelectorAll('button')];
        if((event.shiftKey && document.activeElement===items[0]) || (!event.shiftKey && document.activeElement===items.at(-1))) {
          event.preventDefault();menu.hidePopover();
          document.querySelector(event.shiftKey || S.navOpen ? '#account-trigger' :
             '[data-action="identity"],.stage-header button')?.focus();
          return;
        }
      }
      if(compact() && S.panel && event.key==='Tab' && !document.querySelector('dialog[open]')) {
        const items=[...document.querySelectorAll('#panel button:not(:disabled),#panel input,#panel textarea,#panel select')];
        if(event.shiftKey && document.activeElement===items[0]){event.preventDefault();items.at(-1)?.focus();}
        else if(!event.shiftKey && document.activeElement===items.at(-1)){event.preventDefault();items[0]?.focus();}
      }
      if(menu.matches(':popover-open') && ['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
        event.preventDefault();const items=[...menu.querySelectorAll('button')];
        const current=items.indexOf(document.activeElement);
        const next=event.key==='Home'?0:event.key==='End'?items.length-1:
          (current+(event.key==='ArrowDown'?1:-1)+items.length)%items.length;
        items[next].focus();return;
      }
      if(S.navOpen && compact() && !document.querySelector('dialog[open]') && !menu.matches(':popover-open')) {
        if(event.key==='Escape'){event.preventDefault();closeNavigation();return;}
        if(event.key==='Tab') {
          const items=[...document.querySelectorAll('.rail button')];
          if(event.shiftKey && document.activeElement===items[0]){event.preventDefault();items.at(-1).focus();}
          else if(!event.shiftKey && document.activeElement===items.at(-1)){event.preventDefault();items[0].focus();}
        }
      }
      if(event.key==='Escape' && document.body.classList.contains('review-open')) {
        document.body.classList.remove('review-open');
        document.querySelector('.review-toggle').setAttribute('aria-expanded','false');return;
      }
      if(menu.matches(':popover-open') && event.key==='Escape')return;

      if(event.target.id==='prompt' && event.key==='Enter'&&!event.shiftKey){event.preventDefault();submit();}
      if(event.key==='Escape'&&!document.querySelector('dialog[open]')){
        if(S.share){S.share=false;P.render();}else if(S.panel)P.closePanel();else if(S.mode==='page'){S.mode='chat';P.render();}
      }
    });
    document.querySelector('#dialog-confirm').addEventListener('click',()=>{
      const callback=dialogAction;dialogAction=null;
      if(callback)callback();
      document.querySelector('#action-dialog').close();
    });
    document.querySelector('#settings-dialog').addEventListener('cancel',()=>{setTimeout(()=>
      document.querySelector('#prompt')?.focus(),0);});
  });
})();
