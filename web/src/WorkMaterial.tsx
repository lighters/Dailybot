import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  canPreview, MATERIAL_NAME_LIMIT, MATERIAL_TEXT_LIMIT, materialDraft, materialSections, workMaterial,
  type MaterialLink, type PublicMaterial,
} from '../../src/contracts/work-material';
import { LIBRARY_CONTEXT_CHARACTERS } from '../../src/contracts/library-context';
import { api } from './api';
import { loadCatalog } from './connector-catalog';
import { guestDocument } from '../../src/contracts/feishu-guest';
import { useModal } from './modal';
import { intentRequestId, type RequestIntent } from './request-id';
import { SettingsButton } from './SettingsButton';
import { linkService } from './work-link-draft';

type Props = {
  botId: string;
  link: MaterialLink;
  disabled: boolean;
  web: boolean;
  draft: string;
  onAttach: (file: File, replacement: { before: string; after: string; requestId: string }) => Promise<void>;
};

function initialName(link: MaterialLink) {
  if (link.kind === 'article' && link.connectorId === 'gitee') {
    return link.path.split('/').at(-1)!.replace(/\.md$/iu, '').slice(0, MATERIAL_NAME_LIMIT);
  }
  if (link.kind === 'article') return link.connectorId === 'feishu' ? '飞书帮助' : '企业微信公告';
  if (link.kind === 'issue' || link.kind === 'pr') {
    return 'Gitee ' + (link.kind === 'issue' ? 'Issue ' : 'PR ') + link.url.split('/').at(-1);
  }
  return linkService(link) + (link.kind === 'sheet' ? '表格摘录' : '文档摘录');
}

export function MaterialButton(props: Props) {
  const [open, setOpen] = useState(false);
  useEffect(() => { setOpen(false); }, [props.draft]);
  if (props.link.kind === 'repo' || props.link.kind === 'chat') return null;
  return <>
    <button type="button" onClick={() => setOpen(true)} disabled={props.disabled} aria-haspopup="dialog">附原文</button>
    {open && createPortal(<MaterialDialog {...props} close={() => setOpen(false)} />, document.body)}
  </>;
}

function stateLabel(state: string, link: MaterialLink) {
  if (state === 'open') return link.kind === 'pr' ? '待合并' : '待处理';
  if (state === 'closed') return '已关闭';
  if (state === 'merged') return '已合并';
  if (state === 'progressing') return '进行中';
  if (state === 'rejected') return '已拒绝';
  return state;
}

