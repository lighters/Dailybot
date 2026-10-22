import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  asArray,
  asRecord,
  asString,
  CONNECTOR_LIST_LIMIT,
  RESOURCE_PARAMETERS,
  resourceFits,
  resourceParameter,
  type ConnectorProcess,
} from '../src/connectors/framework/contract.js';
import { createConnectorProcess } from '../src/connectors/framework/process.js';
import { wecomCliPlugin } from '../src/connectors/plugins/wecom/cli.js';
import { WECOM_CONTACT_LIMIT, WECOM_NOTE_CHARACTERS, WECOM_NOTE_LIMIT } from '../src/connectors/plugins/wecom/account-tools.js';
import { WECOM_FIELD_CHARACTERS } from '../src/connectors/plugins/wecom/shared.js';

const FAKE_CLI = fileURLToPath(new URL('./fixtures/wecom/fake-wecom-cli.mjs', import.meta.url));
const ACCOUNT = 'account:me';
const WINDOW = { begin_time: '2026-10-22 00:00:00', end_time: '2026-10-23 23:59:59' };

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-wecom-account-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function program(): ConnectorProcess {
  const env = { PATH: process.env.PATH ?? '', HOME: dir, WECOM_CLI_CONFIG_DIR: dir };
  return createConnectorProcess({ command: FAKE_CLI, cwd: dir, env });
}

async function scenario(value: Record<string, unknown>) {
  await writeFile(join(dir, 'scenario.json'), JSON.stringify(value));
}

async function calls(): Promise<{ command: string; body?: Record<string, unknown> }[]> {
  const text = await readFile(join(dir, 'calls.jsonl'), 'utf8').catch(() => '');
  return text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
}

function tool(name: string) {
  const found = wecomCliPlugin.readTools.find(t => t.name === name);
  if (!found) throw new Error(`missing ${name}`);
  return found;
}

const context = () => ({ process: program(), repo: ACCOUNT });

describe('account resource kind', () => {
  it('names the account with an `account` argument, and only an account: id fits an account tool', () => {
    expect(RESOURCE_PARAMETERS.account).toBe('account');
    const meetings = tool('wecom_list_meetings');
    expect(resourceParameter(wecomCliPlugin, meetings)).toBe('account');
    expect(resourceFits(wecomCliPlugin, meetings, ACCOUNT)).toBe(true);
    expect(resourceFits(wecomCliPlugin, meetings, 'mailbox:me')).toBe(false);
    expect(resourceFits(wecomCliPlugin, tool('wecom_search_mail'), ACCOUNT)).toBe(false);
  });

  it('lists the account as one resource beside the chats, mailbox and pages', async () => {
    const { items } = await wecomCliPlugin.listResources(program(), 1);
    expect(items.filter(item => item.id.startsWith('account:'))).toEqual([
      { id: ACCOUNT, name: '我的会议、日程与通讯录', private: true, url: '' },
    ]);
  });
});

