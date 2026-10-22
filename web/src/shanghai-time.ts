/** Shanghai date and minute (or second), the one way results, plan runs, the inbox and skill versions show a time. */
export function shanghaiTime(iso: string, seconds = false): string {
  return new Date(iso).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
    ...(seconds ? { second: '2-digit' as const } : {}),
  });
}
