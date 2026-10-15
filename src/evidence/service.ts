import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import type { CapabilityGrant, EvidencePort, EvidenceRecord, ReadFileInput, SourceDefinition, WorkContext, WorkStore } from '../contracts/work.js';
export type SourceResolver = (id: string) => SourceDefinition | undefined;
export type GrantResolver = (id: string) => CapabilityGrant | undefined;
export function unavailable(): never { throw new Error('Capability unavailable'); }
export function validateInput(input: unknown): ReadFileInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return unavailable();
  const item = input as Record<string, unknown>;
  if (Object.keys(item).sort().join(',') !== 'relativePath,sourceId' || typeof item.sourceId !== 'string' || !item.sourceId || typeof item.relativePath !== 'string') return unavailable();
  const path = item.relativePath;
  if (!path || path.length > 4096 || isAbsolute(path) || /[\\\u0000-\u001f]/u.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')) return unavailable();
  return { sourceId: item.sourceId, relativePath: path };
}
export function authorizeSource(context: WorkContext, source: SourceDefinition | undefined, grant: GrantResolver, now: Date): SourceDefinition {
  if (!context || !context.ownerId || !context.projectId || !context.botId || !context.runId || !Number.isSafeInteger(context.taskRevision) || context.taskRevision < 1 || !Array.isArray(context.grantRefs)) return unavailable();
  if (!source || !source.active || source.ownerId !== context.ownerId || source.projectId !== context.projectId) return unavailable();
  const authorized = context.grantRefs.some(id => {
    if (typeof id !== 'string') return false;
    const g = grant(id);
    return g !== undefined && g.grantId === id && !g.revoked && g.ownerId === context.ownerId && g.projectId === context.projectId && g.botId === context.botId &&
      Array.isArray(g.capabilities) && g.capabilities.includes('local-files.read') && Array.isArray(g.sourceIds) && g.sourceIds.includes(source.sourceId) && Number.isFinite(Date.parse(g.expiresAt)) && Date.parse(g.expiresAt) > now.getTime();
  });
  if (!authorized) return unavailable();
  return source;
}
export function contentHash(content: string): string { return createHash('sha256').update(content, 'utf8').digest('hex'); }
/** Snapshots are immutable; source and evidence tombstones survive service recreation. */
export class EvidenceService implements EvidencePort {
  constructor(private readonly store: WorkStore, private readonly source: SourceResolver, private readonly grant: GrantResolver, private readonly now: () => Date = () => new Date()) {}
  assertAccess(sourceId: string, context: WorkContext): SourceDefinition {
    const source = authorizeSource(context, this.source(sourceId), this.grant, this.now());
    if (source.sourceId !== sourceId || this.store.get('source-revocations', sourceId)) return unavailable();
    return source;
  }
  capture(input: ReadFileInput, context: WorkContext, content: string): EvidenceRecord {
    input = validateInput(input);
    if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > 1024 * 1024) return unavailable();
    return this.store.transaction(() => {
      this.assertAccess(input.sourceId, context);
      const hash = contentHash(content);
      const identity = JSON.stringify([context.ownerId, context.projectId, input.sourceId, input.relativePath, hash]);
      const evidenceId = `evidence_${contentHash(identity)}`;
      const previous = this.store.get<EvidenceRecord>('evidence', evidenceId);
      if (previous) return this.read(evidenceId, context);
      const record: EvidenceRecord = { evidenceId, ownerId: context.ownerId, projectId: context.projectId, sourceId: input.sourceId,
        sourceUri: `local-files://${encodeURIComponent(input.sourceId)}/${input.relativePath.split('/').map(encodeURIComponent).join('/')}`,
        relativePath: input.relativePath, content, hash, readAt: this.now().toISOString(), revoked: false };
      this.store.put('evidence', evidenceId, record);
      return structuredClone(record);
    });
  }
  read(evidenceId: string, context: WorkContext): EvidenceRecord {
    const record = this.store.get<EvidenceRecord>('evidence', evidenceId);
    if (!record || record.evidenceId !== evidenceId || record.revoked || record.ownerId !== context.ownerId || record.projectId !== context.projectId) return unavailable();
    this.assertAccess(record.sourceId, context);
    if (contentHash(record.content) !== record.hash) return unavailable();
    return structuredClone(record);
  }
  revokeSource(sourceId: string): void {
    this.store.transaction(() => {
      this.store.put('source-revocations', sourceId, { sourceId, revokedAt: this.now().toISOString() });
      for (const record of this.store.list<EvidenceRecord>('evidence')) if (record.sourceId === sourceId) this.store.put('evidence', record.evidenceId, { ...record, revoked: true });
    });
  }
  revokeEvidence(evidenceId: string): void {
    this.store.transaction(() => {
      const record = this.store.get<EvidenceRecord>('evidence', evidenceId);
      if (!record) return unavailable();
      this.store.put('evidence', evidenceId, { ...record, revoked: true });
    });
  }
}
