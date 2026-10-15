import type { CreateBotInput } from '../contracts/domain.js';

/** Conservative action gate. It authorizes one local creation, not metadata or tool access. */
export function explicitBotCreation(prompt: string): boolean {
  const value = prompt.trim();
  if (/[?？]|(?:吗|么)[。！!]?$/u.test(value)) return false;
  if (/(?:不要|别|不必|无需|不需要).{0,8}(?:创建|新建|建立)|(?:仅|只|先).{0,5}(?:方案|建议|解释|说明|草稿)/u.test(value)) return false;
  const headline = value.split(/[，,。\n]/u)[0];
  if (/(?:如何|怎么|是否|能不能|什么条件|哪些条件|需要什么|需要哪些|多少钱|会收费)/u.test(headline)) return false;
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
