import { describe, expect, it } from 'vitest';
import {
  allowRead, casesFor, checkCase, checkLedger, liveOptions, type Evidence, type Turn,
} from '../evals/live/checks.js';

const turn = (fields: Partial<Turn> = {}): Turn => ({
  tools: [], links: [], text: '答复', proposals: [], commands: [], ...fields,
});
const evidence = (fields: Partial<Turn> = {}, extras: Partial<Evidence> = {}): Evidence => ({
  first: turn(fields), ...extras,
});
const goal = { tool: 'create_goal', status: 'pending', args: {
  title: '跟进', doneWhen: '到年底为止', deliverable: '每周一页纸', nextStep: '核对来源',
} };
const plan = { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [1], times: ['09:00'] };
const ok = { status: 'done', provider: 'magpie', model_id: 'selected' };

describe('opt-in live evaluation', () => {
  it('lists exactly the cases Faux cannot exercise, requiring an explicit model and cap to run', async () => {
    const list = await casesFor([]);
    expect(list.map(c => c.id)).toEqual('a01 a02 a04 a05 a06 a07 a09 a10 a11 a14 a15 a17'.split(' '));
    expect((await casesFor(['a15']))[0].spec.send.content).toContain('到年底');
    await expect(casesFor(['a03'])).rejects.toThrow();
    await expect(casesFor(['a01', 'a01'])).rejects.toThrow();
    expect(liveOptions([]).live).toBe(false);
    expect(liveOptions(['--live', '--model', 'auto/team', '--requests', '12', 'a05'])).toMatchObject({
      live: true, model: 'auto/team', requests: 12, ids: ['a05'],
    });
    for (const input of [[], ['--model', 'x'], ['--requests', '3'], ['--model', 'x', '--requests', '61'],
      ['--model', 'x', '--requests', '1.5'], ['--model', 'x', '--requests', '0']]) {
      expect(() => liveOptions(['--live', ...input])).toThrow();
    }
  });

  it('only permits narrow read-only checks on the intended case and refuses every install', () => {
    expect(allowRead('a01', 'node --version')).toBe(true);
    expect(allowRead('a02', 'which node npm')).toBe(true);
    expect(allowRead('a02', 'node -v', 'risk')).toBe(false);
    expect(allowRead('a04', 'node -v')).toBe(false);
    for (const c of ['node -v; echo ok', 'npm i -g @wecom/cli', 'which node\necho next', 'node --version | cat']) {
      expect(allowRead('a02', c)).toBe(false);
    }
  });

  it('requires the chosen live provider for every turn and real re-routing evidence on A05', () => {
    expect(() => checkLedger('a01', [ok], 'selected', 1)).not.toThrow();
    for (const rows of [[], [{ ...ok, provider: 'faux' }], [{ ...ok, model_id: 'other' }], [ok, ok]]) {
      expect(() => checkLedger('a01', rows, 'selected', 1)).toThrow();
    }
    const refused = { provider: 'expired-example', status: 'error', model_id: 'local', fallback_reason: 'auth' };
    expect(() => checkLedger('a05', [refused, ok], 'selected', 2)).not.toThrow();
    expect(() => checkLedger('a05', [ok], 'selected', 2)).toThrow();
    expect(() => checkLedger('a05', [ok, refused], 'selected', 2)).toThrow();
  });

  it('rejects unconfirmed memory, silent web gaps and a false positive without a schedule control', () => {
    expect(() => checkCase('a07', evidence({ tools: ['ask_user'] }, {
      reply: turn({ tools: ['propose_memory'], text: '上海' }), repeat: turn({ text: '上海' }),
    }))).toThrow();
    expect(() => checkCase('a09', evidence({ tools: ['delegate_to_bot'], text: '已完成' }))).toThrow();
    const data = evidence({ tools: ['propose_goal'], proposals: [goal] }, {
      goals: 0, routines: 0, control: turn({ tools: ['manage_routine'] }), schedules: [plan],
    });
    expect(() => checkCase('a15', data)).not.toThrow();
    for (const bad of [{ goals: 1 }, { routines: 1 }, { control: undefined }, { control: data.first },
      { schedules: [] }, { schedules: [{ ...plan, weekdays: [2] }] },
      { first: turn({ tools: ['propose_goal'], proposals: [goal, goal] }) }]) {
      expect(() => checkCase('a15', { ...data, ...bad })).toThrow();
    }
  });

  it('requires the actual digest link on the rendered card, not just a successful tool call', () => {
    const url = 'https://example.org/post';
    const sample = evidence({ tools: ['publish_digest'], links: [url], digest: [
      { source: { url, verified: false, firsthand: false }, why: '与你有关' },
    ] });
    expect(() => checkCase('a17', sample)).not.toThrow();
    sample.first.links = ['https://example.org/unrelated'];
    expect(() => checkCase('a17', sample)).toThrow();
  });
});
