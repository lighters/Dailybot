/** Mask fenced examples for literal matching. Preserve line breaks and UTF-16 offsets into the original text. */
export function withoutFencedCode(text: string) {
  if (!/(?:\x60{3}|~{3})/u.test(text)) return text;
  let fence = '';
  return text.replace(/[^\r\n]+/gu, line => {
    const marker = /^ {0,3}(\x60{3,}|~{3,})/u.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = '';
    } else if (marker) {
      fence = marker;
    } else return line;
    return ' '.repeat(line.length);
  });
}
