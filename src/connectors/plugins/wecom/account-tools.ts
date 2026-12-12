import { Type, type TSchema } from '@earendil-works/pi-ai';
import {
  asArray,
  asNumber,
  asRecord,
  asString,
  clip,
  CONNECTOR_LIST_LIMIT,
  ConnectorError,
  type ConnectorProcess,
  type ConnectorReadTool,
  type ConnectorResource,
} from '../../framework/contract.js';
import { field, readCli, WECOM_FIELD_CHARACTERS, WECOM_TIME, wecomDataNote, wecomTime } from './shared.js';

/**
 * Account-wide data is granted per area, so an assistant can have the calendar without the directory. Commands and
 * fields follow the official wecom-cli skills (wecomcli-meeting, wecomcli-calendar, wecomcli-contact).
 */
const WECOM_ACCOUNT_RESOURCES = {
  meetings: { id: 'account:meetings', name: '我的会议（含纪要与待办）' },
  calendar: { id: 'account:calendar', name: '我的日程' },
  contacts: { id: 'account:contacts', name: '通讯录（按姓名查人）' },
} as const;
type Area = keyof typeof WECOM_ACCOUNT_RESOURCES;

/** meeting get and schedules get take at most 10 ids per call (wecomcli-meeting). */
const WECOM_DETAIL_IDS = 10;
/** People returned per contact search; the directory is searched by name, never listed. */
export const WECOM_CONTACT_LIMIT = 10;
/** Keywords per contact search, fewer than the CLI's 10 so one call cannot sweep the directory. */
export const WECOM_CONTACT_KEYWORDS = 3;
/** A Latin keyword shorter than this matches too many people. */
const LATIN_KEYWORD_MIN = 2;
/** The longest time window one list call covers. */
export const WECOM_WINDOW_DAYS = 31;
const DAY_MS = 86_400_000;
const DEPARTMENT_LIMIT = 5;
/** Smart notes per meeting (WeCom gives up to 10, one per room) and characters per note or to-do. */
export const WECOM_NOTE_LIMIT = 3;
export const WECOM_NOTE_CHARACTERS = 1000;
/** Meeting and schedule descriptions. */
export const WECOM_DESCRIPTION_CHARACTERS = 1000;
/** The whole meeting-details answer; meetings past it are left out and the result says so. */
export const WECOM_MEETING_RESULT_CHARACTERS = 20_000;
const DEFAULT_MEETING_LIMIT = 20;
const LATIN_ONLY = /^[A-Za-z]+$/u;
const DATA_NOTE = wecomDataNote('名称和标题');

const ACCOUNT = (area: Area) => Type.String({ description: `已授权的范围，固定为 ${WECOM_ACCOUNT_RESOURCES[area].id}` });
const TIME = (label: string) => wecomTime(label, `，与另一端成对给出，跨度不超过 ${WECOM_WINDOW_DAYS} 天`);
const IDS = (description: string) => Type.Array(Type.String({ minLength: 1, maxLength: WECOM_FIELD_CHARACTERS }), {
  minItems: 1,
  maxItems: WECOM_DETAIL_IDS,
  description,
});

/** Each tool reads one area; the framework only checks the `account:` prefix, so the exact id is checked here. */
function requireArea(repo: string, area: Area): void {
  if (repo !== WECOM_ACCOUNT_RESOURCES[area].id) {
    throw new ConnectorError('forbidden', `${WECOM_ACCOUNT_RESOURCES[area].name}没有授权给当前助手；请在助手详情 → 连接里勾选`);
  }
}

function moment(text: string | undefined): number | undefined {
  const parts = text ? WECOM_TIME.exec(text) : null;
  if (!parts) return undefined;
  const [year, month, day, hour, minute, second] = parts.slice(1).map(Number);
  const time = Date.UTC(year, month - 1, day, hour, minute, second);
  // Date.UTC rolls 2026-02-30 over to March; a date that does not exist is refused instead.
  return new Date(time).getUTCDate() === day ? time : undefined;
}

