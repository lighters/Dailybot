import type { Credential } from '@earendil-works/pi-ai';
import { asRecord, asString, type ConnectorPlugin } from '../../src/connectors/framework/contract.js';
import type { ConnectorFetch } from '../../src/connectors/framework/http.js';
import { FileCredentials } from '../../src/models/credentials.js';

export const CHANGE_CONNECTOR = 'app';
const TOKEN_SECONDS = 7200;

export const accountFields = (account: string) => ({ app_id: account, secret: `synthetic-${account}` });

/** The exchanged token is the secret itself, so a read shows which saved secret the host actually used. */
export const changePlugin: ConnectorPlugin = {
  manifest: {
    id: CHANGE_CONNECTOR,
    name: 'App',
    description: 'Synthetic account service',
    version: 1,
    apiBase: 'https://app.test',
    auth: {
      kind: 'app_credentials',
      tokenField: 'secret',
      tokenUrl: 'https://app.test/apps',
      scopesHint: '',
      placement: { kind: 'header', name: 'Authorization', prefix: 'Bearer ' },
      fields: [
        { key: 'app_id', label: 'App ID', required: true, sensitive: false },
        { key: 'secret', label: 'Secret', required: true, sensitive: true },
      ],
      exchange: async fields => ({ token: asString(fields.secret), expiresInSeconds: TOKEN_SECONDS }),
    },
    resource: { kind: 'chat', label: 'Chat' },
  },
  verify: async http => ({
    login: asString(asRecord(await http.getJson('/me')).token).replace('Bearer synthetic-', ''),
  }),
  listResources: async http => ({
    items: [{ id: asString(asRecord(await http.getJson('/resources')).token), name: 'Chat', private: true, url: '' }],
    hasMore: false,
  }),
  readTools: [],
  writeTools: [],
};

export const changeFetch: ConnectorFetch = async (_url, init) =>
  Response.json({ token: new Headers(init?.headers).get('authorization') ?? '' });

export type Halt = 'before-write' | 'after-write' | 'after-delete';

/**
 * Credentials whose next write or delete stops the caller for good at a chosen point: the host "dies" between the two
 * steps of a connection change. The disk is left exactly as a real stop would leave it.
 */
export class HaltingCredentials extends FileCredentials {
  halt: Halt | undefined;
  halted: () => void = () => undefined;
  /** Runs once, right after the next write lands on disk and before the caller sees it. */
  afterWrite: (() => void) | undefined;
  /** The next delete fails as an unreadable or unwritable file would. */
  failDelete = false;
  /** The next write fails before anything lands on disk. */
  failWrite = false;

  private async stop(): Promise<never> {
    this.halt = undefined;
    this.halted();
    return new Promise<never>(() => undefined);
  }

  override async modify(
    provider: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>
  ): Promise<Credential | undefined> {
    if (this.failWrite) {
      this.failWrite = false;
      throw new Error('synthetic credentials file fault');
    }
    if (this.halt === 'before-write') await this.stop();
    const result = await super.modify(provider, fn);
    if (this.halt === 'after-write') await this.stop();
    const hook = this.afterWrite;
    this.afterWrite = undefined;
    hook?.();
    return result;
  }

  override async delete(provider: string): Promise<void> {
    if (this.failDelete) {
      this.failDelete = false;
      throw new Error('synthetic credentials file fault');
    }
    await super.delete(provider);
    if (this.halt === 'after-delete') await this.stop();
  }
}
