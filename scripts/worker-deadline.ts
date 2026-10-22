// SIGKILL drills wait on real `node --import tsx` worker processes. These deadlines only catch a stuck worker; they
// are not performance limits. A worker's tsx cold start and app open take about 0.6s on an idle machine and about 10x
// that with the CPU oversubscribed 2x (measured 2026-10-22), and `pnpm release` runs `pnpm check` on a busy machine.
export const WORKER_MESSAGE_TIMEOUT_MS = 120_000;
export const DRILL_TEST_TIMEOUT_MS = 300_000;
