import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { RESOURCE_INPUT_CHARACTERS, type ConnectorResource, type ConnectorResourcePage } from '../../src/connectors/framework/contract';
import type { ConnectorCatalogEntry, GrantedResources } from '../../src/connectors/framework/service';
import { distinctTitles, MAX_GRANTED_RESOURCES } from '../../src/contracts/app-source';
import { feishuChatLink, feishuLink } from '../../src/contracts/work-link';
import { api } from './api';
import { checkResource, grantRecovery, grantTitle, saveGrant, sendOnly } from './connector-catalog';
import { Icon } from './icons';
import { SettingsButton } from './SettingsButton';
import { SettingsNotice } from './SettingsGroup';
import { taskFits, taskHint, type WorkTask } from './work-setup';
import './resource-picker.css';

const PAGE_SIZE = 50;
const SEARCH_THRESHOLD = 6;

export function emptyListNote(entry: ConnectorCatalogEntry, position = '下面'): string {
  const note = `列表里没有可选的${entry.resourceLabel}`;
  return entry.pastable ? `${note}，可以在${position}填写后加入` : note;
}

/** Keep unlisted grants first so revocation still works when the remote listing is incomplete or offline. */
export function pickerRows(
  items: readonly ConnectorResource[],
  granted: readonly string[],
  titles: Readonly<Record<string, string>>,
): ConnectorResource[] {
  const listed = new Set<string>();
  const unique = items.filter(item => {
    if (listed.has(item.id)) return false;
    listed.add(item.id);
    return true;
  });
  const extra = granted.filter(id => !listed.has(id)).map(id => ({ id, name: grantTitle(titles, id), private: false, url: '' }));
  const all = [...extra, ...unique];
  const labels = distinctTitles(all);
  return all.map(item => ({ ...item, name: labels.get(item.id) ?? item.name }));
}

export function matchesResource(item: ConnectorResource, search: string): boolean {
  const text = `${item.name} ${item.id}`.normalize('NFKC').toLowerCase();
  return search.normalize('NFKC').toLowerCase().trim().split(/\s+/u).every(part => text.includes(part));
}

const scopeHints: Record<string, string> = {
  gitee: '粘贴 Issue 或 PR 链接会选中整个仓库。新建和评论仍需你确认。',
  wecom: '链接只匹配最近打开的文件。表格按整个工作簿授权。会话仅可发送，发送前会请你确认。',
  feishu: '可粘贴新版文档、带 openChatId 的群链接或群 ID。文档只读，向群里发送消息需你确认。',
};

function pickerCopy(entry: ConnectorCatalogEntry, task?: WorkTask) {
  if (entry.id === 'feishu' && task) {
    return task.kind === 'chat'
      ? { paste: '粘贴群链接或群 ID', note: '群链接需含 openChatId。发消息前会请你确认。' }
      : { paste: '粘贴文档或知识库链接', note: '可只读已分享的新版文档，也可直接填写文档 ID。' };
  }
  return { paste: entry.pasteHint, note: scopeHints[entry.id] };
}

type Props = {
  task?: WorkTask;
  botId: string;
  entry: ConnectorCatalogEntry;
  granted: string[];
  grantedTitles: Readonly<Record<string, string>>;
  onSaved: (grant: GrantedResources) => void;
  onCancel: () => void;
  onReload?: () => void;
  onReconnect?: () => void;
};

