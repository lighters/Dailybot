import type { Goal } from '../../src/contracts/goals';
import { shanghaiTime } from './shanghai-time';

type Props = {
  goals: Goal[];
  disabled?: boolean;
  selected?: Goal;
  onSelect: (goal?: Goal) => void;
};

const choice = (goal: Goal) => `${goal.goalId}:${goal.revision}`;
export const staleChoice = (goals: Goal[], selected?: Goal) => selected && !goals.some(goal =>
  goal.status === 'active' && choice(goal) === choice(selected));

export function routineGoalLabels(goals: Goal[]) {
  const names = new Map<string, number>();
  const terms = new Set<string>();
  const repeated = new Set<string>();
  const description = (goal: Goal) => `${goal.title} · ${goal.deliverable}`;
  for (const goal of goals) {
    names.set(goal.title, (names.get(goal.title) ?? 0) + 1);
    const text = description(goal);
    if (terms.has(text)) repeated.add(text);
    terms.add(text);
  }
  function label(goal: Goal) {
    if (names.get(goal.title) === 1) return goal.title;
    const text = description(goal);
    return repeated.has(text) ? `${text} · ${shanghaiTime(goal.createdAt, true)}` : text;
  }
  return new Map(goals.map(goal => [goal.goalId, label(goal)]));
}

/** Keep the revision the user actually reviewed. Background refreshes never silently replace or clear it. */
export function RoutineGoalField({ goals, selected, onSelect, disabled }: Props) {
  const active = goals.filter(goal => goal.status === 'active');
  if (!selected && !active.length) return null;
  const stale = staleChoice(goals, selected);
  const labels = routineGoalLabels(active);
  return (
    <div className="routine-goal">
      <label>
        关联目标（可选）
        <select disabled={disabled} value={selected ? choice(selected) : ''}
          onChange={e => onSelect(active.find(g => choice(g) === e.target.value))}>
          <option value="">不关联目标</option>
          {selected && stale && <option value={choice(selected)} disabled>{selected.title}（已变化）</option>}
          {active.map(goal => <option key={goal.goalId} value={choice(goal)}>{labels.get(goal.goalId)}</option>)}
        </select>
      </label>
      {stale ? (
        <p className="details-caption panel-row-warning" role="alert">目标已变化，请重新选择目标，或明确选择“不关联目标”。</p>
      ) : selected && (
        <div className="details-caption">
          <span>每次交付 · {selected.deliverable}</span>
          <span>完成条件 · {selected.doneWhen}</span>
          <span>之后的运行会记在「{selected.title}」下。暂停、完成或结束目标时，计划也会暂停。</span>
        </div>
      )}
    </div>
  );
}
