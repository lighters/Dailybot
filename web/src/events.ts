import type { ProductEvent, ProductEventType } from '../../src/contracts/events.js';

interface EventHandlers {
  onEvents(events: ProductEvent[]): void;
  onReset(): void;
  onConnection(connected: boolean): void;
  onDelta?(delta: { taskId: string; text: string }): void;
}

export function eventsTouch(
  events: ProductEvent[],
  scope: {
    botId?: string;
    taskId?: string;
    types?: ProductEventType[];
  }
): boolean {
  if (events.length === 0) return false;
  return events.some(e => {
    if (scope.types && !scope.types.includes(e.type)) {
      return false;
    }
    if (scope.botId !== undefined && e.botId !== undefined && e.botId !== scope.botId) {
      return false;
    }
    if (scope.taskId !== undefined && e.taskId !== undefined && e.taskId !== scope.taskId) {
      return false;
    }
    return true;
  });
}

let sharedSource: EventSource | null = null;
let lastSeq: number | undefined;
const subscribers = new Set<EventHandlers>();

/** Read before any workspace snapshots. A slower status read or a remount must never advance a live cursor. */
export function startEventsAfter(cursor?: number) {
  if (lastSeq === undefined && !sharedSource && cursor !== undefined && Number.isSafeInteger(cursor) && cursor >= 0) {
    lastSeq = cursor;
  }
}

function notifyEvents(events: ProductEvent[]) {
  for (const handler of subscribers) {
    try {
      handler.onEvents(events);
    } catch {
      // Suppress handler errors
    }
  }
}

function notifyReset() {
  for (const handler of subscribers) {
    try {
      handler.onReset();
    } catch {
      // Suppress handler errors
    }
  }
}

function notifyConnection(connected: boolean) {
  for (const handler of subscribers) {
    try {
      handler.onConnection(connected);
    } catch {
      // Suppress handler errors
    }
  }
}

function notifyDelta(delta: { taskId: string; text: string }) {
  for (const handler of subscribers) {
    try {
      handler.onDelta?.(delta);
    } catch {
      // Suppress handler errors
    }
  }
}

/** How long a burst of events waits so that it shares one reload. */
export const REFRESH_COALESCE_MS = 150;

/**
 * Runs `run` once per burst: calls within `waitMs` share one run, and calls while a run is in flight cause exactly one
 * more run after it, so no change is missed and a burst of events never becomes a burst of reloads.
 */
export function coalesced(run: () => Promise<void>, waitMs = REFRESH_COALESCE_MS): () => void {
  let pending: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;
  const fire = async () => {
    pending = undefined;
    running = true;
    try {
      await run();
    } catch {
      // The caller reports its own errors; a failed reload must not stop the next one.
    } finally {
      running = false;
      if (again) {
        again = false;
        schedule();
      }
    }
  };
  const schedule = () => {
    if (running) {
      again = true;
      return;
    }
    if (pending === undefined) pending = setTimeout(() => void fire(), waitMs);
  };
  return schedule;
}

export function subscribeProductEvents(handlers: EventHandlers): () => void {
  subscribers.add(handlers);

  if (typeof EventSource === 'undefined') {
    return () => {
      subscribers.delete(handlers);
    };
  }

  // onopen fired once for the first subscriber; a later one would otherwise keep polling as if offline.
  if (sharedSource?.readyState === EventSource.OPEN) handlers.onConnection(true);

  if (!sharedSource) {
    lastSeq ??= 0;
    const url = lastSeq > 0 ? `/api/events?after=${lastSeq}` : '/api/events';
    sharedSource = new EventSource(url);

    sharedSource.onopen = () => {
      notifyConnection(true);
    };

    sharedSource.onerror = () => {
      notifyConnection(false);
    };

    sharedSource.addEventListener('events', (e: MessageEvent<string>) => {
      try {
        const events = JSON.parse(e.data) as ProductEvent[];
        if (Array.isArray(events) && events.length > 0) {
          lastSeq = events[events.length - 1].seq;
          notifyEvents(events);
        }
      } catch {
        // Suppress parse errors
      }
    });

    sharedSource.addEventListener('delta', (e: MessageEvent<string>) => {
      try {
        const delta = JSON.parse(e.data) as { taskId: string; text: string };
        if (
          delta &&
          typeof delta.taskId === 'string' &&
          typeof delta.text === 'string'
        ) {
          notifyDelta(delta);
        }
      } catch {
        // Suppress parse errors
      }
    });

    sharedSource.addEventListener('reset', (e: MessageEvent<string>) => {
      try {
        const data = JSON.parse(e.data) as { latest: number };
        if (typeof data.latest === 'number') {
          lastSeq = data.latest;
          notifyReset();
        }
      } catch {
        // Suppress parse errors
      }
    });
  }

  return () => {
    subscribers.delete(handlers);
    if (subscribers.size === 0 && sharedSource) {
      sharedSource.close();
      sharedSource = null;
      notifyConnection(false);
    }
  };
}
