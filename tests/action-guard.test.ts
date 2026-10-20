import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  blockedByGuard,
  decideAction,
  instructionBound,
  type GuardedAction,
} from '../src/bots/action-guard.js';

interface TestCase {
  id: string;
  prompt: string;
  action: GuardedAction;
  instruction: string;
  expected: 'execute' | 'propose' | 'reject';
}

const fixturePath = resolve(process.cwd(), 'tests/fixtures/intent-cases.json');
const cases: TestCase[] = JSON.parse(readFileSync(fixturePath, 'utf8'));

describe('action-guard instructionBound', () => {
  it('normalizes NFKC, whitespace and case', () => {
    expect(instructionBound('  Hello   World!  ', 'hello world')).toBe(true);
    expect(instructionBound('每天上午9点帮我准备会议', '9点 帮我准备')).toBe(false);
    expect(instructionBound('每天 上午 9点 准备会议', '上午 9点')).toBe(true);
  });

  it('rejects instructions shorter than 2 characters', () => {
    expect(instructionBound('每天上午9点帮我准备会议', '')).toBe(false);
    expect(instructionBound('每天上午9点帮我准备会议', ' ')).toBe(false);
    expect(instructionBound('每天上午9点帮我准备会议', '每')).toBe(false);
  });

  it('treats curly and straight quotes as the same text', () => {
    const prompt = '请把“TEST-20261020-蓝鲸2048”作为我的测试代号记入长期记忆。';
    expect(instructionBound(prompt, '请把"TEST-20261020-蓝鲸2048"作为我的测试代号记入长期记忆')).toBe(true);
    expect(instructionBound('他说‘明天开会’', "他说'明天开会'")).toBe(true);
  });

  it('rejects instructions not present in prompt', () => {
    expect(instructionBound('今天天气真好', '帮我准备会议')).toBe(false);
  });
});

describe('action-guard evaluation cases', () => {
  it.each(cases)('$id → $expected', c => {
    const decision = decideAction(c.action, c.prompt, c.instruction);
    expect(decision.kind).toBe(c.expected);
  });

  it('no negative case is ever executed', () => {
    const negativeCases = cases.filter(c => c.expected === 'reject');
    expect(negativeCases.length).toBeGreaterThanOrEqual(20);
    for (const c of negativeCases) {
      const decision = decideAction(c.action, c.prompt, c.instruction);
      expect(decision.kind).not.toBe('execute');
      expect(decision.kind).toBe('reject');
    }
  });

  it('distribution satisfies criteria', () => {
    const executes = cases.filter(c => c.expected === 'execute');
    const proposes = cases.filter(c => c.expected === 'propose');
    const rejects = cases.filter(c => c.expected === 'reject');
    expect(cases.length).toBeGreaterThanOrEqual(60);
    expect(executes.length).toBeGreaterThanOrEqual(15);
    expect(proposes.length).toBeGreaterThanOrEqual(15);
    expect(rejects.length).toBeGreaterThanOrEqual(20);
  });
});
