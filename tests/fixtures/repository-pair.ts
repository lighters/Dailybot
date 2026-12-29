import type { Application } from '../../src/app/bootstrap.js';
import type { ConnectorFetch } from '../../src/connectors/framework/http.js';

export const github = { connectorId: 'github', resources: ['acme/roadmap'] };
export const gitee = { connectorId: 'gitee', resources: ['acme/widgets'] };

/** Two synthetic grants for tool-discovery and provider-input tests. No URL leaves this process. */
export function repositoryPair(requests: string[]): ConnectorFetch {
  return async input => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/api\/v5/u, '');
    const full_name = (url.hostname === 'gitee.com' ? gitee : github).resources[0];
    if (path === '/user') return Response.json({ login: 'tester' });
    if (path === '/user/repos') return Response.json([{ full_name }]);
    if (path === '/repos/' + full_name) return Response.json({ full_name });
    requests.push(path);
    if (path === '/repos/acme/widgets/issues') return Response.json([{ number: 'I1', title: '修复日期', state: 'open' }]);
    return new Response('', { status: 404 });
  };
}

export async function grantRepos(app: Application, botId: string) {
  for (const grant of [github, gitee]) {
    await app.connectors.install(grant.connectorId, { token: 'fixture' });
    await app.connectors.setGrant(botId, grant.connectorId, grant.resources);
  }
}

