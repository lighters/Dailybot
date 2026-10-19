const RELEASE_TIME_ZONE = 'Asia/Shanghai';
const VERSION_MAJOR = 0;

const shanghaiDateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: RELEASE_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Shanghai calendar date as `YYYY-MM-DD`. */
export function shanghaiDate(now: Date): string {
  return shanghaiDateFormat.format(now);
}

export function nextVersion(now: Date, tags: string[]): string {
  const day = shanghaiDate(now).replaceAll('-', '');
  const tagPattern = new RegExp(`^v${VERSION_MAJOR}\\.${day}\\.(\\d+)$`);
  let next = 0;
  for (const tag of tags) {
    const match = tagPattern.exec(tag);
    if (match) next = Math.max(next, Number(match[1]) + 1);
  }
  return `${VERSION_MAJOR}.${day}.${next}`;
}
