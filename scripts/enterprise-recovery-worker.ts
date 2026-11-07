import { openApplication } from '../src/app/bootstrap.js';
const [mode, dataDir, gateway, code] = process.argv.slice(2);
const keepAlive = setInterval(() => {}, 1000);
const app = await openApplication({ dataDir, enterpriseGatewayUrl: gateway });
try {
  if (mode === 'activate') await app.models.activateEnterprise(code);
  if (mode === 'disable') await app.models.disconnectEnterprise();
  const status = await app.models.status();
  process.send?.({ event: 'ready', enterprise: status.enterprise, routing: status.routing });
  if (mode !== 'read') await new Promise(() => {});
} finally {
  await app.close();
  clearInterval(keepAlive);
  process.disconnect?.();
}
