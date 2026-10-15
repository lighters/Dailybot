import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Stats } from 'node:fs';
import type { CapabilityResult, ReadFileInput, WorkContext } from '../contracts/work.js';
import type { FilesPort, LocalFileValue } from './port.js';
import { EvidenceService, unavailable, validateInput, type SourceResolver } from '../evidence/service.js';
const MAX_BYTES = 1024 * 1024;
const sameFile = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;
/** Read only an explicit source root. Reject symlinks at every path component. */
export class LocalFilesConnector implements FilesPort {
  constructor(private readonly source: SourceResolver, private readonly evidence: EvidenceService) {}
  async read(input: ReadFileInput, context: WorkContext): Promise<CapabilityResult> {
    let handle: FileHandle | undefined;
    try {
      input = validateInput(input);
      const trusted = structuredClone(context);
      const source = this.evidence.assertAccess(input.sourceId, trusted);
      const configured = this.source(input.sourceId);
      if (!configured || configured.root !== source.root) return unavailable();
      const root = await realpath(source.root);
      if (!root || root === '/') return unavailable();
      const rootStat = await lstat(root);
      if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return unavailable();
      const parts = input.relativePath.split('/');
      const target = resolve(root, ...parts);
      if (!target.startsWith(root + '/')) return unavailable();
      const parents: { path: string; stat: Stats }[] = [{ path: root, stat: rootStat }];
      let parent = root;
      for (const part of parts.slice(0, -1)) {
        parent = join(parent, part);
        const stat = await lstat(parent);
        if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(parent) !== parent) return unavailable();
        parents.push({ path: parent, stat });
      }
      // O_NONBLOCK avoids hanging on a substituted FIFO; O_NOFOLLOW rejects leaf symlinks.
      handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const initial = await handle.stat();
      if (!initial.isFile() || initial.size > MAX_BYTES) return unavailable();
      const validateBoundary = async () => {
        if (await realpath(source.root) !== root) return unavailable();
        for (const entry of parents) {
          const current = await lstat(entry.path);
          if (!current.isDirectory() || current.isSymbolicLink() || !sameFile(current, entry.stat) || await realpath(entry.path) !== entry.path) return unavailable();
        }
        const leaf = await lstat(target);
        if (!leaf.isFile() || leaf.isSymbolicLink() || !sameFile(leaf, initial) || await realpath(target) !== target) return unavailable();
      };
      await validateBoundary();
      // Fixed buffer also bounds reads if the file grows after stat.
      const buffer = Buffer.alloc(MAX_BYTES + 1);
      let count = 0;
      while (count < buffer.length) {
        const result = await handle.read(buffer, count, buffer.length - count, count);
        if (!result.bytesRead) break;
        count += result.bytesRead;
      }
      if (count > MAX_BYTES) return unavailable();
      const final = await handle.stat();
      if (!sameFile(initial, final) || initial.size !== final.size || initial.mtimeMs !== final.mtimeMs || initial.ctimeMs !== final.ctimeMs || count !== final.size) return unavailable();
      await validateBoundary();
      const current = this.evidence.assertAccess(input.sourceId, trusted);
      if (current.root !== source.root) return unavailable();
      const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, count));
      const snapshot = this.evidence.capture(input, trusted, content);
      const value: LocalFileValue = { sourceId: input.sourceId, relativePath: input.relativePath, content, hash: snapshot.hash };
      return { value, evidenceRefs: [snapshot.evidenceId] };
    } catch { return unavailable(); }
    finally { if (handle) await handle.close().catch(() => unavailable()); }
  }
}
