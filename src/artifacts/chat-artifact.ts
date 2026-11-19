import { pageFacts, pageNotices, pageVersionLabel } from '../contracts/page-facts.js';
import { AppError, isLiveTask, type TaskRecord } from '../contracts/domain.js';
import { deliverableFileName, deliverableTitle, type Deliverable } from '../contracts/deliverable.js';
import { withDigest } from '../contracts/digest.js';

const SIMULATED_MODEL_LINE = '模拟 Provider：未进行真实专业分析';
const SNAPSHOT_DISCLAIMER = '这些是本次执行收到的参考材料，不代表每个模型结论均经过来源核验。';

// A routed task names the model that actually answered, not its frozen first candidate.
function modelLine(task: TaskRecord): string {
  if (!isLiveTask(task)) return SIMULATED_MODEL_LINE;
  return `模型：${task.modelUsage?.modelId ?? task.model?.modelId ?? '未记录'}`;
}

const TRUNCATED_NOTICE = '原回复因输出上限被截断，以下成果不完整。';

function resultBody(task: TaskRecord, deliverable?: Deliverable): string {
  if (task.messageRecalledAt || (deliverable && (deliverable.taskId !== task.taskId ||
    deliverable.botId !== task.botId || deliverable.groupId !== task.groupId))) {
    throw new AppError('成果不存在或已不可用', 404);
  }
  if (deliverable?.page) return deliverable.page.content;
  if (task.status !== 'succeeded' || !task.response) throw new AppError('任务尚无已保存的完整结果', 409);
  return withDigest(task.response, task.digest);
}

function resultNotices(task: TaskRecord, deliverable?: Deliverable): string {
  const simulated = deliverable?.page?.simulated ?? !isLiveTask(task);
  const truncated = !deliverable?.page && (deliverable?.truncated || task.responseTruncated);
  return [simulated ? SIMULATED_MODEL_LINE : '', truncated ? TRUNCATED_NOTICE : '']
    .filter(Boolean).map(line => `> ${line}\n\n`).join('');
}

/** The deliverable itself, named after its title, version and day; the work record is a separate download. */
export function deliverableDownload(
  task: TaskRecord, version: number, deliverable?: Deliverable,
): { fileName: string; content: string } {
  const body = resultBody(task, deliverable);
  const title = deliverable?.page ? deliverable.title : deliverableTitle(task.response!);
  const savedAt = deliverable?.page ? deliverable.createdAt : task.updatedAt;
  const fileName = deliverableFileName(title, version, new Date(savedAt));
  if (deliverable && (deliverable.page || deliverable.excluded === false)) {
    const labels = [pageVersionLabel(deliverable.version), ...pageNotices(pageFacts(deliverable, task))];
    return { fileName, content: `> ${labels.join(' · ')}\n\n${body.trimEnd()}\n` };
  }
  return { fileName, content: `${resultNotices(task, deliverable)}${body.trimEnd()}\n` };
}

// 回复: the message this request was said to is an admitted input; a recalled one leaves only the note.
function quotedSection(task: TaskRecord): string[] {
  if (!task.quote) return [];
  if (task.quote.recalledAt) return ['## 引用的消息', '（消息已撤回）'];
  return ['## 引用的消息', `${task.quote.role === 'user' ? '你' : task.botSnapshot.name}：\n\n${task.quote.content}`];
}

/** A fence longer than any run of ~ in the text, so pasted text cannot close the block early. */
function fenceFor(content: string): string {
  return '~'.repeat(Math.max(3, ...[...content.matchAll(/~+/gu)].map(m => m[0].length + 1)));
}

// A hand-off's memo (#66) is an admitted input too; like the request, it goes when the user recalls the message.
function materialSection(task: TaskRecord): string[] {
  if (!task.sharedMaterial) return [];
  if (task.messageRecalledAt) return ['## 随交办收到的材料', '（消息已撤回）'];
  const { content, truncated } = task.sharedMaterial;
  const fence = fenceFor(content);
  return ['## 随交办收到的材料', `${truncated ? '此任务只接收了开头。\n\n' : ''}${fence}text\n${content}\n${fence}`];
}

/** A download of the persisted reply and admitted input snapshots, not a claim of verified facts. */
export function chatArtifact(task: TaskRecord, deliverable?: Deliverable): { fileName: string; content: string } {
  const body = task.messageRecalledAt && !deliverable?.page
    ? withDigest(task.response ?? '', task.digest) : resultBody(task, deliverable);
  const source = (task.libraryContext ?? []).map(note => {
    const fence = fenceFor(note.content);
    const file = note.fileName ? ` · 文件：${note.fileName}` : '';
    const truncation = note.truncated ? ` · 此任务只接收了开头 ${note.content.length} 字符` : '';
    return [
      `### ${note.title.replace(/[\r\n]/gu, ' ')}`,
      `资料ID：${note.id}`,
      `版本：${note.revision ?? '旧任务未记录'}${file}${truncation}`,
      `${fence}text\n${note.content}\n${fence}`,
    ].join('\n\n');
  });
  const pageLabels = deliverable && (deliverable.page || deliverable.excluded === false)
    ? [pageVersionLabel(deliverable.version), ...pageNotices(pageFacts(deliverable, task))] : undefined;
  const sections = [
    `# ${task.botSnapshot.name} · 工作结果`,
    `任务ID：${task.taskId}`,
    `保存时间：${task.updatedAt}`,
    pageLabels ? `文档：${pageLabels.join(' · ')}` : modelLine(task),
    ...quotedSection(task),
    ...materialSection(task),
    deliverable?.page ? '## 已保存文档' : '## 已保存回复',
    pageLabels ? body : `${resultNotices(task, deliverable)}${body}`,
    '## 本次输入资料快照',
    SNAPSHOT_DISCLAIMER,
    source.length ? source.join('\n\n') : '本次没有附带 Library 资料。',
  ];
  return { fileName: `工作记录-${task.taskId.slice(0, 8)}.md`, content: `${sections.join('\n\n')}\n` };
}
// The ASCII fallback keeps the real extension, so a client that ignores filename* still opens the right app.
export function attachment(fileName: string) {
  const extension = /\.[a-z0-9]{1,8}$/iu.exec(fileName)?.[0] ?? '';
  const encoded = encodeURIComponent(fileName).replace(/['()*]/gu, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="dailybot-download${extension}"; filename*=UTF-8''${encoded}`;
}
