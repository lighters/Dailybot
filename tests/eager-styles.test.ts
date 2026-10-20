import { expect, test } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';

// BotDetails loads only when the panel first opens (bf20527). A class the chat uses must come from a stylesheet the
// entry loads, or it renders unstyled until then: the chat's hidden file input showed as a native "Choose File"
// button, and command cards lost their layout.
const dir = new URL('../web/src/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, dir), 'utf8');
const classesIn = (css: string) => new Set([...css.matchAll(/\.([a-z][\w-]*)/gu)].map(match => match[1]!));
const CHAT_COMPONENTS = ['App.tsx', 'ChatMessages.tsx', 'CommandCard.tsx', 'Deliverable.tsx', 'StatusBand.tsx', 'QuestionCard.tsx'];

test('every class the chat uses is styled by a stylesheet the entry loads, not one that arrives with a lazy panel', () => {
  const eagerSheets = [...read('main.tsx').matchAll(/import '\.\/([\w-]+\.css)'/gu)].map(match => match[1]!);
  const eager = new Set(eagerSheets.flatMap(name => [...classesIn(read(name))]));
  const styled = new Set(readdirSync(dir).filter(name => name.endsWith('.css')).flatMap(name => [...classesIn(read(name))]));
  const missing = CHAT_COMPONENTS.flatMap(file => [...read(file).matchAll(/className=\{?[`"]([^"`]+)[`"]/gu)]
    .flatMap(match => match[1]!.split(/\s+/u))
    .filter(name => styled.has(name) && !eager.has(name))
    .map(name => `${file}: ${name}`));
  expect([...new Set(missing)]).toEqual([]);
});
