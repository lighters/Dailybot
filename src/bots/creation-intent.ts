import type { CreateBotInput } from '../contracts/domain.js';
import { blockedByGuard } from './action-guard.js';

/** Conservative action gate. It authorizes one local creation, not metadata or tool access. */
export function explicitBotCreation(prompt: string): boolean {
  if (blockedByGuard('create_bot', prompt)) return false;
  const value = prompt.trim();
  return /^(?:(?:请|麻烦你|帮我|给我|为我)\s*)*(?:创建|新建|建)(?:一个|个|一位|位|名为|叫|\s)/u.test(value)
    && /(?:助手|助理|机器人|bot)/iu.test(value);
}

/** Faux only: a deterministic fixture for the initial UX, never the real LLM parser. */
export function fauxBotProfile(prompt: string): CreateBotInput | undefined {
  if (!explicitBotCreation(prompt)) return;
  const value = prompt.trim().replace(/^(?:(?:请|麻烦你|帮我|给我|为我)\s*)*(?:创建|新建|建)(?:一个|个|一位|位)?\s*/u, '');
  const [label, responsibility] = value.split(/[，,]\s*(?:负责|用于|用来|帮助我|帮我)\s*/u);
  let name = label.replace(/^(?:叫|名为)\s*/u, '').replace(/[“”"「」]/gu, '').replace(/\s*(?:的)?\s*bot$/iu, '').trim();
  if (!name || name === '助手' || name === 'Bot') name = '新 Bot';
  return { name, purpose: responsibility?.replace(/[。！!]$/u, '').trim() || '根据用户任务提供工作协助' };
}
