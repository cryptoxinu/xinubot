import type { TextChange } from './edits.ts';
import { DocFault } from './limits.ts';
import type { Doc, Unit } from './text.ts';
import { type Side, type StatedSpan, checkOutside } from './verify.ts';

const failed = (what: string): DocFault =>
  new DocFault('tool_failed', `the changed file did not pass its check, so nothing was changed: ${what}`);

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

/**
 * Compares a changed Word file or deck with the old one: equal byte for byte outside the changed letters, and by the
 * reader that answers questions every piece the same but those that were asked for (rules 18 and 25).
 */
export async function verifyText(o: {
  old: Doc;
  next: Doc;
  sides: { old: Side; next: Side };
  change: TextChange;
  manifest: readonly StatedSpan[];
}): Promise<void> {
  const { old, next, change } = o;
  for (const { span, was, now } of await checkOutside(o.sides.old, o.sides.next, o.manifest))
    if (span.kind !== 'text' || !WAS.test(was) || !NOW.test(now))
      throw failed(`a place in ${span.part} was changed that is no text`);
  if (old.kind !== next.kind) throw failed('it is a file of another kind');
  if (JSON.stringify(old.comments.map(said)) !== JSON.stringify(next.comments.map(said)))
    throw failed('a comment is another one');
  let n = 0;
  let changed = 0;
  for (let i = 0; i < old.count; i++) {
    const was = await old.unit(i);
    const isNamed =
      'fill' in change ||
      change.edits.some((e) =>
        e.in === undefined ? seen(was.text).includes(seen(e.find)) : e.in === was.at,
      );
    const wanted = asked(was, change, isNamed);
    // A paragraph without a word is none for the reader.
    if (wanted.trim() === '') {
      changed++;
      continue;
    }
    const now = await next.unit(n++);
    if (wanted !== was.text) changed++;
    if (wanted === was.text ? now.text !== was.text : words(now.text) !== words(wanted))
      throw failed(
        wanted === was.text
          ? `${was.at} differs, and nobody asked for it`
          : `${was.at} does not read back as it was asked for`,
      );
    if (now.level !== was.level) throw failed(`${was.at} has another level`);
  }
  if (n !== next.count) throw failed('it has a piece that is new');
  if (changed === 0) throw failed('nothing in it has changed');
}
const said = (c: Doc['comments'][number]): string[] => [c.by, c.text];
