import {
  asRecord,
  ConnectorError,
  type ConnectorImap,
  type MailCursor,
  type MailHeaders,
  type MailPollInput,
  type MailPollResult,
  type PolledMail,
} from '../../framework/contract.js';
import { encodeMailboxName } from './encoding.js';
import { quoted } from './protocol.js';
import { fetched, header, headerItem, joinedHeader, parseHeaders, readMessage, searchedUids } from './read-tools.js';

const NO_UIDVALIDITY = '邮箱服务器没有给出这个文件夹的 UIDVALIDITY，无法判断哪些是新邮件';
/** Where the server says it delivered the mail: Bcc, forwarding rules and mailing lists leave To/Cc without the user. */
const DELIVERY_HEADERS = ['delivered-to', 'x-original-to'];
const HEADERS = `FROM TO CC SUBJECT DATE ${DELIVERY_HEADERS.join(' ').toUpperCase()}`;

/** `* OK [UIDVALIDITY 3]` and the like: status codes the response parser skips as text. */
function statusCode(raw: Buffer, name: string): number | undefined {
  const match = new RegExp(`\\[${name} (\\d+)\\]`, 'iu').exec(raw.toString('latin1'));
  const value = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** EXAMINE is the read-only SELECT: flags never change, so nothing becomes read. */
async function examined(imap: ConnectorImap, mailbox: string): Promise<{ uidValidity: number; uidNext?: number }> {
  const raw = await imap.command(['EXAMINE ', quoted(encodeMailboxName(mailbox))]);
  const uidValidity = statusCode(raw, 'UIDVALIDITY');
  if (!uidValidity) throw new ConnectorError('unavailable', NO_UIDVALIDITY);
  return { uidValidity, uidNext: statusCode(raw, 'UIDNEXT') };
}

async function allUids(imap: ConnectorImap): Promise<number[]> {
  return searchedUids(await imap.command(['UID SEARCH ALL'])).sort((a, b) => a - b);
}

async function headersOf(imap: ConnectorImap, uids: readonly number[]): Promise<MailHeaders[]> {
  if (!uids.length) return [];
  const raw = await imap.command([`UID FETCH ${uids.join(',')} (UID BODY.PEEK[HEADER.FIELDS (${HEADERS})])`]);
  return fetched(raw)
    .map(items => {
      const block = headerItem(items);
      const fields = parseHeaders(block);
      const cc = header(fields, 'cc');
      const deliveredTo = joinedHeader(block, DELIVERY_HEADERS);
      return {
        uid: Number(items.get('UID')),
        from: header(fields, 'from'),
        to: header(fields, 'to'),
        ...(cc ? { cc } : {}),
        ...(deliveredTo ? { deliveredTo } : {}),
        subject: header(fields, 'subject'),
        date: header(fields, 'date'),
      };
    })
    .filter(mail => uids.includes(mail.uid))
    .sort((a, b) => a.uid - b.uid);
}

async function body(imap: ConnectorImap, mailbox: string, mail: MailHeaders): Promise<PolledMail> {
  const result = await readMessage.execute({ mailbox, uid: mail.uid }, { imap, repo: mailbox });
  const text = asRecord(result.items[0]).body;
  return { ...mail, body: typeof text === 'string' ? text : '', truncated: result.truncated };
}

/** New mail since the cursor; a first look or a rebuilt folder only sets the cursor, so old mail never runs a plan. */
export async function pollMail(imap: ConnectorImap, input: MailPollInput): Promise<MailPollResult> {
  const folder = await examined(imap, input.mailbox);
  const nothing = { matchedUids: [], mails: [], unscanned: 0 };
  if (!input.cursor || input.cursor.uidValidity !== folder.uidValidity) {
    const uidNext = folder.uidNext ?? ((await allUids(imap)).at(-1) ?? 0) + 1;
    return { ...nothing, cursor: { uidValidity: folder.uidValidity, uidNext }, reset: input.cursor !== undefined };
  }
  const from = input.cursor.uidNext;
  if (folder.uidNext !== undefined && folder.uidNext <= from) return { ...nothing, cursor: input.cursor, reset: false };
  // `n:*` always names the last message, even one below n, so the range is checked again here.
  const raw = await imap.command([`UID SEARCH UID ${from}:*`]);
  const fresh = searchedUids(raw).filter(uid => uid >= from).sort((a, b) => a - b);
  const scanned = fresh.slice(0, input.scanLimit);
  // Mail past the scan limit stays above the cursor, so the next check reads it.
  const cursor: MailCursor = {
    uidValidity: folder.uidValidity,
    uidNext: scanned.length < fresh.length
      ? (scanned.at(-1) ?? from) + 1
      : Math.max(from, folder.uidNext ?? 0, (fresh.at(-1) ?? 0) + 1),
  };
  const matching = (await headersOf(imap, scanned)).filter(mail => input.matches(mail));
  const mails: PolledMail[] = [];
  for (const mail of matching.slice(0, input.maxMessages)) mails.push(await body(imap, input.mailbox, mail));
  return { cursor, reset: false, matchedUids: matching.map(mail => mail.uid), mails, unscanned: fresh.length - scanned.length };
}

export async function recentMail(imap: ConnectorImap, mailbox: string, count: number): Promise<MailHeaders[]> {
  await examined(imap, mailbox);
  const latest = (await allUids(imap)).slice(-count);
  return (await headersOf(imap, latest)).reverse();
}
