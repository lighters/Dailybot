import type { CapabilityResult, EvidencePort, GatewayPort, WorkContext } from '../contracts/work.js';
import type { FilesPort, LocalFileValue } from '../connectors/port.js';
import { authorizeSource, contentHash, unavailable, validateInput, type GrantResolver, type SourceResolver } from '../evidence/service.js';
import type { WebCapabilityPort } from './web.js';
export interface GatewayDependencies {
  resolveContext(invocationId: string): WorkContext | undefined;
  source: SourceResolver;
  grant: GrantResolver;
  evidence: EvidencePort;
  files: FilesPort;
  web?: WebCapabilityPort;
  now?: () => Date;
}
export class CapabilityGateway implements GatewayPort {
  constructor(private readonly deps: GatewayDependencies) {}
  async invoke(name: string, args: unknown, invocationId: string): Promise<CapabilityResult> {
    try {
      if (name.startsWith('web.')) {
        if (!this.deps.web) return unavailable();
        return await this.deps.web.invoke(
          name as 'web.fetch' | 'web.search',
          args,
          invocationId
        );
      }
      if (name !== 'local-files.read' || typeof invocationId !== 'string' || !invocationId) return unavailable();
      const input = validateInput(args);
      const resolved = this.deps.resolveContext(invocationId);
      if (!resolved) return unavailable();
      const context = structuredClone(resolved);
      const source = structuredClone(authorizeSource(context, this.deps.source(input.sourceId), this.deps.grant, (this.deps.now ?? (() => new Date()))()));
      if (source.sourceId !== input.sourceId) return unavailable();
      const output = await this.deps.files.read(input, structuredClone(context));
      const current = this.deps.resolveContext(invocationId);
      if (!current || JSON.stringify(current) !== JSON.stringify(context)) return unavailable();
      const currentSource = authorizeSource(current, this.deps.source(input.sourceId), this.deps.grant, (this.deps.now ?? (() => new Date()))());
      if (currentSource.sourceId !== source.sourceId || currentSource.root !== source.root) return unavailable();
      if (!output || typeof output !== 'object' || Object.keys(output).sort().join(',') !== 'evidenceRefs,value' || !Array.isArray(output.evidenceRefs) || output.evidenceRefs.length !== 1 || typeof output.evidenceRefs[0] !== 'string') return unavailable();
      const value = output.value as LocalFileValue | undefined;
      if (!value || typeof value !== 'object' || Object.keys(value).sort().join(',') !== 'content,hash,relativePath,sourceId' || value.sourceId !== input.sourceId || value.relativePath !== input.relativePath || typeof value.content !== 'string' || Buffer.byteLength(value.content, 'utf8') > 1024*1024 || value.hash !== contentHash(value.content)) return unavailable();
      const evidence = this.deps.evidence.read(output.evidenceRefs[0], current);
      if (evidence.sourceId !== input.sourceId || evidence.relativePath !== input.relativePath || evidence.content !== value.content || evidence.hash !== value.hash) return unavailable();
      return structuredClone(output);
    } catch { return unavailable(); }
  }
}
