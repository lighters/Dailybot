const THINK_OPEN = '<think>';
const THINK_CLOSE = '</think>';

/**
 * Some providers occasionally put their reasoning in the reply text instead of a thinking block, sometimes with
 * only the closing tag. Reasoning echoes instructions and tool arguments, so it never reaches the user.
 */
export function visibleReplyText(text: string): string {
  let visible = text;
  const orphanClose = visible.lastIndexOf(THINK_CLOSE);
  if (orphanClose !== -1 && !visible.slice(0, orphanClose).includes(THINK_OPEN)) {
    visible = visible.slice(orphanClose + THINK_CLOSE.length);
  }
  visible = visible.replace(/<think>[\s\S]*?<\/think>/gu, '');
  const unfinished = visible.indexOf(THINK_OPEN);
  if (unfinished !== -1) visible = visible.slice(0, unfinished);
  return visible.trim();
}
