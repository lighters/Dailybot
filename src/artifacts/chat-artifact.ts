import { AppError, type TaskRecord } from '../contracts/domain.js';
/** A download of the persisted reply and admitted input snapshots, not a claim of verified facts. */
export function chatArtifact(task: TaskRecord): { fileName: string; content: string } {
  if (task.status !== 'succeeded' || !task.response) throw new AppError('任务尚无已保存的完整结果', 409);
  const source = (task.libraryContext ?? []).map(note => {
    const fence = '~'.repeat(Math.max(3, ...[...note.content.matchAll(/~+/gu)].map(m => m[0].length + 1)));
    return `### ${note.title.replace(/[\r\n]/gu, ' ')}\n\n资料ID：${note.id}\n\n版本：${note.revision ?? '旧任务未记录'}${note.fileName ? ` · 文件：${note.fileName}` : ''}${note.truncated ? ' · 此任务只接收了前2000字符' : ''}\n\n${fence}text\n${note.content}\n${fence}`;
  });
  return { fileName: `dailybot-${task.taskId}.md`, content: `# ${task.botSnapshot.name} · 工作结果\n\n任务ID：${task.taskId}\n\n保存时间：${task.updatedAt}\n\n${task.model?.mode === 'chatgpt' ? `模型：${task.model.modelId}` : '模拟 Provider：未进行真实专业分析'}\n\n## 已保存回复\n\n${task.response}\n\n## 本次输入资料快照\n\n这些是本次执行收到的参考材料，不代表每个模型结论均经过来源核验。\n\n${source.length ? source.join('\n\n') : '本次没有附带 Library 资料。'}\n` };
}
export function attachment(fileName: string) { return `attachment; filename="dailybot-download.txt"; filename*=UTF-8''${encodeURIComponent(fileName).replace(/['()*]/gu, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`; }
