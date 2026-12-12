import { useEffect, useState, type ComponentProps } from 'react';
import { useModal } from './modal';
import { SettingsButton } from './SettingsButton';
import { SettingsNotice } from './SettingsGroup';

type Dialog = typeof import('./SettingsDialog').SettingsDialog;
let ready: Dialog | undefined;
const SLOW_LOAD_MS = 120;

/** Keep settings out of the chat bundle and show them as soon as the module resolves, independent of chat updates. */
export function SettingsEntry(props: ComponentProps<Dialog>) {
  const [Component, setComponent] = useState(() => ready);
  const [slow, setSlow] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (Component) return;
    let active = true;
    const timer = setTimeout(() => setSlow(true), SLOW_LOAD_MS);
    void import('./SettingsDialog').then(module => {
      ready = module.SettingsDialog;
      if (active) setComponent(() => module.SettingsDialog);
    }, () => {
      if (active) setFailed(true);
    });
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [Component]);
  if (Component) return <Component {...props}/>;
  return slow || failed ? <LoadingSettings onClose={props.onClose} failed={failed}/> : null;
}

function LoadingSettings({ onClose, failed }: { onClose: () => void; failed: boolean }) {
  const modal = useModal(onClose, { wrapTab: true });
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
