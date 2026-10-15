import { execFileSync } from 'node:child_process';
import * as http from 'node:http';
let selectedProxy: string | undefined;
export function modelProxy() { return selectedProxy; }
export function parseSystemProxy(raw: string): Record<string, string> {
  const values = Object.fromEntries([...raw.matchAll(/^\s*(HTTPS?Enable|HTTPS?Proxy|HTTPS?Port)\s*:\s*(\S+)\s*$/gmu)].map(match => [match[1], match[2]]));
  const result: Record<string, string> = { NO_PROXY: 'localhost,127.0.0.1,::1' };
  for (const protocol of ['HTTP', 'HTTPS']) {
    const host = values[`${protocol}Proxy`]; const port = Number(values[`${protocol}Port`]);
    if (values[`${protocol}Enable`] === '1' && host && /^[a-zA-Z0-9.\-]+$/u.test(host) && Number.isInteger(port) && port > 0 && port < 65536) {
      result[`${protocol}_PROXY`] = `http://${host}:${port}`;
    }
  }
  return result;
}
export function configureNetwork() {
  let environment: Record<string, string | undefined> = { ...process.env };
  let source = 'direct';
  if (environment.HTTPS_PROXY || environment.https_proxy || environment.HTTP_PROXY || environment.http_proxy) source = 'environment proxy';
  else if (process.platform === 'darwin') {
    try {
      const system = parseSystemProxy(execFileSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8', timeout: 2000 }));
      if (system.HTTPS_PROXY || system.HTTP_PROXY) { environment = { ...environment, ...system }; source = 'system proxy'; }
    } catch { /* No system proxy: retain ordinary networking. */ }
  }
  // Node 24.19+ exposes the native proxy dispatcher; no global environment/profile changes.
  const native = (http as unknown as { setGlobalProxyFromEnv?: (env: Record<string, string | undefined>) => () => void }).setGlobalProxyFromEnv;
  if (source !== 'direct') {
    selectedProxy = environment.HTTPS_PROXY ?? environment.https_proxy ?? environment.HTTP_PROXY ?? environment.http_proxy;
    if (!native) throw new Error('代理连接需要 Node 24.19 或更新版本');
    environment.NO_PROXY = [environment.no_proxy, environment.NO_PROXY, 'localhost,127.0.0.1,::1'].filter(Boolean).join(',');
    delete environment.no_proxy;
    native(environment);
  }
  return source;
}
