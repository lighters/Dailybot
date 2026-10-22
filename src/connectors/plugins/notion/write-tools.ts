import { Type } from '@earendil-works/pi-ai';
import {
  asRecord,
  asString,
  ConnectorError,
  markerComment,
  type ConnectorHttp,
  type ConnectorReceipt,
  type ConnectorWriteTool,
} from '../../framework/contract.js';
import { blockChildren, notionId, PAGE_PARAMETER, plainText, webUrl } from './shared.js';

const TITLE_CHARACTERS = 200;
const BODY_CHARACTERS = 20_000;
/** Notion's limit for one rich text item, in UTF-16 units. */
const RICH_TEXT_CHARACTERS = 2000;
/** Notion takes at most 100 blocks per request; the last one carries the marker. */
const BODY_BLOCKS = 99;
/** Pages of 100 blocks a read-back walks before giving up on proving anything. */
const RECONCILE_PAGES = 10;
/** Sub pages created since the send whose content a read-back opens. */
const RECONCILE_CANDIDATES = 10;
// Notion stamps created_time with its own clock, rounded to the minute; widening the window keeps the write in view.
const CLOCK_SKEW_MS = 5 * 60_000;

const BODY = Type.String({ minLength: 1, maxLength: BODY_CHARACTERS, description: '正文，纯文字；空行分段' });

function paragraph(text: string) {
  // Notion counts UTF-16 units; whole code points are kept together so an emoji is never cut in half.
  const parts: string[] = [];
  let current = '';
  for (const character of text) {
    if (current.length + character.length > RICH_TEXT_CHARACTERS) {
      parts.push(current);
      current = '';
    }
    current += character;
  }
  if (current) parts.push(current);
  return {
    object: 'block',
    type: 'paragraph',
    paragraph: { rich_text: parts.map(content => ({ type: 'text', text: { content } })) },
  };
}

/**
 * Blank lines split paragraphs; past the block limit the rest joins the last one. The marker goes last as its own
 * paragraph: Notion shows it as a plain line, there is no hidden comment to put it in.
 */
function blocks(body: string, marker: string) {
  const paragraphs = body.split(/\n\s*\n/u).map(part => part.trim()).filter(Boolean);
  const kept = paragraphs.slice(0, BODY_BLOCKS);
  if (paragraphs.length > BODY_BLOCKS) kept[BODY_BLOCKS - 1] = paragraphs.slice(BODY_BLOCKS - 1).join('\n\n');
  return [...kept.map(paragraph), paragraph(markerComment(marker))];
}

function hasMarker(value: unknown, marker: string): boolean {
  const block = asRecord(value);
  return plainText(asRecord(block[asString(block.type)]).rich_text).includes(markerComment(marker));
}

// The write landed but the answer is unreadable: only a read-back can tell what was created.
function receipt(id: string, url: string): ConnectorReceipt {
  if (!id || !url) throw new ConnectorError('uncertain', '已发送，但没有收到可用的回执，需要核对');
  return { id, url };
}

type Walk = { found: unknown } | { ended: true; seen: unknown[] } | undefined;

/** Reads a block's children to the end, stopping at the first that matches; undefined past the cap. */
async function walkChildren(http: ConnectorHttp, id: string, match: (value: unknown) => boolean): Promise<Walk> {
  const seen: unknown[] = [];
  let cursor: string | undefined;
  for (let round = 0; round < RECONCILE_PAGES; round += 1) {
    const batch = await blockChildren(http, id, cursor);
    const found = batch.results.find(match);
    if (found !== undefined) return { found };
    seen.push(...batch.results);
    cursor = batch.next;
    if (!cursor) return { ended: true, seen };
  }
  return undefined;
}

function preview(page: string, title: string, body: string) {
  return { target: `Notion 页面 ${page}`, title, body };
}

const createPageParameters = Type.Object({
  page: PAGE_PARAMETER,
  title: Type.String({ minLength: 1, maxLength: TITLE_CHARACTERS, description: '新页面的标题' }),
  body: BODY,
});

const createPage: ConnectorWriteTool<typeof createPageParameters> = {
  name: 'notion_create_page',
  label: '新建 Notion 子页面',
  description: '在已授权页面下新建一个子页面，写入标题和文字段落。先生成确认卡，用户确认后才发送。',
  effect: 'external_send',
  editable: 'body',
  parameters: createPageParameters,
  preview(args) {
    return preview(args.page, `新建子页面：${args.title}`, args.body);
  },
  async send(args, { http, repo, marker }) {
    const body = {
      parent: { type: 'page_id', page_id: notionId(repo) },
      properties: { title: { title: [{ type: 'text', text: { content: args.title } }] } },
      children: blocks(args.body, marker),
    };
    const page = asRecord(await http.sendJson('POST', '/pages', body));
    return receipt(asString(page.id), asString(page.url));
  },
  async reconcile(_args, { http, repo, marker, since }) {
    const sentAfter = Date.parse(since) - CLOCK_SKEW_MS;
    if (Number.isNaN(sentAfter)) return undefined;
    const walk = await walkChildren(http, repo, () => false);
    if (!walk || !('ended' in walk)) return undefined;
    const candidates = walk.seen.map(asRecord)
      .filter(entry => entry.type === 'child_page' && Date.parse(asString(entry.created_time)) >= sentAfter);
    if (candidates.length > RECONCILE_CANDIDATES) return undefined;
    for (const candidate of candidates) {
      const id = asString(candidate.id);
      // A created page holds at most 100 blocks, so its first page of children includes the marker.
      const content = await blockChildren(http, id);
      if (content.results.some(value => hasMarker(value, marker))) return receipt(id, webUrl(id));
    }
    return 'absent';
  },
};

const appendParameters = Type.Object({ page: PAGE_PARAMETER, body: BODY });

const appendText: ConnectorWriteTool<typeof appendParameters> = {
  name: 'notion_append_text',
  label: '在 Notion 页面追加文字',
  description: '在已授权页面的末尾追加文字段落。先生成确认卡，用户确认后才发送。',
  effect: 'external_send',
  editable: 'body',
  parameters: appendParameters,
  preview(args) {
    return preview(args.page, '在页面末尾追加文字', args.body);
  },
  async send(args, { http, repo, marker }) {
    const page = notionId(repo);
    const reply = asRecord(await http.sendJson('PATCH', `/blocks/${page}/children`, { children: blocks(args.body, marker) }));
    const first = Array.isArray(reply.results) ? asString(asRecord(reply.results[0]).id) : '';
    return receipt(first, first ? webUrl(page) : '');
  },
  async reconcile(_args, { http, repo, marker }) {
    // Appends land at the end, so reading the page to its end shows whether the marker is there.
    const walk = await walkChildren(http, repo, value => hasMarker(value, marker));
    if (!walk) return undefined;
    if ('found' in walk) return receipt(asString(asRecord(walk.found).id), webUrl(notionId(repo)));
    return 'absent';
  },
};

export const notionWriteTools: readonly ConnectorWriteTool[] = [createPage, appendText];
