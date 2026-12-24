import { LINK, UNIT, cueOf } from '../cues.ts';
import { isClockOrSize } from '../locks.ts';
import { isOtherFigure, isPlainThing } from '../ordinary.ts';
import { hasPhoneForm, isPhone } from '../phone.ts';
import { ONE_BY_ONE, isInWords, isNamed, isValueLike } from '../suspect.ts';
import { type Token, bare, endsClause, hasDigit, isAddress, span, tokens } from '../text.ts';
import { isReference } from './marks.ts';

/*
 * What is held back from the cloud model while nobody has read the message: the parts of it that could be a value. The
 * rest goes on, so the turn does not wait. What the reader then finds to be none comes back into the message.
 */

interface Place {
  start: number;
  end: number;
}

const STANDS_FOR_ANOTHER = /\[(?:vault|removed): [^\][\n]{0,400}\]/g;
/** So many words behind the name of a secret wait. */
const MOST_WORDS = 6;
const MOST_HELD = 50;

/** A number that says itself that it is none: a price, a measure, a date, a telephone number, the number of an order. */
function isOpen(text: string, list: readonly Token[], i: number): boolean {
  const t = list[i]!;
  const next = bare(list[i + 1]?.text ?? '');
  const said = t.text.replace(/[.,;:!?)]+$/, '');
  return (
    isAddress(t.text) ||
    hasPhoneForm(said) ||
    isOtherFigure(said) ||
    isClockOrSize(said) ||
    isPhone(text, list, t) ||
    /^[~<>]?[$€£]/.test(t.text) ||
    (hasDigit(t.text) && UNIT.test(next)) ||
    (/\p{L}/u.test(said) && isPlainThing(said)) ||
    isReference(list.slice(0, i))
  );
}

/** From the start of a sentence to its end, as places in the list. */
function* sentences(text: string, list: readonly Token[]): Generator<{ from: number; to: number }> {
  let from = 0;
  for (const [i, t] of list.entries()) {
    const isLast = i === list.length - 1;
    if (!isLast && !endsClause(t) && !text.slice(t.end, list[i + 1]!.start).includes('\n')) continue;
    yield { from, to: i };
    from = i + 1;
  }
}

/**
 * "My hulu one is marigold and lunch was great": the words behind the first "is" of a sentence that names a secret, when
 * nothing in them looks like a value. Too much of it comes back with the answer; too little would have been read.
 */
function behindName(list: readonly Token[], from: number, to: number): Token | undefined {
  if (list[to]!.text.endsWith('?')) return undefined;
  const link = list.findIndex((t, i) => i > from && i < to && LINK.test(bare(t.text)));
  const cue = list.findLastIndex((t, i) => i >= from && i <= to && cueOf(bare(t.text)) !== undefined);
  const first = (link < 0 ? cue : link) + 1;
  if (first <= from || first > to) return undefined;
  return span(list, first, Math.min(to, first + MOST_WORDS - 1));
}

/**
 * The places to hold back. `late`: the reader will still answer, so whatever could be a value waits for it. `unread`:
 * nobody will, so only what stands in one sentence with the name of a secret stays back, and the owner may undo it.
 */
export function held(text: string, taken: readonly Place[], how: 'late' | 'unread'): Place[] {
  const said = [...text.matchAll(STANDS_FOR_ANOTHER)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
  }));
  const closed = [...taken, ...said];
  const isFree = (p: Place): boolean => !closed.some((c) => c.start < p.end && p.start < c.end);
  const blank = said.reduce(
    (t, p) => t.slice(0, p.start) + '.'.repeat(p.end - p.start) + t.slice(p.end),
    text,
  );
  const list = tokens(blank);
  const out: Place[] = [];
  for (const { from, to } of sentences(blank, list)) {
    const sentence = blank.slice(list[from]!.start, list[to]!.end);
    const names = isNamed(sentence);
    if (how === 'unread' && !names) continue;
    const before = out.length;
    for (let i = from; i <= to; i++) {
      if (!isValueLike(list, i) && !(isInWords(list[i]) && i > from && isInWords(list[i - 1]))) continue;
      const place = span(list, i, i);
      if (place.end > place.start && isFree(place) && !isOpen(blank, list, i)) out.push(place);
    }
    const single = ONE_BY_ONE.exec(sentence);
    if (single !== null) {
      const start = list[from]!.start + single.index;
      out.push({ start, end: start + single[0].length });
    }
    if (how === 'unread' || !names || out.length > before) continue;
    const words = behindName(list, from, to);
    if (words !== undefined && isFree(words)) out.push(words);
  }
  return together(blank, out.filter(isFree));
}

/** Places side by side are one. */
function together(text: string, places: readonly Place[]): Place[] {
  const out: Place[] = [];
  for (const { start, end } of [...places].sort((a, b) => a.start - b.start || b.end - a.end)) {
    const last = out.at(-1);
    if (last !== undefined && /^[\s,.-]*$/.test(text.slice(last.end, start)))
      last.end = Math.max(last.end, end);
    else out.push({ start, end });
  }
  return out.slice(0, MOST_HELD);
}
