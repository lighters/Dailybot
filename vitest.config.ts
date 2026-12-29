import { defineConfig } from 'vitest/config';
import { DRILL_TEST_TIMEOUT_MS } from './scripts/worker-deadline.js';

// Files that fork tsx workers and SIGKILL them. They run one file at a time after the rest of the suite, so their
// workers do not compete with each other or with the other test files for CPU.
const RECOVERY_DRILLS = [
  'tests/app-tools-recovery.test.ts',
  'tests/computer-recovery.test.ts',
  'tests/connector-change-recovery.test.ts',
  'tests/connector-generation-recovery.test.ts',
  'tests/connector-write-recovery.test.ts',
  'tests/digest-recovery.test.ts',
  'tests/enterprise-recovery.test.ts',
  'tests/dispatcher-retry-recovery.test.ts',
  'tests/goals-recovery.test.ts',
  'tests/group-chat-recovery.test.ts',
  'tests/group-drafts-recovery.test.ts',
  'tests/handoff-cancel-recovery.test.ts',
  'tests/mail-trigger-recovery.test.ts',
  'tests/multi-handoff-recovery.test.ts',
  'tests/onboarding-recovery.test.ts',
  'tests/question-recovery.test.ts',
  'tests/page-recovery.test.ts',
  'tests/recall-cancel-recovery.test.ts',
  'tests/recovery.e2e.test.ts',
  'tests/routing-recovery.test.ts',
  'tests/scheduled-recovery.test.ts',
  'tests/simulation-retry-recovery.test.ts',
  'tests/store-migration.test.ts',
  'tests/work-recovery.test.ts',
];

export default defineConfig({
  test: {
    testTimeout: 15000,
    maxWorkers: 4,
    projects: [
      {
        extends: true,
        test: { name: 'unit', include: ['tests/**/*.test.ts'], exclude: RECOVERY_DRILLS, sequence: { groupOrder: 0 } },
      },
      {
        extends: true,
        test: {
          name: 'recovery',
          include: RECOVERY_DRILLS,
          pool: 'forks',
          poolOptions: { forks: { singleFork: true } },
          testTimeout: DRILL_TEST_TIMEOUT_MS,
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
});
