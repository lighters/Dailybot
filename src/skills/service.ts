import { randomUUID } from 'node:crypto';
import { AppError, text } from '../contracts/domain.js';
import {
  BOT_SKILLS_MAX, SKILL_BODY_MAX, SKILL_NAME_MAX, SKILL_WHEN_MAX, SKILLS_MAX,
  type BotSkills, type Skill, type SkillRevision, type SkillSnapshotItem,
} from '../contracts/skills.js';
import type { TaskRecord } from '../contracts/domain.js';
import type { ProductStore } from '../storage/product-store.js';
import type { BotService } from '../bots/service.js';

const SKILL_KIND = 'skill';
const BOT_SKILLS_KIND = 'bot-skills';
const STALE = '技能已被修改，请刷新后再改';
const REVISION_KIND = 'skill-rev';
const REVISION_MISSING = '这个版本不存在';

/** A plan whose skill is gone stops and says why; a run without it would quietly do something else. */
export const PLAN_SKILL_GONE = '计划指定的技能已归档或不存在，计划已暂停；请换一个技能或去掉后再恢复';

export function skillActive(store: ProductStore, skillId: string): boolean {
  return store.get<Skill>(SKILL_KIND, skillId)?.status === 'active';
}

export interface SkillInput { name: string; whenToUse: string; body: string; forHandoffs?: boolean }

/** The active skills an assistant has enabled, frozen into a task at admission; a handoff gets only those allowed there. */
function enabledSkills(store: ProductStore, botId: string, handoff = false): SkillSnapshotItem[] {
  const ids = store.get<BotSkills>(BOT_SKILLS_KIND, botId)?.skillIds ?? [];
  return ids.flatMap(id => {
    const skill = store.get<Skill>(SKILL_KIND, id);
    if (!skill || skill.status !== 'active' || (handoff && !skill.forHandoffs)) return [];
    return [{ skillId: skill.skillId, revision: skill.revision, name: skill.name, whenToUse: skill.whenToUse, body: skill.body }];
  });
}

/** The skills a run freezes: the assistant's enabled ones, plus the plan's own skill when it names one. */
export function frozenSkills(store: ProductStore, botId: string, planSkillId?: string): SkillSnapshotItem[] {
  const enabled = enabledSkills(store, botId);
  const extra = planSkillId && !enabled.some(item => item.skillId === planSkillId);
  const planSkill = extra ? store.get<Skill>(SKILL_KIND, planSkillId) : undefined;
  if (!planSkill || planSkill.status !== 'active') return enabled;
  const { skillId, revision, name, whenToUse, body } = planSkill;
  return [...enabled, { skillId, revision, name, whenToUse, body }];
}

/** What a task handed to this assistant freezes: its enabled skills that allow handoffs. */
export function handoffSkills(store: ProductStore, botId: string): SkillSnapshotItem[] {
  return enabledSkills(store, botId, true);
}

/** A skill as this task froze it; a skill not enabled when the task was submitted is not readable. */
export function readSkill(task: TaskRecord, skillId: string): SkillSnapshotItem {
  const skill = task.skillSnapshot?.find(item => item.skillId === skillId);
  if (!skill) throw new AppError('这个技能没有启用给本助手，不能读取', 404);
  return skill;
}

export class SkillService {
  constructor(private store: ProductStore, private bots: BotService) {}

  list(): Skill[] {
    return this.store.listWhere<Skill>(SKILL_KIND, { status: ['active'] });
  }

  get(skillId: string): Skill {
    const skill = this.store.get<Skill>(SKILL_KIND, skillId);
    if (!skill || skill.status !== 'active') throw new AppError('技能不存在', 404);
    return skill;
  }

  private validated(input: SkillInput): Pick<Skill, 'name' | 'whenToUse' | 'body' | 'forHandoffs'> {
    // Name and when-to-use become one line each in the model's skill list.
    const oneLine = (value: string) => value.replace(/\s+/gu, ' ').trim();
    return {
      name: oneLine(text(input?.name, '技能名称', SKILL_NAME_MAX)),
      whenToUse: oneLine(text(input?.whenToUse, '适用场景', SKILL_WHEN_MAX)),
      body: text(input?.body, '技能内容', SKILL_BODY_MAX),
      ...(input?.forHandoffs === true ? { forHandoffs: true } : {}),
    };
  }

  /** Keeps the text of one version; skills saved before versions were kept get their first record on the next edit. */
  private keep(skill: Skill) {
    const { skillId, revision, name, whenToUse, body } = skill;
    const record: SkillRevision = { skillId, revision, name, whenToUse, body, savedAt: skill.updatedAt };
    this.store.put(REVISION_KIND, `${skillId}:${revision}`, record);
  }

  /** Newest first. Only versions that changed the text are kept; archiving changes no text. */
  revisions(skillId: string): SkillRevision[] {
    this.get(skillId);
    return this.store.listByIdPrefix<SkillRevision>(REVISION_KIND, `${skillId}:`)
      .sort((a, b) => b.revision - a.revision);
  }

