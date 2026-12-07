import { spawn } from 'node:child_process';
import { modelProxy } from './network.js';

export class TransportError extends Error {
  constructor(readonly code: string) { super('Model transport failed'); }
}
// Config and request data travel through anonymous pipes, never process arguments or files.
function quoted(value: string) {
  if (/[\r\n\0]/u.test(value)) throw new TransportError('INVALID_HEADER');
  return `"${value.replace(/\\/gu, '\\\\').replace(/"/gu, '\\"')}"`;
}
export function curlFetch(proxy?: string): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    if (request.signal.aborted) throw request.signal.reason;
    const url = new URL(request.url);
    if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(url.hostname)) throw new TransportError('HTTPS_REQUIRED');
    const body = request.body ? Buffer.from(await request.arrayBuffer()) : undefined;
    request.signal.throwIfAborted();
    const lines = [`url = ${quoted(request.url)}`, `request = ${quoted(request.method)}`, 'header = "Accept-Encoding: identity"'];
    for (const [name, value] of request.headers) lines.push(`header = ${quoted(`${name}: ${value}`)}`);
    if (proxy) lines.push(`proxy = ${quoted(proxy)}`);
    else lines.push('proxy = ""');
    const curlArgs = [
      '-q', '--silent', '--show-error', '--no-buffer', '--include', '--suppress-connect-headers',
      '--retry', '0', '--max-time', '90', '--config', '-',
    ];
    // Linux cannot reopen Node's socketpair as /dev/fd/3. Give curl an anonymous
    // pipe for uploads. Only fixed options reach the shell; request data stays on stdin/fd 3.
    const executable = body ? '/bin/bash' : '/usr/bin/curl';
    const args = body
      ? ['-p', '-c', 'exec /usr/bin/curl "$@" --data-binary @<(/bin/cat <&3)', 'curl', ...curlArgs]
      : curlArgs;
    const child = spawn(executable, args, { stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
    child.stdin.on('error', () => {}); child.stdin.end(lines.join('\n'));
    const payload = child.stdio[3] as NodeJS.WritableStream; payload.on('error', () => {}); if (body) payload.end(body); else payload.end();
    child.stderr.resume(); // Never log upstream diagnostics: they may contain request details.
    let bodyController: ReadableStreamDefaultController<Uint8Array> | undefined;
    function writeBody(chunk: Buffer) {
      if (!bodyController) return;
      bodyController.enqueue(chunk);
      if ((bodyController.desiredSize ?? 0) <= 0) child.stdout.pause();
    }
    let headersDone = false, buffer = Buffer.alloc(0);
    const stopCurl = () => {
      bodyController = undefined;
      child.stdout.destroy();
      child.kill();
    };
    const abort = () => {
      bodyController?.error(new TransportError('ABORTED'));
      stopCurl();
    };
    request.signal.addEventListener('abort', abort, { once: true });
    return await new Promise<Response>((resolve, reject) => {
      const fail = (code: string) => {
        const error = new TransportError(code);
        if (headersDone) bodyController?.error(error);
        else reject(error);
        bodyController = undefined;
      };
      child.on('error', () => fail('CURL_UNAVAILABLE'));
      child.on('close', code => {
        request.signal.removeEventListener('abort', abort);
        if (code !== 0) fail(`CURL_${code ?? 'ABORTED'}`);
        else if (!headersDone) fail('MISSING_HEADERS');
        else bodyController?.close();
      });
      child.stdout.on('data', (chunk: Buffer) => {
        if (headersDone) { writeBody(chunk); return; }
        buffer = Buffer.concat([buffer, chunk]);
        let end: number;
        while ((end = buffer.indexOf('\r\n\r\n')) !== -1) {
          const block = buffer.subarray(0, end).toString('latin1'); buffer = buffer.subarray(end + 4);
          const status = Number(/^HTTP\/\S+ (\d{3})/u.exec(block)?.[1]);
          if (status >= 100 && status < 200) continue;
          if (status < 200 || status > 599 || !Number.isInteger(status)) { fail('INVALID_HEADERS'); child.kill(); return; }
          const headers = new Headers();
          for (const line of block.split('\r\n').slice(1)) { const colon = line.indexOf(':'); if (colon > 0) headers.append(line.slice(0, colon), line.slice(colon + 1).trim()); }
          headersDone = true;
          const responseBody = [204, 205, 304].includes(status) ? null : new ReadableStream<Uint8Array>({
            start(controller) { bodyController = controller; },
            pull() { child.stdout.resume(); },
            cancel: stopCurl,
          }, new ByteLengthQueuingStrategy({ highWaterMark: 64 * 1024 }));
          resolve(new Response(responseBody, { status, headers }));
          if (buffer.length) writeBody(buffer);
          buffer = Buffer.alloc(0); return;
        }
        if (buffer.length > 65536) { fail('HEADERS_TOO_LARGE'); child.kill(); }
      });
    });
  };
}
export function modelFetch(): typeof fetch {
  const proxy = modelProxy();
  return process.env.DAILYBOT_MODEL_TRANSPORT === 'curl' || (process.platform === 'darwin' && proxy && process.env.DAILYBOT_MODEL_TRANSPORT !== 'native') ? curlFetch(proxy) : globalThis.fetch;
}

/** Pi's OAuth refresh uses global fetch before entering the metered model stream. */
export function authFetch(nativeFetch: typeof fetch, tokenFetch: typeof fetch): typeof fetch {
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    return url.origin === 'https://auth.openai.com' && url.pathname === '/api/accounts/oauth/token' && method.toUpperCase() === 'POST'
      ? tokenFetch(input, init) : nativeFetch(input, init);
  };
}
let installedAuthTransport = false;
export function configureAuthTransport() {
  const proxy = modelProxy();
  if (!installedAuthTransport && process.platform === 'darwin' && proxy && process.env.DAILYBOT_MODEL_TRANSPORT !== 'native') {
    globalThis.fetch = authFetch(globalThis.fetch, curlFetch(proxy));
    installedAuthTransport = true;
  }
}