function window(args: { begin_time?: string; end_time?: string }) {
  const begin = moment(args.begin_time);
  const end = moment(args.end_time);
  if (begin === undefined || end === undefined || !args.begin_time || !args.end_time) {
    throw new ConnectorError('invalid', '请同时给出有效的开始时间和结束时间');
  }
  if (end <= begin) throw new ConnectorError('invalid', '结束时间应晚于开始时间');
  if (end - begin > WECOM_WINDOW_DAYS * DAY_MS) throw new ConnectorError('invalid', `时间跨度不能超过 ${WECOM_WINDOW_DAYS} 天`);
  return { begin_time: args.begin_time, end_time: args.end_time };
}

/** Attendee names, capped; the total says how many there were. */
function people(value: unknown) {
  const all = asArray(value).map(person => field(asRecord(person).name)).filter(Boolean);
  return { attendees: all.slice(0, CONNECTOR_LIST_LIMIT), ...(all.length > CONNECTOR_LIST_LIMIT ? { attendee_total: all.length } : {}) };
}

/** Host-only evidence: a capped attendee list or fewer details than distinct ids. An empty result stays empty. */
function coverage(items: readonly Record<string, unknown>[], ids?: readonly string[]) {
  const partial = items.some(item => item.attendee_total !== undefined)
    || (ids && items.length > 0 && items.length < new Set(ids).size);
  return partial ? { coverage: { partial: true } } : {};
}

function when(record: Record<string, unknown>) {
  return { begin_time: field(record.begin_time), end_time: field(record.end_time) };
}

/** Clips text and remembers whether anything was cut. */
function clipper() {
  let cut = false;
  return {
    text(value: unknown, limit: number): string {
      const [clipped, clippedNow] = clip(asString(value), limit);
      cut ||= clippedNow;
      return clipped;
    },
    get cut() {
      return cut;
    },
  };
}

const listMeetingsParameters = Type.Object({ account: ACCOUNT('meetings'), begin_time: TIME('开始时间'), end_time: TIME('结束时间') });

const listMeetings: ConnectorReadTool<typeof listMeetingsParameters, { process: ConnectorProcess }> = {
  name: 'wecom_list_meetings',
  label: '查看企业微信会议',
  description: `列出一段时间内我创建或参加的企业微信会议（主题、时间、地点、创建人），meeting_id 只用于 wecom_get_meetings。${DATA_NOTE}`,
  effect: 'read',
  resource: 'account',
  parameters: listMeetingsParameters,
  async execute(args, { process: program, repo }) {
    requireArea(repo, 'meetings');
    const data = await readCli(program, ['meeting', 'list'], { ...window(args), limit: DEFAULT_MEETING_LIMIT });
    const row = (role: string) => (value: unknown) => {
      const meeting = asRecord(value);
      return {
        // Ids are passed back to wecom_get_meetings, so they are never cut.
        meeting_id: asString(meeting.meeting_id),
        ...(asString(meeting.sub_meeting_id) ? { sub_meeting_id: asString(meeting.sub_meeting_id) } : {}),
        subject: field(meeting.subject),
        ...when(meeting),
        role,
        location: field(meeting.location),
        meeting_room: field(meeting.meeting_room),
        ...(field(meeting.creator_name) ? { creator_name: field(meeting.creator_name) } : {}),
        ...(asNumber(meeting.attendee_count) !== undefined ? { attendee_count: asNumber(meeting.attendee_count) } : {}),
      };
    };
    const all = [
      ...asArray(data.created_meetings).map(row('我创建的')),
      ...asArray(data.attended_meetings).map(row('我参加的')),
    ];
    const items = all.slice(0, CONNECTOR_LIST_LIMIT);
    return { items, urls: [], truncated: data.has_more === true || all.length > items.length };
  },
};

const getMeetingsParameters = Type.Object({ account: ACCOUNT('meetings'), meeting_ids: IDS('wecom_list_meetings 返回的 meeting_id') });