function MaterialDialog({ botId, link, web, draft, disabled, onAttach, close }: Props & { close: () => void }) {
  const [name, setName] = useState(() => initialName(link));
  const [excerpt, setExcerpt] = useState('');
  const [record, setRecord] = useState<PublicMaterial>();
  const [section, setSection] = useState<number>();
  const sections = useMemo(() => record ? materialSections(record) : [], [record]);
  const preview = (section === undefined ? record?.body : sections[section]?.body) ?? '';
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const intent = useRef<RequestIntent>(undefined);
  const titleId = useId();
  const modal = useModal(saving ? undefined : close);
  const [available, setAvailable] = useState(false);
  const guest = link.connectorId === 'feishu';
  useEffect(() => {
    if (!guest || !web || !guestDocument(link.url)) return;
    let current = true;
    void loadCatalog(botId).then(result => {
      if (current) setAvailable(!!result.guestReader);
    }, () => {});
    return () => { current = false; };
  }, [botId, guest, link.url, web]);
  const canRead = web && canPreview(link) && (!guest || available);
  const host = new URL(link.url).hostname;
  const valid = name.trim() && (record || (excerpt.trim() && excerpt.length <= MATERIAL_TEXT_LIMIT));
  let long = false;
  if (valid) {
    try {
      long = workMaterial(link, name, record ?? excerpt, section).content.length > LIBRARY_CONTEXT_CHARACTERS;
    } catch { /* Invalid inputs get the field-specific message when submitted. */ }
  }

  async function read() {
    setReading(true);
    setError('');
    try {
      const data = await api<PublicMaterial>('/api/bots/' + botId + '/public-material', { url: link.url });
      if (data.url !== link.url) throw new Error('链接有变化，请重新核对。');
      setRecord(data);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReading(false);
    }
  }

  async function attach() {
    setSaving(true);
    setError('');
    try {
      const { fileName, content } = workMaterial(link, name, record ?? excerpt, section);
      const after = materialDraft(draft, link, fileName.slice(0, -4));
      if (!after) throw new Error('草稿已变化，请重新核对。');
      const requestId = intentRequestId(intent, JSON.stringify([fileName, content]));
      await onAttach(new File([content], fileName, { type: 'text/plain' }), { before: draft, after, requestId });
      close();
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop confirm-dialog">
      <section className="modal material-dialog" ref={modal} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId}>本次附带原文</h2>
        <div className="material-source">
          <span className="app-mark" data-app={link.connectorId} aria-hidden="true"/>
          <bdi>{host}</bdi>
          <a href={link.url} target="_blank" rel="noopener noreferrer">打开原文 ↗</a>
        </div>
        <p>链接移到附件中，分享参数会去掉。发送时交给助手，不授予应用访问权。</p>
        <label>资料名称
          <input value={name} maxLength={MATERIAL_NAME_LIMIT} onChange={e => setName(e.target.value)} disabled={saving}/>
        </label>
        {canRead && !record && <div className="material-read">
          <SettingsButton type="button" busy={reading} disabled={saving || !!excerpt.trim()} onClick={read}>
            {reading ? '正在读取…' : '读取公开内容'}
          </SettingsButton>
          <span role="status">{excerpt.trim() ? '清空摘录后可读取'
            : guest ? '以访客身份试读，不使用登录信息' : '匿名访问，不使用登录信息'}</span>
        </div>}
        {error && <p className="settings-notice error" role="alert">{error}</p>}
        {record ? <>
          {!!sections.length && <label>附带范围
            <select disabled={saving} value={section ?? ''}
              onChange={event => setSection(event.target.value === '' ? undefined : Number(event.target.value))}>
              <option value="">全文</option>
              {sections.map((part, index) => <option key={index} value={index}>仅第 {index + 1} 节 · {part.title}</option>)}
            </select>
          </label>}
          <div className="material-preview" tabIndex={0} role="region" aria-label="公开内容预览">
            <strong>{record.title}</strong>
            {record.state && <p>{stateLabel(record.state, link)} · 不含评论和代码差异</p>}
            <p>{record.updatedAt ? '原文更新于' : '读取于'} {new Date(record.updatedAt ?? record.capturedAt)
              .toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })}</p>
            <div>{preview || '（原条目无描述）'}</div>
          </div>
          {record.guest ? <p role="status">仅摘录访客可见的文字，未覆盖全文、图片和表格。</p>
            : record.truncated && <p role="status">正文已截断，只附带上方预览中的部分。</p>}
          <button className="material-manual" type="button" disabled={saving} onClick={() => {
            setSection(undefined);
            setRecord(undefined);
          }}>
            改用手动摘录
          </button>
        </> : <>
          <label>原文摘录
            <textarea placeholder="打开原文，复制有权使用的段落，粘贴到这里。" value={excerpt} rows={4}
              onChange={e => setExcerpt(e.target.value)} disabled={reading || saving}/>
          </label>
          <p className={excerpt.length > MATERIAL_TEXT_LIMIT ? 'settings-notice error' : ''}>
            手动摘录，未自动核对 · {excerpt.length.toLocaleString()} / 10,000 字
          </p>
        </>}
        {long && <p role="status">助手先看到前 {LIBRARY_CONTEXT_CHARACTERS.toLocaleString()} 字。可选取关键段落，避免遗漏。</p>}
        <div className="recall-actions">
          <SettingsButton type="button" onClick={close} disabled={saving}>取消</SettingsButton>
          <SettingsButton type="button" className="primary" busy={saving} disabled={reading || disabled || !valid} onClick={attach}>
            {saving ? '正在添加…' : '仅附到本次'}
          </SettingsButton>
        </div>
      </section>
    </div>
  );
}
