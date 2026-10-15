import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { productMigrations, type MigrationStep } from '../src/storage/migrations.js';
import { ProductStore } from '../src/storage/product-store.js';

const dataDir = process.argv[2];
if (!dataDir) {
  throw new Error('Missing dataDir argument');
}

const last = productMigrations.at(-1)!;
const steps: MigrationStep[] = [
  ...productMigrations.slice(0, -1),
  {
    to: last.to,
    up(db: DatabaseSync) {
      last.up(db);
      process.send?.({ event: 'in-step' });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    },
  },
];

new ProductStore(join(dataDir, 'product.sqlite'), { steps });
