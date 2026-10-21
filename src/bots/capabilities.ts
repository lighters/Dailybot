import { AppError, type BotCapabilities } from '../contracts/domain.js';
import type { ProductStore } from '../storage/product-store.js';
import type { BotService } from './service.js';

export class BotCapabilityService {
  constructor(
    private store: ProductStore,
    private bots: BotService
  ) {}

  get(botId: string): BotCapabilities {
    this.bots.get(botId);
    const stored = this.store.get<BotCapabilities>('bot-capability', botId);
    if (!stored) {
      // Reading public pages is on until the user turns it off; an explicit off is stored and kept.
      return {
        botId,
        web: true,
        revision: 0,
        updatedAt: '',
      };
    }
    return {
      botId,
      web: Boolean(stored.web),
      revision: typeof stored.revision === 'number' ? stored.revision : 0,
      updatedAt: typeof stored.updatedAt === 'string' ? stored.updatedAt : '',
    };
  }

  update(
    botId: string,
    expectedRevision: number,
    patch: { web: boolean }
  ): BotCapabilities {
    const bot = this.bots.get(botId);
    if (bot.status !== 'active') {
      throw new AppError('请先恢复归档 Bot', 409);
    }
    const current = this.get(botId);
    if (current.revision !== expectedRevision) {
      throw new AppError('能力设置已被修改，请刷新', 409);
    }
    if (typeof patch?.web !== 'boolean') {
      throw new AppError('web 能力参数必须是布尔值');
    }

    const now = new Date().toISOString();
    const updated: BotCapabilities = {
      botId,
      web: patch.web,
      revision: current.revision + 1,
      updatedAt: now,
    };
    this.store.put('bot-capability', botId, updated);
    return updated;
  }
}
