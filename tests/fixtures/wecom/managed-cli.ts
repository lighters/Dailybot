import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ConnectorFetch } from '../../../src/connectors/framework/http.js';

export async function managedWecomFixture(root: string) {
  const staging = await mkdtemp(join(root, 'wecom-package-'));
  let bytes: Buffer;
  try {
    const bin = join(staging, 'package', 'bin');
    await mkdir(bin, { recursive: true });
    const fixture = new URL('./fake-wecom-cli.mjs', import.meta.url).href;
    await writeFile(join(bin, 'wecom-cli'), `#!/usr/bin/env node\nimport(${JSON.stringify(fixture)});\n`, { mode: 0o700 });
    bytes = execFileSync('/usr/bin/tar', ['-czf', '-', '-C', staging, 'package']);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  const release = {
    url: 'https://registry.npmjs.org/@wecom/cli-test/-/cli-test-1.3.4.tgz',
    integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
  };
  const requests: string[] = [];
  const fetcher: ConnectorFetch = async url => {
    requests.push(url);
    if (url !== release.url) throw new Error('Unexpected connector network request');
    return new Response(new Uint8Array(bytes));
  };
  return { release, requests, fetcher };
}
