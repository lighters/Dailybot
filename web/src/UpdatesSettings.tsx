import { useEffect, useState } from 'react';
import type { BuildInfo } from '../../src/app/build-info';
import { api } from './api';
import { dayLabel } from './chat-timeline';
import { SettingsButton } from './SettingsButton';

const CLIENT_NOTE = '更新由 Mac 客户端下载和安装，不需要 GitHub 账号或更新令牌；安装前会请你确认。';
const COMMIT_LENGTH = 7;

function buildLine(version: BuildInfo): string {
  const dirty = version.dirty ? ' · 含未提交改动' : '';
  return `提交 ${version.commit.slice(0, COMMIT_LENGTH)} · ${dayLabel(version.builtAt, new Date())} 构建${dirty}`;
}

type UpdatesSettingsProps = { version: BuildInfo | null; desktop: boolean };

// The two client links are handled by the Mac client itself when it sees them navigated to; a browser never shows them.
export function UpdatesSettings({ version, desktop }: UpdatesSettingsProps) {
  return (
    <>
      <section className="settings-group">
        <h3>版本</h3>
        <div className="settings-card">
          <div className="settings-row">
            <div className="settings-row-text">
              <strong>{version ? `Dailybot ${version.version}` : '开发版本'}</strong>
              <small>{version ? buildLine(version) : '这个宿主没有构建信息，通常是在仓库里直接运行'}</small>
            </div>
          </div>
        </div>
      </section>
      {desktop && (
        <section className="settings-group">
          <h3>客户端更新</h3>
          <div className="settings-card">
            <div className="settings-row">
              <div className="settings-row-text"><strong>检查更新</strong><small>{CLIENT_NOTE}</small></div>
              <div className="settings-row-control">
                <SettingsButton render={<a href="dailybot-client://check-updates" />}>检查更新</SettingsButton>
              </div>
            </div>
            <div className="settings-row">
              <div className="settings-row-text"><strong>更新设置</strong><small>查看更新方式和公开安装包下载地址</small></div>
              <div className="settings-row-control">
                <SettingsButton render={<a href="dailybot-client://update-settings" />}>打开更新设置</SettingsButton>
              </div>
            </div>
          </div>
        </section>
      )}
    </>
  );
}

type HealthBody = { version: BuildInfo | null };

export function UpdatesSection() {
  const [version, setVersion] = useState<BuildInfo | null>();
  const [error, setError] = useState('');
  useEffect(() => {
    api<HealthBody>('/api/health')
      .then(body => setVersion(body.version))
      .catch((e: Error) => setError(`读取版本失败：${e.message}`));
  }, []);
  if (error) return <p className="error" role="alert">{error}</p>;
  if (version === undefined) return <p className="settings-note">正在读取版本…</p>;
  return <UpdatesSettings version={version} desktop={document.documentElement.dataset.shell === 'desktop'}/>;
}
