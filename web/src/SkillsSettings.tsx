import { Input } from '@ui-sdk/react/input';
import { Textarea } from '@ui-sdk/react/textarea';
import { SettingsButton } from './SettingsButton';
import { SettingsGroup, SettingsNotice, SettingsRow } from './SettingsGroup';
import { useEffect, useRef, useState } from 'react';
import type { Skill, SkillRevision } from '../../src/contracts/skills';
import { SKILL_BODY_MAX, SKILL_NAME_MAX, SKILL_WHEN_MAX, SKILLS_MAX } from '../../src/contracts/skills';
import { api } from './api';
import { newRequestId } from './request-id';
import { marketChanged } from './market-changes';
import { parseSkillFile, SKILL_FILE_MAX_BYTES, type SkillDraft } from './skill-import';
import { shanghaiTime } from './shanghai-time';

const INTRO =
  '技能是可以反复使用的做法，例如“项目晨报怎么写”。在助手详情里为每个助手启用需要的技能；' +
  '助手遇到符合适用场景的请求时会先读技能再照做。技能只说明怎么做，不给助手任何额外权限。';
const LIFECYCLE_NOTE =
  '保存技能不会开始执行。计划可以指定技能，每次任务提交时冻结技能版本；之后编辑或归档不改写已提交的任务。' +
  '归档后，指定该技能的计划会在下次准入时暂停；更换或去掉技能后才能恢复。';

// forHandoffs is a setting of the saved skill, not part of a SKILL.md file.
type Draft = SkillDraft & { forHandoffs?: boolean };
const EMPTY: Draft = { name: '', whenToUse: '', body: '' };
// Enough of an old version to recognise it; the full text is what restoring brings back.
const REVISION_PREVIEW_CHARACTERS = 60;

/** Earlier versions of the skill being edited; restoring one saves its text as the next version. */
function SkillHistory({ revisions, current, busy, onRestore }: {
  revisions: SkillRevision[] | undefined;
  current: number;
  busy: boolean;
  onRestore: (revision: number) => void;
}) {
  const earlier = (revisions ?? []).filter(record => record.revision !== current);
  if (!earlier.length) return null;
  return (
    <details className="skill-history">
      <summary>历史版本（{earlier.length}）</summary>
      <p className="skill-history-note">恢复会把那一版存成新的一版，表单里没保存的修改会放弃。</p>
      <ul>
        {earlier.map(record => (
          <li key={record.revision}>
            <span>第 {record.revision} 版 · {shanghaiTime(record.savedAt)}</span>
            <small>{record.body.slice(0, REVISION_PREVIEW_CHARACTERS)}</small>
            <SettingsButton disabled={busy} onClick={() => onRestore(record.revision)}>
              恢复这一版
            </SettingsButton>
          </li>
        ))}
      </ul>
    </details>
  );
}

