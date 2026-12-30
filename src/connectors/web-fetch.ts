import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import tls from 'node:tls';

function parseIPv4(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255 || (p.length > 1 && p.startsWith('0'))) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

function parseIPv6Words(addr: string): number[] | null {
  let clean = addr.split('%')[0];
  if (clean.includes('.')) {
    const lastColon = clean.lastIndexOf(':');
    if (lastColon === -1) return null;
    const v4Str = clean.slice(lastColon + 1);
    const v4 = parseIPv4(v4Str);
    if (!v4) return null;
    const w6 = ((v4[0] << 8) | v4[1]).toString(16);
    const w7 = ((v4[2] << 8) | v4[3]).toString(16);
    clean = clean.slice(0, lastColon + 1) + w6 + ':' + w7;
  }
  let allHex: string[];
  if (clean.includes('::')) {
    const halves = clean.split('::');
    if (halves.length !== 2) return null;
    const left = halves[0] ? halves[0].split(':') : [];
    const right = halves[1] ? halves[1].split(':') : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    allHex = [...left, ...new Array<string>(missing).fill('0'), ...right];
  } else {
    allHex = clean.split(':');
  }
  if (allHex.length !== 8) return null;
  const words: number[] = [];
  for (const part of allHex) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return null;
    words.push(parseInt(part, 16));
  }
  return words;
}

export function isPublicAddress(address: string, family: 4 | 6): boolean {
  if (family === 4) {
    const v4 = parseIPv4(address);
    if (!v4) return false;
    const [a, b] = v4;
    if (a === 0) return false;
    if (a === 10) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    if (a >= 224) return false;
    return true;
  }

  const words = parseIPv6Words(address);
  if (!words) return false;
  const [w0, w1, w2, w3, w4, w5, w6, w7] = words;

  const isV4Mapped =
    (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && (w5 === 0xffff || w5 === 0)) ||
    (w0 === 0x0064 && w1 === 0xff9b && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0);

  if (isV4Mapped) {
    const b0 = (w6 >> 8) & 0xff;
    const b1 = w6 & 0xff;
    const b2 = (w7 >> 8) & 0xff;
    const b3 = w7 & 0xff;
    return isPublicAddress(`${b0}.${b1}.${b2}.${b3}`, 4);
  }

  if (words.every(w => w === 0)) return false;
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0 && w6 === 0 && w7 === 1) {
    return false;
  }
  if ((w0 & 0xfe00) === 0xfc00) return false;
  if ((w0 & 0xffc0) === 0xfe80) return false;
  if ((w0 & 0xff00) === 0xff00) return false;

  return true;
}

function decodeEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, dec: string) => {
      try {
        return String.fromCodePoint(parseInt(dec, 10));
      } catch {
        return '';
      }
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16));
      } catch {
        return '';
      }
    });
}

export function htmlToText(html: string): { title: string; text: string } {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const rawTitle = titleMatch ? titleMatch[1] : '';
  const title = decodeEntities(rawTitle).replace(/\s+/g, ' ').trim();

  let body = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, '')
    .replace(/<title\b[^>]*>[\s\S]*?<\/title\s*>/gi, '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi, '');

  body = body.replace(/<\/(p|div|h[1-6]|li|blockquote|pre|article|section|header|footer|nav|tr|table)>/gi, '\n');
  body = body.replace(/<(p|div|h[1-6]|li|blockquote|pre|article|section|header|footer|nav|tr|table|hr|br)[^>]*>/gi, '\n');
  body = body.replace(/<[^>]+>/g, '');
  body = decodeEntities(body);

  const lines = body.split('\n').map(l => l.replace(/[ \t]+/g, ' ').trim());
  const cleanLines: string[] = [];
  let blankCount = 0;
  for (const line of lines) {
    if (!line) {
      blankCount++;
      if (blankCount <= 1) cleanLines.push('');
    } else {
      blankCount = 0;
      cleanLines.push(line);
    }
  }
  const text = cleanLines.join('\n').trim();
  return { title, text };
}

