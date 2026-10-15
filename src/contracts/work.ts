// Shared extension contract. Existing P0/P0b domain/runtime files remain owned by their implementer.
export interface WorkStore {
  get<T>(kind: string, id: string): T | undefined;
  list<T>(kind: string): T[];
  put(kind: string, id: string, value: unknown): void;
  transaction<T>(fn: () => T): T;
}
export interface WorkContext {
  ownerId: string; projectId: string; runId: string; botId: string;
  taskRevision: number; grantRefs: string[];
}
export interface SourceDefinition { sourceId: string; ownerId: string; projectId: string; root: string; active: boolean }
export interface CapabilityGrant {
  grantId: string; ownerId: string; projectId: string; botId: string;
  capabilities: string[]; sourceIds: string[]; expiresAt: string; revoked: boolean;
}
export interface EvidenceRecord {
  evidenceId: string; ownerId: string; projectId: string; sourceId: string;
  sourceUri: string; relativePath: string; content: string; hash: string;
  readAt: string; revoked: boolean;
}
export interface ReadFileInput { sourceId: string; relativePath: string }
export interface CapabilityResult { value: unknown; evidenceRefs: string[] }
export interface GatewayPort {
  invoke(name: string, args: unknown, invocationId: string): Promise<CapabilityResult>;
}
export interface EvidencePort {
  read(evidenceId: string, context: WorkContext): EvidenceRecord;
}
export type WorkStatus = 'queued' | 'running' | 'succeeded' | 'partial' | 'failed' | 'cancelled';
export interface WorkRun {
  runId: string; ownerId: string; projectId: string; originBotId: string;
  revision: number; objective: string; status: WorkStatus; artifactRefs: string[];
}
export interface DelegationRequest {
  delegationId: string; parentRunId: string; taskRevision: number;
  ownerId: string; projectId: string; botId: string; roleVersion: number; skillVersion: string;
  objective: string; acceptanceCriteria: string[]; inputRefs: string[]; evidenceRefs: string[];
  capabilityScope: string[]; grantRefs: string[]; budgetReservationId: string;
  maxRequests: number; deadlineAt: string;
}
export interface BotResult {
  delegationId: string; taskRevision: number;
  status: 'succeeded' | 'partial' | 'failed' | 'cancelled'; summary: string;
  artifactRefs: string[]; evidenceRefs: string[];
  findings: { text: string; evidenceRefs: string[]; kind: 'fact' | 'suggestion' }[];
  uncertainties: string[]; proposedActions: string[];
  usage: { modelRequests: number; inputTokens?: number; outputTokens?: number };
}
export interface DelegationRecord {
  request: DelegationRequest; fingerprint: string; state: 'running' | 'settled';
  result?: BotResult; historical?: boolean;
}
export interface DelegationExecutor {
  // Stable delegationId must replay the same durable child; never create a new child on recovery.
  execute(request: DelegationRequest, signal: AbortSignal): Promise<unknown>;
  cancel(delegationId: string): Promise<void>;
}
export interface BudgetPort {
  // Persistent, non-refundable reservation under parentRunId, including interrupted children.
  reserve(request: DelegationRequest): void;
}
export interface DelegationDependencies {
  store: WorkStore; executor: DelegationExecutor; budget: BudgetPort;
  currentRun(runId: string): WorkRun;
  bot(botId: string): { ownerId: string; status: string; profileVersion: number; capabilityScope: string[] };
  evidence: EvidencePort;
  authorize(request: DelegationRequest): void;
  now?: () => Date;
}
export interface DelegationSummary {
  status: BotResult['status']; results: BotResult[]; historicalResults: BotResult[];
}
export interface MeetingItem {
  text: string; kind: 'fact' | 'suggestion'; evidenceRefs: string[];
}
export interface MeetingAction {
  text: string; owner: string | null; dueAt: string | null; originalDue: string | null;
  evidenceRefs: string[]; uncertainties: string[];
}
export interface MeetingExtraction {
  title: string; timezone: string; summary: MeetingItem[]; actions: MeetingAction[];
  conflicts: { text: string; evidenceRefs: string[] }[]; uncertainties: string[];
}
export interface ArtifactRecord {
  artifactId: string; runId: string; revision: number; ownerId: string; projectId: string;
  path: string; hash: string; evidenceRefs: string[]; createdAt: string;
}
export interface ArtifactRepository {
  get(artifactId: string): ArtifactRecord | undefined;
  list(): ArtifactRecord[];
  // One transaction: check current revision, register immutable artifact, update WorkRun refs/status.
  commit(record: ArtifactRecord): void;
}
