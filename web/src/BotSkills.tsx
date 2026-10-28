import { useCallback, useEffect, useState } from 'react';
import type { BotSkills as BotSkillList, Skill } from '../../src/contracts/skills';
import { api } from './api';
import { settingsHash } from './settings-hash';

const SCOPE_NOTE = '启用只让这个助手可用，不会开始执行或创建计划。每次任务冻结当时的版本，已提交任务不随之后的编辑改变。';

/** Which of the account's skills this assistant may use; a change applies to the next task, not a running one. */
export function BotSkills({ botId, disabled }: { botId: string; disabled: boolean }) {
  const [skills, setSkills] = useState<Skill[]>();
  const [enabled, setEnabled] = useState<BotSkillList>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    try {
      const [library, own] = await Promise.all([
        api<{ skills: Skill[] }>('/api/skills', undefined, 'GET'),
        api<BotSkillList>(`/api/bots/${botId}/skills`, undefined, 'GET'),
      ]);
      setSkills(library.skills);
      setEnabled(own);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, [botId]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const toggle = async (skillId: string) => {
    if (!enabled) return;
    const on = enabled.skillIds.includes(skillId);
    const skillIds = on ? enabled.skillIds.filter(id => id !== skillId) : [...enabled.skillIds, skillId];
    setBusy(true);
    setError('');
    try {
      setEnabled(await api<BotSkillList>(`/api/bots/${botId}/skills`, { skillIds, expectedRevision: enabled.revision }, 'PUT'));
    } catch (e) {
      setError((e as Error).message);
      await refresh();
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="panel-group">
      <h3>技能</h3>
      <div className="panel-card">
        {skills?.length === 0 && (
          <a className="panel-row panel-link" href={settingsHash('skills')}>
            <span className="panel-row-main">
              <span className="panel-row-title">还没有技能</span>
              <small>在设置 → 技能里添加可以反复使用的做法</small>
            </span>
          </a>
        )}
        {skills?.map(skill => (
          <div className="panel-row" key={skill.skillId}>
            <span className="panel-row-main">
              <span className="panel-row-title">{skill.name}</span>
              <small>{skill.whenToUse} · 第 {skill.revision} 版</small>
            </span>
            <button
              className="switch"
              role="switch"
              aria-checked={enabled?.skillIds.includes(skill.skillId) ?? false}
              aria-label={`启用技能 ${skill.name}`}
              disabled={disabled || busy || !enabled}
              onClick={() => void toggle(skill.skillId)}
            />
          </div>
        ))}
      </div>
      <p className="details-caption">{SCOPE_NOTE}</p>
      {error && <p className="details-error" role="alert">{error}</p>}
    </section>
  );
}