export interface FetchPageOptions {
  signal?: AbortSignal;
  maxBytes?: number;
  maxRedirects?: number;
  lookup?: typeof dns.lookup;
  allowedPorts?: number[];
  allowedAddresses?: string[];
  /** The system proxy (`http://127.0.0.1:port`), used only for names that DNS answered with fake IPs. */
  proxy?: string;
}

// Surge and Clash in fake-IP mode answer every name from 198.18.0.0/15 and resolve the real address themselves, so a
// name that resolves only there can be read through that proxy, never by connecting to the fake address.
function isFakeIp(address: string): boolean {
  const v4 = parseIPv4(address);
  return v4 !== null && v4[0] === 198 && (v4[1] === 18 || v4[1] === 19);
}

// Names that only exist on the local network. Through the proxy their real address is never seen here, so they are
// refused by name; on the direct route this repeats what the address check would find.
const LOCAL_SUFFIX = /(?:^|\.)(?:localhost|local|lan|home\.arpa|internal)$/iu;
function isLocalName(hostname: string): boolean {
  const name = bareHost(hostname);
  return !name.includes('.') || LOCAL_SUFFIX.test(name);
}

/** A name without its trailing dots: WHATWG URL keeps `localhost.` (and turns a full-width 。 into a dot). */
function bareHost(hostname: string): string {
  return hostname.replace(/\.+$/u, '');
}

// The CONNECT step has its own limit; the caller's signal still cancels it sooner.
const TUNNEL_TIMEOUT_MS = 10_000;

const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];
/** Only a proxy on this computer is trusted with the tunnel: it is the one that handed out the fake addresses. */
function loopbackProxy(proxy: string | undefined): URL | undefined {
  if (!proxy) return undefined;
  try {
    const url = new URL(proxy);
    return url.protocol === 'http:' && LOOPBACK_HOSTS.includes(url.hostname) ? url : undefined;
  } catch {
    return undefined;
  }
}

function resolveAll(lookup: typeof dns.lookup, hostname: string): Promise<dns.LookupAddress[]> {
  return new Promise((resolve, reject) => {
    lookup(hostname, { all: true }, (err, addresses) => {
      if (err) reject(err);
      else resolve(Array.isArray(addresses) ? addresses : [{ address: String(addresses), family: 4 }]);
    });
  });
}

/**
 * An agent whose only connection is the tunnel. A request's own `createConnection` is ignored once Node supplies an
 * agent (it does even for `agent: false`), so the tunnel has to come from the agent.
 */
function tunnelAgent(target: URL, tunnel: net.Socket): http.Agent {
  const secure = target.protocol === 'https:';
  const agent = secure ? new https.Agent({ keepAlive: false }) : new http.Agent({ keepAlive: false });
  const servername = bareHost(target.hostname);
  const connection = (): net.Socket => (secure ? tls.connect({ socket: tunnel, servername }) : tunnel);
  return Object.assign(agent, { createConnection: connection });
}

/** An HTTP CONNECT tunnel to host:port through the proxy; the proxy resolves and reaches the real address. */
function openTunnel(proxy: URL, host: string, port: number, signal?: AbortSignal): Promise<net.Socket> {
  const timeout = AbortSignal.timeout(TUNNEL_TIMEOUT_MS);
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: proxy.hostname.replace(/^\[|\]$/gu, ''),
      port: Number(proxy.port) || 80,
      method: 'CONNECT',
      path: `${host}:${port}`,
      headers: { Host: `${host}:${port}` },
      agent: false,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    req.once('connect', (res, socket) => {
      if (res.statusCode === 200) {
        resolve(socket);
        return;
      }
      socket.destroy();
      reject(new Error(`代理没有建立连接: ${res.statusCode ?? 0}`));
    });
    req.once('error', reject);
    req.end();
  });
}

