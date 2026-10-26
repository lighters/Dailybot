import { useEffect, useRef, type ReactElement } from 'react';
import { ComputerSettings } from './ComputerSettings';
import { GeneralSettings } from './GeneralSettings';
import { Icon, type IconName } from './icons';
import { UsageSettings } from './ModelPanel';
import { UpdatesSection } from './UpdatesSettings';
import { NotificationSettings } from './NotificationSettings';
import { ConnectorSettings } from './ConnectorSettings';
import { SkillsSettings } from './SkillsSettings';
import { PermissionsSettings } from './PermissionsSettings';
import { MemorySettings } from './MemorySettings';

import type { SettingsSectionId } from './settings-hash';
import { useModal } from './modal';

type SettingsSection = { id: SettingsSectionId; label: string; icon: IconName; Component: () => ReactElement };

export const SETTINGS_SECTIONS: SettingsSection[] = [
  { id: 'general', label: '通用', icon: 'sliders', Component: GeneralSettings },
  { id: 'memory', label: '记忆', icon: 'user', Component: MemorySettings },
  { id: 'skills', label: '技能', icon: 'list', Component: SkillsSettings },
  { id: 'computer', label: '电脑', icon: 'computer', Component: ComputerSettings },
  { id: 'connections', label: '连接', icon: 'link', Component: ConnectorSettings },
  { id: 'permissions', label: '权限', icon: 'shield', Component: PermissionsSettings },
  { id: 'notifications', label: '通知', icon: 'bell', Component: NotificationSettings },
  { id: 'usage', label: '用量与预算', icon: 'bars', Component: UsageSettings },
  { id: 'updates', label: '更新', icon: 'download', Component: UpdatesSection },
];

type SettingsDialogProps = { section: SettingsSectionId; onSection: (id: SettingsSectionId) => void; onClose: () => void };

export function SettingsDialog({ section, onSection, onClose }: SettingsDialogProps) {
  const current = SETTINGS_SECTIONS.find(item => item.id === section) ?? SETTINGS_SECTIONS[0];
  const modal = useModal(onClose);
  const nav = useRef<HTMLElement>(null);
  // On a phone the sections are one row of pills that scrolls sideways; keep the open one in view.
  useEffect(() => {
    nav.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [current.id]);
  return (
    <div className="modal-backdrop settings-backdrop">
      <section ref={modal} className="settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-section-title">
        <nav ref={nav} className="settings-nav" aria-label="设置分区">
          <p className="settings-nav-title">设置</p>
          {SETTINGS_SECTIONS.map(item => (
            <button
              key={item.id}
              aria-current={item.id === current.id ? 'page' : undefined}
              // Opening moves focus into the dialog, also when a link opened it and nothing had focus.
              autoFocus={item.id === current.id}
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
