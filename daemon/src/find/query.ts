import { plain } from '../connections/identity.ts';
import { XinuError } from '../errors.ts';
import { endOf, startOf } from '../memory/dates.ts';
import { isKindWord } from './kinds.ts';
import { type Asked, FILE_KINDS, type FileKind, type FindQuery } from './types.ts';
import { sayingOf } from './words.ts';

export const MOST_WORDS = 12;
const LONGEST = 200;

const invalid = (field: string, why: string): never => {
  throw new XinuError('invalid_argument', `${field} ${why}`, { field });
};
function dayOf(field: 'from' | 'to', day: string): string {
  const ms = /^\d{4}-\d\d-\d\d$/.test(day) ? Date.parse(day) : Number.NaN;
  // The 30th of February is a day for Date.parse in some engines, and another one.
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== day)
    invalid(field, 'is a day like 2026-03-01');
  return day;
}

/** Checks what the model wrote, before any place is asked. `zone`: that of the owner, whose spring it is. */
export function askedOf(q: FindQuery, zone: string): Asked {
  if (q.words.length > MOST_WORDS) invalid('words', `are at most ${MOST_WORDS}`);
  const texts = [...q.words, q.phrase ?? '', q.who ?? '', q.about ?? ''];
  if (texts.some((s) => s.length > LONGEST)) invalid('query', `has texts of at most ${LONGEST} characters`);
  const phrase = plain(q.phrase ?? '', LONGEST);
  const who = plain(q.who ?? '', LONGEST);
  const kinds = [...new Set(q.kinds ?? [])];
  if (kinds.some((k) => !(FILE_KINDS as readonly string[]).includes(k)))
    invalid('kinds', `are of ${FILE_KINDS.join(', ')}`);
  const said = sayingOf(q.words.length === 0 ? phrase : q.words.join(' '));
  const telling = said.filter((w) => !isKindWord(w));
  const words = (telling.length === 0 ? said : telling).slice(0, MOST_WORDS);
  const written = (q.words.length === 0 ? phrase : q.words.join(' ')).match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const isMeant = (one: string): boolean => sayingOf(one).some((w) => words.includes(w));
  // A search without a word or a person would be a list of everything.
  if (words.length === 0 && who === '') invalid('words', 'or who has to say something');
  const from = q.from === undefined ? undefined : dayOf('from', q.from);
  const to = q.to === undefined ? undefined : dayOf('to', q.to);
  if (from !== undefined && to !== undefined && from > to) invalid('to', 'is before from');
  return {
    ...{ words, said: [...new Set(written.filter(isMeant))].slice(0, MOST_WORDS) },
    ...(phrase === '' ? {} : { phrase }),
    kinds: kinds as FileKind[],
    days: { ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) },
    ...(from === undefined ? {} : { from: startOf(from, zone) }),
    ...(to === undefined ? {} : { until: endOf(to, zone) }),
    ...(who === '' ? {} : { who }),
    about: plain(q.about ?? '', LONGEST),
  };
}