const getMeetings: ConnectorReadTool<typeof getMeetingsParameters, { process: ConnectorProcess }> = {
  name: 'wecom_get_meetings',
  label: '读取企业微信会议详情',
  description: `按 meeting_id 读取会议详情：参会人、状态、备注，以及有权限时的智能纪要与待办。${DATA_NOTE}`,
  effect: 'read',
  resource: 'account',
  parameters: getMeetingsParameters,
  async execute(args, { process: program, repo }) {
    requireArea(repo, 'meetings');
    const body = { meeting_ids: args.meeting_ids.map(meeting_id => ({ meeting_id })) };
    const data = await readCli(program, ['meeting', 'get'], body);
    const clips = clipper();
    let dropped = false;
    let size = 0;
    const items: Record<string, unknown>[] = [];
    // Recording and note links are left out: they open the content outside the grant's reach.
    for (const value of asArray(data.meetings).slice(0, WECOM_DETAIL_IDS)) {
      const meeting = asRecord(value);
      const allNotes = meeting.has_note_permission === true ? asArray(meeting.notes) : [];
      dropped ||= allNotes.length > WECOM_NOTE_LIMIT;
      const notes = allNotes.slice(0, WECOM_NOTE_LIMIT).map(note => ({
        note: clips.text(asRecord(note).note_content, WECOM_NOTE_CHARACTERS),
        todo: clips.text(asRecord(note).todo_content, WECOM_NOTE_CHARACTERS),
      }));
      const item = {
        subject: field(meeting.subject),
        ...when(meeting),
        status: field(meeting.meeting_status),
        location: field(meeting.location),
        meeting_room: field(meeting.meeting_room),
        description: clips.text(meeting.description, WECOM_DESCRIPTION_CHARACTERS),
        ...people(meeting.attendees),
        ...(notes.length ? { notes } : {}),
      };
      size += JSON.stringify(item).length;
      // The first meeting always fits; later ones stop at the cap so one call cannot flood the context.
      if (items.length && size > WECOM_MEETING_RESULT_CHARACTERS) {
        dropped = true;
        break;
      }
      items.push(item);
    }
    return { items, urls: [], truncated: dropped || clips.cut, ...coverage(items, args.meeting_ids) };
  },
};

function scheduleRow(value: unknown, clips?: ReturnType<typeof clipper>) {
  const schedule = asRecord(value);
  return {
    schedule_id: asString(schedule.schedule_id),
    subject: field(schedule.subject),
    ...when(schedule),
    is_all_day: schedule.is_all_day === true,
    location: field(schedule.location),
    creator_name: field(schedule.creator_name),
    ...people(schedule.attendees),
    ...(clips ? { description: clips.text(schedule.description, WECOM_DESCRIPTION_CHARACTERS) } : {}),
  };
}

const listSchedulesParameters = Type.Object({ account: ACCOUNT('calendar'), begin_time: TIME('开始时间'), end_time: TIME('结束时间') });

const listSchedules: ConnectorReadTool<typeof listSchedulesParameters, { process: ConnectorProcess }> = {
  name: 'wecom_list_schedules',
  label: '查看企业微信日程',
  description: [
    '列出一段时间内的企业微信日程（主题、时间、地点、参与人）；企业微信只返回当前时刻前后 30 天内的日程。',
    `schedule_id 只用于 wecom_get_schedules。${DATA_NOTE}`,
  ].join(''),
  effect: 'read',
  resource: 'account',
  parameters: listSchedulesParameters,
  async execute(args, { process: program, repo }) {
    requireArea(repo, 'calendar');
    const data = await readCli(program, ['calendar', 'schedules', 'list'], window(args));
    const all = asArray(data.schedule_list);
    const items = all.slice(0, CONNECTOR_LIST_LIMIT).map(value => scheduleRow(value));
    return { items, urls: [], truncated: all.length > items.length, ...coverage(items) };
  },
};

