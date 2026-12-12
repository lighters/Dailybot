import { useEffect, useRef, useState } from 'react';
import type { BotSkills, Skill } from '../../src/contracts/skills';
import { api } from './api';
import { Icon } from './icons';
import { marketChanged } from './market-changes';
import { matchingSkill, type WorkSkill } from './plugin-market';
import { intentRequestId, type RequestIntent } from './request-id';
import { SettingsButton } from './SettingsButton';
import { SettingsNotice } from './SettingsGroup';
import type { MarketAssistant } from './settings-context';
import { settingsHash } from './settings-hash';

type Library = { skills: Skill[]; enabled?: BotSkills };

async function loadSkills(botId?: string): Promise<Library> {
  const [library, enabled] = await Promise.all([
    api<{ skills: Skill[] }>('/api/skills'),
    botId ? api<BotSkills>(`/api/bots/${encodeURIComponent(botId)}/skills`) : undefined,
  ]);
  return { skills: library.skills, enabled };
}

type Props = { items: readonly WorkSkill[]; assistant?: MarketAssistant; onTask?: (item: WorkSkill) => void };

/** A built-in template is ordinary, editable text. Adding it never grants app access or enables a bot. */
export function MarketSkills({ items, assistant, onTask }: Props) {
  const botId = assistant?.botId;
  const [library, setLibrary] = useState<Library>();
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState('');
  const intent = useRef<RequestIntent>(undefined);
  useEffect(() => {
    let live = true;
    setError('');
    void loadSkills(botId).then(value => {
      if (live) setLibrary(value);
    }, (e: Error) => {
      if (live) setError(e.message);
    });
    return () => { live = false; };
  }, [botId, attempt]);

  async function change(item: WorkSkill, local?: Skill) {
    if (busy || !library) return;
    const { enabled } = library;
    if (local && (!enabled || !botId || enabled.skillIds.includes(local.skillId))) return;
    const { name, whenToUse, body } = item;
    setBusy(name);
    setError('');
    setReceipt('');
    let failure = '';
    try {
      if (local && enabled && botId) {
        await api(`/api/bots/${encodeURIComponent(botId)}/skills`, {
          skillIds: [...enabled.skillIds, local.skillId],
          expectedRevision: enabled.revision,
          reviewedSkill: { skillId: local.skillId, revision: local.revision },
        }, 'PUT');
      } else {
        const requestId = intentRequestId(intent, JSON.stringify([name, whenToUse, body]));
        await api('/api/skills', { name, whenToUse, body, requestId });
      }
    } catch (e) {
      failure = (e as Error).message;
    }
    // Reconcile even after a lost response. Never infer enablement from a successful create.
    marketChanged('skills');
    try {
      const result = await loadSkills(botId);
      setLibrary(result);
      const saved = matchingSkill(item, result.skills);
      const enabled = local && result.enabled?.skillIds.includes(local.skillId);
      if (saved && saved !== 'custom' && (!local || (saved.skillId === local.skillId && enabled))) {
        intent.current = undefined;
        setReceipt(local ? `「${name}」已为 ${assistant?.name} 启用` : `「${name}」已添加到技能库`);
      } else {
        setError(failure || '技能状态已变化，请核对后再试');
      }
    } catch {
      setLibrary(undefined);
      setError('暂时无法核对技能状态，请重新读取后再操作');
    } finally {
      setBusy('');
    }
  }

  return (
    <section className="market-skills" aria-label="技能模板">
      <p className="settings-note">
        添加到<a href={settingsHash('skills')}>技能库</a>后，选择是否为{assistant?.name ?? '助手'}启用。技能不会增加应用权限。
      </p>
      {error && <SettingsNotice error>
        {error} {!library && <SettingsButton onClick={() => setAttempt(value => value + 1)}>重新读取</SettingsButton>}
      </SettingsNotice>}
      {!library && !error && <SettingsNotice>正在读取技能库…</SettingsNotice>}
      {receipt && <SettingsNotice>{receipt}</SettingsNotice>}
      <div className="market-skill-grid">
        {items.map(item => {
          const local = library && matchingSkill(item, library.skills);
          const enabled = local && local !== 'custom' && library?.enabled?.skillIds.includes(local.skillId);
          return (
            <article key={item.name} data-template={item.name} className="settings-card market-skill">
              <div className="market-skill-heading">
                <span className="market-skill-icon"><Icon name={item.icon}/></span>
                <h3>{item.name}</h3>
              </div>
              <p>{item.whenToUse}</p>
              <details>
                <summary>查看步骤</summary>
                <ol>{item.body.split('\n').map(step => <li key={step}>{step}</li>)}</ol>
              </details>
              <div className="market-skill-footer">
                {local === 'custom' ? (
                  <span>已有不同内容的同名技能，保留原设置。<a href={settingsHash('skills')}>查看技能库</a></span>
                ) : enabled && assistant ? (
                  <>
                    <span>已为 <bdi>{assistant.name}</bdi> 启用</span>
                    {onTask && <SettingsButton disabled={!!busy} onClick={() => onTask(item)}>选应用资料</SettingsButton>}
                    <SettingsButton disabled={!!busy} onClick={() => assistant.onPrepare(item.prompt)}>
                      {assistant.hasDraft ? '追加到草稿' : '起草任务'}
                    </SettingsButton>
                  </>
                ) : (
                  <>
                    {local && <span>已添加{!assistant && '，可到助手详情启用'}</span>}
                    {(!local || assistant) && <SettingsButton
                      busy={busy === item.name}
                      disabled={!library || !!busy}
                      onClick={() => void change(item, local)}
                    >{busy === item.name ? '正在保存…' : local ? `为 ${assistant?.name} 启用` : '添加到技能库'}</SettingsButton>}
                  </>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
