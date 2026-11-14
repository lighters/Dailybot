import { randomUUID } from 'node:crypto';
import {
  AppError, BOT_NAME_MAX, BOT_PURPOSE_MAX, text, type BotDefinition, type CreateBotInput, type TaskRecord,
} from '../contracts/domain.js';
import { ProductStore } from '../storage/product-store.js';
import { templates } from './templates.js';
import { BOT_COLORS } from './colors.js';
import { explicitBotCreation } from './creation-intent.js';

type ProfilePatch = Partial<Pick<BotDefinition, 'name' | 'purpose' | 'hidden' | 'pinned'>>;

export class BotService {
  constructor(private store: ProductStore) {
    if (!this.list().some(b => b.isMain)) {
      const { bot } = this.create({ name: 'Daily', purpose: '你的主助手，接收目标、整理工作并协调专业助手' }, 'bootstrap-main');
      this.store.put('bot', bot.botId, { ...bot, isMain: true, pinned: true });
    }
  }
  list() { return this.store.list<BotDefinition>('bot'); }
  get(id: string): BotDefinition {
    const bot = this.store.get<BotDefinition>('bot', id); if (!bot) throw new AppError('Bot 不存在', 404); return bot;
  }
  create(input: CreateBotInput, requestId: string) {
    text(requestId, '请求标识', 160);
    const template = input.templateId ? templates.find(t => t.id === input.templateId) : undefined;
    if (input.templateId && !template) throw new AppError('模板不存在');
    const name = text(input.name, '名字', BOT_NAME_MAX, false);
    const purpose = text(input.purpose, '职责', BOT_PURPOSE_MAX, false);
    if (!name && !purpose && !template) throw new AppError('请填写名字或职责');
    const profile = { name: name || template?.name || '新 Bot', purpose: purpose || template?.purpose || '根据用户任务提供工作协助', templateId: template?.id };
    return this.store.once(`bot:${requestId}`, JSON.stringify(profile), () => {
      return this.insert(profile, template?.color);
    });
  }
  private insert(profile: { name: string; purpose: string; templateId?: string }, color?: string) {
    const now = new Date().toISOString(); const id = randomUUID();
    const bot: BotDefinition = { botId: id, ownerId: 'local-owner', ...profile, profileVersion: 1,
      status: 'active', pinned: false, hidden: false, isMain: false,
      color: color ?? BOT_COLORS[this.list().length % BOT_COLORS.length], createdAt: now, updatedAt: now };
    // No greeting message: the empty chat's welcome already introduces the Bot, and a stored greeting was shown
    // twice and sent to the model as history.
    this.store.put('bot', id, bot);
    return { bot, chatId: id };
  }
  createForTask(taskId: string, input: CreateBotInput) {
    const task = this.store.get<TaskRecord>('task', taskId);
    if (!task || task.status === 'cancelled' || (task.origin && task.origin !== 'chat')) throw new AppError('创建任务不存在、已取消或未由用户发起', 409);
    const source = this.get(task.botId);
    if (!source.isMain || source.status !== 'active' || !explicitBotCreation(task.prompt)) throw new AppError('本次消息未明确授权主助手创建 Bot', 403);
    // Replay returns the original identity even if a repeated model response changes wording.
    return this.store.once(`create-for-task:${taskId}`, task.prompt, () => {
      const name = text(input.name, '名字', BOT_NAME_MAX);
      const purpose = text(input.purpose, '职责', BOT_PURPOSE_MAX);
      const result = this.insert({ name, purpose });
      this.store.put('task', taskId, { ...task, createdBotId: result.bot.botId, updatedAt: new Date().toISOString() });
      return result;
    });
  }
  update(id: string, version: number, patch: ProfilePatch) {
    return this.store.transaction(() => this.updateInTransaction(id, version, patch));
  }
  /** The same update for a caller that saves something else with it in its own transaction (a role change card). */
  updateInTransaction(id: string, version: number, patch: ProfilePatch) {
    const current = this.get(id);
    if (current.profileVersion !== version) throw new AppError('Bot 版本已更新，请重新加载', 409);
    if (current.status !== 'active') throw new AppError('请先恢复归档 Bot', 409);
    const allowed = new Set(['name', 'purpose', 'hidden', 'pinned']);
    for (const key of Object.keys(patch)) if (!allowed.has(key)) throw new AppError('不支持的配置字段');
    if (patch.name !== undefined) patch.name = text(patch.name, '名字', BOT_NAME_MAX);
    if (patch.purpose !== undefined) patch.purpose = text(patch.purpose, '职责', BOT_PURPOSE_MAX);
    for (const key of ['hidden', 'pinned'] as const) {
      if (patch[key] !== undefined && typeof patch[key] !== 'boolean') throw new AppError('展示设置必须是布尔值');
    }
    const next = { ...current, ...patch, profileVersion: version + 1, updatedAt: new Date().toISOString() };
    this.store.put('bot', id, next); return next;
  }
  duplicate(id: string, requestId: string) {
    const b = this.get(id); return this.create({ name: `${b.name.slice(0, 56)} 副本`, purpose: b.purpose, templateId: b.templateId }, `copy:${id}:${requestId}`);
  }
  beginArchive(id: string) {
    const bot = this.get(id); if (bot.isMain) throw new AppError('主助手需保留为 active，暂不能归档', 409);
    const next = { ...bot, status: 'archiving' as const, updatedAt: new Date().toISOString() };
    this.store.put('bot', id, next); return next;
  }
  finishArchive(id: string) { const next = { ...this.get(id), status: 'archived' as const }; this.store.put('bot', id, next); return next; }
  restore(id: string) {
    const bot = this.get(id); if (bot.status === 'archiving') throw new AppError('归档尚未结算', 409);
    const next = { ...bot, status: 'active' as const, hidden: false, updatedAt: new Date().toISOString() }; this.store.put('bot', id, next); return next;
  }
}