export function ResourcePicker({ botId, entry, task, granted, grantedTitles, onSaved, onCancel, onReload, onReconnect }: Props) {
  const [items, setItems] = useState<ConnectorResource[]>([]);
  const [verified, setVerified] = useState<ConnectorResource[]>([]);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [chosen, setChosen] = useState(() => new Set(granted));
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<Error>();
  const [warnings, setWarnings] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<Error>();
  const [pasted, setPasted] = useState('');
  const [checking, setChecking] = useState(false);
  const [pasteError, setPasteError] = useState<Error>();
  const [query, setQuery] = useState('');
  const [onlyChosen, setOnlyChosen] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const pasteErrorId = useId();
  const version = useRef(0);
  const list = useRef<HTMLDivElement>(null);
  const continueAt = useRef<number>(undefined);
  const revision = entry.install?.revision;
  const copy = pickerCopy(entry, task);
  const url = `/api/connectors/${entry.id}/resources`;
  const recovery = grantRecovery([loadError, pasteError, error], onReload, onReconnect);
  const expired = recovery?.expired;
  // Removing grants still works offline. Do not offer a no-op save or new access after expiry.
  const needsLogin = expired && (chosen.size >= granted.length || [...chosen].some(id => !granted.includes(id)));
  const load = useCallback(async (next: number) => {
    const request = ++version.current;
    setLoading(true);
    setLoadError(undefined);
    try {
      const suffix = revision === undefined ? '' : `&revision=${revision}`;
      const result = await api<ConnectorResourcePage>(`${url}?page=${next}${suffix}`);
      if (request !== version.current) return;
      setItems(current => next === 1 ? result.items : [...current, ...result.items]);
      // A click on 加载更多 should reveal the next page without a second click on 显示更多.
      if (next > 1) setLimit(current => current + PAGE_SIZE);
      setWarnings(current => [...new Set([...(next === 1 ? [] : current), ...result.warnings ?? []])]);
      setHasMore(result.hasMore);
      setPage(next);
    } catch (e) {
      if (request === version.current) setLoadError(e as Error);
    } finally {
      if (request === version.current) setLoading(false);
    }
  }, [url, revision]);
  useEffect(() => {
    void load(1);
    return () => { version.current += 1; };
  }, [load]);

  function search(text: string, selected: boolean) {
    continueAt.current = undefined;
    setQuery(text);
    setOnlyChosen(selected);
    setLimit(PAGE_SIZE);
    list.current?.scrollTo({ top: 0 });
  }

  function toggle(id: string) {
    if (!expired) setError(undefined);
    setChosen(current => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  // A checked link can finish before the first list. Keep it across late pages, retries and duplicate results.
  async function add() {
    if (!pasted.trim() || saving || checking || expired) return;
    if (task && entry.id === 'feishu') {
      const input = pasted.trim();
      const group = feishuChatLink(input) || /^(?:chat:)?oc_/u.test(input);
      const document = feishuLink(input) || /^(?:page:)?[a-zA-Z0-9]{27}$/u.test(input);
      if (task.kind === 'chat' ? document : group) {
        setPasteError(new Error(`没有添加这项资料。${copy.paste}。`));
        return;
      }
    }
    setChecking(true);
    setPasteError(undefined);
    try {
      const { resource } = await checkResource(entry, pasted);
      if (task && !taskFits(task.kind, entry.id, resource.id)) {
        setPasteError(new Error(`没有添加这项资料。${taskHint[task.kind]}`));
        return;
      }
      setVerified(current => [resource, ...current.filter(item => item.id !== resource.id)]);
      setChosen(current => new Set(current).add(resource.id));
      setPasted('');
      setError(undefined);
      search('', false);
    } catch (e) {
      setPasteError(e as Error);
    } finally {
      setChecking(false);
    }
  }

  async function save() {
    if (saving || checking || needsLogin || pasted.trim() || chosen.size > MAX_GRANTED_RESOURCES) return;
    setSaving(true);
    setError(undefined);
    try {
      const saved = await saveGrant(botId, entry, granted, [...chosen]);
      onSaved(saved);
      if (expired) onReload?.();
    } catch (e) {
      setError(e as Error);
      setSaving(false);
    }
  }

  const rows = useMemo(
    () => pickerRows([...verified, ...items], granted, grantedTitles), [verified, items, granted, grantedTitles],
  );
  // Filter the offered rows only. Saving sends the whole selection including grants unrelated to the task.
  const eligible = (id: string) => !task || taskFits(task.kind, entry.id, id);
  const preserved = task ? granted.filter(id => !eligible(id)).length : 0;
  const matching = rows.filter(item =>
    eligible(item.id) && (!onlyChosen || chosen.has(item.id)) && (!query || matchesResource(item, query)),
  );
  const over = chosen.size > MAX_GRANTED_RESOURCES;
  const empty = chosen.size === preserved && granted.length === preserved;
  const busy = saving || checking;
  useLayoutEffect(() => {
    if (loading || continueAt.current === undefined) return;
    const controls = list.current?.querySelectorAll<HTMLElement>('input,button');
    const next = controls?.[continueAt.current];
    continueAt.current = undefined;
    if (document.activeElement === document.body || list.current?.contains(document.activeElement)) next?.focus();
  }, [loading, limit, page]);

  function nextPage(local: boolean) {
    continueAt.current = Math.min(limit, matching.length);
    if (local) setLimit(limit + PAGE_SIZE);
    else void load(page + 1);
  }
  return (
    <div className="connector-picker" role="group" aria-label={`选择${entry.resourceLabel}`} tabIndex={-1}>
      {copy.note && <p className="resource-note">{copy.note}</p>}
      {task && <p className="resource-note">
        只列出适合「{task.name}」的资料。保存后助手可继续使用所选资料。{preserved > 0 && `保留其他 ${preserved} 项授权，本次不用。`}
      </p>}
      {entry.pastable && (
        <form className="connector-picker-paste" onSubmit={event => { event.preventDefault(); void add(); }}>
          <input
            aria-label={copy.paste ?? `粘贴${entry.resourceLabel}的链接或 ID`}
            placeholder={copy.paste ?? '粘贴链接或 ID'}
            value={pasted}
            maxLength={RESOURCE_INPUT_CHARACTERS}
            aria-describedby={pasteError ? pasteErrorId : undefined}
            spellCheck={false}
            autoComplete="off"
            readOnly={busy}
            onChange={event => { setPasted(event.target.value); if (!expired) setPasteError(undefined); }}
          />
          <SettingsButton type="submit" disabled={busy || expired || !pasted.trim()}>
            {checking ? '检查中…' : '加入列表'}
          </SettingsButton>
        </form>
      )}
      {pasteError && <p className="settings-notice error" id={pasteErrorId} role="alert">{pasteError.message}</p>}
      {warnings.map(warning => <p className="resource-note resource-warning" key={warning}>{warning}</p>)}
      {(rows.length > SEARCH_THRESHOLD || query || hasMore || onlyChosen) && (
        <div className="resource-filters">
          <label>
            <Icon name="search"/>
            <input type="search" value={query} placeholder="搜索已加载的内容" aria-label="搜索已加载的内容"
              onChange={event => search(event.target.value, onlyChosen)}/>
          </label>
          <SettingsButton aria-pressed={onlyChosen} onClick={() => search(query, !onlyChosen)}>只看已选</SettingsButton>
        </div>
      )}
      <div className="connector-picker-list" ref={list}>
        {matching.slice(0, limit).map(item => (
          <label key={item.id}>
            <input type="checkbox" checked={chosen.has(item.id)} onChange={() => toggle(item.id)}
              disabled={saving || (expired && !chosen.has(item.id) && !granted.includes(item.id))} />
            <span>{item.name}</span>
            {sendOnly(entry.id, item.id) ? <small>仅发送</small> : item.private && <small>私有</small>}
          </label>
        ))}
        {!loading && !matching.length && !loadError && (
          <small>{query || onlyChosen ? '没有匹配的内容' : emptyListNote(entry, '上面')}</small>
        )}
        {loading && <SettingsNotice>正在读取可用内容…</SettingsNotice>}
        {loadError && <SettingsNotice error>{loadError.message}</SettingsNotice>}
        {matching.length > limit ? (
          <SettingsButton onClick={() => nextPage(true)}>显示更多</SettingsButton>
        ) : !loading && !expired && (loadError || (hasMore && !onlyChosen)) && (
          <SettingsButton disabled={saving} onClick={() => nextPage(false)}>{loadError ? '重新加载' : '加载更多'}</SettingsButton>
        )}
      </div>
      {error && <SettingsNotice error>{error.message}</SettingsNotice>}
      {over && <SettingsNotice error>最多选择 {MAX_GRANTED_RESOURCES} 项，请取消部分勾选。</SettingsNotice>}
      <div className="connector-form-actions">
        <span role="status">{expired ? '连接已失效' : pasted.trim() ? '请先加入或清空链接' : `已选 ${chosen.size - preserved} 项`}</span>
        {recovery && <SettingsButton disabled={busy} onClick={() => recovery.run()}>{recovery.label}</SettingsButton>}
        <SettingsButton disabled={saving} onClick={expired && onReload ? () => onReload() : onCancel}>取消</SettingsButton>
        <SettingsButton className="primary" busy={saving} disabled={busy || needsLogin || over || empty || Boolean(pasted.trim())}
          onClick={() => void save()}>
          {saving ? '保存中…' : !chosen.size && granted.length ? '撤销全部授权' : '保存'}
        </SettingsButton>
      </div>
    </div>
  );
}
