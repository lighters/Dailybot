// Loaded only into the bundled local pages; the remote host page has no preload. The main process checks which
// page sent each command (ipc.ts). A command's own failure comes back as a value and is rejected here with its
// text alone, as the Tauri pages received it.
import { contextBridge, ipcRenderer } from 'electron';

const CHANNEL = 'shell';
const UNREADABLE = '外壳返回了无法识别的结果';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

async function invoke(command: string, args?: unknown): Promise<unknown> {
  const reply: unknown = await ipcRenderer.invoke(CHANNEL, command, args);
  if (!isRecord(reply)) throw UNREADABLE;
  if (reply.ok === true) return reply.value;
  throw typeof reply.error === 'string' ? reply.error : UNREADABLE;
}

contextBridge.exposeInMainWorld('dailybotShell', { invoke });
