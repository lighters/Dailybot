/** A reusable "how to do it" shared by the account's assistants (R2-05 step 1). */
export interface Skill {
  skillId: string;
  name: string;
  /** Shown to the model so it can tell when the skill applies; the body is read only on use. */
  whenToUse: string;
  body: string;
  /** Also given to tasks handed to an assistant that enabled it (R2-05 scope); off unless the user turns it on. */
  forHandoffs?: true;
  revision: number;
  status: 'active' | 'archived';
  createdAt: string;
  updatedAt: string;
}
/** One saved version of a skill's text (R2-05); restoring it saves it again as a new version. */
export interface SkillRevision { skillId: string; revision: number; name: string; whenToUse: string; body: string; savedAt: string }
/** The skills one assistant may use. */
export interface BotSkills { botId: string; skillIds: string[]; revision: number; updatedAt: string }
/** What a task froze at admission: later edits never change a submitted task. */
export interface SkillSnapshotItem { skillId: string; revision: number; name: string; whenToUse: string; body: string }

export const SKILL_NAME_MAX = 40;
export const SKILL_WHEN_MAX = 200;
export const SKILL_BODY_MAX = 8000;
export const SKILLS_MAX = 50;
export const BOT_SKILLS_MAX = 20;
export const SKILL_ID_MAX = 80;