function SkillForm({ initial, busy, onSave, onCancel }: {
  initial: Draft;
  busy: boolean;
  onSave: (draft: Draft) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const valid = draft.name.trim() && draft.whenToUse.trim() && draft.body.trim();
  return (
    <form
      className="connector-form skill-form"
      onSubmit={e => {
        e.preventDefault();
        if (valid && !busy) onSave(draft);
      }}
    >
      <label>
        名称
        <Input autoFocus value={draft.name} maxLength={SKILL_NAME_MAX} required onValueChange={name => setDraft({ ...draft, name })} />
      </label>
      <label>
        适用场景
        <Input
          value={draft.whenToUse}
          maxLength={SKILL_WHEN_MAX}
          required
          placeholder="例如：用户要每日项目晨报时"
          onValueChange={whenToUse => setDraft({ ...draft, whenToUse })}
        />
      </label>
      <label>
        做法
        <Textarea
          value={draft.body}
          maxLength={SKILL_BODY_MAX}
          required
          rows={6}
          placeholder="步骤、要检查什么、输出成什么样"
          onValueChange={body => setDraft({ ...draft, body })}
        />
      </label>
      <label className="check-row skill-handoff">
        <input
          type="checkbox"
          checked={Boolean(draft.forHandoffs)}
          onChange={e => setDraft({ ...draft, forHandoffs: e.target.checked })}
        />
        主助手把工作交给启用了这个技能的助手时，也可以用它
      </label>
      <div className="connector-form-actions">
        <SettingsButton type="button" disabled={busy} onClick={onCancel}>取消</SettingsButton>
        <SettingsButton type="submit" className="primary" disabled={busy || !valid}>保存技能</SettingsButton>
      </div>
    </form>
  );
}

/** The account's skill library: add, edit and archive; which assistant uses which is set in its details. */
export function SkillsSettings() {
  const [skills, setSkills] = useState<Skill[]>();
  const [editing, setEditing] = useState<string>();
  // The version the editor was opened on: a list refresh while editing must not turn another device's edit into ours.
  const [openedRevision, setOpenedRevision] = useState<number>();
  // Versions of the skill being edited, read when its editor opens.
  const [history, setHistory] = useState<SkillRevision[]>();
  useEffect(() => {
    setHistory(undefined);
    if (!editing || editing === 'new') return;
    let current = true;
    api<{ revisions: SkillRevision[] }>(`/api/skills/${editing}/revisions`)
      .then(value => current && setHistory(value.revisions))
      .catch(e => current && setError({ message: (e as Error).message, owner: editing }));
    return () => {
      current = false;
    };
  }, [editing]);
  // Archiving cannot be undone yet, so it takes a second click.
  const [archiving, setArchiving] = useState<string>();
  // A SKILL.md only fills the new-skill form; the user reviews it before saving.
  const [imported, setImported] = useState<Draft>();
  // Each import remounts the form, even when two files share a name.
  const [imports, setImports] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const importFile = async (file: File) => {
    setError(undefined);
    if (file.size > SKILL_FILE_MAX_BYTES) return setError({ message: `文件超过 ${SKILL_FILE_MAX_BYTES / 1024} KB` });
    const text = await file.text();
    if (text.includes('\uFFFD')) return setError({ message: '仅支持 UTF-8 文本' });
    const parsed = parseSkillFile(text);
    if ('error' in parsed) return setError({ message: parsed.error });
    setImported(parsed);
    setImports(count => count + 1);
    setEditing('new');
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; owner?: string }>();
  const library = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef<string>(undefined);
  useEffect(() => {
    const target = restoreFocus.current;
    if (!target || editing || busy) return;
    restoreFocus.current = undefined;
    if (document.activeElement !== document.body) return;
    const button = library.current?.querySelector<HTMLElement>(`[data-skill-trigger="${CSS.escape(target)}"]`);
    (button ?? library.current?.querySelector<HTMLElement>('[data-skill-trigger]'))?.focus();
  }, [editing, busy]);
  const load = async () => setSkills((await api<{ skills: Skill[] }>('/api/skills')).skills);
  useEffect(() => {
    load().catch(e => setError({ message: (e as Error).message }));
  }, []);
  // Only the operation that owns a piece of state clears it: archiving one skill keeps another's unsaved edit.
  const act = async (owner: string, run: () => Promise<unknown>, done: () => void) => {
    setBusy(true);
    setError(undefined);
    try {
      await run();
      marketChanged('skills');
      done();
      restoreFocus.current = owner === 'new' && imported ? 'import' : owner;
      await load().catch(e => setError({ message: `操作已保存，重新读取技能库失败：${(e as Error).message}` }));
    } catch (e) {
      setError({ message: (e as Error).message, owner });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="skills-settings" ref={library}>
      <SettingsGroup title="技能库" description={INTRO} footer={<p className="settings-note">{LIFECYCLE_NOTE}</p>}>
        {error && !error.owner && <SettingsNotice error>{error.message}</SettingsNotice>}
        {!skills && !error && <SettingsNotice>正在读取…</SettingsNotice>}
        {skills?.length === 0 && editing !== 'new' && <p className="settings-note">还没有技能。</p>}
        {skills?.map(skill => (
          <div className="skill-entry" key={skill.skillId}>
            {editing === skill.skillId ? (
              <div className="skill-editor">
                <SkillForm
                  initial={{ name: skill.name, whenToUse: skill.whenToUse, body: skill.body, forHandoffs: skill.forHandoffs }}
                  busy={busy}
                  onCancel={() => {
                    restoreFocus.current = skill.skillId;
                    setError(undefined);
                    setEditing(undefined);
                  }}
                  onSave={draft => void act(skill.skillId,
                    () => api(`/api/skills/${skill.skillId}`, { ...draft, expectedRevision: openedRevision }, 'PATCH'),
                    () => setEditing(undefined),
                  )}
                />
                <SkillHistory
                  revisions={history}
                  current={skill.revision}
                  busy={busy}
                  onRestore={revision => void act(skill.skillId,
                    () => api(`/api/skills/${skill.skillId}/restore`, { revision, expectedRevision: openedRevision }),
                    () => setEditing(undefined),
                  )}
                />
              </div>
            ) : (
              <SettingsRow
                title={skill.name}
                description={<>{skill.whenToUse} · 第 {skill.revision} 版{skill.forHandoffs ? ' · 交办时也可用' : ''}</>}
              >
                <SettingsButton
                  data-skill-trigger={skill.skillId}
                  disabled={busy}
                  onClick={() => {
                    setError(undefined);
                    setEditing(skill.skillId);
                    setOpenedRevision(skill.revision);
                    setArchiving(undefined);
                  }}
                >
                  编辑
                </SettingsButton>
                {archiving === skill.skillId ? (
                  <SettingsButton
                    className="danger"
                    disabled={busy}
                    onClick={() => void act(skill.skillId,
                      () => api(`/api/skills/${skill.skillId}/archive`, { expectedRevision: skill.revision }),
                      () => setArchiving(undefined),
                    )}
                  >
                    确认归档（不可恢复）
                  </SettingsButton>
                ) : (
                  <SettingsButton
                    disabled={busy}
                    aria-label={`归档 ${skill.name}`}
                    onClick={() => setArchiving(skill.skillId)}
                  >
                    归档
                  </SettingsButton>
                )}
              </SettingsRow>
            )}
            {error?.owner === skill.skillId && <SettingsNotice error>{error.message}</SettingsNotice>}
          </div>
        ))}
        {editing === 'new' && (
          <div className="skill-editor">
            <SkillForm
              key={imports}
              initial={imported ?? EMPTY}
              busy={busy}
              onCancel={() => {
                restoreFocus.current = imported ? 'import' : 'new';
                setError(undefined);
                setEditing(undefined);
                setImported(undefined);
              }}
              onSave={draft => void act('new', () => api('/api/skills', { ...draft, requestId: newRequestId() }), () => {
                setEditing(undefined);
                setImported(undefined);
              })}
            />
            {error?.owner === 'new' && <SettingsNotice error>{error.message}</SettingsNotice>}
          </div>
        )}
      </SettingsGroup>
      {editing !== 'new' && (skills?.length ?? 0) < SKILLS_MAX && (
        <div className="settings-add-actions">
          <SettingsButton
            data-skill-trigger="new"
            disabled={busy || !skills}
            onClick={() => {
              // An import left behind by switching to another skill's editor is not this new skill.
              setError(undefined);
              setImported(undefined);
              setEditing('new');
            }}
          >
            添加技能
          </SettingsButton>
          <SettingsButton data-skill-trigger="import" disabled={busy || !skills} onClick={() => fileInput.current?.click()}>
            从 SKILL.md 导入
          </SettingsButton>
          <input
            ref={fileInput}
            className="library-file-input"
            type="file"
            accept=".md,text/markdown"
            tabIndex={-1}
            aria-hidden="true"
            onChange={e => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void importFile(file);
            }}
          />
        </div>
      )}
    </div>
  );
}
