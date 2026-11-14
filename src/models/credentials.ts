import type { AuthOperationOptions, Credential, CredentialStore, CredentialInfo } from '@earendil-works/pi-ai';
import { readFile, writeFile, rename, mkdir, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export class FileCredentials implements CredentialStore {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private path: string, private unreadable = '模型授权存储无法读取') {}

  private async load(): Promise<Record<string, Credential>> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.path, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(this.unreadable);
      }
      return parsed as Record<string, Credential>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw new Error(this.unreadable);
    }
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn);
    this.chain = next.catch(() => {});
    return next;
  }

  private async save(data: Record<string, Credential>, beforeCommit?: () => void) {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    const temp = `${this.path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, JSON.stringify(data), { mode: 0o600 });
      // No await between the guard and rename dispatch: cancellation after dispatch cannot undo the commit.
      beforeCommit?.();
      await rename(temp, this.path);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }

  async read(provider: string): Promise<Credential | undefined> {
    await this.chain;
    return (await this.load())[provider];
  }

  async list(): Promise<CredentialInfo[]> {
    await this.chain;
    return Object.entries(await this.load()).map(([providerId, value]) => ({ providerId, type: value.type }));
  }

  async modify(
    provider: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
    options?: AuthOperationOptions & { beforeCommit?: () => void },
  ): Promise<Credential | undefined> {
    return this.serial(async () => {
      const data = await this.load();
      const value = await fn(data[provider]);
      if (value !== undefined) {
        data[provider] = value;
        await this.save(data, () => {
          options?.signal?.throwIfAborted();
          options?.beforeCommit?.();
        });
      }
      return data[provider];
    });
  }

  async delete(provider: string): Promise<void> {
    await this.serial(async () => {
      const data = await this.load();
      delete data[provider];
      await this.save(data);
    });
  }
}
