// Delivers plan results from the local host as system notifications, ported from the removed Tauri shell's notifications.rs.
// The host keeps the facts (pending, sent, failed, seen); this side reports, claims, shows and answers. The host hands
// a claim out once, so a crash between showing and answering can lose the answer but never repeats a notification.
import type { HealthSummary } from './host';

const POLL_INTERVAL_MS = 5_000;
const REQUEST_TIMEOUT_MS = 5_000;
const LOOPBACK = '127.0.0.1';
const CLIENT_PATH = '/api/notifications/client';
const CLAIM_PATH = '/api/notifications/claim';
const ACK_PATH = '/api/notifications/ack';
const SYSTEM_ERROR = 'system-error';
// The error itself is not logged: it may carry the host URL or notification text.
const ROUND_FAILED_LOG = 'a notification round stopped with an unexpected error';

/** Electron cannot read the macOS notification permission, so a packaged shell reports `unknown`. */
export type ShellPermission = 'unknown' | 'unsupported';

/** One notification to show; a summary stands for several records (`ids`). */
export interface ClaimItem {
  id: string;
  ids: string[];
  title: string;
  body: string;
  botId: string | null;
}

/** `noAnswer`: the system gave no reply within the notifier's wait; the host marks the claim unknown. */
export type Delivery = 'sent' | 'failed' | 'noAnswer';

export interface Notifier {
  show(item: ClaimItem, onClick: (botId: string | null) => void): Promise<Delivery>;
}

export interface NotificationDeps {
  permission: ShellPermission;
  notifier: Notifier;
  onClick(botId: string | null): void;
  probe(port: number, instance: string | null): Promise<HealthSummary | null>;
  log(line: string): void;
  /** Replaces the real wait between rounds. */
  sleep?(ms: number): Promise<void>;
}

export function nextStep(pending: number, permission: ShellPermission): 'wait' | 'deliver' {
  return pending === 0 || permission === 'unsupported' ? 'wait' : 'deliver';
}

export function ackBody(item: ClaimItem, delivery: Exclude<Delivery, 'noAnswer'>): string {
  if (delivery === 'sent') return JSON.stringify({ ids: item.ids, result: 'sent' });
  return JSON.stringify({ ids: item.ids, result: 'failed', reason: SYSTEM_ERROR });
}

/** The page opens the chat itself when its hash changes; the host page gets no IPC. */
export function openChatScript(botId: string): string | null {
  if (botId === '') return null;
  return `location.hash = '#open/' + encodeURIComponent(${JSON.stringify(botId)})`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(entry => typeof entry === 'string');
}

function parsePending(body: unknown): number | null {
  return isRecord(body) && typeof body.pending === 'number' ? body.pending : null;
}

function parseItem(value: unknown): ClaimItem | null {
  if (!isRecord(value)) return null;
  const { id, ids, title, body, botId } = value;
  if (typeof id !== 'string' || !isStringArray(ids) || typeof title !== 'string' || typeof body !== 'string') return null;
  if (botId !== undefined && botId !== null && typeof botId !== 'string') return null;
  return { id, ids, title, body, botId: botId ?? null };
}

function parseClaim(body: unknown): ClaimItem[] | null {
  if (!isRecord(body) || !Array.isArray(body.items)) return null;
  const items: ClaimItem[] = [];
  for (const entry of body.items) {
    const item = parseItem(entry);
    if (!item) return null;
    items.push(item);
  }
  return items;
}

/** Any connection or status problem counts as "no answer"; the next round tries again. Only a 200 has a body. */
async function call(port: number, method: string, path: string, body: string, fetchImpl: typeof fetch): Promise<unknown> {
  try {
    const response = await fetchImpl(`http://${LOOPBACK}:${port}${path}`, {
      method,
      headers: { Origin: `http://${LOOPBACK}:${port}`, 'Content-Type': 'application/json' },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.status !== 200) return undefined;
    return await response.json();
  } catch {
    return undefined;
  }
}

export async function deliverRound(
  port: number,
  permission: ShellPermission,
  notifier: Notifier,
  onClick: (botId: string | null) => void,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const report = await call(port, 'PUT', CLIENT_PATH, JSON.stringify({ permission }), fetchImpl);
  const pending = parsePending(report);
  if (pending === null || nextStep(pending, permission) === 'wait') return;
  const items = parseClaim(await call(port, 'POST', CLAIM_PATH, '{}', fetchImpl));
  if (!items) return;
  for (const item of items) {
    const delivery = await notifier.show(item, onClick);
    if (delivery === 'noAnswer') continue;
    await call(port, 'POST', ACK_PATH, ackBody(item, delivery), fetchImpl);
  }
}

let started = false;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Starts delivering once the host is up; at most once per process. Each round first checks that the host on the
 * port is still this install's, so another macOS user's notifications are never claimed or shown here.
 */
export function startNotifications(port: number, instance: string | null, deps: NotificationDeps): void {
  if (started) return;
  started = true;
  const wait = deps.sleep ?? sleep;
  void (async () => {
    for (;;) {
      // One failed round must not end delivery for the rest of the run.
      try {
        if (await deps.probe(port, instance)) await deliverRound(port, deps.permission, deps.notifier, deps.onClick);
      } catch {
        deps.log(ROUND_FAILED_LOG);
      }
      await wait(POLL_INTERVAL_MS);
    }
  })();
}
