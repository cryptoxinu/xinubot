import { ANOTHER_NUMBER, BEFORE_A_YEAR, OTHER_AFTER, OTHER_BEFORE, UNIT, cueOf } from './cues.ts';
import type { Found } from './kinds.ts';
import { type Token, bare, wordSet } from './text.ts';

/*
 * "Codes: front door 4471, garage 2250, cellar 83": the word stands once for all of them, so one of two figures is a code
 * like the others. A single number of two figures never is one.
 */

const PLURAL =
  /^(?!(?:post|zip|bar|qr|quell|source|fehler|error|länder|status|rabatt|gutschein|promo)-?codes$)(?:[\p{L}-]*codes|[\p{L}-]*pins|pines|combinations|combos|kombinationen|códigos|codici|combinaciones|claves|digicodes)$/u;
const OF_SOMETHING_ELSE = wordSet(
  'http exit response return colour color fault key tax telefon dialling dialing calling area country airport sku hs class reason lot',
  'postales postal descuento barras error errore erreur sconto',
);
/** In one piece, or in two with a dash as a site prints its backup codes. Two years are none. */
const FIGURES = /^(?:\d{2,8}|(?!(?:19|20)\d\d-(?:19|20)?\d\d(?!\d))\d{3,6}-\d{3,6})[.,;!?)]*$/;
const JOINS = /^(?:and|und|y|et|e|&|\+)$/;
const ENDS =
  /^(?:are|sind|son|sont|sono|those|these|das|esos|estos|ce|ecco|for|für|para|pour|per|please|thanks|bitte|gracias|thx)$/;
const [MOST_WORDS, FEWEST] = [5, 2];

interface Entry {
  at: number;
  token: Token;
}
const breaks = (t: Token | undefined): boolean => t !== undefined && /[.;!?,]$/.test(t.text);

/** "Cellar 83 bottles", "in room 83", "83 cm": this number counts something or belongs to another word. */
function isOfElse(list: readonly Token[], i: number): boolean {
  const [before, next] = [bare(list[i - 1]?.text ?? ''), bare(list[i + 1]?.text ?? '')];
  if (ANOTHER_NUMBER.has(before) || BEFORE_A_YEAR.has(before) || OTHER_BEFORE.has(before)) return true;
  if (breaks(list[i]) || next === '') return false;
  if (UNIT.test(next) || /^[€$£%°]/.test(list[i + 1]?.text ?? '')) return true;
  if (JOINS.test(next) || ENDS.test(next)) return false;
  // "Gate 7712 pool 64": what follows is the name of the next one.
  const rest = list.slice(i + 1, i + 1 + MOST_WORDS);
  const figures = rest.findIndex((t) => FIGURES.test(t.text));
  return figures < 0 || rest.slice(0, figures).some(breaks);
}

/** Every code of a list that is called one, or in which two others are codes already. */
export function inList(list: readonly Token[], found: readonly Found[]): Found[] {
  const names = list.flatMap((t, i) => {
    const near = [list[i - 1], list[i + 1]].map((x) => bare(x?.text ?? ''));
    const isElse =
      near.some((w) => OF_SOMETHING_ELSE.has(w)) ||
      OTHER_BEFORE.has(near[0] ?? '') ||
      OTHER_AFTER.has(near[1] ?? '');
    return PLURAL.test(bare(t.text)) && !isElse ? [i] : [];
  });
  const isCode = (t: Token): boolean =>
    found.some((f) => f.kind === 'code' && f.start < t.end && t.start < f.end);
  const groups: Entry[][] = [];
  for (const [i, token] of list.entries()) {
    if (!FIGURES.test(token.text) || isOfElse(list, i)) continue;
    const last = groups.at(-1);
    const from = last?.at(-1)?.at ?? -Infinity;
    const isNext = i - from <= MOST_WORDS + 1 && !list.slice(from, i).some((t) => /[.;!?]$/.test(t.text));
    if (last !== undefined && isNext) last.push({ at: i, token });
    else groups.push([{ at: i, token }]);
  }
  return groups.flatMap((g) => {
    const [first, last] = [g[0]!.at, g.at(-1)!.at];
    const isNamed = names.some((n) => first - n <= MOST_WORDS + 1 && n - last <= MOST_WORDS + 1);
    const codes = g.filter((e) => isCode(e.token)).length;
    const isLong = g.some((e) => e.token.text.replace(/\D/g, '').length >= 3);
    if (g.length < FEWEST || !isLong || (!isNamed && codes < FEWEST)) return [];
    // Without the word for them each one needs a name of a lock: "gym 4471, locker 83".
    return g
      .filter(
        (e) => !isCode(e.token) && (isNamed || cueOf(bare(list[e.at - 1]?.text ?? ''))?.kind === 'code'),
      )
      .map(({ token: { text, start } }): Found => ({
        ...{ start, end: start + text.replace(/\D+$/, '').length, kind: 'code', field: 'code' },
        by: 'word',
      }));
  });
}