export interface PublicPage {
  finalUrl: string;
  status: number;
  contentType: string;
  title: string;
  text: string;
  truncated: boolean;
  /** The HTML carried a script or noscript element, the sign of a page that renders in the browser. */
  scripted?: boolean;
}

/** The longest address web_fetch accepts; search hits use the same bound so every hit can be read. */
export const PAGE_URL_CHARACTERS = 2000;
/** A page body read beyond this is refused, whether fetched directly or through a provider's answer. */
export const PAGE_MAX_BYTES = 2_000_000;
/** The most page text handed to the model, however the page was read. */
const PAGE_TEXT_MAX = 8000;
// Statuses a site uses to turn away automated readers; another reader may still get the page.
const REFUSED_STATUS: readonly number[] = [403, 406, 429, 451, 503];
// A scripted HTML page with less text than this is almost always a shell that renders in the browser.
const RENDERED_TEXT_MIN = 200;
const SCRIPT_TAG = /<(script|noscript)\b/iu;

export function cutPageText(raw: string): { text: string; truncated: boolean } {
  return raw.length > PAGE_TEXT_MAX ? { text: raw.slice(0, PAGE_TEXT_MAX), truncated: true } : { text: raw, truncated: false };
}

export function scriptShell(page: PublicPage): boolean {
  return page.scripted === true && page.contentType.toLowerCase().includes('text/html')
    && page.text.trim().length < RENDERED_TEXT_MIN;
}

/**
 * The address another reader (DeepSeek Fetch) may try when the direct read was refused or got a page that needs
 * scripts. It is the address the direct read ended on, so every hop to it already passed the private-address check.
 * A link carrying a user name, password, query string or fragment is never handed on: those often hold a signed
 * token or a session that must not leave this computer.
 */
export function fallbackAddress(page: PublicPage): string | undefined {
  const refused = REFUSED_STATUS.includes(page.status);
  const needsScripts = page.status >= 200 && page.status < 300 && page.status !== 204 && scriptShell(page);
  if (!refused && !needsScripts) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(page.finalUrl);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return undefined;
  return page.finalUrl;
}