describe('WeCom meetings, calendar and contacts', () => {
  it('lists meetings I created or joined in a time window, without links', async () => {
    const result = await tool('wecom_list_meetings').execute({ account: ACCOUNT, ...WINDOW }, context());
    expect(result.items).toEqual([
      expect.objectContaining({ meeting_id: 'mt1', subject: '周会', role: '我创建的', attendee_count: 6 }),
      expect.objectContaining({ meeting_id: 'mt2', subject: '评审', role: '我参加的', creator_name: '李四' }),
    ]);
    expect((await calls()).at(-1)).toMatchObject({ command: 'meeting list', body: { ...WINDOW, limit: 20 } });
  });

  it('a time window must be given in full, and before the CLI runs', async () => {
    const error = await tool('wecom_list_meetings')
      .execute({ account: ACCOUNT, begin_time: WINDOW.begin_time }, context())
      .catch(e => e);
    expect(error).toMatchObject({ kind: 'invalid' });
    expect(await calls()).toEqual([]);
  });

  it('reads meeting details with notes only when allowed, and never the record or note links', async () => {
    const result = await tool('wecom_get_meetings').execute({ account: ACCOUNT, meeting_ids: ['mt1'] }, context());
    expect((await calls()).at(-1)?.body).toEqual({ meeting_ids: [{ meeting_id: 'mt1' }] });
    const [meeting] = result.items.map(asRecord);
    expect(meeting).toMatchObject({ subject: '周会', status: 'end', attendees: ['zhangsan(张三)'] });
    expect(meeting.notes).toEqual([{ note: '决定周五发布', todo: '张三准备发布说明' }]);
    expect(JSON.stringify(result)).not.toContain('meeting.example');

    const locked = { subject: '周会', has_note_permission: false, notes: [{ note_content: '秘' }] };
    await scenario({ responses: { 'meeting get': { meetings: [locked] } } });
    const hidden = await tool('wecom_get_meetings').execute({ account: ACCOUNT, meeting_ids: ['mt1'] }, context());
    expect(JSON.stringify(hidden.items)).not.toContain('秘');
  });

  it('lists and reads calendar schedules', async () => {
    const listed = await tool('wecom_list_schedules').execute({ account: ACCOUNT, ...WINDOW }, context());
    expect(listed.items).toEqual([expect.objectContaining({
      schedule_id: 's1', subject: '站会', location: '3 楼', attendees: ['zhangsan(张三)'],
    })]);
    expect((await calls()).at(-1)).toMatchObject({ command: 'calendar schedules list', body: WINDOW });
    const read = await tool('wecom_get_schedules').execute({ account: ACCOUNT, schedule_ids: ['s1'] }, context());
    expect(read.items).toEqual([expect.objectContaining({ subject: '站会', description: '同步进度' })]);
  });

  it('searches contacts by name only, never asks for the full list, and returns no ids or emails', async () => {
    const result = await tool('wecom_search_contacts').execute({ account: ACCOUNT, keywords: ['张三'] }, context());
    expect((await calls()).at(-1)).toMatchObject({ command: 'contact users search', body: { keywords: ['张三'] } });
    expect(asRecord((await calls()).at(-1)?.body).search_mode).toBeUndefined();
    expect(result.items).toEqual([{ name: '张三', alias: 'San', position: '负责人', departments: ['研发部/平台组'] }]);
  });

  it('caps contacts and marks a limited answer as truncated', async () => {
    const users = Array.from({ length: WECOM_CONTACT_LIMIT + 5 }, (_, i) => ({ name: `张${i}` }));
    await scenario({ responses: { 'contact users search': { users, hint: '部分结果' } } });
    const result = await tool('wecom_search_contacts').execute({ account: ACCOUNT, keywords: ['张'] }, context());
    expect(result.items).toHaveLength(WECOM_CONTACT_LIMIT);
    expect(result.truncated).toBe(true);
  });

  it('passes ids back whole, and caps meeting notes in number and length', async () => {
    const longId = `mt${'x'.repeat(WECOM_FIELD_CHARACTERS + 10)}`;
    const notes = Array.from({ length: WECOM_NOTE_LIMIT + 2 }, () => ({ note_content: '纪'.repeat(WECOM_NOTE_CHARACTERS + 5) }));
    await scenario({
      responses: {
        'meeting list': { created_meetings: [{ meeting_id: longId, subject: '周会' }] },
        'meeting get': { meetings: [{ subject: '周会', has_note_permission: true, notes }] },
      },
    });
    const listed = await tool('wecom_list_meetings').execute({ account: ACCOUNT, ...WINDOW }, context());
    expect(asRecord(listed.items[0]).meeting_id).toBe(longId);
    const read = await tool('wecom_get_meetings').execute({ account: ACCOUNT, meeting_ids: ['mt1'] }, context());
    const kept = asArray(asRecord(read.items[0]).notes).map(asRecord);
    expect(kept).toHaveLength(WECOM_NOTE_LIMIT);
    expect(Array.from(asString(kept[0].note))).toHaveLength(WECOM_NOTE_CHARACTERS + 1);
    expect(read.truncated).toBe(true);
  });

  it('clips long fields and caps attendee lists', async () => {
    const long = '长'.repeat(WECOM_FIELD_CHARACTERS + 20);
    const attendees = Array.from({ length: CONNECTOR_LIST_LIMIT + 4 }, (_, i) => ({ name: `人${i}` }));
    await scenario({ responses: { 'calendar schedules list': { schedule_list: [{ subject: long, attendees }] } } });
    const result = await tool('wecom_list_schedules').execute({ account: ACCOUNT, ...WINDOW }, context());
    const [row] = result.items.map(asRecord);
    expect(Array.from(asString(row.subject))).toHaveLength(WECOM_FIELD_CHARACTERS + 1);
    expect(asArray(row.attendees)).toHaveLength(CONNECTOR_LIST_LIMIT);
    expect(row.attendee_total).toBe(CONNECTOR_LIST_LIMIT + 4);
  });
});
