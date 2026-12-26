import type { DiffLine, TextChange } from './edits.ts';
import { failed, wrong } from './limits.ts';
import type { Doc, Unit } from './text.ts';
import { MOST_LINES, type Side, type StatedSpan, checkOutside } from './verify.ts';

/** What may stand in a place that was changed: letters, and the breaks and tabs of a new text. */
const LETTERS = String.raw`(?:[^<>&]|&[^;<&]{1,10};)*`;
const BREAK = String.raw`<\/([\w.-]+:)?t><(?:[\w.-]+:)?(?:br|tab)\/><(?:[\w.-]+:)?t xml:space="preserve">`;
const NOW = new RegExp(`^(?: xml:space="preserve"|${LETTERS}(?:${BREAK}${LETTERS})*)$`);
const WAS = new RegExp(`^${LETTERS}$`);

const seen = (text: string): string => text.replaceAll(/[\u00a0\u202f]/g, ' ');
/** The reader sets breaks, tabs and the marks of tracked changes in its own way. Only the words count here. */
const words = (text: string): string =>
  seen(text)
    .replaceAll(/\[(?:[+-]|hidden:)|[+-]?\]/g, '')
    .replaceAll(/\s+/g, '');

const MARK = /\{\{\s*([^{}]{1,200}?)\s*\}\}/g;
const nameOf = (name: string): string => seen(name).trim().toLowerCase();
/** The same request, carried out on what the reader says, by other code than the one that wrote the file. */
function asked(u: Unit, change: TextChange, isTouched: boolean): string {
  if (!isTouched) return u.text;
  if ('fill' in change) {
    const values = new Map(Object.entries(change.fill).map(([k, v]) => [nameOf(k), v]));
    return u.text.replaceAll(MARK, (all, name: string) => values.get(nameOf(name)) ?? all);
  }
  let text = seen(u.text);
  // By what stands there first of all, so that a text put in by one change is not found by the next.
  const hits = change.edits
    .filter((e) => e.in === undefined || e.in === u.at)
    .map((e) => ({ ...e, at: text.indexOf(seen(e.find)) }))
    .filter((e) => e.at >= 0)
    .sort((a, b) => b.at - a.at);
  for (const { at, find, replace } of hits) text = text.slice(0, at) + replace + text.slice(at + find.length);
  return text;
}

/** Ways to look for one of several equal texts in one place. */
const MOST_WAYS = 64;
/** The words without those that went with a signature. Where they stand there more than once, each way that it may be. */
function without(text: string, gone: readonly string[]): string[] {
  let ways = [words(text)];
  for (const g of gone.map(words)) {
    const next = new Set<string>();
    for (const way of ways)
      for (let at = way.indexOf(g); at >= 0 && next.size < MOST_WAYS; at = way.indexOf(g, at + 1))
        next.add(way.slice(0, at) + way.slice(at + g.length));
    if (next.size === 0) throw failed('a signature stood where the reader sees none');
    ways = [...next];
  }
  return ways;
}

/**
 * Compares a changed Word file or deck with the old one: equal byte for byte outside the changed letters, and by the
 * reader that answers questions every piece the same but those that were asked for (rules 18 and 25). Gives those, as they
 * were and as they are.
 */
export async function verifyText(o: {
  old: Doc;
  next: Doc;
  sides: { old: Side; next: Side };
  change: TextChange;
  manifest: readonly StatedSpan[];
  /** Parts, and texts in their places, that went with a signature (R-548). */
  gone?: ReadonlySet<string>;
  texts?: readonly { at: string; text: string }[];
}): Promise<{ diff: DiffLine[]; counts: { cells: number; derived: number } }> {
  const { old, next, change } = o;
  for (const { span, was, now } of await checkOutside(
    ...([o.sides.old, o.sides.next, o.manifest, o.gone] as const),
  ))
    if (span.kind === 'signature' ? now !== '' : span.kind !== 'text' || !WAS.test(was) || !NOW.test(now))
      throw failed(`a place in ${span.part} was changed that is no text`);
  if (old.kind !== next.kind) throw failed('it is a file of another kind');
  if (JSON.stringify(old.comments.map(said)) !== JSON.stringify(next.comments.map(said)))
    throw failed('a comment is another one');
  let n = 0;
  let changed = 0;
  const diff: DiffLine[] = [];
  const tell = (was: Unit, after: string): void => {
    changed++;
    if (diff.length < MOST_LINES) diff.push({ sheet: 'text', ref: was.at, ...around(was.text, after) });
  };
  const [seenAt, texts] = [new Set<string>(), Map.groupBy(o.texts ?? [], (t) => t.at)];
  for (let i = 0; i < old.count; i++) {
    const was = await old.unit(i);
    // A header is several pieces under one name, and nothing tells here in which of them it stood.
    const emptied = (texts.get(was.at) ?? []).filter((t) => words(was.text).includes(words(t.text)));
    if (emptied.length > 0) seenAt.add(was.at);
    const isNamed =
      'fill' in change ||
      change.edits.some((e) =>
        e.in === undefined ? seen(was.text).includes(seen(e.find)) : e.in === was.at,
      );
    const wanted = asked(was, change, isNamed);
    if (emptied.length > 0) {
      const ways = without(
        wanted,
        emptied.map((t) => t.text),
      );
      const isGone = ways.some((w) => w.replaceAll(/[|←↑]/g, '') === '');
      const now = isGone ? undefined : await next.unit(n++);
      tell(was, now?.text ?? '');
      if (now !== undefined && !(ways.includes(words(now.text)) && now.level === was.level))
        throw failed(`${was.at} does not read back without its signature`);
      continue;
    }
    // A paragraph without a word is none for the reader.
    if (wanted.trim() === '') {
      tell(was, '');
      continue;
    }
    const now = await next.unit(n++);
    if (wanted !== was.text) tell(was, now.text);
    // The reader shows such places with signs of its own, so that a text over their edge is not in what it says.
    if (wanted === was.text && now.text !== was.text && /\[(?:[+-]|hidden:)/.test(was.text))
      throw wrong(
        `the text to replace in ${was.at} goes over the edge of a change that the document records, or of hidden text. Give a piece on one side of it, or ask the owner to accept or reject the recorded changes first`,
      );
    if (wanted === was.text ? now.text !== was.text : words(now.text) !== words(wanted))
      throw failed(
        wanted === was.text
          ? `${was.at} differs, and nobody asked for it`
          : `${was.at} does not read back as it was asked for`,
      );
    if (now.level !== was.level) throw failed(`${was.at} has another level`);
  }
  if ([...texts.keys()].some((at) => !seenAt.has(at)))
    throw failed('a signature stood where nobody reads one');
  if (n !== next.count) throw failed('it has a piece that is new');
  if (changed === 0) throw failed('nothing in it has changed');
  return { diff, counts: { cells: changed, derived: 0 } };
}
/** The words that differ, with some of those around them. */
const BESIDE = 40;
function around(before: string, after: string): { before: string; after: string } {
  let [from, end] = [0, 0];
  while (from < before.length && before[from] === after[from]) from++;
  const most = Math.min(before.length, after.length) - from;
  while (end < most && before.at(-1 - end) === after.at(-1 - end)) end++;
  const part = (text: string): string => {
    const [a, b] = [Math.max(0, from - BESIDE), Math.min(text.length, text.length - end + BESIDE)];
    return `${a > 0 ? '…' : ''}${text.slice(a, b)}${b < text.length ? '…' : ''}`;
  };
  return { before: part(before), after: part(after) };
}
const said = (c: Doc['comments'][number]): string[] => [c.by, c.text];
