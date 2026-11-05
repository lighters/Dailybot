(() => {
  'use strict';
  const P = window.DailyPrototype;
  const E = P.escape;
  const destinations = [
    ['general', '通用', '应用', 'settings'],
    ['notifications', '通知', '应用', 'bell'],
    ['models', '模型服务', '连接与沟通', 'sparkles'],
    ['connections', '应用连接', '连接与沟通', 'link'],
    ['channels', '消息渠道', '连接与沟通', 'users'],
    ['appshots', '应用快照', '上下文与工具', 'file'],
    ['computer', '电脑操作', '上下文与工具', 'monitor'],
    ['search', '联网搜索', '上下文与工具', 'globe'],
    ['memory', '共用记忆', '助手与权限', 'brain'],
    ['skills', '技能', '助手与权限', 'sparkles'],
    ['permissions', '权限', '助手与权限', 'shield'],
    ['usage', '用量与预算', '助手与权限', 'clock'],
    ['updates', '更新', '应用版本', 'download'],
  ];
  let page = 'models';
  let sub = '';
  let mobileNav = false;
  let query = '';
  let modelState = '';
  let provider = 'DeepSeek';
  let providerQuery = '';
  let authState = 'start';
  let channelStep = 0;
  let channelState = '未连接';
  let shotState = '未选择';
  let shotWindow = '项目周会记录 · 文档';
  let computerState = '未授权';
  let updateState = 'available';
  let searchState = '尚未查询';
  let selectedConnection = 'GitHub';
  let formError = '';
  let memoryForm = '';
  let skillForm = '';
  const settings = {
    notifications: true, quiet: true, search: true, text: false, autoUpdate: false,
    language: '简体中文', font: '标准', modelTier: '均衡', daily: '100', task: '20',
  };
  const connections = { GitHub: true, Notion: true, 'Google Drive': false };
  const permissions = { '公开网页': true, 'GitHub 项目只读': true, '本机命令': false };
  const memories = ['交付材料优先使用中文，保留原始来源。', '不确定的负责人和日期标为待确认。'];
  const skills = [{ title: '整理会议纪要', text: '提取决定、负责人、截止日期，缺失信息标为待确认。', on: true }];
  const button = (label, action, type = '', id = '') =>
    `<button class="action-button ws-button ${type ? `ws-${type}` : ''}" data-action="settings:${action}"`
    + `${id ? ` data-id="${E(id)}"` : ''}>${label}</button>`;
  const tag = (label, type = '') => `<span class="ws-tag ${type ? `ws-${type}` : ''}">${label}</span>`;
  const note = (text, type = '') => `<div class="ws-notice ${type ? `ws-${type}` : ''}" role="status">${text}</div>`;
  const demo = () => note('设计演示 · 以下操作仅改变本页合成状态，不连接服务、不控制电脑。');
  const head = (title, desc, action = '') => `<header class="ws-head"><div><h1>${title}</h1><p>${desc}</p></div>${action}</header>`;
  const row = (title, desc, trailing = '', icon = 'settings', featured = false) =>
    `<div class="ws-entity ${featured ? 'ws-featured' : ''}"><span class="ws-logo">${P.icon(icon)}</span>`
    + `<div class="ws-grow"><h2>${title}</h2><p>${desc}</p></div><div class="ws-trailing">${trailing}</div></div>`;
  const section = (title, content) => `<section class="ws-section"><h2 class="ws-section-title">${title}</h2>${content}</section>`;
  const actions = (...items) => `<div class="ws-actions">${items.join('')}</div>`;
  const back = (label, action = 'back') => button(`${P.icon('back')}${label}`, action, 'back');
  const toggle = (label, on, key) =>
    `<button class="ws-toggle ${on ? 'ws-on' : ''}" role="switch" aria-checked="${on}"`
    + ` aria-label="${E(label)}" data-action="settings:toggle" data-id="${key}"><span></span></button>`;
  const settingRow = (title, desc, trailing) =>
    `<div class="ws-setting"><div class="ws-grow"><h2>${title}</h2><p>${desc}</p></div>${trailing}</div>`;
  const field = (label, value, name, hint = '', readonly = false) =>
    `<label class="ws-field">${label}<input data-settings-field="${name}" value="${E(value)}"`
    + `${readonly ? ' readonly' : ''}>${hint ? `<small>${hint}</small>` : ''}</label>`;
  const select = (label, name, values, current) =>
    `<label class="ws-field">${label}<select data-settings-select="${name}">`
    + values.map(value => `<option${current === value ? ' selected' : ''}>${value}</option>`).join('') + '</select></label>';
  const textarea = (label, value, name, hint) =>
    `<label class="ws-field">${label}<textarea rows="5" data-settings-field="${name}">${E(value)}</textarea>`
    + `<small>${hint}</small></label>`;
  function modelsView() {
    if (sub === 'add') {
      const options = [
        ['DeepSeek', 'API Key · 服务商按用量计费'],
        ['Kimi', 'API Key · 服务商按用量计费'],
        ['MiniMax', 'API Key · 服务商按用量计费'],
        ['Magpie 网关', '本机模型目录 · 只读检查'],
        ['浏览器授权', '按服务端支持的认证方式展示 · 流程示例'],
      ];
      const matches = options.filter(item => item.join(' ').toLowerCase().includes(providerQuery.toLowerCase()));
      return back('模型服务') + head('添加模型服务', '选择已有的服务账号。这里使用演示凭据，不产生真实调用。')
        + field('搜索服务或连接方式', providerQuery, 'provider-search', '搜索词会保留，返回后可继续选择。')
        + (matches.length ? matches.map(([name, description]) => row(name, description,
          button(name === '浏览器授权' ? '查看流程' : '选择',
            name === '浏览器授权' ? 'auth-open' : 'model-provider', '', name), 'sparkles')).join('')
          : note('没有匹配的服务。可以修改搜索词或清空筛选。'))
        + (providerQuery ? actions(button('清空搜索', 'provider-search-clear', 'quiet')) : '');
    }
    if (sub === 'auth') {
      const messages = {
        start: '尚未开始授权。先查看范围，再进入等待返回的演示状态。',
        waiting: '等待浏览器返回（模拟）。本稿没有打开真实登录页面。',
        authorized: '已授权，尚未测试。完成一次连接测试后才会标记为已验证。',
        cancelled: '已取消授权。没有新增连接，原聊天草稿和搜索词均保留。',
        timeout: '等待授权超时，未新增连接。可以重新开始，不需要重填内容。',
        noaccess: '当前订阅没有所需调用权限（模拟）。请核对服务权限，或改用 API Key。',
      };
      const status = authState === 'authorized' ? tag('已授权 · 尚未测试', 'neutral') : tag('流程示例', 'neutral');
      const waitingActions = actions(button('模拟授权成功', 'auth-success', 'primary'),
        button('取消授权', 'auth-cancel'), button('模拟超时', 'auth-timeout'), button('模拟订阅无权限', 'auth-noaccess'));
      return back('添加模型服务', 'model-add') + head('浏览器授权（流程演示）',
        '正式连接应在服务商的官方浏览器页面完成，Dailybot 不收集账号密码。')
        + note('只演示服务端支持的认证流程，不表示任何具体服务的订阅可用于模型调用。')
        + row('浏览器授权示例', status, '', 'globe', true)
        + note(messages[authState], ['timeout', 'noaccess'].includes(authState) ? 'warning' : '')
        + (authState === 'waiting' ? waitingActions : authState === 'authorized'
          ? actions(button('连接并测试（模拟）', 'auth-test', 'primary'), button('取消授权', 'auth-cancel'))
          : actions(button(authState === 'start' ? '开始授权演示' : '重新开始授权', 'auth-start', 'primary'),
            button('改用 API Key', 'model-add')));
    }
    if (sub === 'model') {
      if (modelState === 'success') {
        return back('模型服务') + head(`${E(provider)} 已连接`, '模拟验证通过，原聊天草稿已保留。')
          + row(provider, tag('模拟验证通过')
            + (provider === '浏览器授权示例' ? ' · 流程示例' : '')
            + ' · 已加入按档位自动选用', '', 'check', true)
          + note('不会自动发送草稿。回到聊天后，你可以检查内容再发送。')
          + actions(button('返回原聊天', 'return-chat', 'primary'));
      }
      return back('模型服务') + head(`连接 ${E(provider)}`, '填写与验证分开呈现；演示数据不会离开此页面。')
        + (modelState === 'error' ? note(provider === '浏览器授权示例'
          ? '模拟连接测试失败。授权状态已保留，可以重新测试。'
          : '演示错误：密钥未通过验证。输入已保留，请重试。', 'error') : '')
        + (modelState === 'testing' ? '<div class="ws-loading" role="status"><p>正在读取模型能力（模拟）</p><div class="skeleton-lines" aria-\
hidden="true"><span></span><span></span></div><small>由下方演示结果推进，不代表真实测试。</small></div>' : '')
        + (provider === 'Magpie 网关' ? field('网关地址', 'http://127.0.0.1:3425/v1', 'gateway', '', true) : '')
        + (provider === '浏览器授权示例'
          ? note('流程示例 · 已授权，正在核对模型调用能力；授权本身不代表测试通过。')
          : field('API Key', 'demo-only-not-a-real-key', 'key', '只读演示值 · 请勿输入真实密钥或账号密码。', true))
        + actions(modelState === 'testing'
          ? button('模拟验证成功', 'model-success', 'primary') + button('模拟验证失败', 'model-error')
          : button(modelState === 'error' ? '重新验证（模拟）' : '连接并验证（模拟）', 'model-test', 'primary'),
        button('取消', 'back', 'quiet'));
    }
    const providers = P.state.modelProviders || [];
    const verifiedCount = providers.filter(item => item.verified).length;
    const summary = providers.length ? `已添加 ${providers.length} 个 · 已验证 ${verifiedCount} 个 · 演示数据` : '还没有连接模型';
    return head('模型服务', 'Dailybot 根据任务档位，从已连接服务中自动选用模型。',
      button(`${P.icon('plus')}添加服务`, 'model-add', 'primary'))
      + section(summary, providers.length
        ? providers.map((item, index) => row(E(item.name),
          tag(item.verified ? '已验证' : '已保存', item.verified ? '' : 'neutral')
            + (item.verified ? ' · 模拟验证通过' : ' · 尚未验证')
            + (item.name === '浏览器授权示例' ? ' · 流程示例' : ''),
          button('管理', 'model-provider', '', item.name), 'sparkles', index === 0)).join('')
        : note('连接一个服务后，即可在原聊天继续。已输入的草稿会保留。'))
      + settingRow('按档位自动选用', '助手使用经济、均衡或高性能档位，不设固定默认与备用模型。', tag('自动'))
      + select('新助手的建议档位（演示）', 'modelTier', ['经济', '均衡', '高性能'], settings.modelTier)
      + actions(button('查看用量与预算', 'navigate', 'quiet', 'usage'));
  }
  function connectionsView() {
    if (sub === 'connection') {
      const connected = connections[selectedConnection];
      return back('应用连接') + head(selectedConnection, '为助手提供有范围的资料访问。')
        + row('个人演示账号', tag(connected ? '模拟连接正常' : '已断开', connected ? '' : 'neutral'), '', 'link', connected)
        + section('授权范围', '<ul class="ws-list"><li>读取选中的项目与文档</li><li>不会自动授予其他助手访问权限</li>'
          + '<li>写入与发送仍需单次确认</li></ul>')
        + actions(connected ? button('断开连接', 'connection-disconnect', 'danger')
          : button('重新连接（模拟）', 'connection-connect', 'primary'));
    }
    return head('应用连接', '连接资料所在的应用，再为需要的助手分配范围。')
      + Object.entries(connections).map(([name, connected]) => row(name,
        tag(connected ? '模拟已连接' : '未连接', connected ? '' : 'neutral')
          + (name === 'GitHub' ? ' · dailybot-demo / sample-project' : ' · 合成个人工作区'),
        button(connected ? '详情' : '连接', 'connection-detail', '', name), 'link', name === 'GitHub')).join('')
      + note('所有账号与目录均为合成样例，不会读取真实账户。');
  }
  function channelsView() {
    const steps = ['准备应用', '验证连接', '绑定本人', '测试回传'];
    if (sub === 'channel') {
      return back('消息渠道') + head('连接飞书', '只接收本人私聊；每一步都可返回检查。') + demo()
        + `<ol class="ws-steps">${steps.map((name, i) => `<li class="${i === channelStep ? 'ws-current' : ''}">`
          + `<span>${i < channelStep ? P.icon('check') : i + 1}</span>${name}</li>`).join('')}</ol>`
        + row(steps[channelStep], [
          '在飞书开放平台创建机器人，开启收发消息权限。', '用演示应用验证接收事件能力。',
          '将演示账号与当前工作区绑定，其他人无法交办。', '发送一条合成测试消息，并核对合成回执。',
        ][channelStep], '', 'users')
        + field(channelStep === 2 ? '配对标识' : '应用标识', 'demo-workspace-only', 'channel-key', '只读合成样例', true)
        + actions(button(channelStep === 3 ? '模拟收到回执' : '下一步（模拟）', 'channel-next', 'primary'),
          channelStep ? button('上一步', 'channel-prev') : '');
    }
    return head('消息渠道', '把聊天入口带到你常用的沟通工具。') + demo()
      + row('飞书 · 我的私聊', tag(channelState, channelState === '已连接' ? '' : 'neutral') + ' · 仅本人',
        channelState === '未连接' ? button('连接飞书', 'channel-start', 'primary')
          : button(channelState === '已暂停' ? '恢复' : '暂停', 'channel-toggle'), 'users', true)
      + (channelState !== '未连接' ? section('最近一次回传', row('测试消息：连接完成',
        tag('模拟已送达') + ' · 回执只用于演示', button('演示待核', 'channel-unknown'), 'check')) : '')
      + (channelState === '等待核对' ? note('送达结果待核，不会重复发送。', 'warning') : '');
  }
  function appshotsView() {
    if (sub === 'shot') {
      return back('应用快照') + head(shotState === '预览' ? '预览快照' : '选择一个窗口', '只有这次选择的内容会附到下一条消息。')
        + demo() + (shotState === '预览'
          ? `<div class="ws-preview"><div class="ws-preview-bar">${P.icon('file')}${E(shotWindow)}</div>`
            + '<div class="ws-document"><h2>项目周会 · 会前简报</h2><p>已完成需求评审与首轮原型。</p>'
            + '<p>下一步：核对负责人、补齐验收证据。</p><hr><p>待确认：上线时间与外部依赖。</p></div></div>'
            + settingRow('同时附上可读文字', '文字来自合成示例，可在发送前检查。', toggle('同时附上可读文字', settings.text, 'text'))
            + actions(button('附加到聊天草稿', 'shot-attach', 'primary'), button('重新选择', 'shot-select'))
          : ['项目周会记录 · 文档', '项目周会 · 日历', '项目资料 · 浏览器'].map(name => row(name,
            '合成窗口 · 不读取桌面', button('预览', 'shot-preview', '', name), 'file')).join(''));
    }
    return head('应用快照', '让助手看到你选中的窗口，发送前始终先预览。') + demo()
      + row('单次窗口快照', tag(P.state.attachment ? '已附加到草稿' : '等待选择', 'neutral'),
        button('选择窗口', 'shot-select', 'primary'), 'monitor', true)
      + section('你始终掌握发送范围', '<ul class="ws-list"><li>选择窗口后预览画面</li><li>可选附带可读文字</li>'
        + '<li>附加到草稿不代表已经发送</li></ul>');
  }
  function computerView() {
    return head('电脑操作', '授权范围、当前动作与停止入口放在一起。') + demo()
      + (computerState === '结果待核' ? note('已请求停止。上一步可能已经发生，请核对后再决定；不会自动重试。', 'warning') : '')
      + row('这台 Mac · 演示设备', tag(computerState, computerState === '已就绪' ? '' : 'neutral'),
        computerState === '未授权' || computerState === '已撤销'
          ? button('查看授权', 'computer-permissions', 'primary')
          : computerState === '操作中' ? button('停止操作', 'computer-stop', 'danger')
            : computerState === '结果待核' ? button('核对结果', 'computer-review')
              : button('开始演示', 'computer-start', 'primary'), 'monitor', true)
      + section('权限与操作边界', settingRow('屏幕读取与辅助操作',
        '正式能力需要系统授权。本原型不申请系统权限。',
        tag(['已就绪', '操作中', '结果待核'].includes(computerState) ? '模拟已允许' : '未授权', 'neutral'))
        + settingRow('运行本机命令', '每次执行前展示命令、工作目录与范围。', tag('每次询问', 'neutral')))
      + (sub === 'computer-permissions' ? note('演示授权范围：仅当前窗口；不读取账号、密码和其他聊天。', 'mint')
        + actions(button('允许本次演示', 'computer-allow', 'primary'), button('暂不授权', 'back')) : '')
      + (computerState === '操作中' ? note('模拟动作：读取合成窗口 → 填写示例草稿。尚未提交。', 'mint') : '')
      + (computerState === '结果待核' && sub === 'computer-review'
        ? row('核对记录', '示例草稿已填写，但未点击提交。确认后才能开始新操作。',
          button('确认未提交', 'computer-reviewed', 'primary'), 'file') : '')
      + (!['未授权', '已撤销'].includes(computerState)
        ? actions(button('撤销电脑授权', 'computer-revoke', 'danger')) : '');
  }
  function searchView() {
    return head('联网搜索', '管理查询的服务与数据去向。')
      + settingRow('允许联网搜索', '各助手仍可单独关闭公开网页能力。', toggle('允许联网搜索', settings.search, 'search'))
      + row('公共搜索 · Exa', tag(settings.search ? searchState : '已关闭', 'neutral'),
        settings.search ? button('模拟查询', 'search-test') : '', 'globe', true)
      + note('未连接自有服务时，搜索词会发送给境外第三方 Exa 公共搜索。此原型不发送查询。')
      + (sub === 'search' ? field('搜索服务密钥', 'demo-search-only', 'search-key', '只读演示值', true)
        + actions(button('保存并模拟测试', 'search-save', 'primary'), button('取消', 'back'))
        : actions(button('连接自己的搜索服务', 'search-config')))
      + section('最近查询', '<p class="ws-copy">'
        + (searchState === '模拟查询成功' ? '“本周人工智能新闻” · 合成结果 3 条，未进行实际联网。' : '还没有查询记录。') + '</p>');
  }
  function memoryView() {
    return head('共用记忆', '你确认的偏好可供助手使用，随时修改或移除。', button('添加记忆', 'memory-add', 'primary'))
      + (sub === 'memory' ? textarea('记忆内容', memoryForm, 'memory', '仅保存在本次原型会话，刷新后恢复示例。')
        + (formError ? note(formError, 'error') : '')
        + actions(button('保存记忆', 'memory-save', 'primary'), button('取消', 'back')) : '')
      + section(`已保存 ${memories.length} 条 · 合成数据`, memories.length
        ? memories.map((memory, index) => row(E(memory), '你手动确认 · 供助手参考',
          button('移除', 'memory-remove', 'quiet', String(index)), 'brain')).join('')
        : note('还没有共用记忆。添加一条常用偏好即可开始。'));
  }
  function skillsView() {
    return head('技能', '为反复执行的工作保存方法，由你决定是否启用。', button('新建技能', 'skill-add', 'primary'))
      + (sub === 'skill' ? field('技能名称', skillForm, 'skill-title', '例如：整理项目周报')
        + textarea('工作方法', settings.skillText || '', 'skill-text', '描述步骤、交付格式和需要保留的待核项。')
        + (formError ? note(formError, 'error') : '')
        + actions(button('保存为未启用', 'skill-save', 'primary'), button('取消', 'back')) : '')
      + section('我的技能', skills.map((skill, index) => row(E(skill.title),
        tag(skill.on ? '已启用' : '未启用', skill.on ? '' : 'neutral') + ` · ${E(skill.text)}`,
        button(skill.on ? '停用' : '启用', 'skill-toggle', '', String(index)), 'sparkles')).join(''));
  }
  function permissionsView() {
    return head('权限', '按能力管理授权；撤销后不再接收新的相关操作。')
      + Object.entries(permissions).map(([name, allowed]) => row(name,
        tag(allowed ? '演示已允许' : '未授权', allowed ? '' : 'neutral') + ' <span class="ws-nowrap">当前工作区</span>',
        button(allowed ? '撤销' : '查看范围', allowed ? 'permission-revoke' : 'permission-detail', '', name), 'shield')).join('')
      + note('读取能力不等于写入授权。对外发送和修改仍应在具体动作前确认。')
      + (sub === 'permission' ? section(`${E(settings.permission)}的授权范围`, '<p class="ws-copy">'
        + (settings.permission === '本机命令'
          ? '每次确认完整命令与工作目录，只对当前动作有效。这里不运行命令。'
          : '仅限当前工作区的只读资料，不包含对外发送或修改。这里不进行真实访问。') + '</p>'
        + actions(button('了解并允许演示', 'permission-allow', 'primary'))) : '');
  }
  function usageView() {
    return head('用量与预算', '按请求次数管理上限。这里不把请求次数换算成费用。')
      + row('今天已使用 24 次', '上海时间 · 合成用量 · 含失败与中断预留', tag(`每日上限 ${E(settings.daily)}`, 'neutral'), 'clock', true)
      + `<div class="ws-meter" role="meter" aria-label="每日请求预算" aria-valuenow="24"`
        + ` aria-valuemin="0" aria-valuemax="${E(settings.daily)}"><span style="width:${Math.min(100,
           2400 / Number(settings.daily))}%"></span></div>`
      + field('每日请求上限', settings.daily, 'daily', '范围 25–1000，按上海自然日恢复。')
      + field('每任务请求上限', settings.task, 'task', '范围 1–100，父子任务共享本次上限。')
      + (formError ? note(formError, 'error') : '')
      + actions(button('保存预算（演示）', 'budget-save', 'primary'))
      + note('实际 token 与费用取决于服务商；缺少 usage 时不显示精确费用。');
  }
  function updatesView() {
    const labels = {
      available: '发现新版本', downloading: '正在下载（模拟）', waiting: '等待任务结束',
      ready: '可以重启', done: '已更新（模拟）', failed: '下载失败（模拟）',
    };
    const action = {
      available: ['下载更新', 'update-download'], downloading: ['模拟下载完成', 'update-downloaded'],
      waiting: ['模拟任务结束', 'update-task-done'], ready: ['重启并安装（模拟）', 'update-restart'],
      done: ['检查更新', 'update-check'], failed: ['重新下载', 'update-download'],
    }[updateState];
    return head('更新', '新版本准备好后，由你决定安装时间。') + demo()
      + row('Dailybot 2026.11.05', tag(labels[updateState], updateState === 'done' ? '' : 'neutral')
        + ' · 当前版本 ' + (updateState === 'done' ? '2026.11.05' : '2026.11.04'),
        button(action[0], action[1], 'primary'), 'download', true)
      + (updateState === 'downloading' ? '<div class="ws-meter"><span style="width:62%"></span></div>'
        + actions(button('模拟下载失败', 'update-fail'), button('取消下载', 'update-cancel', 'quiet')) : '')
      + (updateState === 'waiting' ? note('有 1 个演示任务正在进行。下载已完成，任务结束前不会重启。', 'warning') : '')
      + (updateState === 'failed' ? note('网络连接暂不可用，当前版本仍可使用。可重新下载。', 'error') : '')
      + (updateState === 'ready' ? note('模拟任务已结束；重启会短暂停止工作区。原聊天草稿保留。', 'mint') : '')
      + section('本次更新', '<ul class="ws-list"><li>设置页面与连接状态更加清晰</li>'
        + '<li>改进手机阅读与草稿返回体验</li><li>修复任务恢复提示不明确的问题</li></ul>')
      + settingRow('自动下载更新', '准备好安装包后仍由你决定何时重启。', toggle('自动下载更新', settings.autoUpdate, 'autoUpdate'));
  }
  function generalView() {
    return head('通用', '让 Dailybot 更适合你的工作习惯。') + '<div class="ws-general">'
      + section('外观', `<div class="ws-theme-options">${['light', 'dark'].map(theme =>
        `<button class="ws-theme ${P.state.theme === theme ? 'ws-selected' : ''}"`
        + ` data-action="settings:theme" data-id="${theme}" aria-pressed="${P.state.theme === theme}">`
        + `${P.icon(theme === 'light' ? 'sun' : 'moon')}<strong>${theme === 'light' ? '浅色' : '深色'}</strong>`
        + `${P.state.theme === theme ? P.icon('check') : ''}</button>`).join('')}</div>`)
      + select('界面语言', 'language', ['简体中文', 'English（演示选项）'], settings.language)
      + select('文字大小', 'font', ['标准', '较大'], settings.font)
      + '<p class="ws-copy">仅在本次演示中保留，刷新后恢复示例。</p></div>';
  }
  function notificationsView() {
    return head('通知', '只在需要你时打扰：有新结果、遇到问题或等待决定。')
      + row('工作区通知', tag(settings.notifications ? '演示已开启' : '已关闭', settings.notifications ? '' : 'neutral'),
        toggle('工作区通知', settings.notifications, 'notifications'), 'bell', true)
      + settingRow('专注时段', '22:00–08:00 · 上海时间，结果保留在聊天。', toggle('专注时段', settings.quiet, 'quiet'))
      + actions(button('预览一条通知', 'notification-test'))
      + note('此原型仅展示页面内通知，不申请系统通知权限。');
  }
  const views = {
    models: modelsView, connections: connectionsView, channels: channelsView, appshots: appshotsView,
    computer: computerView, search: searchView, memory: memoryView, skills: skillsView,
    permissions: permissionsView, usage: usageView, updates: updatesView,
    general: generalView, notifications: notificationsView,
  };
  function navigate(next) {
    if (!views[next]) return;
    page = next;
    sub = '';
    formError = '';
    mobileNav = false;
  }
  function render() {
    let group = '';
    const nav = destinations.filter(item => item[1].includes(query)).map(([id, title, category, icon]) => {
      const label = category === group ? '' : `<p class="ws-navgroup">${category}</p>`;
      group = category;
      return label + `<button class="ws-navitem ${page === id ? 'ws-selected' : ''}" data-action="settings:navigate"`
        + ` data-id="${id}" ${page === id ? 'aria-current="page"' : ''}>${P.icon(icon)}${title}</button>`;
    }).join('');
    return `<div class="ws-shell ${mobileNav ? 'ws-show-nav' : ''} ${settings.font === '较大' ? 'ws-large-type' : ''}">`
      + `<aside class="ws-sidebar"><div class="ws-brand">${P.avatar('daily')}<div><strong>设置</strong>`
      + '<small>Dailybot · 个人工作空间</small></div></div>'
      + `<label class="ws-search">${P.icon('search')}<input aria-label="搜索设置" data-settings-search`
      + ` value="${E(query)}" placeholder="搜索设置"></label><nav aria-label="设置目录">`
      + (nav || '<p class="ws-copy">没有匹配项，试试“模型”或“权限”。</p>')
      + '</nav><div class="ws-navfoot"><span>M</span><div>我的工作空间<small>合成数据 · 本次会话保存</small></div><\
/div></aside>'
      + `<main class="ws-content"><button class="ws-mobile-back" data-action="settings:directory">`
      + `${P.icon('back')}设置目录</button>${views[page]()}</main></div>`;
  }
  function onAction(action, element) {
    if (!action.startsWith('settings:')) return false;
    const key = action.slice(9);
    const id = element.dataset.id;
    formError = '';
    switch (key) {
      case 'navigate': navigate(id); break;
      case 'directory': mobileNav = true; break;
      case 'back': sub = ''; break;
      case 'toggle': settings[id] = !settings[id]; break;
      case 'theme': P.state.theme = id; document.documentElement.dataset.theme = id; break;
      case 'model-add': sub = 'add'; break;
      case 'provider-search-clear': providerQuery = ''; break;
      case 'auth-open': sub = 'auth'; authState = 'start'; provider = '浏览器授权示例'; break;
      case 'auth-start': authState = 'waiting'; break;
      case 'auth-success': authState = 'authorized'; break;
      case 'auth-cancel': authState = 'cancelled'; break;
      case 'auth-timeout': authState = 'timeout'; break;
      case 'auth-noaccess': authState = 'noaccess'; break;
      case 'auth-test': sub = 'model'; modelState = 'testing'; break;
      case 'model-provider': provider = id; sub = 'model'; modelState = ''; break;
      case 'model-test': modelState = 'testing'; break;
      case 'model-error': modelState = 'error'; break;
      case 'model-success': {
        const providers = P.state.modelProviders || (P.state.modelProviders = []);
        const existing = providers.find(item => item.name === provider);
        if (existing) existing.verified = true;
        else providers.push({ name: provider, verified: true });
        modelState = 'success';
        P.state.connected = true;
        break;
      }
      case 'return-chat': P.closeSettings(); P.toast('模拟验证通过，草稿已保留；未自动发送。'); return true;
      case 'connection-detail': selectedConnection = id; sub = 'connection'; break;
      case 'connection-connect': connections[selectedConnection] = true; P.toast('模拟连接成功'); break;
      case 'connection-disconnect':
        P.dialog('断开应用连接？', '<p>相关助手将无法读取此连接。已保存资料保留，本操作仅影响演示状态。</p>', '断开连接', () => {
          connections[selectedConnection] = false; P.render();
        });
        return true;
      case 'channel-start': sub = 'channel'; channelStep = 0; break;
      case 'channel-next':
        if (channelStep === 3) { channelState = '已连接'; sub = ''; }
        else channelStep += 1;
        break;
      case 'channel-prev': channelStep = Math.max(0, channelStep - 1); break;
      case 'channel-toggle': channelState = channelState === '已暂停' ? '已连接' : '已暂停'; break;
      case 'channel-unknown': channelState = '等待核对'; break;
      case 'shot-select': sub = 'shot'; shotState = '选择'; break;
      case 'shot-preview': shotWindow = id; shotState = '预览'; break;
      case 'shot-attach':
        P.state.attachment = true;
        P.state.attachmentLabel = '项目周会记录 · 窗口快照';
        P.closeSettings();
        P.toast('合成快照已附到草稿，尚未发送。');
        return true;
      case 'computer-permissions': sub = 'computer-permissions'; break;
      case 'computer-allow': computerState = '已就绪'; sub = ''; break;
      case 'computer-start': computerState = '操作中'; break;
      case 'computer-stop': computerState = '结果待核'; break;
      case 'computer-review': sub = 'computer-review'; break;
      case 'computer-reviewed': computerState = '已就绪'; sub = ''; break;
      case 'computer-revoke': computerState = '已撤销'; sub = ''; break;
      case 'search-config': sub = 'search'; break;
      case 'search-save': sub = ''; searchState = '模拟查询成功'; P.toast('演示配置已保存'); break;
      case 'search-test': searchState = '模拟查询成功'; break;
      case 'memory-add': sub = 'memory'; memoryForm = ''; break;
      case 'memory-save':
        if (!memoryForm.trim()) formError = '请输入要保存的记忆。';
        else { memories.push(memoryForm.trim()); sub = ''; P.toast('记忆已保存到演示会话'); }
        break;
      case 'memory-remove': memories.splice(Number(id), 1); break;
      case 'skill-add': sub = 'skill'; skillForm = ''; settings.skillText = ''; break;
      case 'skill-save':
        if (!skillForm.trim() || !settings.skillText.trim()) formError = '请填写技能名称和工作方法。';
        else { skills.push({ title: skillForm.trim(), text: settings.skillText.trim(), on: false }); sub = ''; }
        break;
      case 'skill-toggle': skills[Number(id)].on = !skills[Number(id)].on; break;
      case 'permission-revoke': permissions[id] = false; P.toast('演示权限已撤销'); break;
      case 'permission-detail': sub = 'permission'; settings.permission = id; break;
      case 'permission-allow': permissions[settings.permission] = true; sub = ''; break;
      case 'budget-save': {
        const daily = Number(document.querySelector('[data-settings-field="daily"]').value);
        const task = Number(document.querySelector('[data-settings-field="task"]').value);
        if (!Number.isInteger(daily) || daily < 25 || daily > 1000 || !Number.isInteger(task) || task < 1 || task > 100) {
          formError = '每日上限须为 25–1000 的整数，每任务上限须为 1–100 的整数。';
        } else { settings.daily = String(daily); settings.task = String(task); P.toast('演示预算已保存'); }
        break;
      }
      case 'update-download': updateState = 'downloading'; break;
      case 'update-downloaded': updateState = 'waiting'; break;
      case 'update-task-done': updateState = 'ready'; break;
      case 'update-restart': updateState = 'done'; P.toast('模拟重启完成，聊天与草稿保留。'); break;
      case 'update-check': updateState = 'available'; break;
      case 'update-fail': updateState = 'failed'; break;
      case 'update-cancel': updateState = 'available'; break;
      case 'notification-test': P.toast(settings.notifications ? 'Daily · 周报草稿已准备好，等你查看。' : '通知已关闭，结果仍保留在聊天。'); break;
      default: return false;
    }
    P.render();
    return true;
  }
  P.settings = {
    render, onAction,
    get page() { return page; },
    set page(value) { navigate(value); },
    onInput(element) {
      if (element.hasAttribute('data-settings-search')) {
        query = element.value;
        const cursor = element.selectionStart;
        P.render();
        const input = document.querySelector('[data-settings-search]');
        input?.focus();
        input?.setSelectionRange(cursor, cursor);
        return true;
      }
      const name = element.dataset.settingsField;
      if (name === 'provider-search') {
        providerQuery = element.value;
        const cursor = element.selectionStart;
        P.render();
        const input = document.querySelector('[data-settings-field="provider-search"]');
        input?.focus();
        input?.setSelectionRange(cursor, cursor);
        return true;
      }
      if (name === 'memory') memoryForm = element.value;
      else if (name === 'skill-title') skillForm = element.value;
      else if (name === 'skill-text') settings.skillText = element.value;
      return Boolean(name);
    },
    onChange(element) {
      const name = element.dataset.settingsSelect;
      if (!name) return false;
      settings[name] = element.value;
      P.render();
      P.toast(name === 'language' ? '语言偏好已保存（本稿仍以中文展示）' : '演示偏好已保存');
      return true;
    },
  };
})();
