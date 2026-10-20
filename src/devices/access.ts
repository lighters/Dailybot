import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { isIP } from 'node:net';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { AppError } from '../contracts/domain.js';

export interface DeviceOptions { dataDir: string; bindHost?: string; allowedHosts?: string[] }
const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
const UNPAIRED_PATHS = ['/api/devices/status', '/api/devices/pair', '/api/devices/invite'];
const MAC_CLIENT_PREFIX = '/api/notifications/';
function privateIP(host: string) {
  if (isIP(host) !== 4) return false;
  const [a, b] = host.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}
function equal(a: string, b: string) { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); }
export class DeviceAccess {
  readonly bindHost: string;
  readonly lan: boolean;
  private readonly hosts = new Set(loopback);
  private secret = '';
  private failures = new Map<string, { count: number; until: number }>();
  constructor(options?: DeviceOptions) {
    this.bindHost = options?.bindHost ?? '127.0.0.1';
    if (!['127.0.0.1', '0.0.0.0'].includes(this.bindHost)) throw new Error('DAILYBOT_BIND_HOST 只支持 127.0.0.1 或 0.0.0.0');
    this.lan = this.bindHost === '0.0.0.0';
    if (!this.lan) return;
    if (!options?.allowedHosts?.length) throw new Error('局域网模式需要 DAILYBOT_ALLOWED_HOSTS（本机的私网 IPv4 或本机名称）');
    for (const host of options.allowedHosts) {
      if (!privateIP(host) && host !== hostname().toLowerCase() && !loopback.has(host)) throw new Error('访问地址必须为私网 IPv4 或本机名称');
      this.hosts.add(host);
    }
    mkdirSync(options.dataDir, { recursive: true, mode: 0o700 });
    const path = join(options.dataDir, 'device-pairing.json');
    try { this.secret = JSON.parse(readFileSync(path, 'utf8')).secret; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      this.secret = randomBytes(32).toString('base64url');
      writeFileSync(path, JSON.stringify({ secret: this.secret }) + '\n', { mode: 0o600, flag: 'wx' });
    }
    if (!/^[A-Za-z0-9_-]{43}$/u.test(this.secret)) throw new Error('设备配对文件格式错误');
  }
  computer() { return { hostname: hostname(), hostLabel: hostname(), connected: true, deviceLabel: '当前浏览器', persistent: true,
    capabilities: ['共享 Bot 与聊天记录', '后台任务恢复', '站内定时任务'], automation: false,
    accessMode: this.lan ? 'paired-lan' : 'local', sharedBackend: true }; }
  local(request: FastifyRequest) {
    const peer = request.ip.replace(/^::ffff:/u, '');
    let host = ''; try { host = new URL(`http://${request.headers.host}`).hostname; } catch { return false; }
    return (peer === '127.0.0.1' || peer === '::1') && loopback.has(host);
  }
  // The Mac client delivers notifications with no browser cookie. A loopback request could already pair itself
  // through invite, so letting it reach these routes unpaired grants nothing new.
  private macClient(request: FastifyRequest, path: string) {
    return path.startsWith(MAC_CLIENT_PREFIX) && this.local(request);
  }
  invite(request: FastifyRequest, reply: FastifyReply) {
    if (!this.local(request)) throw new AppError('请在宿主电脑的 localhost 页面查看配对码', 403);
    if (!this.lan) return { enabled: false, urls: [], message: '尚未启用局域网访问，请按设备访问说明启动宿主' };
    this.pair(request, reply, this.secret);
    const port = new URL(`http://${request.headers.host}`).port;
    return { enabled: true, pairingCode: this.secret, urls: [...this.hosts].filter(host => !loopback.has(host)).map(host => `http://${host}${port ? `:${port}` : ''}`) };
  }
  private signed(value: string) { return createHmac('sha256', this.secret).update(value).digest('base64url'); }
  paired(request: FastifyRequest) {
    if (!this.lan) return true;
    const token = request.headers.cookie?.split(';').map(s => s.trim()).find(s => s.startsWith('dailybot_device='))?.slice(16);
    if (!token) return false;
    const [expires, nonce, signature] = token.split('.');
    return !!signature && /^\d+$/u.test(expires) && Number(expires) > Date.now() && equal(signature, this.signed(`${expires}.${nonce}`));
  }
  check(request: FastifyRequest) {
    const peer = request.ip.replace(/^::ffff:/u, '');
    if (this.lan && !privateIP(peer) && peer !== '127.0.0.1' && peer !== '::1') throw new AppError('只允许私网设备访问', 403);
    let target: URL;
    try { target = new URL(`http://${request.headers.host}`); } catch { throw new AppError('访问地址无效', 403); }
    if (!request.headers.host || !this.hosts.has(target.hostname.toLowerCase()) || target.username || target.password) throw new AppError('拒绝未配置的访问地址', 403);
    const origin = request.headers.origin;
    const mutation = !['GET', 'HEAD', 'OPTIONS'].includes(request.method);
    if (origin) {
      const localDev = !this.lan && ['http://localhost:5173', 'http://127.0.0.1:5173'].includes(origin);
      if (origin !== target.origin && !localDev) throw new AppError('拒绝跨来源请求', 403);
    } else if (this.lan && mutation) throw new AppError('设备操作需要同源请求', 403);
    const path = request.url.split('?')[0];
    if (this.lan && path.startsWith('/api/') && !UNPAIRED_PATHS.includes(path) && !this.macClient(request, path) && !this.paired(request)) {
      throw new AppError('请先配对此设备', 401);
    }
  }
  pair(request: FastifyRequest, reply: FastifyReply, secret: string) {
    if (!this.lan) return { paired: true };
    const now = Date.now(), previous = this.failures.get(request.ip);
    if (previous && previous.until > now && previous.count >= 10) throw new AppError('配对尝试过多，请 15 分钟后重试', 429);
    if (!equal(secret, this.secret)) {
      this.failures.set(request.ip, { count: previous && previous.until > now ? previous.count + 1 : 1, until: now + 15 * 60_000 });
      throw new AppError('配对码不正确', 401);
    }
    this.failures.delete(request.ip);
    const value = `${now + 90 * 86400_000}.${randomBytes(24).toString('base64url')}`;
    reply.header('set-cookie', `dailybot_device=${value}.${this.signed(value)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${90 * 86400}`);
    reply.header('cache-control', 'no-store');
    return { paired: true };
  }
}
