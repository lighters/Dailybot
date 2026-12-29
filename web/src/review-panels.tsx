import type { Deliverable } from '../../src/contracts/deliverable';
import type { PageFacts } from '../../src/contracts/page-facts';
import { panelEntry } from './panel-entry';

export const { Panel: MeetingEvidence } = panelEntry(() => import('./MeetingEvidence').then(module => module.MeetingEvidence));
const { Panel: PracticePanel } = panelEntry(() => import('./ResultPractice').then(module => module.PracticePanel));

export function ResultPractice({ result, facts }: { result: Deliverable; facts: Partial<PageFacts> }) {
  if (result.groupId || result.excluded || result.truncated || facts.simulated !== false || facts.truncated) return null;
  return <PracticePanel key={result.id} result={result} />;
}

