import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RELEASE_LATEST_API, RELEASE_NAME, RELEASE_OWNER } from '../src/contracts/release';
import { electronUpdater } from '../desktop/electron/src/updates/electron-updater';

const ports = vi.hoisted(() => ({
  fetch: vi.fn(),
  updater: {
    logger: null,
    autoDownload: true,
    autoInstallOnAppQuit: true,
    setFeedURL: vi.fn(),
    checkForUpdates: vi.fn(),
  },
}));
vi.mock('electron', () => ({ net: { fetch: ports.fetch } }));
vi.mock('electron-updater', () => ({
  autoUpdater: ports.updater,
  CancellationToken: class { cancel() {} },
}));

beforeEach(() => {
  vi.resetAllMocks();
  ports.fetch.mockResolvedValue(new Response('{}', { status: 200 }));
  ports.updater.checkForUpdates.mockResolvedValue({
    isUpdateAvailable: true,
    updateInfo: { version: '0.20261113.1', releaseNotes: '公开更新' },
  });
});
afterEach(() => vi.unstubAllEnvs());

describe('public desktop update feed', () => {
  it('checks anonymously without forwarding a publisher token from the environment', async () => {
    vi.stubEnv('GH_TOKEN', 'ghp_synthetic_publisher_token');
    vi.stubEnv('GITHUB_TOKEN', 'ghp_synthetic_other_token');
    const { feed } = electronUpdater(() => undefined, null);
    await expect(feed.check()).resolves.toEqual({ version: '0.20261113.1', notes: '公开更新' });
    expect(ports.fetch).toHaveBeenCalledTimes(1);
    const [url, options] = ports.fetch.mock.calls[0]!;
    expect(url).toBe(RELEASE_LATEST_API);
    expect(new Headers(options.headers).has('Authorization')).toBe(false);
    expect(ports.updater.setFeedURL).toHaveBeenCalledWith({
      provider: 'github', owner: RELEASE_OWNER, repo: RELEASE_NAME, private: false,
    });
    expect(JSON.stringify(ports.updater.setFeedURL.mock.calls)).not.toContain('ghp_');
    expect(ports.updater.autoDownload).toBe(false);
    expect(ports.updater.autoInstallOnAppQuit).toBe(false);
  });

  it.each([[404, 'notFound'], [403, 'unauthorized'], [503, 'network']] as const)(
    'reports HTTP %s as %s and does not start a download check', async (status, category) => {
      ports.fetch.mockResolvedValue(new Response('{}', { status }));
      const { feed } = electronUpdater(() => undefined, null);
      await expect(feed.check()).rejects.toMatchObject({ category, status });
      expect(ports.updater.checkForUpdates).not.toHaveBeenCalled();
    },
  );

  it('reports offline access as unavailable instead of claiming the installed version is current', async () => {
    ports.fetch.mockRejectedValue(new Error('offline'));
    await expect(electronUpdater(() => undefined, null).feed.check())
      .rejects.toMatchObject({ category: 'network', status: null });
    expect(ports.updater.checkForUpdates).not.toHaveBeenCalled();
  });

  it('checks an isolated acceptance feed without GitHub or a token placeholder', async () => {
    const url = 'http://127.0.0.1:47831/';
    await expect(electronUpdater(() => undefined, url).feed.check()).resolves.toMatchObject({ version: '0.20261113.1' });
    expect(ports.fetch).not.toHaveBeenCalled();
    expect(ports.updater.setFeedURL).toHaveBeenCalledWith({ provider: 'generic', url });
  });

  it('keeps the actual up-to-date result and propagates manifest parsing failures', async () => {
    ports.updater.checkForUpdates.mockResolvedValue({ isUpdateAvailable: false });
    const { feed } = electronUpdater(() => undefined, null);
    await expect(feed.check()).resolves.toBeNull();
    ports.updater.checkForUpdates.mockRejectedValue(Object.assign(new Error('bad YAML'), { name: 'YAMLException' }));
    await expect(feed.check()).rejects.toMatchObject({ name: 'YAMLException' });
  });
});
