export interface PublishProgress {
  tagCreated: boolean;
  tagPushed: boolean;
  releaseCreated: boolean;
}

export type ReleaseState = 'draft' | 'published' | 'unknown';
export type CleanupAction = 'delete-release' | 'delete-remote-tag' | 'delete-local-tag';

/** Undo only what this run created. A published or unreadable release is never touched, and neither are its tags. */
export function cleanupActions(progress: PublishProgress, release: ReleaseState): CleanupAction[] {
  if (progress.releaseCreated && release !== 'draft') return [];
  const actions: CleanupAction[] = [];
  if (progress.releaseCreated) actions.push('delete-release');
  if (progress.tagPushed) actions.push('delete-remote-tag');
  if (progress.tagCreated) actions.push('delete-local-tag');
  return actions;
}
