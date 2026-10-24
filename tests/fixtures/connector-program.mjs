// A stand-in for a connector's local program (WeCom CLI, dayuan-lite); the first argument picks its behaviour.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { fakeQrPng, writeFakeQr } from './fake-qr.mjs';

const [mode, ...rest] = process.argv.slice(2);

function readStdin() {
  return new Promise(resolve => {
    let text = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => {
      text += chunk;
    });
    process.stdin.on('end', () => resolve(text));
  });
}

/** With `calls`, answers initialize twice (as a buggy server might), logs each tools/call there and answers late. */
function mcp(calls) {
  const send = message => process.stdout.write(`${JSON.stringify(message)}\n`);
  const lines = createInterface({ input: process.stdin });
  lines.on('line', line => {
    const message = JSON.parse(line);
    if (message.method === 'initialize') {
      process.stdout.write('not json, a stray log line\n');
      // A server request that reuses id 2 must not be taken for the tool's answer.
      send({ jsonrpc: '2.0', id: 2, method: 'roots/list' });
      const ready = { jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: {} } };
      send(ready);
      if (calls) send(ready);
    } else if (message.method === 'tools/call' && calls) {
      appendFileSync(calls, `${message.params.name}\n`);
      setTimeout(() => send({ jsonrpc: '2.0', id: message.id, result: { content: [] } }), 200);
    } else if (message.method === 'tools/call') {
      if (message.params.name === 'tool_error') {
        send({ jsonrpc: '2.0', id: message.id, result: { isError: true, content: [{ type: 'text', text: 'failed' }] } });
      } else if (message.params.name === 'refuse') send({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: 'no' } });
      else send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: JSON.stringify(message.params) }] } });
    }
  });
}

/**
 * A QR login like wecom-cli auth init: writes the QR to `qrFile`, waits for the test to create `scanned` in HOME (the
 * state directory), then signs in. HOME/login-scenario picks a misbehaviour; login.pid records the pid.
 */
function login(qrFile) {
  const home = process.env.HOME ?? '';
  const localScenario = join(home, 'login-scenario');
  const scenarioFile = existsSync(localScenario) ? localScenario : join(home, '..', '..', 'login-scenario');
  const scenario = existsSync(scenarioFile) ? readFileSync(scenarioFile, 'utf8').trim() : 'ok';
  writeFileSync(join(home, 'login.pid'), String(process.pid));
  process.stderr.write('正在生成二维码\n');
  const hang = () => setInterval(() => undefined, 1000);
  if (scenario === 'noqr') return hang();
  if (scenario === 'symlink') {
    // Points the QR path at another file: the session must not serve it.
    writeFileSync(join(home, 'other.png'), fakeQrPng(9));
    symlinkSync(join(home, 'other.png'), qrFile);
    return hang();
  }
  if (scenario === 'big') {
    writeFileSync(qrFile, Buffer.concat([fakeQrPng(1).subarray(0, 8), Buffer.alloc(600 * 1024)]));
    return hang();
  }
  writeFakeQr(qrFile, 1);
  if (scenario === 'refresh') {
    setTimeout(() => writeFakeQr(qrFile, 2), 300);
    return hang();
  }
  if (scenario === 'hang') {
    spawn(process.execPath, [fileURLToPath(import.meta.url), 'hang', join(home, 'grandchild.pid')], { stdio: 'ignore' });
    return hang();
  }
  const waiting = setInterval(() => {
    if (!existsSync(join(home, 'scanned'))) return;
    clearInterval(waiting);
    if (scenario === 'fail') process.exit(1);
    if (scenario !== 'unverified') writeFileSync(join(home, 'authorized'), 'yes');
    process.stderr.write('扫码成功\n');
    process.exit(0);
  }, 50);
}

if (mode === 'env') {
  const stdin = rest.includes('--stdin') ? await readStdin() : '';
  const env = {
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    DAYUAN_STATE_DIR: process.env.DAYUAN_STATE_DIR,
    LEAKED: process.env.DAILYBOT_TEST_LEAK,
  };
  process.stdout.write(JSON.stringify({ cwd: process.cwd(), args: rest, stdin, env }));
} else if (mode === 'fail') {
  process.stderr.write('not logged in');
  process.exit(3);
} else if (mode === 'hang') {
  // Records its pid so a test can check it was killed.
  writeFileSync(rest[0], String(process.pid));
  setInterval(() => undefined, 1000);
} else if (mode === 'parent') {
  // Starts a grandchild that hangs, then hangs too: killing only this process would leave the grandchild running.
  spawn(process.execPath, [fileURLToPath(import.meta.url), 'hang', rest[0]], { stdio: 'ignore' });
  setInterval(() => undefined, 1000);
} else if (mode === 'flood') {
  process.stdout.write('x'.repeat(2 * 1024 * 1024));
} else if (mode === 'mcp') {
  mcp(rest[0]);
} else if (mode === 'login') {
  login(rest[0]);
} else if (mode === 'write') {
  // Saves `text` repeated `times` to `file`, like wecom-cli saving a long body, and prints where.
  const [file, text, times] = rest;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text.repeat(Number(times ?? 1)));
  process.stdout.write(JSON.stringify({ file_path: file }));
} else if (mode === 'authorized') {
  process.stdout.write(existsSync(join(process.env.HOME ?? '', 'authorized')) ? 'yes' : 'no');
}
