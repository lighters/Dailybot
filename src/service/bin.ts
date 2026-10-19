import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runService } from './run.js';

// Compiled to <payload>/dist/server/service/bin.js, so the payload root is three levels up.
const payloadRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

process.exitCode = await runService(process.argv.slice(2), payloadRoot);
