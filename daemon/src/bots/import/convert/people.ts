import { parse } from 'csv-parse/sync';

/** Somebody whom the old assistant had written down, with the words that stand beside the address. */
export interface OldPerson {
  /** For the report: which one of the file it is. */
  part: string;
  handles: string[];
  text: string;
}
const ADDRESS = /[^\s<>()[\]"',;:|]+@[^\s<>()[\]"',;:|]+\.[a-z]{2,}/gi;
const handlesIn = (text: string): string[] => [
  ...new Set((text.match(ADDRESS) ?? []).map((a) => a.replace(/[.>]+$/, ''))),
];

const person = (text: string, n: number): OldPerson => ({
  ...{ part: `person ${n + 1}`, handles: handlesIn(text), text },
});

/** People in a Markdown file: one for each heading, or for each line of a list when it has no headings. */
function inMarkdown(text: string, isOne: boolean): OldPerson[] {
  if (isOne) return [person(text, 0)];
  const sections = text.split(/^(?=\s{0,3}#{2,6}\s)/m).filter((s) => /^\s{0,3}#{2,6}\s/.test(s));
  const blocks =
    sections.length > 0
      ? sections
      : text.split(/^(?=[-*+] )|\n{2,}/m).filter((s) => s.trim() !== '' && !/^\s*#/.test(s));
  return blocks.map(person);
}
const words = (v: unknown): string =>
  typeof v === 'string' || typeof v === 'number'
    ? String(v)
    : Array.isArray(v)
      ? v.map(words).join('\n')
      : typeof v === 'object' && v !== null
        ? Object.values(v).map(words).join('\n')
        : '';

/** Throws for a file that is no list of people. */
export function peopleIn(within: string, text: string): OldPerson[] {
  if (within.endsWith('.csv')) {
    const rows: string[][] = parse(text, { bom: true, relax_column_count: true, skip_empty_lines: true });
    return rows
      .filter((row, n) => n > 0 || handlesIn(row.join('\n')).length > 0)
      .map((row, n) => person(row.join('\n'), n));
  }
  if (within.endsWith('.json')) {
    const all = JSON.parse(text) as unknown;
    const list = Array.isArray(all)
      ? all
      : typeof all === 'object' && all !== null
        ? (Object.values(all).find(Array.isArray) ?? Object.values(all))
        : [];
    return (list as unknown[]).map((p, n) => person(words(p), n));
  }
  return inMarkdown(text, /(?:^|\/)(?:people|contacts)\/[^/]+$/.test(within));
}

/** The one audience that the words name. None when they name two, as nobody can say then which is meant. */
export function audienceIn(text: string, audiences: readonly string[]): string | null {
  const said = text.replace(ADDRESS, ' ').toLowerCase();
  const named = audiences.filter((a) =>
    new RegExp(`(?<![\\p{L}\\p{N}])${a.replace(/[-_]/g, '[-_ ]')}s?(?![\\p{L}\\p{N}])`, 'u').test(said),
  );
  return named.length === 1 ? (named[0] ?? null) : null;
}
