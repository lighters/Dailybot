import staticFiles from '@fastify/static';
import type { FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export async function registerWebFiles(server: FastifyInstance, webRoot: string) {
  await server.register(staticFiles, { root: webRoot });
  server.setNotFoundHandler((request, reply) => request.url.startsWith('/api/')
    ? reply.code(404).send({ error: '接口不存在' })
    : reply.sendFile('index.html'));
  // Only Vite's content-hashed output lives here. Keep HTML, public files and APIs revalidatable.
  const root = join(webRoot, 'assets');
  if (!existsSync(root)) return;
  await server.register(async assets => {
    assets.addHook('onRequest', async (request, reply) => {
      reply.header('Vary', 'Accept-Encoding');
      const accepted = request.headers['accept-encoding'];
      // @fastify/static 8 treats * as gzip, even when gzip was explicitly excluded.
      if (accepted?.includes('*') && /\bgzip\b/i.test(accepted)) {
        request.headers['accept-encoding'] = accepted.split(',').filter(token => !token.includes('*')).join(',');
      }
    });
    await assets.register(staticFiles, {
      root, prefix: '/assets/', decorateReply: false, preCompressed: true,
      immutable: true, maxAge: '1y',
    });
  });
}
