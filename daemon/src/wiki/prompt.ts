import type { JsonObject } from '@xinu/proto';
import { LINE_RULES } from './rules-in-words.ts';
import { HISTORY, type Line, MOST_LINES, type Page, SECTIONS } from './types.ts';

/** One source as it is sent. Its text went through the redactor. */
export interface SentSource {
  id: string;
  kind: string;
  /** Null: the owner. */
  by: string | null;
  day: string;
  title: string | null;
  text: string;
}
/** Short names in place of ids, which a model copies wrong. */
export interface Names {
  source: ReadonlyMap<string, string>;
  line: ReadonlyMap<string, string>;
}

/** Quoted text cannot end its own marks. */
const inside = (text: string): string => text.replace(/<(?=\/?\s*(?:source|page|line)\b)/gi, '(');

export const systemText = (conventions: string): string => `${LINE_RULES}

The conventions of the owner for these pages:
${inside(conventions.trim())}`;

export function bodyText(
  page: Page,
  title: string,
  lines: readonly Line[],
  sources: readonly SentSource[],
): { body: string; names: Names } {
  const line = new Map(lines.map((l, i) => [`L${i + 1}`, l.id]));
  const source = new Map(sources.map((s, i) => [`S${i + 1}`, s.id]));
  const more = page.aliases.length === 0 ? '' : ` It is also called ${page.aliases.join(', ')}.`;
  const body = [
    `The page is about the ${page.kind} "${inside(title)}".${more}`,
    `Its sections: ${SECTIONS[page.kind].join(', ')}. Without "${HISTORY}" it has at most ${MOST_LINES} lines.`,
    [
      '<page>',
      ...lines.map(
        (l, i) => `L${i + 1} | ${l.section} | ${inside(l.text)}${l.byOwner ? ' | WRITTEN BY THE OWNER' : ''}`,
      ),
      '</page>',
    ].join('\n'),
    ...sources.map((s, i) =>
      [
        `<source id="S${i + 1}" kind="${s.kind}" by="${inside(s.by ?? 'the owner').replaceAll('"', "'")}" day="${s.day}">`,
        ...(s.title === null ? [] : [`Title: ${inside(s.title)}`]),
        inside(s.text),
        '</source>',
      ].join('\n'),
    ),
  ].join('\n\n');
  return { body, names: { line, source } };
}
/** The answer with the ids in the place of the short names. A name that nobody gave stays, and is refused later. */
export function withIds(value: JsonObject, { line, source }: Names): JsonObject {
  const list = (v: unknown): JsonObject[] => (Array.isArray(v) ? (v as JsonObject[]) : []);
  const idOf = (all: ReadonlyMap<string, string>, v: unknown): string =>
    typeof v === 'string' ? (all.get(v.trim()) ?? v) : '';
  return {
    add: list(value['add']).map((x) => ({
      ...x,
      sources: Array.isArray(x['sources']) ? x['sources'].map((s) => idOf(source, s)) : [],
      against: typeof x['against'] === 'string' && x['against'] !== '' ? idOf(line, x['against']) : null,
    })),
    drop: list(value['drop']).map((x) => ({ ...x, line: idOf(line, x['line']) })),
  };
}
