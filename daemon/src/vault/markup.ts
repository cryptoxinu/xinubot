import { LINK, cueOf, isPasswordWord } from './cues.ts';
import type { Found } from './kinds.ts';
import { type Token, bare, endsClause, hasDigit, isOdd, isOther, isStrong } from './text.ts';

/*
 * A text with the marks of Markdown: a note, a manual, a file of `home/`. Its tables, its headings and its names of
 * programs stand beside each other without being said of each other, so less of it is a value than of a message.
 */

const TICKED = /`([^`\n]{1,300})`/g;
const TABLE = /^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/m;
/** A heading, a table, the head of a file, or several names set in the type of a program. */
export const isDocument = (text: string): boolean =>
  /^#{1,6} \S/m.test(text) ||
  /^---\r?\n[\s\S]*?^---[ \t]*$/m.test(text) ||
  TABLE.test(text) ||
  [...text.matchAll(TICKED)].length >= 3;

const BOLD = /(?<![\w*])(\*{1,3})(?=[^\s*])([^*\n]{1,300}?)(?<=[^\s*])\1(?!\w)/g;
const TARGET = /(?<=\])\([^()\s]{1,500}\)/g;
/** "initialState", "sk_live_", "header.substring(7)", "a b": what a program calls something. */
const isName = (code: string): boolean =>
  isOther(code) || /[\s:=/|,.]/.test(code) || /^[@$_-]/.test(code) || !hasDigit(code);
/** "The password is `x`": what is said so plainly is the value, whatever type it is set in. */
const isSaid = (lead: string): boolean => {
  const [, name, rest] = /(\p{L}+)([^\p{L}\n]*|[^\n:=]{0,40}?)$/u.exec(lead.replace(/\s+$/, '')) ?? [];
  if (name === undefined) return false;
  if (isPasswordWord(name.toLowerCase())) return /[:=]/.test(rest ?? '');
  return (
    LINK.test(name.toLowerCase()) &&
    lead
      .split(/\s+/)
      .slice(-8)
      .some((w) => isPasswordWord(bare(w)))
  );
};

const blank = (s: string): string => ' '.repeat(s.length);
/** The words of a document, each in its place: the marks are gone, and every cell, heading and item is a sentence. */
export function unmarked(text: string): string {
  return text
    .replace(TICKED, (m, code: string, at: number) =>
      isName(code) && !isSaid(text.slice(Math.max(0, at - 80), at))
        ? ` ${'.'.repeat(m.length - 2)} `
        : ` ${code} `,
    )
    .replace(BOLD, (_, mark: string, inner: string) => blank(mark) + inner + blank(mark))
    .replace(TARGET, blank)
    .replace(/^[^\n]*\|[^\n]*$/gm, (row) =>
      /^\s*\|/.test(row) || /[^|]\|[^|]+\|/.test(row) ? row.replaceAll('|', ';') : row,
    )
    .replace(/([^\s:;.!?][ \t\r]*)\n(?=[ \t\r]*\n)/g, '$1;')
    .replace(
      /(\S?)([ \t\r]*\n[ \t]*)([-*+]|\d{1,3}\.|#{1,6})(?= )/g,
      (_, last: string, gap: string, mark: string) =>
        last + gap + (last === ':' ? ' ' : ';') + blank(mark.slice(1)),
    );
}

const IS = /^(?:is|are|ist|lautet|es|est|è|é|=|:)$/;
/**
 * Whether something in a document is told as a value: in a form that only a secret has, as a number of four figures or
 * more, or alone at the end of its sentence, right after the word that names it.
 */
export function isTold(text: string, list: readonly Token[], f: Found): boolean {
  if (f.by !== 'word') return true;
  const value = text.slice(f.start, f.end);
  if (isStrong(value)) return true;
  if (/^[*#]?\d[\d -]*[*#]?$/.test(value))
    return value.replace(/\D/g, '').length >= 4 && !/^(?:19|20)\d\d(?:-\d\d-\d\d)?$/.test(value);
  if (!/^[ \t]*[.,;!]?[ \t]*(?:\n|$)/.test(text.slice(f.end))) return false;
  const at = list.findIndex((t) => t.start <= f.start && f.start < t.end);
  const lead = list[at - 1];
  if (lead === undefined || !(IS.test(bare(lead.text)) || IS.test(lead.text) || /[:=]$/.test(lead.text)))
    return false;
  let from = at - 1;
  while (from > 0 && at - from < 9 && !endsClause(list[from - 1]!)) from--;
  return list.slice(from, at).some((t) => isNamed(bare(t.text)));
}
/** "Pass" and "key" are words of every manual. */
const isNamed = (word: string): boolean => {
  const cue = word === 'pass' ? undefined : cueOf(word);
  return cue !== undefined && (cue.kind === 'login' || cue.kind === 'code' || cue.kind === 'wifi');
};

const LINE = /[^\n]*\n?/g;
/** What stands in a cell of a table beside or under a word for a secret. */
export function cells(text: string): Found[] {
  const found: Found[] = [];
  let head: string[] = [];
  for (const m of text.matchAll(LINE)) {
    const line = m[0];
    if (line === '') continue;
    if (!/^\s*\|.*\|\s*$/.test(line)) {
      head = [];
      continue;
    }
    const parts = line.split('|');
    const names = parts.map((p) => p.replace(/[*`]/g, '').trim());
    let at = m.index;
    for (const [i, part] of parts.entries()) {
      const value = /^\s*[*`]*([^\s*`]+)[*`]*\s*$/.exec(part)?.[1];
      const kind =
        value === undefined || i === 0 ? undefined : kindOf(value, names[i - 1] ?? '', head[i] ?? '');
      if (value !== undefined && kind !== undefined) {
        const start = at + part.indexOf(value);
        found.push({ start, end: start + value.length, ...kind, by: 'word' });
      }
      at += part.length + 1;
    }
    if (head.length === 0) head = names;
  }
  return found;
}
function kindOf(value: string, beside: string, above: string): Pick<Found, 'kind' | 'field'> | undefined {
  const says = (name: string, is: (word: string) => boolean): boolean =>
    name.split(/\s+/).length <= 5 && name.split(/\s+/).some((w) => is(bare(w)));
  if (says(above, isPasswordWord) || says(beside, isPasswordWord))
    return isOdd(value) && (hasDigit(value) || isStrong(value))
      ? { kind: 'login', field: 'password' }
      : undefined;
  if (!/^[*#]?\d{4,8}[*#]?$/.test(value)) return undefined;
  const isLock = (w: string): boolean => cueOf(w)?.kind === 'code';
  return (says(beside, isLock) && !/\d/.test(beside)) || says(above, (w) => /^(?:pins?|passcodes?)$/.test(w))
    ? { kind: 'code', field: 'code' }
    : undefined;
}
