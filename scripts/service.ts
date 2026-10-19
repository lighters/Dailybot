import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runService } from '../src/service/run.js';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

process.exitCode = await runService(process.argv.slice(2), repoRoot);
