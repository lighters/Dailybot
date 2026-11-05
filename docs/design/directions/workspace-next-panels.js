(() => {
  const P = window.DailyPrototype;
  const e = P.escape;
  const local = {
    view: '', lastPanel: '', planEdit: null, material: 0, search: '', filter: 'all', period: 'all',
    members: ['daily', 'meeting', 'research'], groupName: '项目协作', web: true,
    skillEnabled: true, goalLinked: true, goalPausedPlan: false, materialVersion: 4,
    materialText: '资料接入已完成合成资料的只读验证，验收文档范围待确认。\n会议纪要首版已整理，行动项负责人及期限待核。\n是否按周准备简报，等待用户确认。',
    materialHistory: [
      '本次项目周会讨论资料接入、会议纪要和后续跟进。验收文档范围待确认。',
      '资料接入已完成合成资料的只读验证，验收文档范围待确认。',
      '资料接入已完成合成资料的只读验证，验收文档范围待确认。\n会议纪要首版已整理，行动项负责人及期限待核。',
      '资料接入已完成合成资料的只读验证，验收文档范围待确认。\n会议纪要首版已整理，行动项负责人及期限待核。\n是否按周准备简报，等待用户确认。'
    ],
    materialSelectedVersion: 1,
    memory: '涉及负责人、日期和承诺时，保留来源；没有依据的内容标为待核。',
    plans: [{ id: 1, name: '会前简报', content: '整理项目进展、风险与待确认事项。', time: '09:00', day: '每周一' }],
    bots: {
      daily: { name: 'Daily', role: '你的日常工作助手', duty: '把交代的工作推进到可核对的结果，协调专业助手。', icon: 'sparkles' },
      meeting: { name: '会议助手', role: '让每次会议都有下一步', duty: '准备会前材料、整理会议纪要，明确行动项与待核信息。', icon: 'file' },
      research: { name: '研究助手', role: '依据来源，回答问题', duty: '查找公开资料，对照多方来源，整理可追溯的研究结论。', icon: 'globe' }
    }
  };
  const title = '项目周会 · 会前简报';
  const goalTitle = '持续跟进项目周会';
  const names = { assistant: '助手详情', group: '群聊详情', results: '成果', pending: '待处理', goals: '目标' };
  const isCustom = () => P.state.chat.startsWith('custom');
  const customData = {};
  function data() {
    if (!isCustom()) return local;
    customData[P.state.chat] ||= {
      plans: [], materialVersion: 0, materialName: '', materialText: '', materialHistory: [],
      materialSelectedVersion: 1, memory: '', web: true, skillEnabled: false
    };
    return customData[P.state.chat];
  }
  function bot() {
    const id = P.state.chat;
    if (!local.bots[id]) {
      const detail = P.state.customBotDetails?.[id];
      local.bots[id] = { name: detail?.name || '助手', duty: detail?.duty || '', role: '你的专业助手', icon: 'sparkles' };
    }
    return local.bots[id];
  }
  const button = (label, action, className = '', extra = '') =>
    `<button class="action-button ${className}" data-action="panels:${action}" ${extra}>${label}</button>`;
  const row = (name, description, action, icon = 'file', extra = '') =>
    `<button class="wp-row" data-action="panels:${action}" ${extra}>
      <span class="wp-row-icon">${P.icon(icon)}</span><span class="wp-row-copy">
      <strong>${name}</strong><small>${description}</small></span>${P.icon('chevron')}</button>`;
  const section = (heading, content, action = '') =>
    `<section class="wp-section"><div class="wp-section-heading"><h3>${heading}</h3>${action}</div>${content}</section>`;
  const note = (content, kind = '') => `<div class="wp-note ${kind}">${content}</div>`;
  const badge = (content, kind = '') => `<span class="wp-badge ${kind}">${content}</span>`;
  const toggle = (checked, action, label, disabled = false, extra = '') =>
    `<button class="wp-toggle" role="switch" aria-checked="${checked}" aria-label="${e(label)}"
      data-action="panels:${action}" ${disabled ? 'disabled' : ''} ${extra}><span></span></button>`;
  const field = (label, id, value, multiline = false) =>
    `<label class="wp-field"><span>${label}</span>${multiline
      ? `<textarea id="${id}" rows="5">${e(value)}</textarea>`
      : `<input id="${id}" value="${e(value)}" required>`}</label>`;
  const empty = (heading, text, icon = 'file') =>
    `<div class="wp-empty"><span>${P.icon(icon)}</span><h3>${heading}</h3><p>${text}</p></div>`;
  const planEnabled = plan => plan.id === 1 ? P.state.planEnabled : plan.enabled !== false;
  const planState = () => P.state.pending ? '待你确认' : P.state.planEnabled ? '已开启' : '已暂停';
  const planRows = () => data().plans.map(plan => `<div class="wp-plan-row">
    <button class="wp-plan-copy" data-action="panels:plan-edit" data-id="${plan.id}">
      <strong>${e(plan.name)}</strong><small>${e(plan.day)} ${e(plan.time)} · ${plan.id === 1 && P.state.pending ? '待你确认' :
         planEnabled(plan) ? '已开启' : '已暂停'}</small></button>
    ${plan.id === 1 && P.state.pending ? '' : toggle(planEnabled(plan), 'plan-toggle', `${planEnabled(plan) ? '暂停' : '开启'}${plan.name}`,
      plan.id === 1 && P.state.pending, `data-id="${plan.id}"`)}
    ${button('删除', 'plan-delete', 'quiet danger wp-plan-delete', `data-id="${plan.id}" aria-label="删除计划${e(plan.name)}"`)}
  </div>`).join('');
  const workRows = () => row('会前简报已交付', '今天 09:02 · 会议助手 · 2 次请求', 'work-detail', 'check')
    + row('公开资料检索未完成', '昨天 16:20 · 研究助手 · 网络连接中断', 'work-failed', 'globe');

  function assistant() {
    const current = bot();
    return `<div class="wp-identity">${P.avatar(P.state.chat)}
      <div><h2>${e(current.name)}</h2><p>${e(current.role)}</p></div>
      ${button('编辑', 'assistant-edit')}</div><p class="wp-duty">${e(current.duty)}</p>
      <div class="wp-responsibility"><span class="wp-eyebrow">正在负责</span>
      <strong>${isCustom() ? '还没有交代持续工作' : P.state.goalCreated ? goalTitle : '还没有持续目标'}</strong>
      <p>${!isCustom() && P.state.hasPage ? '最近交付：会前简报第 ' + P.state.version + ' 版' : '从聊天里交代第一件事开始'}</p>
      <div class="wp-meta ${!isCustom() && P.state.pending ? 'attention' : ''}">${!isCustom() && P.state.pending ?
         '1 件等你决定' : '没有待处理事项'}<span>本机宿主 · 演示状态</span></div></div>
      ${section('计划', data().plans.length ? planRows() : '<p class="wp-muted">还没有计划。</p>',
        button(P.icon('plus') + ' 添加', 'plan-add'))}
      ${section('资料', data().materialVersion ? row(e(data().materialName || '项目周会记录'),
        `文字资料 · 第 ${data().materialVersion} 版`, 'material', 'file') : '<p class="wp-muted">还没有长期资料。</p>',
        button(data().materialVersion ? '全部' : '添加资料', data().materialVersion ? 'materials' : 'material-edit'))}
      ${section('能力', `<div class="wp-setting-row"><div><strong>读取公开网页</strong>
        <small>可以读取你提供的公开链接</small></div>${toggle(data().web, 'web-toggle', '读取公开网页')}</div>
        ${row('可用能力', '查看这个助手可以做什么', 'abilities', 'shield')}
        ${row('技能', data().skillEnabled ? '已启用 1 项' : '还没有启用技能', 'skills', 'sparkles')}
        ${row('连接', '资源范围与授权', 'connections', 'link')}
        ${row('记忆', '这个助手专用的工作偏好', 'memory', 'brain')}
        ${row('电脑', '尚未授权本机操作', 'computer', 'monitor')}`)}
      ${section('最近运行', isCustom() || !P.state.hasPage ? '<p class="wp-muted">还没有工作记录。</p>' : workRows(),
        isCustom() || !P.state.hasPage ? '' : button('全部', 'work'))}`;
  }

  function assistantEdit() {
    const current = bot();
    return `<p class="wp-intro">让助手知道它负责什么。修改只影响之后的新工作。</p>
      ${field('名称', 'wp-bot-name', current.name)}${field('一句话介绍', 'wp-bot-role', current.role)}
      ${field('职责', 'wp-bot-duty', current.duty, true)}<p class="wp-form-error" id="wp-form-error" role="alert"></p>
      <div class="wp-actions">${button('保存修改', 'assistant-save', 'primary')}${button('取消', 'back')}</div>`;
  }

  function planEditor() {
    const plan = data().plans.find(item => item.id === local.planEdit);
    return `<p class="wp-intro">告诉助手在什么时间做什么，结果会回到原聊天。</p>
      ${field('计划名称', 'wp-plan-name', plan?.name || '')}
      ${field('每次要做的事', 'wp-plan-content', plan?.content || '', true)}
      <div class="wp-fields-two"><label class="wp-field"><span>重复</span><select id="wp-pla\
n-day">
      ${['每周一', '每个工作日', '每天'].map(day => `<option ${plan?.day === day ? 'selected' : ''}>${day}</option>`).join('')}
      </select></label><label class="wp-field"><span>时间</span>
      <input id="wp-plan-time" type="time" value="${plan?.time || '09:00'}" required></label></div>
      ${note('北京时间（上海）· 本机宿主运行时执行。保存后尚未运行，不代表已交付成果。')}
      <p class="wp-form-error" id="wp-form-error" role="alert"></p>
      <div class="wp-actions">${button('保存计划', 'plan-save', 'primary')}${button('取消', 'back')}</div>
      ${plan ? `<div class="wp-bottom-action">${button('删除计划', 'plan-delete', 'danger', `data-id="${plan.id}"`)}</div>` : ''}`;
  }

  function group() {
    const groupName = P.state.groupName || local.groupName;
    return `<div class="wp-identity"><span class="wp-avatar">${P.icon('users')}</span>
      <div><h2>${e(groupName)}</h2><p>群聊 · Daily 主持</p></div>${button('编辑', 'group-edit')}</div>
      ${section('成员', local.members.map(id => `<div class="wp-member"><span class="wp-member-avatar">
        ${P.icon(local.bots[id].icon)}</span><div><strong>${e(local.bots[id].name)}</strong>
        <small>${id === 'daily' ? '主持 · 协调与收尾' : e(local.bots[id].role)}</small></div>
        ${id !== 'daily' ? button('移出', 'member-remove', 'quiet danger', `data-member="${id}"`) : badge('主持')}
        </div>`).join('') + row('添加助手', '让已有助手加入这个群', 'members', 'plus'))}
      ${section('谁在什么时候说话', '<p class="wp-muted">没有 @ 时由 Daily 回答。</p>'
        + '<p class="wp-muted">点名多位助手时，按你的顺序依次发言。后面的助手会参考前面的结果。</p>')}
      ${section('最近运行', workRows(), button('全部', 'work'))}
      <div class="wp-bottom-action">${button('归档群聊', 'group-archive', 'danger')}</div>`;
  }

  function materials() {
    if (isCustom()) return data().materialVersion
      ? row(e(data().materialName), `文字资料 · 第 ${data().materialVersion} 版`, 'material', 'file')
      : empty('还没有长期资料', '在助手详情添加，只用于这个助手的新工作。');
    return `<p class="wp-intro">此助手的长期资料。新工作使用提交时的版本，本次附件不会自动放进这里。</p>
      ${row('项目周会记录', `文字资料 · 第 ${data().materialVersion} 版 · 今天更新`, 'material', 'file')}
      ${row('行动项清单', '文字资料 · 第 2 版 · 昨天更新', 'material-agenda', 'file')}`;
  }

  function materialDetail(agenda = false) {
    return `${badge('长期资料')}<p class="wp-intro">仅供当前助手的新工作使用，已经提交的工作仍保留原资料快照。</p>
      <dl class="wp-facts"><dt>当前版本</dt><dd>第 ${agenda ? 2 : data().materialVersion} 版</dd>
      <dt>读取状态</dt><dd>全文已读取 · 未截断</dd><dt>来源</dt><dd>手动添加的文字 · 合成示例</dd></dl>
      <div class="wp-document">${agenda
        ? '1. 确认本轮验收覆盖的文档清单。\n2. 补齐未完成行动项的负责人及截止时间，尚未明确的继续标为待核。\n3. 确认是否按周准备项目简报。'
        : e(data().materialText)}</div>
      ${!agenda ? `<div class="wp-actions">${button('更新资料', 'material-edit')}${button('查看版本', 'material-versions')}</div>` : ''}`;
  }

  function results() {
    const matches = title.includes(local.search) && local.filter !== 'research' && local.period !== 'older';
    return `${section('计划结果', `<div class="wp-next"><span class="wp-eyebrow">接下来</span>
      <strong>${!P.state.pending && P.state.planEnabled && local.plans.length
        ? '周一 ' + e(P.state.planTime || '09:00') + ' · ' + e(P.state.planName || '项目周会简报')
        : '暂时没有已开启的计划'}</strong>
      <small>${P.state.pending ? '先在原聊天确认计划，再安排执行' : P.state.planEnabled ? '会议助手 · 北京时间' : '重新开启计划后会显示下一次时间'}</small></div>
      ${P.state.hasPage ? row(title, '今天 09:02 · 会议助手 · 已交付', 'read', 'file')
        + row('行业动态', '昨天 16:20 · 未完成，尚无成果', 'work-failed', 'globe')
        : empty('还没有计划交付', '计划执行后，结果会回到聊天和这里。')}`)}
      ${section('已保存', `<label class="wp-search">${P.icon('search')}
      <input id="wp-result-search" type="search" placeholder="搜索已保存的成果" value="${e(local.search)}"
        data-panel-input="search" aria-label="搜索已保存的成果"></label>
      <div class="wp-filters"><select data-panel-input="filter" aria-label="按助手筛选">
      ${[['all', '所有助手'], ['meeting', '会议助手'], ['research', '研究助手']]
        .map(([key, name]) => `<option value="${key}" ${local.filter === key ? 'selected' : ''}>${name}</option>`).join('')}
      </select><select data-panel-input="period" aria-label="按时间筛选">
      ${[['all', '所有时间'], ['week', '最近 7 天'], ['older', '更早']]
        .map(([key, name]) => `<option value="${key}" ${local.period === key ? 'selected' : ''}>${name}</option>`).join('')}
      </select></div><div id="wp-results-list">${resultList(matches)}</div>`)}`;
  }

  function resultList(matches) {
    if (!P.state.hasPage) return empty('还没有成果', '先在聊天里交代一件工作，交付后可以在这里收录。');
    return P.state.saved && matches ? `<div class="wp-result-item">${row(title,
      `会议助手 · 第 ${P.state.version} 版 · 今天 09:08`, 'read', 'file')}
      ${button('历史与管理 ' + P.icon('chevron'), 'history', 'quiet wp-result-manage')}</div>`
      : empty(P.state.saved ? '没有匹配的成果' : '还没有收录成果',
        P.state.saved ? '试试其他关键词，或更改筛选条件。' : '你可以从计划结果打开文档，之后再收录。');
  }

  const pageKind = version => P.state.pageKinds?.[version] || 'list';
  function versionSummary(version) {
    const restored = P.state.restoredVersions?.[version] || local.restoredVersions?.[version];
    if (restored) return '从第 ' + restored + ' 版恢复，旧版保留';
    if (version === 1) return '首次整理会前材料';
    if (pageKind(version) === pageKind(version - 1)) {
      return '风险与待核保持' + (pageKind(version) === 'list' ? '列表' : '表格') + '，保留原始来源';
    }
    return pageKind(version) === 'table' ? '将风险调整为表格，保留待核事项' : '将风险恢复为列表';
  }
  function riskSection(kind) {
    if (kind === 'list') return '<ul><li><strong>资料范围未定：</strong>目前只有样例资料，具体验收清单需要在会上确认。</li>'
      + '<li><strong>行动项不完整：</strong>负责人及截止时间缺失，不自动补写。</li></ul>';
    return '<div class="wp-compare-table"><table><thead><tr><th>待核事项</th><th>影响</th><th>下一步</th></tr><\
/thead><tbody>'
      + '<tr><td>资料范围未定</td><td>无法确认验收边界</td><td>会上确认文档清单</td></tr>'
      + '<tr><td>负责人、期限缺失</td><td>无法追踪行动项</td><td>逐项补齐，未明确前保留待核</td></tr></tbody></table></div>';
  }
  function compareVersions() {
    const current = local.compareVersion;
    const before = pageKind(current - 1);
    const after = pageKind(current);
    const heading = `<p class="wp-intro">第 ${current - 1} 版 → 第 ${current} 版 · 风险与待核</p>`;
    if (before === after) return heading + note('这两个版本的风险段落相同，没有新增或删除。')
      + `<div class="wp-diff">${riskSection(after)}</div>`;
    return heading + `<div class="wp-diff"><small>第 ${current - 1} 版 · ${before === 'list' ? '列表' : '表格'}</small>
      <div class="wp-compare-before">${riskSection(before)}</div>
      <small>第 ${current} 版 · ${after === 'list' ? '列表' : '表格'}</small>
      <div class="wp-diff-new">${riskSection(after)}</div></div>`
      + note('待核事项与来源保留；表格明确列出影响和下一步。');
  }

  function history() {
    return `<p class="wp-intro">${title}</p><div class="wp-version-list">
      ${Array.from({ length: P.state.version }, (_, index) => P.state.version - index).map(version =>
        `<div class="wp-version"><span class="wp-version-dot"></span><div><strong>第 ${version} 版
        ${version === P.state.version ? badge('当前') : ''}</strong><p>${versionSummary(version)}</p>
        <div class="wp-inline-actions">${button('阅读', 'read-version', 'quiet', `data-version="${version}"`)}
        ${version > 1 ? button('对比上一版', 'compare', 'quiet', `data-version="${version}"`) : ''}
        ${version < P.state.version ? button('恢复为新版本', 'restore', 'quiet', `data-version="${version}"`) : ''}
        </div></div></div>`).join('')}</div>
      ${section('收录', `<p class="wp-muted">${P.state.saved ? '这份文档已在“已保存”中。' : '这份文档目前未收录。'}
      取消收录仍保留聊天和所有历史版本。</p>${button(P.state.saved ? '取消收录' : '收录到成果', 'save-toggle')}`)}`;
  }

  function pending() {
    return `<p class="wp-intro">等你决定的卡片。点一项回到它所在的聊天，在原卡片上确认、修改或拒绝。</p>
      ${P.state.pending ? section('Daily', `<button class="wp-pending-item" data-action="panels:decision">
      <span class="wp-pending-label">${P.icon('clock')} 等你决定</span><strong>${P.state.goalDecision ? '持续跟进项目周会' : '把这份简报按周准备好？'}</strong>
      <p>${e(P.state.planName || '项目周会简报')} · 每周一 ${e(P.state.planTime || '09:00')}，请核对计划内容。</p>
      <small>计划确认 · 今天 09:10</small>
      <span class="wp-return">回到原聊天 ${P.icon('arrow')}</span></button>`)
      : empty('现在没有等你决定的事', '需要你做决定时，会出现在这里。', 'check')}`;
  }

  function goals() {
    const labels = { active: '进行中', paused: '已暂停', completed: '已完成或结束', ended: '已完成或结束' };
    return `<p class="wp-intro">你交代要持续推进的事。进展来自确切关联的交付，不用任务次数代替完成情况。</p>
      ${P.state.goalCreated ? section(labels[P.state.goalStatus], row(goalTitle,
        `Daily · ${P.state.goalStatus === 'active' ? '已交付会前简报，验收日期待核' : goalStatusLabel()} · 今天更新`,
        'goal-detail', 'check'))
      : empty('还没有目标', '在聊天里说“帮我持续跟进……”，确认目标提议后会出现在这里。', 'check')}`;
  }

  function goalStatusLabel() {
    return { active: '进行中', paused: '已暂停', completed: '已完成', ended: '已结束' }[P.state.goalStatus];
  }

  function goalDetail() {
    const closed = ['completed', 'ended'].includes(P.state.goalStatus);
    return `${badge(goalStatusLabel(), P.state.goalStatus === 'paused' ? 'wp-warning' : '')}
      <h2 class="wp-detail-title">${goalTitle}</h2>
      ${section('完成条件', '<p>项目完成验收，所有未决事项都有明确负责人和处理结果。</p>')}
      ${section('最近进展', '<p>会前材料已准备，风险和行动项已整理。</p>'
        + note('仍待核对：验收时间与负责人。当前交付不代表目标已完成。', 'wp-warning'))}
      ${section('每次交付', row(title, `明确关联的交付 · 第 ${P.state.version} 版`, 'read', 'file'))}
      ${!closed ? section('第一步', '<p>先整理项目进展，列出本周需要决定的事。</p>') : ''}
      <dl class="wp-facts"><dt>负责助手</dt><dd>Daily ${button('到聊天', 'daily-chat')}</dd>
      <dt>创建时间</dt><dd>2026 年 11 月 4 日 09:00</dd></dl>
      ${section('Daily 的计划', local.plans.length ? `<div class="wp-setting-row"><div><strong>会前简报</strong>
      <small>${local.goalLinked ? '已关联此目标' : '未关联此目标'} · ${planState()}</small></div>
      ${toggle(local.goalLinked, 'goal-link', '将会前简报关联到此目标', closed)}</div>
      <p class="wp-muted">${closed ? '目标已' + (P.state.goalStatus === 'completed' ? '完成' : '结束') + '，不能再调整计划关联。'
        : '关联计划随目标暂停。继续目标时，仅恢复由目标暂停的计划。'}</p>` : '<p class="wp-muted">还没有计划。</p>')}
      ${!closed ? `<div class="wp-goal-actions">${button(P.state.goalStatus === 'active' ? '暂停目标' : '继续目标',
        'goal-toggle', 'primary')}${button('标为完成', 'goal-complete')}${button('结束目标', 'goal-end', 'danger')}</div>` : ''}`;
  }

  function subpage() {
    switch (local.view) {
      case 'assistant-edit': return ['编辑助手', assistantEdit()];
      case 'plan-edit': return [local.planEdit ? '编辑计划' : '添加计划', planEditor()];
      case 'materials': return ['资料', materials()];
      case 'material': return [data().materialName || '项目周会记录', materialDetail()];
      case 'material-agenda': return ['行动项清单', materialDetail(true)];
      case 'material-edit': return [data().materialVersion ? '更新资料' : '添加资料',
        (!data().materialVersion ? field('资料名称', 'wp-material-name', '') : '')
        + field('资料正文', 'wp-material-text', data().materialText, true)
        + note('保存会生成新版本，旧资料版本继续保留。') + button('保存新版本', 'material-save', 'primary')];
      case 'material-versions': return ['资料版本', Array.from({ length: data().materialVersion }, (_, i) =>
        row(`第 ${data().materialVersion - i} 版`, i ? '历史版本 · 原始资料保留' : '当前版本 · 今天更新',
          'material-version', 'file', `data-version="${data().materialVersion - i}"`)).join('')];
      case 'material-version': return ['资料第 ' + data().materialSelectedVersion + ' 版',
        note('正在看资料快照，不改变当前版本。')
        + `<div class="wp-document">${e(data().materialHistory[data().materialSelectedVersion - 1])}</div>`];
      case 'abilities': return ['可用能力', row('公开网页', data().web ? '已开启 · 读取公开链接' : '已关闭', 'web-toggle', 'globe')
        + note('可以整理你提供的资料、生成文档。发送消息、修改外部数据和本机执行未自动授权。')];
      case 'skills': return ['技能', '<p class="wp-intro">技能提供工作方法，不会额外授予外部权限。</p>'
        + `<div class="wp-setting-row"><div><strong>会议纪要</strong><small>提取决定、负责人、时间与待核事项</small></div\
>
        ${toggle(data().skillEnabled, 'skill-toggle', '启用会议纪要技能')}</div>`];
      case 'connections': return ['连接', empty('尚未授予工作应用', '在设置中连接应用后，可以在这里选择此助手可访问的资源。', 'link')];
      case 'computer': return ['电脑', empty('尚未授权本机操作', '此助手可以处理聊天中的资料；本机文件与命令执行仍未授权。', 'monitor')];
      case 'memory': return ['记忆', '<p class="wp-intro">这些偏好仅用于此助手。所有助手共用的记忆在设置中管理。</p>'
        + field('工作偏好', 'wp-memory', data().memory, true) + button('保存记忆', 'memory-save', 'primary')];
      case 'work': return ['工作记录', workRows()];
      case 'work-detail': return ['工作记录', badge('已交付') + `<h2 class="wp-detail-title">会前简报</h2>
        <dl class="wp-facts"><dt>完成时间</dt><dd>今天 09:02</dd><dt>请求数</dt><dd>2 次 · 合成演示</dd>\

        <dt>输入资料</dt><dd>项目周会记录第 4 版、行动项清单第 2 版</dd></dl>
        <ol class="wp-timeline"><li>读取 2 份资料</li><li>整理风险与待确认事项</li><li>生成会前简报</li></ol>
        ${button('阅读成果', 'read', 'primary')}`];
      case 'work-failed': return ['工作记录', badge('未完成', 'wp-warning') + '<h2 class="wp-detail-title">行业动态</h2>'
        + note('检索时连接中断，尚未产生可交付的成果。之前已经保存的工作不受影响。', 'wp-warning')
        + '<p class="wp-muted">昨天 16:20 · 1 次请求 · 合成演示</p>' + button('回到研究助手', 'research-chat', 'primary')];
      case 'group-edit': return ['编辑群聊', field('群聊名称', 'wp-group-name', P.state.groupName || local.groupName)
        + '<p class="wp-form-error" id="wp-form-error" role="alert"></p>' + button('保存名称', 'group-save', 'primary')];
      case 'members': return ['添加助手', Object.entries(local.bots).filter(([id]) => !local.members.includes(id))
        .map(([id, item]) => row(e(item.name), e(item.role), 'member-add', item.icon, `data-member="${id}"`)).join('')
        || empty('所有助手都在群里', '可以从“新建”创建其他专业助手。', 'users')];
      case 'history': return ['历史与管理', history()];
      case 'compare': return ['版本对比', compareVersions()];
      case 'goal-detail': return ['目标详情', goalDetail()];
      default: return null;
    }
  }

  function render() {
    for (const [id, detail] of Object.entries(P.state.customBotDetails || {})) {
      local.bots[id] ||= { ...detail, role: '你的专业助手', icon: 'sparkles' };
    }
    if (P.state.groupMembers) local.members = P.state.groupMembers.filter(id => local.bots[id]);
    if (local.lastPanel !== P.state.panel || local.lastChat !== P.state.chat) {
      local.lastChat = P.state.chat;
      local.view = '';
      local.lastPanel = P.state.panel;
    }
    const sub = subpage();
    const content = sub ? sub[1] : ({ assistant, group, results, pending, goals }[P.state.panel]?.() || '');
    const backLabel = local.view === 'compare' ? '返回历史与管理' : '返回' + (names[P.state.panel] || '详情');
    return `<div class="wp-panel"><header class="wp-panel-header"><div>
      ${sub ? button(P.icon('back') + backLabel, 'back', 'quiet wp-back') : ''}
      <h2>${sub ? sub[0] : names[P.state.panel] || '详情'}</h2></div>
      <button class="quiet wp-icon-button" data-action="panel:close" aria-label="关闭面板">${P.icon('close')}</button>
      </header><div class="wp-panel-body">${content}</div></div>`;
  }

  const input = id => document.getElementById(id)?.value.trim() || '';
  function invalid(message) {
    const target = document.getElementById('wp-form-error');
    if (target) target.textContent = message;
    else P.toast(message);
  }
  function onAction(action, element) {
    if (!action.startsWith('panels:')) return false;
    const name = action.slice(7);
    const navigate = ['assistant-edit', 'materials', 'material', 'material-agenda', 'material-edit', 'material-versions',
      'abilities', 'skills', 'connections', 'computer', 'memory', 'work', 'work-detail', 'work-failed', 'group-edit',
      'members', 'history', 'goal-detail'];
    if (navigate.includes(name)) local.view = name;
    else if (name === 'back') local.view = local.view === 'compare' ? 'history' : '';
    else if (name === 'assistant-save') {
      if (!input('wp-bot-name')) { invalid('请填写助手名称。'); return true; }
      Object.assign(bot(), { name: input('wp-bot-name'), role: input('wp-bot-role'), duty: input('wp-bot-duty') });
      P.state.assistantNames ||= {};
      P.state.assistantNames[P.state.chat] = bot().name;
      if (isCustom()) P.state.customBotDetails[P.state.chat] = { name: bot().name, duty: bot().duty };
      local.view = ''; P.toast('助手已更新，新工作会使用这些职责。');
    } else if (name === 'plan-add' || name === 'plan-edit') {
      local.planEdit = name === 'plan-add' ? null : Number(element.dataset.id);
      local.view = 'plan-edit';
    } else if (name === 'plan-save') {
      if (!input('wp-plan-name') || !input('wp-plan-content') || !input('wp-plan-time')) {
        invalid('请填写计划名称、工作内容和时间。'); return true;
      }
      const next = { id: local.planEdit || Date.now(), name: input('wp-plan-name'),
        content: input('wp-plan-content'), day: input('wp-plan-day'), time: input('wp-plan-time'), enabled: true };
      if (local.planEdit) data().plans = data().plans.map(item => item.id === local.planEdit ? next : item);
      else data().plans.push(next);
      if (next.id === 1) {
        P.state.planName = next.name; P.state.planTime = next.time; P.state.planEnabled = true;
      }
      local.view = ''; P.toast('计划已保存 · 尚未执行。');
    } else if (name === 'plan-toggle') {
      const selected = data().plans.find(item => item.id === Number(element.dataset.id));
      if (selected.id === 1) P.state.planEnabled = !P.state.planEnabled;
      else selected.enabled = !planEnabled(selected);
      local.goalPausedPlan = false;
      P.toast(planEnabled(selected) ? '计划已开启。' : '计划已暂停，历史结果保留。');
    } else if (name === 'plan-delete') {
      const selected = data().plans.find(item => item.id === Number(element.dataset.id));
      P.dialog('删除计划“' + selected.name + '”？', '<p>以后不会再按时运行；已经运行过的结果会保留。</p>',
        '删除计划', () => {
          data().plans = data().plans.filter(item => item.id !== selected.id);
          if (selected.id === 1) P.state.planEnabled = false;
          local.view = ''; P.render();
        });
      return true;
    } else if (name === 'web-toggle') data().web = !data().web;
    else if (name === 'skill-toggle') data().skillEnabled = !data().skillEnabled;
    else if (name === 'memory-save') { data().memory = input('wp-memory'); P.toast('此助手的记忆已保存。'); }
    else if (name === 'material-save') {
      if (!input('wp-material-text')) { invalid('资料正文不能为空。'); return true; }
      if (!data().materialVersion && !input('wp-material-name')) { invalid('请填写资料名称。'); return true; }
      if (!data().materialVersion) data().materialName = input('wp-material-name');
      data().materialText = input('wp-material-text'); data().materialVersion += 1;
      data().materialHistory.push(data().materialText);
      local.view = 'material'; P.toast('资料已保存为新版本，旧任务使用的快照保留。');
    } else if (name === 'material-version') {
      data().materialSelectedVersion = Number(element.dataset.version); local.view = 'material-version';
    }
    else if (name === 'group-save') {
      if (!input('wp-group-name')) { invalid('请填写群聊名称。'); return true; }
      local.groupName = input('wp-group-name'); P.state.groupName = local.groupName; local.view = ''; P.toast('群聊名称已更新。');
    } else if (name === 'member-remove') {
      const member = element.dataset.member;
      if (local.members.length <= 2) { P.toast('群聊至少需要保留一位专业助手。'); return true; }
      P.dialog('移出' + local.bots[member].name + '？', '<p>之前的消息和成果会保留。</p>', '移出助手', () => {
        local.members = local.members.filter(id => id !== member); P.state.groupMembers = [...local.members]; P.render();
      }); return true;
    } else if (name === 'member-add') {
      local.members.push(element.dataset.member); P.state.groupMembers = [...local.members];
      local.view = ''; P.toast('助手已加入群聊。');
    } else if (name === 'group-archive') {
      P.dialog('归档“' + (P.state.groupName || local.groupName) + '”？', '<p>群聊会从左栏移除，历史消息和成果保留。</p>',
        '归档群聊', () => { P.state.groupArchived = true; P.openChat('daily'); P.toast('群聊已归档。'); }); return true;
    } else if (name === 'read' || name === 'read-version') {
      P.openPage(name === 'read-version' ? Number(element.dataset.version) : undefined); return true;
    } else if (name === 'compare') { local.compareVersion = Number(element.dataset.version); local.view = 'compare'; }
    else if (name === 'restore') {
      const version = Number(element.dataset.version);
      P.dialog('从第 ' + version + ' 版恢复？', '<p>会生成一个新版本，所有旧版保留。</p>', '恢复为新版本', () => {
        if (P.restorePage) P.restorePage(version);
        else {
          P.state.version += 1; P.state.pageKinds ||= {}; P.state.pageKinds[P.state.version] = pageKind(version);
        }
        local.restoredVersions ||= {}; local.restoredVersions[P.state.version] = version;
        P.state.restoredVersions ||= {}; P.state.restoredVersions[P.state.version] = version;
        P.toast('已从第 ' + version + ' 版恢复为第 ' + P.state.version + ' 版。'); P.render();
      }); return true;
    } else if (name === 'save-toggle') { P.state.saved = !P.state.saved; P.toast(P.state.saved ? '已收录到成果。' : '已取消收录，原文保留。'); }
    else if (name === 'decision') { P.state.focusDecision = true; P.openChat('daily'); P.render(); return true; }
    else if (name === 'daily-chat' || name === 'research-chat') { P.openChat(name === 'daily-chat' ? 'daily' : 'research'); return true; }
    else if (name === 'goal-link') local.goalLinked = !local.goalLinked;
    else if (name === 'goal-toggle') {
      if (P.state.goalStatus === 'active') {
        P.state.goalStatus = 'paused'; local.goalPausedPlan = local.goalLinked && P.state.planEnabled;
        if (local.goalLinked) P.state.planEnabled = false;
      } else { P.state.goalStatus = 'active'; if (local.goalPausedPlan) P.state.planEnabled = true; local.goalPausedPlan = false; }
      P.toast('目标' + goalStatusLabel() + '。');
    } else if (name === 'goal-complete' || name === 'goal-end') {
      const complete = name === 'goal-complete';
      P.dialog(complete ? '标为完成？' : '结束目标？',
        `<p>“${goalTitle}”${complete ? '将标记为已完成' : '将结束'}，关联的计划会暂停。这个操作不能撤销。</p>`,
        complete ? '确认完成「持续跟进项目周会」' : '确认结束「持续跟进项目周会」', () => {
          P.state.goalStatus = complete ? 'completed' : 'ended'; if (local.goalLinked) P.state.planEnabled = false; P.render();
        }); return true;
    } else return false;
    P.render(); return true;
  }
  function onInput(event) {
    const element = event.target || event;
    const key = element.dataset?.panelInput;
    if (!key) return false;
    local[key] = element.value;
    const list = document.getElementById('wp-results-list');
    if (list) list.innerHTML = resultList(title.includes(local.search) && local.filter !== 'research' && local.period !== 'older');
    return true;
  }
  P.panels = {
    render, onAction, onInput,
    syncPlan: () => {const plan=local.plans.find(item=>item.id===1);if(plan){plan.name=P.state.planName;plan.time=P.state.planTime;}},
    reset: () => { local.view = ''; local.lastPanel = P.state.panel; local.lastChat = P.state.chat; },
    open: view => { local.lastPanel = P.state.panel; local.lastChat = P.state.chat; local.view = view; P.render(); }
  };
})();
