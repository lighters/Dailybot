/** Mask fenced examples for literal matching. Preserve line breaks and UTF-16 offsets into the original text. */
export function withoutFencedCode(text: string) {
  if (!/(?:\x60{3}|~{3})/u.test(text)) return text;
  let fence = '';
  let listIndent = 0;
  return text.replace(/[^\r\n]+/gu, line => {
    // A list fence is relative to the item content. Dedenting ends the item even without a closing marker.
    if (listIndent && line.trim() && !line.startsWith(' '.repeat(listIndent))) {
      fence = '';
      listIndent = 0;
    }
    if (fence) {
      const close = /^ {0,3}(\x60{3,}|~{3,})[ \t]*$/u.exec(line.slice(listIndent));
      if (close?.[1].startsWith(fence)) {
        fence = '';
        listIndent = 0;
      }
    } else {
      const open = /^( {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]{1,4})? {0,3}(\x60{3,}|~{3,})/u.exec(line);
      if (!open) return line;
      listIndent = open[1]?.length ?? 0;
      fence = open[2];
    }
    return ' '.repeat(line.length);
  });
}
