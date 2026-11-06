import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { ProductStore } from '../../src/storage/product-store.js';
import { BotService } from '../../src/bots/service.js';
import { TaskService } from '../../src/tasks/service.js';
import { NotificationService } from '../../src/notifications/service.js';

const dir = process.argv[2];
if (!dir || !resolve(dir).startsWith(`${resolve(tmpdir())}/`)) throw new Error('Only isolated temporary data is allowed');
const store = new ProductStore(join(dir, 'product.sqlite'));
const bots = new BotService(store);
const tasks = new TaskService(store, bots, 12, 0, () => ({ mode: 'simulation', providerId: 'faux', modelId: 'faux-1' }));
const main = bots.list().find(bot => bot.isMain)!;
const other = bots.list().find(bot => !bot.isMain)!;
function result(botId: string, name: string, failed = false) {
  const task = tasks.send(botId, `合成回访：${name}`, `return-${name}`);
  tasks.patch(task.taskId, { origin: 'routine' });
  tasks.finish(task.taskId, failed ? 'failed' : 'succeeded', failed ? undefined : `合成结果：${name}`);
  return task.taskId;
}
const older = result(main.botId, '旧已读');
const notifications = new NotificationService(store);
notifications.markSeen(main.botId);
const first = result(main.botId, '新未读一');
const latest = result(main.botId, '新未读失败', true);
const foreign = result(other.botId, '其他助手最新');
// Put an already-read row first in the API ordering, so an unfiltered find cannot accidentally pass.
const record = store.get('notification', `routine:${older}`)!;
store.db.prepare('DELETE FROM records WHERE kind=? AND id=?').run('notification', `routine:${older}`);
store.put('notification', `routine:${older}`, record);
console.log(JSON.stringify({ main: main.botId, other: other.botId, older, first, latest, foreign }));
store.close();
