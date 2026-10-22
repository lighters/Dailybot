import type { BotDefinition } from '../contracts/domain.js';
import type { ConnectorGrantView, ConnectorService } from '../connectors/framework/service.js';
import type { ExecutionMode } from '../computer/settings.js';
import type { SkillService } from '../skills/service.js';
import type { ProductStore } from '../storage/product-store.js';
import type { BotCapabilityService } from './capabilities.js';

/**
 * Settings → 权限 (R2-16): what each assistant may do right now, projected from the records that grant it.
 * Nothing here is stored; each revision is the one its own revoke call must send back.
 */
export interface BotPermissions {
  botId: string;
  name: string;
  isMain: boolean;
  web: { on: boolean; revision: number };
  connectors: ConnectorGrantView[];
  skills: { revision: number; items: { skillId: string; name: string }[] };
}

export interface PermissionOverview {
  bots: BotPermissions[];
  /** One switch for every assistant; only a page served to this Mac may change it. */
  computer: { execution: ExecutionMode; local: boolean };
}

interface PermissionSources {
  store: ProductStore;
  capabilities: BotCapabilityService;
  connectors: ConnectorService;
  skills: SkillService;
}

export function permissionOverview(sources: PermissionSources, computer: PermissionOverview['computer']): PermissionOverview {
  // Archived assistants cannot run or be changed; hidden ones still run, so they are listed.
  const bots = sources.store.listWhere<BotDefinition>('bot', { status: ['active'] });
  const names = new Map(sources.skills.list().map(skill => [skill.skillId, skill.name]));
  const main = bots.filter(bot => bot.isMain);
  const others = bots.filter(bot => !bot.isMain);
  return {
    bots: [...main, ...others].map(bot => {
      const web = sources.capabilities.get(bot.botId);
      const enabled = sources.skills.forBot(bot.botId);
      return {
        botId: bot.botId,
        name: bot.name,
        isMain: bot.isMain,
        web: { on: web.web, revision: web.revision },
        connectors: sources.connectors.grantsFor(bot.botId),
        skills: {
          revision: enabled.revision,
          items: enabled.skillIds.map(skillId => ({ skillId, name: names.get(skillId) ?? skillId })),
        },
      };
    }),
    computer,
  };
}
