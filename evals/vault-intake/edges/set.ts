import type { HiddenCase, Marked } from '../hidden.ts';
import { BANK } from './bank.ts';
import { BEHIND } from './behind.ts';
import { CODES } from './codes.ts';
import { EXTRA } from './extra.ts';
import { FRONT } from './front.ts';
import { NONE } from './none.ts';
import { PAIR } from './pair.ts';
import { SEVERAL } from './several.ts';
import { STOP } from './stop.ts';

/*
 * Where a value begins and ends, by kind of fault: nine kinds, each in English, German and one more language, fifteen
 * messages with a secret and fifteen like them without. All of it is made up. ⟦…⟧ is a secret, ‹…› a user name, which may
 * go along. Every third message is kept apart (`kept`): the rules were made with the others (`dev`) in view.
 */

/** Of one language: messages with a secret, and look-alikes without. */
interface Messages {
  with: readonly string[];
  clean: readonly string[];
}
export type Kind = Readonly<Record<string, Messages>>;
const KINDS: Readonly<Record<string, Kind>> = {
  ...{ stop: STOP, behind: BEHIND, front: FRONT, pair: PAIR, codes: CODES },
  ...{ several: SEVERAL, bank: BANK, none: NONE, extra: EXTRA },
};

const MARK = /⟦([^⟧]*)⟧|‹([^›]*)›/g;
/** The words without the marks, and where the marked ones stand. */
export function unmarked(line: string, kind: string): { text: string; values: Marked[] } {
  const values: Marked[] = [];
  let text = '';
  let at = 0;
  for (const m of line.matchAll(MARK)) {
    text += line.slice(at, m.index);
    const [secret, user] = [m[1], m[2]];
    const value = secret ?? user ?? '';
    values.push({ start: text.length, end: text.length + value.length, kind, must: secret !== undefined });
    text += value;
    at = m.index + m[0].length;
  }
  return { text: text + line.slice(at), values };
}

/** `dev`: the messages that the rules were made with; `kept`: the others. */
export const edgeCases = (which: 'dev' | 'kept'): HiddenCase[] =>
  Object.entries(KINDS).flatMap(([kind, languages]) =>
    Object.entries(languages).flatMap(([language, messages]) =>
      (['with', 'clean'] as const).flatMap((sort) =>
        messages[sort].flatMap((line, i): HiddenCase[] => {
          if ((i % 3 === 2 ? 'kept' : 'dev') !== which) return [];
          return [
            {
              ...{ id: `${kind}-${language}-${sort}-${i + 1}`, sort: `${kind}, ${sort}`, kind: language },
              said: [unmarked(line, language)],
            },
          ];
        }),
      ),
    ),
  );

/** `node set.ts dev|kept` prints the set as `hidden.ts` reads it. */
if (import.meta.main) {
  const which = process.argv[2];
  if (which !== 'dev' && which !== 'kept') throw new Error('usage: node set.ts dev|kept');
  process.stdout.write(JSON.stringify(edgeCases(which)));
}
