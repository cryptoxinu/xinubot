import { THEN, beginsOrder, givenBehind, goesOn } from './doubt.ts';
import { type Token, bare, isAddress, span, trimmed } from './text.ts';

/*
 * "Sign in to shop.example.com with …": what stands behind the site can be the login for it, and far more often it is the
 * rest of an order: "for me and check my messages". Only what is given for the sign-in is a value.
 */

/** The site itself is no value. */
export const isWhereToSignIn = (before: string, t: Token): boolean =>
  /(?<!\p{L})(?:sign|log) ?in to$/iu.test(before) && SITE.test(t.text);
const SITE = /^(?:https?:\/\/)?(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?[.,:;!?]?$/i;
/** "After you sign in to … turn off all newsletters": the site ends the first clause, and an order can follow. */
const IN_A_CLAUSE =
  /^(?:after|as soon as|before|if|now that|once|when|whenever|while) (?:i|we|you)(?!\p{L})/iu;
/** "…?key=peppermint": the address names what lets somebody in. A path alone is no sign, and goes on. */
const KEY_IN_IT =
  /[?&#;](?:[a-z]+[_-])?(?:key|token|password|passwd|pwd|pass|passcode|pin|code|secret)=([^&#;\s]+)/i;
function keyIn(t: Token): Token[] {
  const found = KEY_IN_IT.exec(t.text);
  if (found === null) return [];
  const start = t.start + found.index + found[0].length - found[1]!.length;
  return [trimmed({ text: found[1]!, start, end: start + found[1]!.length })];
}

/** The last word that may be of the value: the order behind it is none. */
function lastOf(list: readonly Token[], at: number, to: number): number {
  for (let i = at + 1; i <= to; i++) {
    const word = bare(list[i]!.text);
    if (goesOn(list, i) === 'job' && (!THEN.test(word) || beginsOrder(list, i + 1))) return i - 1;
    if (word === 'to' && beginsOrder(list, i + 1)) return i - 1;
  }
  return to;
}
/**
 * What stands behind such a site and may be the login for it, also in a question: "can you sign in to … with …?" Nobody
 * can say which of these words is the value, so all of them wait, however ordinary they are.
 */
export function givenForSite(
  text: string,
  list: readonly Token[],
  { from, to }: { from: number; to: number },
): Token[] {
  for (let i = from + 1; i <= to; i++) {
    const before = text.slice(list[from]!.start, list[i - 1]!.end);
    if (!isWhereToSignIn(before, list[i]!)) continue;
    const keys = keyIn(list[i]!);
    if (i === to) return [...keys, ...below(text, list, to + 1)];
    const at = givenBehind(list, i + 1, to, IN_A_CLAUSE.test(before) || undefined);
    return at === null ? keys : [...keys, ...each(list, at, lastOf(list, at, to))];
  }
  return [];
}
/** Each word by itself, without the address of a person. */
const each = (list: readonly Token[], from: number, to: number): Token[] =>
  list.slice(from, to + 1).flatMap((t, n) => (isAddress(t.text) ? [] : [span(list, from + n, from + n)]));
/** A name and a password on the lines below the site, up to the first line that says something. */
const MOST_LINES = 3;
const MOST_WORDS = 6;
function below(text: string, list: readonly Token[], first: number): Token[] {
  const out: Token[] = [];
  const isNewLine = (i: number): boolean => text.slice(list[i - 1]!.end, list[i]!.start).includes('\n');
  for (let [from, lines] = [first, 0]; from < list.length && lines < MOST_LINES; lines++) {
    if (!isNewLine(from)) break;
    let to = from;
    while (to + 1 < list.length && !isNewLine(to + 1)) to++;
    const isTooLong = to - from >= MOST_WORDS || (to > from && list[to]!.text.endsWith('?'));
    const at = isTooLong ? null : givenBehind(list, from, to, true);
    if (at === null) break;
    out.push(...each(list, at, to));
    from = to + 1;
  }
  return out;
}