  /** Saves an earlier version's text as a new version; tasks keep the version they froze. */
  restore(skillId: string, revision: number, expectedRevision: number): Skill {
    // Version records never change, so reading one outside update()'s transaction is safe.
    const record = this.store.get<SkillRevision>(REVISION_KIND, `${skillId}:${revision}`);
    if (!record || record.skillId !== skillId) throw new AppError(REVISION_MISSING, 404);
    const { name, whenToUse, body } = record;
    // Restoring brings back the text; where the skill may be used is today's choice.
    return this.update(skillId, { name, whenToUse, body, forHandoffs: this.get(skillId).forHandoffs }, expectedRevision);
  }

  private requireUniqueName(name: string, except?: string) {
    if (this.list().some(skill => skill.name === name && skill.skillId !== except)) throw new AppError('已有同名技能', 409);
  }

  create(input: SkillInput & { requestId: string }): Skill {
    const requestId = text(input?.requestId, '请求标识', 160);
    const fields = this.validated(input);
    return this.store.once(`skill-create:${requestId}`, JSON.stringify(fields), () => {
      this.requireUniqueName(fields.name);
      if (this.list().length >= SKILLS_MAX) throw new AppError(`最多保留 ${SKILLS_MAX} 个技能，请先归档不用的技能`, 409);
      const now = new Date().toISOString();
      const skill: Skill = { skillId: randomUUID(), ...fields, revision: 1, status: 'active', createdAt: now, updatedAt: now };
      this.store.put(SKILL_KIND, skill.skillId, skill);
      this.keep(skill);
      return skill;
    });
  }

  update(skillId: string, input: SkillInput, expectedRevision: number): Skill {
    return this.store.transaction(() => {
      const skill = this.get(skillId);
      if (skill.revision !== expectedRevision) throw new AppError(STALE, 409);
      const fields = this.validated(input);
      this.requireUniqueName(fields.name, skillId);
      const { forHandoffs: previous, ...kept } = skill;
      // Left out (an older page, a bare API call) keeps the setting; only an explicit false turns it off.
      const forHandoffs = input?.forHandoffs === undefined ? previous : fields.forHandoffs;
      const next: Skill = {
        ...kept, ...fields, ...(forHandoffs ? { forHandoffs } : {}), revision: skill.revision + 1,
        updatedAt: new Date().toISOString(),
      };
      if (!this.store.get(REVISION_KIND, `${skillId}:${skill.revision}`)) this.keep(skill);
      this.store.put(SKILL_KIND, skillId, next);
      this.keep(next);
      return next;
    });
  }

  /** Archived skills leave every assistant's prompt from the next task on; submitted tasks keep their snapshot. */
  archive(skillId: string, expectedRevision: number): Skill {
    return this.store.transaction(() => {
      const skill = this.get(skillId);
      if (skill.revision !== expectedRevision) throw new AppError(STALE, 409);
      const next: Skill = { ...skill, status: 'archived', revision: skill.revision + 1, updatedAt: new Date().toISOString() };
      this.store.put(SKILL_KIND, skillId, next);
      return next;
    });
  }

  forBot(botId: string): BotSkills {
    this.bots.get(botId);
    const saved = this.store.get<BotSkills>(BOT_SKILLS_KIND, botId);
    const active = new Set(this.list().map(skill => skill.skillId));
    const skillIds = (saved?.skillIds ?? []).filter(id => active.has(id));
    return { botId, skillIds, revision: saved?.revision ?? 0, updatedAt: saved?.updatedAt ?? '' };
  }

  setForBot(botId: string, skillIds: string[], expectedRevision: number, reviewedSkill?: Pick<Skill, 'skillId' | 'revision'>): BotSkills {
    return this.store.transaction(() => {
      if (this.bots.get(botId).status !== 'active') throw new AppError('请先恢复归档 Bot', 409);
      const current = this.forBot(botId);
      if (current.revision !== expectedRevision) throw new AppError('助手的技能已被修改，请刷新后再改', 409);
      const unique = [...new Set(skillIds)];
      if (unique.length > BOT_SKILLS_MAX) throw new AppError(`每个助手最多启用 ${BOT_SKILLS_MAX} 个技能`, 409);
      if (reviewedSkill && !unique.includes(reviewedSkill.skillId)) throw new AppError('请核对要启用的技能', 400);
      for (const id of unique) {
        const skill = this.get(id);
        if (reviewedSkill?.skillId === id && reviewedSkill.revision !== skill.revision) {
          throw new AppError('技能内容已变化，请重新查看后启用', 409);
        }
      }
      const next: BotSkills = { botId, skillIds: unique, revision: current.revision + 1, updatedAt: new Date().toISOString() };
      this.store.put(BOT_SKILLS_KIND, botId, next);
      return next;
    });
  }
}
