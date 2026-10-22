import { join } from 'node:path';

export const NODE_RUNTIME_VERSION = '24.19.0';

// What a host payload needs to start: the runtime, the server and web build, and its dependencies (fastify stands
// in for node_modules, which electron-builder once dropped from the packaged app without an error).
const PAYLOAD_PARTS = ['node/bin/node', 'dist/server/app/server.js', 'dist/web/index.html', 'node_modules/fastify/package.json'];

export function nodeArchiveName(version: string): string {
  return `node-v${version}-darwin-arm64.tar.gz`;
}

export function expectedSha256(shasums: string, fileName: string): string {
  for (const line of shasums.split('\n')) {
    const [hash, name] = line.trim().split(/\s+/);
    if (name === fileName && hash) return hash;
  }
  throw new Error(`SHASUMS256.txt 中没有 ${fileName}`);
}

/** The parts of the payload under `root` that are missing; empty when the host can start. */
export function missingPayloadParts(root: string, exists: (path: string) => boolean): string[] {
  return PAYLOAD_PARTS.filter(part => !exists(join(root, part)));
}
