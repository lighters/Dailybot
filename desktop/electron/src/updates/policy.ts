import type { Outcome, UpdateResult } from './state';
import { RELEASE_NAME, RELEASE_OWNER } from '../../../../src/contracts/release';

const BULLET = '· ';
const TITLE_SEPARATOR = '：';
const CHANGES_LINK_LABEL = '完整更新记录：';
// Only the repository's own pages open from the prompt: the release body is not covered by the update signature.
const NOTES_PROTOCOL = 'https:';
const NOTES_HOST = 'github.com';
const NOTES_PATH_PREFIX = `/${RELEASE_OWNER}/${RELEASE_NAME}/`;
const PARAGRAPH = '\n\n';
const PROMPT_VERSION_PREFIX = 'Dailybot ';
const PROMPT_VERSION_SUFFIX = ' 已发布，可以立即更新。';
const ACTIVE_PREFIX = '正在运行的 ';
const ACTIVE_SUFFIX = ' 个任务会在重启后从原处继续。';
const PREVIOUSLY_FAILED = '这个版本上次更新失败并已回退。可以再试一次；如果仍然失败，会再次回退到当前版本。';
const UPDATED_LINE_PREFIX = '已更新到 ';
const FAILED_LINE_PREFIX = '更新到 ';
const ROLLED_BACK_LINE_SUFFIX = ' 失败，已回退';
const APPLY_FAILED_LINE_SUFFIX = ' 失败，点此重试';
const INCOMPLETE_LINE = '回退未完成，见 Dailybot 窗口';

/** What a found update leads to, given the version whose update was last rolled back. */
export type Offer = 'prompt' | 'retry' | 'skip';

/** Only a deliberate manual check offers a version that already failed; automatic checks stay quiet. */
export function offer(version: string, failedVersion: string | null, manual: boolean): Offer {
  if (failedVersion !== version) return 'prompt';
  return manual ? 'retry' : 'skip';
}

/** A result's menu status, kept through automatic checks that find nothing new. */
export interface KeptLine {
  text: string;
  /** The line offers "点此重试"; it is only clickable while the found update holds `version`. */
  retry: boolean;
  version: string;
}

export type KeptLineUse = { kind: 'drop' } | { kind: 'show'; backsRetry: boolean };

/**
 * The first automatic check runs seconds after start; it must not wipe the result line before anyone looks.
 * A manual check, a newly offered update and an access problem replace it.
 * `found.skipped` says the found version is skipped as failed before.
 */
export function keptLineUse(
  kept: KeptLine,
  found: { version: string; skipped: boolean } | null,
  manual: boolean,
  accessProblem: boolean,
): KeptLineUse {
  if (manual || accessProblem) return { kind: 'drop' };
  if (found === null) return { kind: 'show', backsRetry: false };
  if (!found.skipped) return { kind: 'drop' };
  return { kind: 'show', backsRetry: kept.retry && kept.version === found.version };
}

/** The menu's short form of a result, and whether clicking it reopens the update prompt. */
export function resultLine(result: UpdateResult): { text: string; retry: boolean } {
  const lines: Record<Outcome, { text: string; retry: boolean }> = {
    Updated: { text: `${UPDATED_LINE_PREFIX}${result.version}`, retry: false },
    RolledBack: { text: `${FAILED_LINE_PREFIX}${result.version}${ROLLED_BACK_LINE_SUFFIX}`, retry: false },
    RollbackIncomplete: { text: INCOMPLETE_LINE, retry: false },
    ApplyFailed: { text: `${FAILED_LINE_PREFIX}${result.version}${APPLY_FAILED_LINE_SUFFIX}`, retry: true },
  };
  return lines[result.outcome];
}

/** Where a failed apply is shown, so the user sees it once. */
export type FailureDisplay = 'window' | 'resultDialog' | 'errorDialog';

export function failureDisplay(windowVisible: boolean, recorded: boolean): FailureDisplay {
  if (windowVisible) return 'window';
  return recorded ? 'resultDialog' : 'errorDialog';
}

export interface Highlight {
  title: string;
  summary: string;
}

/**
 * Reads the plain-text notes `scripts/release/notes.ts` writes: "· 标题：说明" lines and the changes link.
 * Lines in any other shape (older releases listed commit subjects) are left out rather than shown raw.
 */
export function readNotes(body: string | null): { highlights: Highlight[]; changesUrl: string | null } {
  const highlights: Highlight[] = [];
  let changesUrl: string | null = null;
  for (const raw of (body ?? '').split('\n')) {
    const line = raw.trim();
    if (line.startsWith(BULLET)) {
      const item = line.slice(BULLET.length);
      const at = item.indexOf(TITLE_SEPARATOR);
      const title = at < 0 ? item : item.slice(0, at);
      const summary = at < 0 ? '' : item.slice(at + TITLE_SEPARATOR.length);
      highlights.push({ title: title.trim(), summary: summary.trim() });
    } else if (line.startsWith(CHANGES_LINK_LABEL)) {
      changesUrl = ownPage(line.slice(CHANGES_LINK_LABEL.length).trim());
    }
  }
  return { highlights, changesUrl };
}

/** The parsed path has its dot segments resolved, so `/lighters/Dailybot/../../x` is judged as `/x`. */
export function ownPage(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const own =
    parsed.protocol === NOTES_PROTOCOL &&
    parsed.host === NOTES_HOST &&
    parsed.pathname.startsWith(NOTES_PATH_PREFIX) &&
    parsed.search === '' &&
    parsed.hash === '';
  return own ? parsed.toString() : null;
}

export interface PromptInfo {
  version: string;
  current: string;
  highlights: Highlight[];
  changesUrl: string | null;
  /** Only a positive count from the host; an old host reports none and zero from it is no promise. */
  activeTasks: number | null;
  failedBefore: boolean;
}

export function promptInfo(
  version: string,
  current: string,
  notes: string | null,
  activeTasks: number | null,
  failedBefore: boolean,
): PromptInfo {
  const { highlights, changesUrl } = readNotes(notes);
  return {
    version,
    current,
    highlights,
    changesUrl,
    activeTasks: activeTasks !== null && activeTasks > 0 ? activeTasks : null,
    failedBefore,
  };
}

/** The native dialog text used when the prompt window cannot be opened. */
export function promptMessage(info: PromptInfo, notes: string | null): string {
  let message = `${PROMPT_VERSION_PREFIX}${info.version}${PROMPT_VERSION_SUFFIX}`;
  if (info.failedBefore) message += `${PARAGRAPH}${PREVIOUSLY_FAILED}`;
  const trimmed = notes?.trim() ?? '';
  if (trimmed !== '') message += `${PARAGRAPH}${trimmed}`;
  if (info.activeTasks !== null && info.activeTasks > 0) {
    message += `${PARAGRAPH}${ACTIVE_PREFIX}${info.activeTasks}${ACTIVE_SUFFIX}`;
  }
  return message;
}
