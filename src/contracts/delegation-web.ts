const ASK = /(?:附上?|列出|给出|提供|注明|标明|核对|核实|查阅|引用|带上?)\s*(?:可点击的?|对应的?|相关的?|原始的?|公开的?)?\s*(?:(?:网页|网站|官网|网络|原文)(?:链接|来源|出处|网址|地址)|来源链接)/gu;
const NEGATED = /(?:不必|不需要|无需|不用|不要|禁止|(?<![识分区类鉴特])别|不)(?:再|另外|额外|单独|特意|继续)?\s*$/u;

/** Look immediately before the request verb. 分别 and 识别 are not negations. */
export function requestsWebSource(text: string) {
  for (const item of text.matchAll(ASK)) {
    if (!NEGATED.test(text.slice(Math.max(0, item.index - 18), item.index))) return true;
  }
  return false;
}

export function webSourceGap(enabled: boolean | undefined) {
  return enabled === false ? '交办时未开启网页读取' : '未找到可核对的网页读取记录';
}
