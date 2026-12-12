import { useState, type ComponentProps } from 'react';
import { modalOpener, useModal } from './modal';
import { createEntry } from './panel-entry';
import { SettingsButton } from './SettingsButton';
import { SettingsNotice } from './SettingsGroup';

type Dialog = typeof import('./SettingsDialog').SettingsDialog;
const { useEntry: useSettings } = createEntry(() => import('./SettingsDialog').then(module => module.SettingsDialog));

/** Keep settings out of the chat bundle and show them as soon as the module resolves, independent of chat updates. */
export function SettingsEntry(props: ComponentProps<Dialog>) {
  const [opener] = useState(modalOpener);
  const { Component, slow, failed } = useSettings();
  if (Component) return <Component {...props} returnTo={opener}/>;
  return slow || failed ? <LoadingSettings onClose={props.onClose} failed={failed} returnTo={opener}/> : null;
}

function LoadingSettings({ onClose, failed, returnTo }: { onClose: () => void; failed: boolean; returnTo: Element | null }) {
  const modal = useModal(onClose, { wrapTab: true, returnTo });
  return (
    <div className="modal-backdrop settings-backdrop">
      <section className="modal" ref={modal} role="dialog" aria-label="打开设置" aria-modal="true">
        <SettingsNotice error={failed}>
          {failed ? '无法载入设置。请保存当前草稿，刷新页面后重试。' : '正在打开设置…'}
        </SettingsNotice>
        <SettingsButton onClick={onClose}>关闭</SettingsButton>
      </section>
    </div>
  );
}
