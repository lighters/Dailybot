import { useEffect, type ReactElement } from 'react';
import { ComputerSettings } from './ComputerSettings';
import { GeneralSettings } from './GeneralSettings';
import { Icon, type IconName } from './icons';
import { UsageSettings } from './ModelPanel';
import { UpdatesSection } from './UpdatesSettings';
import { NotificationSettings } from './NotificationSettings';
import { ConnectorSettings } from './ConnectorSettings';

export type SettingsSectionId = 'general' | 'usage' | 'updates' | 'computer' | 'notifications' | 'connections';
export type SettingsSection = { id: SettingsSectionId; label: string; icon: IconName; Component: () => ReactElement };

export const SETTINGS_SECTIONS: SettingsSection[] = [
  { id: 'general', label: '通用', icon: 'sliders', Component: GeneralSettings },
  { id: 'computer', label: '电脑', icon: 'computer', Component: ComputerSettings },
  { id: 'connections', label: '连接', icon: 'link', Component: ConnectorSettings },
  { id: 'notifications', label: '通知', icon: 'bell', Component: NotificationSettings },
  { id: 'usage', label: '用量与预算', icon: 'bars', Component: UsageSettings },
  { id: 'updates', label: '更新', icon: 'download', Component: UpdatesSection },
];

const HASH_PREFIX = '#settings/';

export function settingsHash(id: SettingsSectionId): string {
  return `${HASH_PREFIX}${id}`;
}

/** The dialog follows the URL hash, so the Mac client's ⌘, can open it by changing the address. */
export function settingsSectionFromHash(hash: string): SettingsSectionId | undefined {
  if (!hash.startsWith(HASH_PREFIX)) return undefined;
  const id = hash.slice(HASH_PREFIX.length);
  return SETTINGS_SECTIONS.find(section => section.id === id)?.id;
}

type SettingsDialogProps = { section: SettingsSectionId; onSection: (id: SettingsSectionId) => void; onClose: () => void };

export function SettingsDialog({ section, onSection, onClose }: SettingsDialogProps) {
  const current = SETTINGS_SECTIONS.find(item => item.id === section) ?? SETTINGS_SECTIONS[0];
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [onClose]);
  return (
    <div className="modal-backdrop settings-backdrop">
      <section className="settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-section-title">
        <nav className="settings-nav" aria-label="设置分区">
          <p className="settings-nav-title">设置</p>
          {SETTINGS_SECTIONS.map(item => (
            <button
              key={item.id}
              aria-current={item.id === current.id ? 'page' : undefined}
              onClick={() => onSection(item.id)}
            >
              <Icon name={item.icon}/>{item.label}
            </button>
          ))}
        </nav>
        <div className="settings-pane">
          <header className="settings-pane-header">
            <h2 id="settings-section-title">{current.label}</h2>
            <button className="settings-close" aria-label="关闭设置" onClick={onClose}><Icon name="close"/></button>
          </header>
          <current.Component/>
        </div>
      </section>
    </div>
  );
}
