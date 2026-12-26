import { LINK, cueOf } from './cues.ts';
import { type Gathered, type Place, isNoName } from './gather.ts';
import { type Token, bare, tokens } from './text.ts';

type Span = Pick<Place, 'start' | 'end'>;

/**
 * "Save this" of a message in which nothing was found: all of its words are one note. `closed`: what is out of it already
 * or never kept, as the code of a sign-in is. `standIns`: some of it is in the vault, and what is left of it that says
 * something goes there as well (LC-25).
 */
export function whole(
  texts: readonly string[],
  closed: readonly (readonly Span[])[],
  standIns: readonly string[] = [],
): Gathered[] {
  const known = new Set(standIns.flatMap((s) => tokens(s.replace(/[\][:,]/g, ' ')).map((t) => bare(t.text))));
  /** "My netflix password is" beside `[vault: Netflix]` is no secret. */
  const says = (t: Token): boolean => {
    const word = bare(t.text);
    return word !== '' && !known.has(word) && !isNoName(t) && !LINK.test(word) && cueOf(word) === undefined;
  };
  const places = texts.flatMap((text, block) => {
    const out: Place[] = [];
    let at = 0;
    const its = [...(closed[block] ?? [])].sort((a, b) => a.start - b.start);
    for (const c of [...its, { start: text.length, end: text.length }]) {
      const words = text.slice(at, c.start);
      const start = at + words.length - words.trimStart().length;
      const isLeft = standIns.length === 0 ? words.trim() !== '' : tokens(words).some(says);
      if (isLeft) out.push({ block, start, end: start + words.trim().length });
      at = Math.max(at, c.end);
    }
    return out;
  });
  if (places.length === 0) return [];
  const fields = places.map((p) => ({ ...p, name: 'text', secret: true }));
  return [{ kind: 'note', by: 'owner', fields, places, title: '' }];
}
