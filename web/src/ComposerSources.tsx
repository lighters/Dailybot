import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { composing } from '../../src/contracts/shortcuts';
import { sameAppSource, type AppSource } from '../../src/contracts/app-source';
import { appChoices, appMention, clearMention, filterChoices, type AppChoice, type AppMention } from './app-source-picker';
import { loadCatalog } from './connector-catalog';
import { Icon } from './icons';
import { escapeField } from './modal';

type Selection = { botId: string; draft: string; mention?: AppMention; query: string; index: number };
type Props = {
  botId?: string;
  input: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  source?: AppSource | null;
  onChoose: (source: AppSource, draft: string, caret: number) => void;
  onMarket: (app?: string, cleaned?: string, domain?: AppChoice['domain']) => void;
};

/** Both entry points attach IDs to a single message. Typing a name alone never selects a resource. */
export function useComposerSources({ botId, input, draft, source, onChoose, onMarket }: Props) {
  const listId = useId();
  const root = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [selection, setSelection] = useState<Selection>();
  const [snapshot, setSnapshot] = useState<{ choices: AppChoice[]; failed?: boolean }>();
  const current = selection?.botId === botId && selection?.draft === draft ? selection : undefined;
  const owner = current?.botId;
  const manual = current && !current.mention;

  useEffect(() => {
    if (!owner) {
      setSnapshot(undefined);
      setSelection(undefined);
      return;
    }
    let live = true;
    void loadCatalog(owner).then(data => {
      if (live) setSnapshot({ choices: appChoices(data) });
    }, () => {
      if (live) setSnapshot({ choices: [], failed: true });
    });
    const outside = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && !root.current?.contains(target) && target !== input.current) setSelection(undefined);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      live = false;
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [owner, input]);

  const query = current?.query ?? '';
  const matches = useMemo(() => filterChoices(snapshot?.choices ?? [], query), [snapshot, query]);
  // With an unrecognised @handle, typing, focus and Enter retain their ordinary behaviour.
  const visible = Boolean(current && (manual || !snapshot || snapshot.failed || matches.length));
  const index = Math.min(current?.index ?? 0, Math.max(0, matches.length - 1));
  const active = visible && matches[index] ? `${listId}-${index}` : undefined;
  useLayoutEffect(() => {
    if (active) document.getElementById(active)?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [active, query]);

  function open(trigger: HTMLElement | null) {
    if (!botId) return;
    opener.current = trigger;
    setSelection({ botId, draft, query: '', index: 0 });
  }
  function edit(field: HTMLTextAreaElement, native?: Event) {
    if (!botId) return;
    const { value, selectionStart, selectionEnd } = field;
    const wasPasted = native instanceof InputEvent && ['insertFromPaste', 'insertFromDrop'].includes(native.inputType);
    const mention = !wasPasted && selectionStart === selectionEnd && appMention(value, selectionStart);
    setSelection(mention ? { botId, draft: value, mention, query: mention.query, index: 0 } : undefined);
  }
  function close() {
    setSelection(undefined);
    (manual ? opener.current ?? input.current : input.current)?.focus({ preventScroll: true });
  }
  function choose(item?: AppChoice) {
    if (!current) return;
    const cleaned = current.mention ? clearMention(draft, current.mention) : undefined;
    setSelection(undefined);
    if (item?.source) {
      onChoose(item.source, cleaned?.text ?? draft, cleaned?.at ?? draft.length);
    } else {
      // Settings may be cancelled without choosing an app. Keep the original draft until the user attaches a source.
      input.current?.focus({ preventScroll: true });
      onMarket(item?.appId, cleaned?.text, item?.domain);
    }
  }

  function key(event: KeyboardEvent) {
    if (!visible || !current || composing(event.nativeEvent)) return false;
    if (escapeField(event, close)) return true;
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) {
      if (event.key === 'Enter' && event.shiftKey) setSelection(undefined);
      return false;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      if (matches.length) setSelection({ ...current, index: (index + step + matches.length) % matches.length });
      return true;
    }
    if (event.key === 'Enter' || (event.key === 'Tab' && active && !manual)) {
      event.preventDefault();
      if (active) choose(matches[index]);
      return true;
    }
    if (!manual && ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Tab'].includes(event.key)) setSelection(undefined);
    return false;
  }

  const aria = {
    'aria-autocomplete': 'list' as const,
    'aria-controls': visible ? listId : undefined,
    'aria-activedescendant': active,
  };
  const menu = visible && current ? (
    <div className="composer-sources" ref={root}>
      <div className="source-heading">
        <strong>本次只读</strong>
        <span>{source ? '更换这条消息的资料' : '选择一项应用资料'}</span>
        <button type="button" aria-label="关闭应用资料" onClick={close}><Icon name="close"/></button>
      </div>
      {manual && <input
        type="search" aria-label="搜索应用资料" placeholder="应用、群、仓库或文档"
        autoFocus autoComplete="off" spellCheck={false} value={query} {...aria}
        onChange={e => setSelection({ ...current, query: e.target.value, index: 0 })}
        onKeyDown={key}
      />}
      <div role="listbox" id={listId} aria-label="本次引用的应用资料" aria-busy={!snapshot}>
        {matches.map((item, i) => (
          <button
            key={JSON.stringify([item.appId, item.source?.resource])}
            id={`${listId}-${i}`} type="button" role="option" tabIndex={-1} aria-selected={index === i}
            onMouseDown={e => e.preventDefault()}
            onClick={() => choose(item)}
          >
            <span className="app-mark" data-app={item.appId} aria-hidden="true"/>
            <span className="source-copy">
              <bdi>{item.source ? item.title : item.app}</bdi>
              <small>{item.source ? item.app : item.title}</small>
            </span>
            <small>{item.source && sameAppSource(source, item.source) ? '当前' : item.action}</small>
          </button>
        ))}
      </div>
      {!matches.length && <p role="status">{!snapshot ? '正在读取本机授权…' :
        snapshot.failed ? '暂时无法读取应用授权，请到插件市场检查。' : '没有找到匹配的应用或资料'}</p>}
      <div className="source-footer">
        <span>↑ ↓ 选择 · 回车确认</span>
        <button type="button" onClick={() => choose()}>插件市场<Icon name="forward"/></button>
      </div>
    </div>
  ) : null;
  return { menu, open, key, edit, visible, dismiss: () => setSelection(undefined), aria: manual ? {} : aria };
}