const getSchedulesParameters = Type.Object({ account: ACCOUNT('calendar'), schedule_ids: IDS('wecom_list_schedules 返回的 schedule_id') });

const getSchedules: ConnectorReadTool<typeof getSchedulesParameters, { process: ConnectorProcess }> = {
  name: 'wecom_get_schedules',
  label: '读取企业微信日程详情',
  description: `按 schedule_id 读取日程详情，包括描述。${DATA_NOTE}`,
  effect: 'read',
  resource: 'account',
  parameters: getSchedulesParameters,
  async execute(args, { process: program, repo }) {
    requireArea(repo, 'calendar');
    const data = await readCli(program, ['calendar', 'schedules', 'get'], { schedule_ids: args.schedule_ids });
    const clips = clipper();
    const items = asArray(data.schedule_list).slice(0, WECOM_DETAIL_IDS).map(value => scheduleRow(value, clips));
    return { items, urls: [], truncated: clips.cut, ...coverage(items, args.schedule_ids) };
  },
};

const searchContactsParameters = Type.Object({
  account: ACCOUNT('contacts'),
  keywords: Type.Array(Type.String({ minLength: 1, maxLength: WECOM_FIELD_CHARACTERS }), {
    minItems: 1,
    maxItems: WECOM_CONTACT_KEYWORDS,
    description: `姓名、拼音、英文名或别名，命中任意一个即可；最多 ${WECOM_CONTACT_KEYWORDS} 个，英文至少 ${LATIN_KEYWORD_MIN} 个字母`,
  }),
});

const searchContacts: ConnectorReadTool<typeof searchContactsParameters, { process: ConnectorProcess }> = {
  name: 'wecom_search_contacts',
  label: '搜索企业微信通讯录',
  description: [
    `按姓名、拼音、英文名或别名查找同事，返回最相关的至多 ${WECOM_CONTACT_LIMIT} 人的姓名、英文名、职务和部门；`,
    `不能列出整个通讯录，也不返回邮箱和 userid。${DATA_NOTE}`,
  ].join(''),
  effect: 'read',
  resource: 'account',
  parameters: searchContactsParameters,
  async execute(args, { process: program, repo }) {
    requireArea(repo, 'contacts');
    const keywords = args.keywords.map(keyword => keyword.trim());
    if (!keywords.length || keywords.length > WECOM_CONTACT_KEYWORDS) {
      throw new ConnectorError('invalid', `一次最多查 ${WECOM_CONTACT_KEYWORDS} 个名字`);
    }
    if (keywords.some(keyword => !keyword || (LATIN_ONLY.test(keyword) && keyword.length < LATIN_KEYWORD_MIN))) {
      throw new ConnectorError('invalid', `英文名或拼音至少要 ${LATIN_KEYWORD_MIN} 个字母`);
    }
    // Never search_mode "list": that asks for every match instead of the most relevant few.
    const data = await readCli(program, ['contact', 'users', 'search'], { keywords });
    const users = asArray(data.users);
    const items = users.slice(0, WECOM_CONTACT_LIMIT).map(value => {
      const user = asRecord(value);
      return {
        name: field(user.name),
        alias: field(user.alias),
        position: field(user.position),
        departments: asArray(user.departments).slice(0, DEPARTMENT_LIMIT).map(field),
      };
    });
    return { items, urls: [], truncated: users.length > items.length || field(data.hint) !== '' };
  },
};

type ProcessRead = ConnectorReadTool<TSchema, { process: ConnectorProcess }>;

export const wecomAccountTools: readonly ProcessRead[] = [listMeetings, getMeetings, listSchedules, getSchedules, searchContacts];

/** The three areas as grantable resources, listed beside chats, the mailbox and docs. */
export const wecomAccountResources: readonly ConnectorResource[] = Object.values(WECOM_ACCOUNT_RESOURCES)
  .map(({ id, name }) => ({ id, name, private: true, url: '' }));
