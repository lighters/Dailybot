import { useLayoutEffect, useRef, useState } from 'react';
import type { ConnectorResource } from '../../src/connectors/framework/contract';
import type { ConnectorCatalogEntry, GrantedResources } from '../../src/connectors/framework/service';
import { MAX_GRANTED_RESOURCES } from '../../src/contracts/app-source';
import type { WorkLink } from '../../src/contracts/work-link';
import { checkResource, grantRecovery, saveGrant } from './connector-catalog';
import type { MarketAssistant } from './settings-context';
import { SettingsButton } from './SettingsButton';
import { checkedLinkMatches, linkScope, linkService, matchesService } from './work-link-draft';

type Props = {
  assistant: MarketAssistant;
  entry: ConnectorCatalogEntry;
  grant: GrantedResources;
  link: WorkLink;
  disabled: boolean;
  reviewing: boolean;
  onReview: (open: boolean) => void;
  onSaved: (grant: GrantedResources, checked: ConnectorResource) => void;
  onExisting: (checked: ConnectorResource) => void;
  onReload: (intent?: 'reconnect') => void;
};

const boundary = (link: WorkLink) => {
  if (link.connectorId === 'gitee') return '授权范围是整个仓库。新建 Issue 或评论都需要你确认。';
  if (link.kind === 'sheet') return '授权范围是整个工作簿。';
  if (link.kind === 'chat') return '允许读取机器人可见的群消息。发送消息仍需要你确认。';
  if (link.kind === 'wiki') return '仅授权这篇原文档。知识库的其他文档不会加入授权。';
  return '允许助手读取这份文档。';
};

/** A direct link avoids listing unrelated files. Checking the target and adding the grant are separate actions. */
export function LinkGrant({ assistant, entry, grant, link, disabled, reviewing, onReview, onSaved, onExisting, onReload }: Props) {
  const [checked, setChecked] = useState<ConnectorResource>();
  const [pending, setPending] = useState<'check' | 'save'>();
  const [error, setError] = useState<Error>();
  const recovery = grantRecovery([error], onReload, () => onReload('reconnect'));
  const box = useRef<HTMLDivElement>(null);
  const attempt = useRef(0);
  useLayoutEffect(() => () => { attempt.current += 1; }, []);
  useLayoutEffect(() => {
    if (!reviewing || pending) return;
    const current = box.current;
    current?.focus({ preventScroll: true });
    current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [reviewing, pending]);
  const { resources } = grant;
  if (!matchesService(link, entry)) return (
    <p role="status">草稿中是 {linkService(link)} 链接。当前账号的服务域不同，请先核对账号。</p>
  );
  if (resources.includes(link.resource)) return <p role="status">链接和已授权的资料类型不一致，请核对链接或调整授权。</p>;
  const full = resources.length >= MAX_GRANTED_RESOURCES;
  if (full && link.kind !== 'wiki') return <p>已达授权上限，请在「调整授权」中先移除不需要的资料。</p>;
  async function verify() {
    if (pending || disabled) return;
    const request = ++attempt.current;
    setPending('check');
    onReview(true);
    setError(undefined);
    try {
      const { resource } = await checkResource(entry, link.url);
      if (request !== attempt.current) return;
      if (!checkedLinkMatches(link, resource)) throw new Error('返回的资料与原链接不符，请核对链接。');
      if (resources.includes(resource.id)) {
        onExisting(resource);
        onReview(false);
        return;
      }
      if (full) throw new Error('这份文档尚未授权。已达授权上限，请取消后在「调整授权」中移除不需要的资料。');
      setChecked(resource);
    } catch (e) {
      if (request === attempt.current) setError(e as Error);
    } finally {
      if (request === attempt.current) setPending(undefined);
    }
  }
  async function confirm() {
    if (pending || !checked) return;
    const request = ++attempt.current;
    setPending('save');
    setError(undefined);
    try {
      const next = await saveGrant(assistant.botId, entry, resources, [...resources, checked.id]);
      if (request === attempt.current) onSaved(next, checked);
    } catch (e) {
      if (request === attempt.current) setError(e as Error);
    } finally {
      if (request === attempt.current) setPending(undefined);
    }
  }
  function close(after?: () => void) {
    attempt.current += 1;
    setPending(undefined);
    setError(undefined);
    setChecked(undefined);
    onReview(false);
    after?.();
  }
  return (
    <div ref={box} className="market-link-target" tabIndex={-1} role="group" aria-label="草稿链接授权">
      <span>来自草稿 · <bdi>{checked?.name || linkScope(link)}</bdi></span>
      <p>{checked ? boundary(link) : '核对链接后再决定是否授权。'}</p>
      {error && <p role="alert">{error.message}</p>}
      <div>
        {reviewing && <SettingsButton disabled={pending === 'save'} onClick={() => close(recovery?.expired ? onReload : undefined)}>
          取消
        </SettingsButton>}
        {recovery && <SettingsButton onClick={() => close(recovery.run)}>{recovery.label}</SettingsButton>}
        {recovery?.expired ? null : checked ? (
          <SettingsButton className="primary" busy={pending === 'save'} onClick={() => void confirm()}>
            {pending === 'save' ? '保存中…' : <>授权给 <bdi>{assistant.name}</bdi></>}
          </SettingsButton>
        ) : (
          <SettingsButton className="primary" disabled={disabled} busy={pending === 'check'} onClick={() => void verify()}>
            {pending === 'check' ? '正在核对…' : '核对链接'}
          </SettingsButton>
        )}
      </div>
    </div>
  );
}
