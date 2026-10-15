import type { Context } from '@earendil-works/chord';
import type { ConversationId, JsonObject, SessionDocToken } from '@earendil-works/pi-durable';
import { RunIndex } from './pi-docs.js';

export interface RunScopeApi {
  snapshot<T extends JsonObject>(
    token: SessionDocToken<T>,
    context: Context
  ): Promise<Readonly<T> | undefined>;
  readonly conversationId: ConversationId;
}

export async function runIdFor(api: RunScopeApi, ctx: unknown): Promise<string> {
  const index = await api.snapshot(RunIndex, ctx as Context);
  const entry = Object.entries(index?.runs ?? {}).find(([, id]) => id === api.conversationId);
  if (!entry) {
    throw new Error('Run scope unavailable');
  }
  return entry[0];
}
