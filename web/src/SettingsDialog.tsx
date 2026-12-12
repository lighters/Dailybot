import { useContext, useEffect, useRef, useState, type ReactElement } from 'react';
import { SettingsContext } from './settings-context';
import { ComputerSettings } from './ComputerSettings';
import { GeneralSettings } from './GeneralSettings';
import { AppearanceSettings } from './AppearanceSettings';
import { Icon, type IconName } from './icons';
import { ModelsSettings, BudgetSettings } from './ModelPanel';
import { UpdatesSection } from './UpdatesSettings';
import { NotificationSettings } from './NotificationSettings';
import { ConnectorSettings } from './ConnectorSettings';
import { SearchSettings } from './SearchSettings';
import { SkillsSettings } from './SkillsSettings';
import { PermissionsSettings } from './PermissionsSettings';
import { MemorySettings } from './MemorySettings';
import type { SettingsSectionId } from './settings-hash';
import { useModal } from './modal';

type SettingsSection = {
  id: SettingsSectionId;
  label: string;
  group: string;
  description: string;
  icon: IconName;
  Component: () => ReactElement;
};

function ChannelsSettings() {
  return <p className="settings-note" role="status">消息渠道尚未接入。当前只在 Dailybot 内收发消息，不会转发到外部聊天。</p>;
}

function AppshotsSettings() {
  return <p className="settings-note" role="status">应用快照尚未接入。当前不会读取其他应用窗口；可在聊天中主动添加资料。</p>;
}

export const SETTINGS_SECTIONS: SettingsSection[] = [
  { id: 'general', label: '通用', group: '应用', description: '调整助手列表与设备访问方式。',
    icon: 'sliders', Component: GeneralSettings },
  { id: 'appearance', label: '外观', group: '应用', description: '为浅色与深色，搭配你喜欢的主题。',
    icon: 'sun', Component: AppearanceSettings },
  { id: 'notifications', label: '通知', group: '应用', description: '选择何时接收工作进展与提醒。',
    icon: 'bell', Component: NotificationSettings },
  { id: 'models', label: '模型服务', group: '连接与沟通', description: '连接模型服务，或为工作区指定默认模型。',
    icon: 'chip', Component: ModelsSettings },
  { id: 'connections', label: '应用连接', group: '连接与沟通', description: '在插件市场连接应用，为助手选择资料。',
    icon: 'link', Component: ConnectorSettings },
  { id: 'channels', label: '消息渠道', group: '连接与沟通', description: '将助手带到你日常使用的沟通渠道。',
    icon: 'users', Component: ChannelsSettings },
  { id: 'appshots', label: '应用快照', group: '上下文与工具', description: '由你选择要交给助手的应用上下文。',
    icon: 'copy', Component: AppshotsSettings },
  { id: 'computer', label: '电脑操作', group: '上下文与工具', description: '管理这台电脑上的命令执行与确认范围。',
    icon: 'computer', Component: ComputerSettings },
  { id: 'search', label: '联网搜索', group: '上下文与工具', description: '管理搜索服务、密钥与请求上限。',
    icon: 'search', Component: SearchSettings },
  { id: 'memory', label: '共用记忆', group: '助手与权限', description: '查看和管理助手共用的背景与偏好。',
    icon: 'user', Component: MemorySettings },
  { id: 'skills', label: '技能', group: '助手与权限', description: '管理可重复使用的工作方法。',
    icon: 'list', Component: SkillsSettings },
  { id: 'permissions', label: '权限', group: '助手与权限', description: '检查助手可以访问的资源与工具。',
    icon: 'shield', Component: PermissionsSettings },
  { id: 'usage', label: '用量与预算', group: '助手与权限', description: '查看真实请求用量，控制任务与每日预算。',
    icon: 'bars', Component: BudgetSettings },
  { id: 'updates', label: '更新', group: '应用版本', description: '查看当前版本与客户端更新。',
    icon: 'download', Component: UpdatesSection },
];

type SettingsDialogProps = {
  section: SettingsSectionId;
  onSection: (id: SettingsSectionId) => void;
  onClose: () => void;
  returnTo?: Element | null;
};

export function SettingsDialog({ section, onSection, onClose, returnTo }: SettingsDialogProps) {
  const current = SETTINGS_SECTIONS.find(item => item.id === section) ?? SETTINGS_SECTIONS[0];
  const hooks = useContext(SettingsContext);
  const market = current.id === 'connections' && hooks?.marketFromChat;
  const modal = useModal(onClose, { wrapTab: true, returnTo });
  const searchInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [directory, setDirectory] = useState(false);
  useEffect(() => {
    if (directory) searchInput.current?.focus();
    else {
      modal.current?.querySelector<HTMLElement>('#settings-section-title')?.focus();
    }
  }, [directory, current.id, modal]);
  const aliases = '插件市场 企微 企业微信 码云 Gitee 飞书 Lark GitHub Notion 邮箱 IMAP';
  const visible = SETTINGS_SECTIONS.filter(item => {
    const terms = `${item.label}${item.group}${item.id === 'connections' ? aliases : ''}`;
    return terms.toLowerCase().includes(query.trim().toLowerCase());
  });
  return (
    <div className="modal-backdrop settings-backdrop">
      <section
        ref={modal}
        className={`settings-dialog${directory ? ' settings-directory-open' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-section-title"
      >
        <button className="settings-close" aria-label="关闭设置" onClick={onClose}><Icon name="close"/></button>
        <nav className="settings-nav" aria-label="设置分区">
          <div className="settings-brand">
            <span className="settings-brand-avatar"><Icon name="spark"/></span>
            <div><strong>设置</strong><small>Dailybot · 个人工作空间</small></div>
          </div>
          <label className="settings-directory-search">
            <Icon name="search"/>
            <input ref={searchInput} aria-label="搜索设置" placeholder="搜索设置" value={query} onChange={event => setQuery(event.target.value)}/>
          </label>
          {visible.map((item, index) => (
            <div key={item.id}>
              {visible[index - 1]?.group !== item.group && <p className="settings-nav-title">{item.group}</p>}
              <button
                aria-current={item.id === current.id ? 'page' : undefined}
                onClick={() => { onSection(item.id); setDirectory(false); }}
              >
                <Icon name={item.icon}/>{item.label}
              </button>
            </div>
          ))}
          {!visible.length && <p className="settings-note" role="status">没有找到相关设置</p>}
        </nav>
        <div className="settings-pane" data-section={current.id}>
          <button className="settings-directory-back" onClick={() => setDirectory(true)}>
            <Icon name="back"/>返回设置目录
          </button>
          <div className="settings-page">
          {current.id !== 'models' && <header className="settings-pane-header">
            <h2 id="settings-section-title" tabIndex={-1}>{market ? '插件市场' : current.label}</h2>
            <p>{market ? <>为 <bdi>{hooks.marketAssistant?.name ?? '助手'}</bdi> 选择应用资料和工作技能。</> : current.description}</p>
          </header>}
          <current.Component/>
          </div>
        </div>
      </section>
    </div>
  );
}
