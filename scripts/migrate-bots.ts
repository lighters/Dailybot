import { listSourceBots, migrateBots } from '../src/app/migrate.js';

const USAGE = [
  '用法：pnpm migrate:bots --from <来源目录> --to <目标目录> (--list | --bot <id> ...) [--dry-run] [--with-budget] [--with-credentials]',
  '  --list              只列出来源中的助手及其内容数量，不写任何东西',
  '  --bot <id>          迁入一个助手（可重复）；主助手不迁移',
  '  --dry-run           只计算会迁入什么',
  '  --with-budget       同时复制每日/每任务预算设置',
  '  --with-credentials  同时复制 credentials.json（模型授权）',
].join('\n');

function parse(argv: string[]) {
  const options = { from: '', to: '', list: false, botIds: [] as string[], dryRun: false, withBudget: false, withCredentials: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => { i += 1; const value = argv[i]; if (!value) throw new Error(USAGE); return value; };
    if (arg === '--from') options.from = next();
    else if (arg === '--to') options.to = next();
    else if (arg === '--bot') options.botIds.push(next());
    else if (arg === '--list') options.list = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--with-budget') options.withBudget = true;
    else if (arg === '--with-credentials') options.withCredentials = true;
    else throw new Error(USAGE);
  }
  if (!options.from || (!options.list && !options.to)) throw new Error(USAGE);
  if (!options.list && options.botIds.length === 0 && !options.withBudget && !options.withCredentials) throw new Error(USAGE);
  return options;
}

try {
  const options = parse(process.argv.slice(2));
  if (options.list) {
    for (const bot of listSourceBots(options.from)) {
      const unfinished = bot.unfinishedTasks ? `，${bot.unfinishedTasks} 个未完成` : '';
      console.log(`${bot.botId}  ${bot.name}${bot.isMain ? '（主助手，不迁移）' : ''} · ${bot.status}`);
      const counts = `消息 ${bot.messages} · 任务 ${bot.tasks}${unfinished} · 计划 ${bot.routines} · 资料 ${bot.notes}`;
      console.log(`  ${counts} · 记忆 ${bot.memories} · 成果 ${bot.results}`);
    }
  } else {
    const result = migrateBots(options);
    for (const bot of result.migrated) {
      const c = bot.counts;
      const head = `${options.dryRun ? '将迁入' : '已迁入'} ${bot.name}（${bot.from} → ${bot.to}）`;
      const counts = `消息 ${c.messages} · 任务 ${c.tasks}（跳过未完成 ${bot.skippedTasks}） · 资料 ${c.notes} · 计划 ${c.routines}（已暂停）`;
      console.log(`${head}：${counts} · 记忆 ${c.memories} · 成果 ${c.results}`);
    }
    for (const item of result.skipped) console.log(`跳过 ${item.botId}：${item.reason}`);
    if (result.manifestPath) console.log(`清单：${result.manifestPath}`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
