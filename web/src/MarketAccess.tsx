import { useLayoutEffect, useRef, useState } from 'react';
import type { ConnectorCatalogEntry, GrantedResources } from '../../src/connectors/framework/service';
import type { ConnectorResource } from '../../src/connectors/framework/contract';
import { appName, grantTitle, sendOnly, serviceDomain } from './connector-catalog';
import { wecomPageKind } from '../../src/contracts/app-source';
import { readCheckKind } from '../../src/contracts/read-check';
import { MarketDraftActions } from './MarketDraftActions';
import { Icon } from './icons';
import { LinkGrant } from './LinkGrant';
import { linkSource } from './work-link-draft';
import { sourcePrompt } from './plugin-market';
import { ResourcePicker } from './ResourcePicker';
import type { MarketAssistant } from './settings-context';
import { SettingsButton } from './SettingsButton';
import { taskFits, type WorkTask } from './work-setup';

type Props = {
  entry: ConnectorCatalogEntry;
  grant: GrantedResources;
  assistant: MarketAssistant;
  task?: WorkTask;
  picking: boolean;
  disabled: boolean;
  onPick: (open: boolean) => void;
  onSaved: (grant: GrantedResources) => void;
  onReload: (intent?: 'reconnect') => void;
};

export function MarketAccess({ entry, grant, assistant, task, picking, disabled, onPick, onSaved, onReload }: Props) {
  const [chosen, setChosen] = useState('');
  const [saved, setSaved] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  // This component is keyed by assistant and connection revision. A lookup never becomes a wiki-wide grant.
  const [resolved, setResolved] = useState<ConnectorResource>();
  const section = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  const pick = useRef<HTMLButtonElement>(null);
  const { resources, titles } = grant;
  const repair = assistant.repair?.connectorId === entry.id ? assistant.repair : undefined;
  const replaced = repair && repair.revision !== entry.install?.revision;
  // Never substitute a different grant, even when it is the only one this assistant still has.
  const readable = resources.filter(id => !sendOnly(entry.id, id) && (!task || taskFits(task.kind, entry.id, id))
    && (!repair || (!replaced && repair.resource === id)));
  const link = assistant.link?.connectorId === entry.id ? assistant.link : undefined;
  const direct = link && linkSource(link, entry, grant, resolved);
  // A draft link must never silently use the assistant's sole other resource.
  const resource = link ? direct?.resource ?? '' : readable.length === 1 ? readable[0] : readable.includes(chosen) ? chosen : '';
  const prompt = resource && (task?.prompt ?? sourcePrompt(entry.id, resource, titles[resource]));
  const revision = entry.install?.revision;
  const source = prompt && revision !== undefined ? { connectorId: entry.id, resource, revision } : undefined;
  const wecomPage = wecomPageKind(entry.id, resource, titles[resource]);
  useLayoutEffect(() => {
    if (!picking && first.current) return;
    first.current = false;
    const current = section.current;
    if (reviewing) return;
    const focus = picking ? current?.querySelector<HTMLElement>('.connector-picker')
      : current?.querySelector<HTMLElement>(direct ? '[data-market-prepare]' : '.market-link-target button') ?? pick.current;
    focus?.focus({ preventScroll: true });
    current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [picking, reviewing]);

  function received(updated: GrantedResources) {
    setChosen('');
    setSaved(true);
    setReviewing(false);
    onSaved(updated);
  }

  if (entry.id === 'feishu' && assistant.requestedDomain && serviceDomain(entry) !== assistant.requestedDomain) {
    return (
      <div className="market-access">
        <p role="status">当前已连接{appName(entry)}。要使用{assistant.requestedDomain === 'larksuite.com' ? ' Lark' : '飞书'}，请核对账号后选择「重新填写」。</p>
      </div>
    );
  }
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
      {repair && !picking && <p role="status">
        原资料 · <bdi>{replaced ? repair.resource : grantTitle(titles, repair.resource)}</bdi>。
        {replaced ? '连接已变更，请核对账号和授权后回到原处重新选择资料。'
          : !readable.length ? '助手已无法读取这项资料，请核对账号并重新授权。'
            : '请核对上方账号及原资料的访问权限，确认后回到原处重试。'}
        草稿和计划不会自动更改。
      </p>}
      {picking && !reviewing ? (
        <ResourcePicker
          task={task}
          botId={assistant.botId}
          entry={entry}
          granted={resources}
          grantedTitles={titles}
          onSaved={received}
          onReload={onReload}
          onReconnect={() => onReload('reconnect')}
          onCancel={() => onPick(false)}
        />
      ) : link && !direct ? (
        <LinkGrant
          key={link.url}
          assistant={assistant}
          entry={entry}
          grant={grant}
          link={link}
          disabled={disabled && !reviewing}
          reviewing={reviewing}
          onReview={open => { setReviewing(open); onPick(open); }}
          onExisting={setResolved}
          onSaved={(updated, checked) => { setResolved(checked); received(updated); }}
          onReload={onReload}
        />
      ) : readable.length ? (
        <>
          <div className="market-draft">
            <label>
              本次只读
              {readable.length === 1 || direct ? <bdi>{grantTitle(titles, resource)}</bdi> : (
                <select aria-label="本次只读的资料" value={resource} disabled={disabled} onChange={e => setChosen(e.target.value)}>
                  <option value="">选择一项资料</option>
                  {readable.map(id => <option key={id} value={id}>{grantTitle(titles, id)}</option>)}
                </select>
              )}
            </label>
            <MarketDraftActions
              key={resource}
              appId={entry.id}
              botId={assistant.botId}
              source={source}
              receipt={{ service: appName(entry), title: grantTitle(titles, resource), wecomPage }}
              disabled={disabled}
              hasDraft={assistant.hasDraft}
              onPrepare={repair ? undefined : () => {
                if (prompt && source) assistant.onPrepare(prompt, source, task ? 'append' : undefined);
              }}
              onReload={onReload}
            />
          </div>
          <p>{link?.kind === 'wiki' && '只读已核对的原文档。'}
            {source && readCheckKind(entry.id, resource, wecomPage) && '试读不调用模型。'}
            {!repair && (assistant.hasDraft ? (task ? '在草稿后追加任务要求，替换应用资料。' : '保留草稿正文，替换应用资料。') : '起草后由你发送。')}</p>
        </>
      ) : !repair && resources.length ? (
        <p>{task ? '已授权的资料不适合这项任务，请调整授权。' : '已选会话仅支持确认后发送消息。要整理资料，请另选文档、日程或会议。'}</p>
      ) : null}
    </div>
  );
}
