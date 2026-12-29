// A missed notification (e.g. a write from another connection) still gets a bounded reconciliation.
const FALLBACK_MS = 60_000;
// On some hosts the monotonic timer clock pauses in sleep. Check the wall clock without touching SQLite.
const CLOCK_CHECK_MS = 5_000;

/** One unref'ed timer per scheduler. Committed events can bring a wake forward, never postpone it. */
export class SchedulerWake {
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;
  private deadline?: number;
  private immediate = false;

  constructor(private tick: () => void) {}

  get nextWakeAt() { return this.deadline === undefined ? null : new Date(this.deadline); }

  /** Each scan supersedes the previous deadlines, including when the caller explicitly requests a scan. */
  reset() {
    this.clear();
    this.at(Date.now() + FALLBACK_MS);
  }

  at(deadline = Date.now()) {
    if (this.closed || !Number.isFinite(deadline)) return;
    const now = Date.now();
    let at = Math.max(now, Math.min(deadline, now + FALLBACK_MS));
    if (this.deadline !== undefined && this.deadline <= at) {
      if (this.immediate || this.deadline >= now) return;
      // A timer may be overdue after suspension. No later event may postpone that work.
      at = now;
    }
    this.clear();
    this.immediate = at === now;
    this.deadline = at;
    this.arm(now, at);
  }

  private arm(start: number, at: number) {
    this.timer = setTimeout(() => {
      const now = Date.now();
      // After a backwards adjustment, recompute deadlines. Never execute a persisted job early.
      if (now >= start && now < at) return this.arm(now, at);
      this.clear();
      this.tick();
    }, Math.min(CLOCK_CHECK_MS, at - start));
    this.timer.unref();
  }

  private clear() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.deadline = undefined;
  }

  close() {
    this.closed = true;
    this.clear();
  }
}
