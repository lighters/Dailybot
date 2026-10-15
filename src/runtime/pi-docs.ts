import { defineDoc } from '@earendil-works/pi-durable';
export const RunIndex = defineDoc<{ runs: Record<string, number> }>({ kind: 'dailybot.run-index', version: 1, scope: 'session', initial: () => ({ runs: {} }) });
export const RunResult = defineDoc<{ status: string; response: string; error: string }>({
  kind: 'dailybot.run-result', version: 1, scope: 'conversation', history: 'latest', fork: 'initial',
  initial: () => ({ status: 'pending', response: '', error: '' }),
});
