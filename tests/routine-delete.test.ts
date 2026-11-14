import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { DeleteRoutineDialog, RoutineEntry } from '../web/src/BotDetails';

const noop = () => {};
const plan = { id: 'r', name: '晨报', prompt: 'x', paused: false, revision: 1, scheduleLabel: '每天 09:00' };

// Deleting a plan used to sit only at the bottom of its edit page. The row now offers it too, and both places ask
// first in the page, saying what stays: the runs already made are tasks of their own and are not removed.
describe('routine row delete', () => {
  it('offers 删除 on the row, named for the plan, beside the pause switch', () => {
    const row = renderToStaticMarkup(createElement(RoutineEntry, {
      routine: plan, disabled: false, onToggle: noop, onEdit: noop, onDelete: noop,
    }));
    expect(row).toContain('aria-label="删除计划“晨报”"');
    expect(row).toContain('role="switch"');
  });

  it('still offers 删除 on a one-time plan that already ran and has no switch', () => {
    const row = renderToStaticMarkup(createElement(RoutineEntry, {
      routine: { ...plan, schedule: { kind: 'once', at: '2026-10-22T01:00:00Z' }, lastTaskId: 't' },
      lastTask: { taskId: 't', botId: 'b', prompt: 'x', status: 'succeeded', createdAt: '2026-10-22T01:00:00Z' },
      disabled: false, onToggle: noop, onEdit: noop, onDelete: noop,
    } as Parameters<typeof RoutineEntry>[0]));
    expect(row).not.toContain('role="switch"');
    expect(row).toContain('aria-label="删除计划“晨报”"');
  });

  it('is disabled with the rest of the row while a change is saving', () => {
    const row = renderToStaticMarkup(createElement(RoutineEntry, {
      routine: plan, disabled: true, onToggle: noop, onEdit: noop, onDelete: noop,
    }));
    expect(row).toMatch(/<button[^>]*disabled=""[^>]*aria-label="删除计划“晨报”"|<button[^>]*aria-label="删除计划“晨报”"[^>]*disabled=""/u);
  });
});

describe('delete confirmation', () => {
  it('asks in the page and says the results already made are kept', () => {
    const html = renderToStaticMarkup(createElement(DeleteRoutineDialog, {
      name: '晨报', busy: false, onConfirm: noop, onCancel: noop,
    }));
    expect(html.match(/role="alertdialog"/gu)).toHaveLength(1);
    expect(html).toContain('删除计划“晨报”？');
    expect(html).toContain('已经运行过的结果会保留');
    expect(html).toContain('>取消<');
    expect(html).toContain('>删除<');
  });

  it('starts on 取消, so an Enter pressed out of habit does not delete', () => {
    const html = renderToStaticMarkup(createElement(DeleteRoutineDialog, {
      name: '晨报', busy: false, onConfirm: noop, onCancel: noop,
    }));
    expect(html).toMatch(/<button[^>]*autofocus=""[^>]*>取消<\/button>/u);
    expect(html).not.toMatch(/<button[^>]*autofocus=""[^>]*>删除<\/button>/u);
  });

  it('shows a failed delete in the dialog and keeps it open', () => {
    const html = renderToStaticMarkup(createElement(DeleteRoutineDialog, {
      name: '晨报', busy: false, error: '计划版本已更新，请重新读取后再删除', onConfirm: noop, onCancel: noop,
    }));
    expect(html).toContain('role="alert"');
    expect(html).toContain('计划版本已更新');
  });
});

describe('what deleting keeps', () => {
  let app: Application;
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dailybot-routine-delete-'));
    app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  });
  afterEach(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('keeps the runs a deleted plan already made and stops listing it as upcoming', () => {
    const bot = app.bots.create({ name: '晨报助手' }, 'delete-bot').bot;
    const routine = app.workspace.createRoutine(bot.botId, {
      name: '晨报', prompt: '整理晨报', intervalMinutes: 60, requestId: 'delete-plan',
    });
    app.workspace.tick(Date.parse(routine.nextRunAt!));
    const runs = app.tasks.list(bot.botId);
    expect(runs).toHaveLength(1);
    const current = app.workspace.details(bot.botId).routines[0];
    app.workspace.deleteRoutine(bot.botId, routine.id, current.revision);
    expect(app.workspace.details(bot.botId).routines).toHaveLength(0);
    expect(app.workspace.upcomingPlans().map(entry => entry.routineId)).not.toContain(routine.id);
    expect(app.tasks.list(bot.botId).map(task => task.taskId)).toEqual(runs.map(task => task.taskId));
  });
});
