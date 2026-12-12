import { useLayoutEffect, useRef, useState } from 'react';
import type { ConnectorCatalogEntry, GrantedResources } from '../../src/connectors/framework/service';
import { grantTitle, sendOnly } from './connector-catalog';
import { Icon } from './icons';
import { sourcePrompt } from './plugin-market';
import { ResourcePicker } from './ResourcePicker';
import type { MarketAssistant } from './settings-context';
import { SettingsButton } from './SettingsButton';

type Props = {
  entry: ConnectorCatalogEntry;
  grant: GrantedResources;
  assistant: MarketAssistant;
  picking: boolean;
  disabled: boolean;
  onPick: (open: boolean) => void;
  onSaved: (grant: GrantedResources) => void;
  onReload: () => void;
};

export function MarketAccess({ entry, grant, assistant, picking, disabled, onPick, onSaved, onReload }: Props) {
  const [chosen, setChosen] = useState('');
  const [saved, setSaved] = useState(false);
  const section = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  const pick = useRef<HTMLButtonElement>(null);
  const { resources, titles } = grant;
  const readable = resources.filter(id => !sendOnly(entry.id, id));
  const resource = readable.length === 1 ? readable[0] : readable.includes(chosen) ? chosen : '';
  const prompt = resource && sourcePrompt(entry.id, resource, titles[resource]);
  const revision = entry.install?.revision;
  const ready = prompt && revision !== undefined;
  useLayoutEffect(() => {
    if (!picking && first.current) return;
    first.current = false;
    const current = section.current;
    const focus = picking ? current?.querySelector<HTMLElement>('.connector-picker') : pick.current;
    focus?.focus({ preventScroll: true });
    current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [picking]);

  return (
    <div className="market-access" ref={section}>
      <div className="market-access-heading">
        <span role="status">
          {saved && <><Icon name="check"/>已保存 · </>}
          <bdi>{assistant.name}</bdi>
          {picking ? ' 可以使用哪些资料？' : resources.length ? ` 可用 ${resources.length} 项` : ' 暂无可用资料'}
        </span>
        {!picking && <SettingsButton
          ref={pick}
          data-market-grant={entry.id}
          className={!resources.length ? 'primary' : ''}
          disabled={disabled}
          onClick={() => { setSaved(false); onPick(true); }}
        >{resources.length ? '调整授权' : '选择资料'}</SettingsButton>}
      </div>
      {picking ? (
        <ResourcePicker
          botId={assistant.botId}
          entry={entry}
          granted={resources}
          grantedTitles={titles}
          onSaved={updated => {
            setChosen('');
            setSaved(true);
            onSaved(updated);
          }}
          onReload={onReload}
          onCancel={() => onPick(false)}
        />
      ) : readable.length ? (
        <>
          <div className="market-draft">
            <label>
              本次只读
              {readable.length === 1 ? <bdi>{grantTitle(titles, resource)}</bdi> : (
                <select aria-label="本次只读的资料" value={resource} disabled={disabled} onChange={e => setChosen(e.target.value)}>
                  <option value="">选择一项资料</option>
                  {readable.map(id => <option key={id} value={id}>{grantTitle(titles, id)}</option>)}
                </select>
              )}
            </label>
            <SettingsButton
              className="primary"
              data-market-prepare={entry.id}
              disabled={disabled || !ready}
              onClick={() => {
                if (prompt && revision !== undefined) assistant.onPrepare(prompt, { connectorId: entry.id, resource, revision });
              }}
            >{assistant.hasDraft ? '附到草稿' : '起草任务'}</SettingsButton>
          </div>
          <p>这条消息仅能读取所选的应用资料。{assistant.hasDraft ? '保留草稿正文，替换应用资料。' : '先生成草稿，由你发送。'}</p>
        </>
      ) : resources.length ? (
        <p>已选会话仅支持确认后发送消息。要整理资料，请另选文档、日程或会议。</p>
      ) : null}
    </div>
  );
}
