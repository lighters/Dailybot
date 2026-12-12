import type { TaskRecord } from '../../src/contracts/domain';
import type { ProductEvent } from '../../src/contracts/events';

type VisibleTask = Pick<TaskRecord, 'taskId' | 'status' | 'messageRecalledAt' | 'cancellationPending'>;
type Deltas = Record<string, string>;

/** An SSE success can precede the chat read that replaces the streaming bubble. Never persist a preview. */
export class ChatStreams {
  private text = new Map<string, string>();
  private published: Deltas = {};
  private visible = new Map<string, 'active' | 'closed'>();
  private waiting = new Map<string, ReturnType<typeof setTimeout>>();
  private connected = true;

  constructor(private readonly show: (text: Deltas) => void) {}

  delta({ taskId, text }: { taskId: string; text: string }) {
    // The host can send a running task's text before the first chat read, including on reconnect.
    if (!this.connected || this.visible.get(taskId) === 'closed' || this.text.get(taskId) === text) return;
    this.text.set(taskId, text);
    if (this.visible.has(taskId)) this.publish();
  }

  /** The stream covers every assistant. Keep each preview for a possible switch, but render only the open chat's. */
  private publish() {
    const entries = [...this.text].filter(([id]) => this.visible.has(id));
    if (entries.length === Object.keys(this.published).length && entries.every(([id, text]) => this.published[id] === text)) return;
    this.published = Object.fromEntries(entries);
    this.show(this.published);
  }

  private drop(id: string) {
    if (!this.text.delete(id)) return;
    clearTimeout(this.waiting.get(id));
    this.waiting.delete(id);
    if (Object.hasOwn(this.published, id)) this.publish();
  }

  /** A late running snapshot must neither retire a published preview nor reopen its stream. */
  showing(tasks: readonly VisibleTask[]) {
    const next = new Map<string, 'active' | 'closed'>();
    for (const { taskId, status, messageRecalledAt, cancellationPending } of tasks) {
      const active = (status === 'running' || status === 'queued') && !messageRecalledAt && !cancellationPending;
      next.set(taskId, active ? this.visible.get(taskId) ?? 'active' : 'closed');
      if (!active) this.drop(taskId);
    }
    for (const id of this.waiting.keys()) if (!next.has(id)) this.drop(id);
    this.visible = next;
    this.publish();
  }

  events(events: readonly ProductEvent[], selected: string) {
    // The task and its saved assistant message are committed together. A quiet completion has no replacement.
    const replies = new Set(events.filter(e =>
      e.type === 'message.created' && e.botId === selected && e.data?.role === 'assistant'
    ).map(e => e.taskId));
    for (const { taskId, botId, type, data } of events) {
      if (!taskId) continue;
      const success = type === 'task.updated' && data?.status === 'succeeded';
      const failed = type === 'task.updated' && (data?.status === 'cancelled' || data?.status === 'failed');
      if (!success && !failed && type !== 'message.recalled') continue;
      const shown = this.visible.get(taskId);
      if (shown || botId === selected) this.visible.set(taskId, 'closed');
      if (success && this.waiting.has(taskId)) continue;
      if (success && shown === 'active' && botId === selected && replies.has(taskId) && this.text.get(taskId)) {
        // Bound the handoff even when a chat request stalls while SSE remains connected.
        this.waiting.set(taskId, setTimeout(() => this.drop(taskId), 5_000));
      } else this.drop(taskId);
    }
  }

  discardWaiting() {
    for (const id of this.waiting.keys()) this.drop(id);
  }

  connection(connected: boolean) {
    this.connected = connected;
    if (!connected) this.clear();
  }

  private clear() {
    for (const timer of this.waiting.values()) clearTimeout(timer);
    this.waiting.clear();
    this.text.clear();
    this.publish();
  }

  reset() {
    this.visible.clear();
    this.clear();
  }
}