export async function fetchPublicPage(
  url: string,
  options: FetchPageOptions = {}
): Promise<PublicPage> {
  const maxBytes = options.maxBytes ?? PAGE_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? 3;
  const lookupFn = options.lookup ?? dns.lookup;
  const signal = options.signal;
  const allowedPorts = options.allowedPorts ?? [];
  const allowedAddresses = options.allowedAddresses ?? [];
  const proxy = loopbackProxy(options.proxy);

  let currentUrl = url;
  let redirectCount = 0;

  while (true) {
    if (signal?.aborted) throw new Error('请求已取消');
    const parsed = new URL(currentUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`不支持的协议: ${parsed.protocol}`);
    }
    const defaultPort = parsed.protocol === 'http:' ? 80 : 443;
    const port = parsed.port ? Number(parsed.port) : defaultPort;
    if (port !== 80 && port !== 443 && !allowedPorts.includes(port)) {
      throw new Error(`不允许访问端口: ${port}`);
    }

    // Node does not call `lookup` for an IP literal, so a literal host is checked here or not at all.
    const literal = parsed.hostname.replace(/^\[|\]$/gu, '');
    const literalFamily = net.isIP(literal);
    if (literalFamily !== 0 && !isPublicAddress(literal, literalFamily === 6 ? 6 : 4) && !allowedAddresses.includes(literal)) {
      throw new Error(`禁止访问私有或保留网络地址: ${literal}`);
    }
    if (literalFamily === 0 && isLocalName(parsed.hostname)) {
      throw new Error(`禁止访问本地网络名称: ${parsed.hostname}`);
    }
    let tunnel: net.Socket | undefined;
    if (literalFamily === 0 && proxy) {
      const addresses = await resolveAll(lookupFn, parsed.hostname);
      if (addresses.length > 0 && addresses.every(entry => isFakeIp(entry.address))) {
        tunnel = await openTunnel(proxy, bareHost(parsed.hostname), port, signal);
      }
    }

    const safeLookup = (
      hostname: string,
      lookupOptions: dns.LookupOptions,
      callback: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void
    ) => {
      lookupFn(hostname, { ...lookupOptions, all: true }, (err, addresses) => {
        if (err) {
          callback(err, '');
          return;
        }
        const list = Array.isArray(addresses)
          ? addresses
          : [{ address: String(addresses), family: 4 }];
        for (const entry of list) {
          const fam: 4 | 6 = entry.family === 6 ? 6 : 4;
          if (
            !isPublicAddress(entry.address, fam) &&
            !allowedAddresses.includes(entry.address)
          ) {
            callback(new Error(`禁止访问私有或保留网络地址: ${entry.address}`), '');
            return;
          }
        }
        if (Array.isArray(addresses)) {
          callback(null, addresses);
        } else {
          callback(null, list[0].address, list[0].family);
        }
      });
    };

    const transport = parsed.protocol === 'http:' ? http : https;
    const res = await new Promise<{
      statusCode: number;
      headers: http.IncomingHttpHeaders;
      body: string;
    }>((resolve, reject) => {
      const req = transport.request(
        parsed,
        {
          method: 'GET',
          ...(tunnel ? { agent: tunnelAgent(parsed, tunnel) } : { lookup: safeLookup, agent: false }),
          signal,
          headers: {
            'User-Agent': 'Dailybot/1.0 (+https://github.com/lighters/Dailybot)',
            Accept: 'text/html, text/plain, application/json;q=0.9, */*;q=0.1',
          },
        },
        response => {
          const statusCode = response.statusCode ?? 200;
          const headers = response.headers;

          if ([301, 302, 303, 307, 308].includes(statusCode) && headers.location) {
            response.resume();
            resolve({ statusCode, headers, body: '' });
            return;
          }

          const contentType = headers['content-type'] || '';
          const lowerCt = contentType.toLowerCase();
          const isAllowedType =
            lowerCt.includes('text/html') ||
            lowerCt.includes('text/plain') ||
            lowerCt.includes('application/json');

          if (!isAllowedType) {
            response.destroy();
            reject(new Error(`不支持的内容类型: ${contentType}`));
            return;
          }

          let bytesRead = 0;
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => {
            bytesRead += chunk.length;
            if (bytesRead > maxBytes) {
              response.destroy();
              reject(new Error(`网页内容超出大小限制: ${maxBytes} 字节`));
              return;
            }
            chunks.push(chunk);
          });
          response.on('end', () => {
            const body = Buffer.concat(chunks).toString('utf8');
            resolve({ statusCode, headers, body });
          });
          response.on('error', reject);
        }
      );
      req.on('error', reject);
      req.end();
    }).catch((error: unknown) => {
      // A tunnel the request never took over (aborted, refused, failed) would otherwise stay open to the proxy.
      tunnel?.destroy();
      throw error;
    });

    if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
      redirectCount++;
      if (redirectCount > maxRedirects) {
        throw new Error(`重定向次数过多，已超过 ${maxRedirects} 次限制`);
      }
      currentUrl = new URL(res.headers.location, currentUrl).toString();
      continue;
    }

    const contentType = res.headers['content-type'] || '';
    let title = '';
    let rawText = '';
    let scripted = false;
    if (contentType.toLowerCase().includes('text/html')) {
      const parsedHtml = htmlToText(res.body);
      title = parsedHtml.title;
      rawText = parsedHtml.text;
      scripted = SCRIPT_TAG.test(res.body);
    } else {
      title = '';
      rawText = res.body;
    }

    const { text, truncated } = cutPageText(rawText);

    return {
      finalUrl: currentUrl,
      status: res.statusCode,
      contentType,
      title,
      text,
      truncated,
      scripted,
    };
  }
}
