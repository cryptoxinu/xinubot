import type { Span } from '../schema/types.ts';
import type { Said } from './said.ts';
import { TALK } from '../route/cues.ts';
import { forOnce, sentencesIn } from '../route/read.ts';
import { STAND_IN, spokenPlainly } from '../route/spoken.ts';
import { isForeignLimit } from './checks.ts';
import { COMMA, hostsIn, isAsking, meant } from './words.ts';

/** Small letters, plain quotes, one space: how a thing was spelt makes no difference, what was said does. */
const flat = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[“”„«»]/g, '"');
const escaped = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

/** Where words stand in what the owner said, whole words only; null when they never said them. */
export function placeOf(said: readonly Said[], quote: string): Span | null {
  const parts = flat(quote)
    .trim()
    .split(/\s+/)
    .filter((w) => w !== '');
  if (parts.length === 0 || parts.join('').length > 4_000) return null;
  const form = new RegExp(`(?<![\\p{L}\\p{N}])${parts.map(escaped).join('\\s+')}(?![\\p{L}\\p{N}])`, 'u');
  for (const s of said) {
    const found = form.exec(flat(s.words));
    if (found !== null)
      return { messageId: s.messageId, start: found.index, end: found.index + found[0].length };
  }
  return null;
}
/** The words at a place, as they were written. */
export function wordsAt(said: readonly Said[], at: Span): string {
  return said.find((s) => s.messageId === at.messageId)?.words.slice(at.start, at.end) ?? '';
}
const letters = (s: string): string => flat(s).replace(/[^\p{L}\p{N}]+/gu, '');
/** A name in any spelling: "GoogleFlights", "google flights", "Google-Flights". */
export const isNamed = (said: readonly Said[], name: string): boolean => {
  const wanted = letters(name);
  return wanted.length > 1 && said.some((s) => letters(s.words).includes(wanted));
};

/** The addresses that the owner said themselves: "point.me" is `https://point.me`. */
export function sitesSaid(said: readonly Said[]): { host: string; origin: string; at: Span }[] {
  return said.flatMap(({ messageId, words }) =>
    hostsIn(words).map(({ host, start }) => ({
      ...{ host, origin: `https://${host}` },
      at: { messageId, start, end: start + host.length },
    })),
  );
}

/** The parts of a sentence between commas, points and "and then". No point inside a name ends one, and no comma inside a number. */
const CUT = new RegExp(
  String.raw`[.!?;:](?=\s|$)|${COMMA}|\n|(?<!\p{L})(?:and then|and also|and finally|then|also|und dann|y luego|et puis)(?!\p{L})` +
    String.raw`|\s(?=and (?:[a-z]+ ){0,1}(?:check|look|compare|gather|tell|give|show|never|always|leave|skip|list|sort|book|ask|find|send|write|use|put|read|open)\b)`,
  'giu',
);
const LEAD =
  /^(?:\s|and\b|then\b|also\b|first\b|finally\b|please\b|after that\b|next\b|you\b|und\b|[-–—•*]|\d+[.)])+/iu;
export function clauses(words: string, at: Span): Span[] {
  const out: Span[] = [];
  const part = words.slice(at.start, at.end);
  // A stand-in of the vault is one word, with whatever is in its name.
  const read = part.replace(STAND_IN, (x) => 'v'.repeat(x.length));
  let from = 0;
  const add = (to: number): void => {
    const lead = LEAD.exec(read.slice(from, to))?.[0].length ?? 0;
    const start = from + lead;
    const text = read.slice(start, to).replace(/[\s,;:.]+$/u, '');
    if (/\p{L}{2}/u.test(text))
      out.push({ messageId: at.messageId, start: at.start + start, end: at.start + start + text.length });
    from = to;
  };
  for (const m of read.matchAll(CUT)) {
    if (m.index < from) continue;
    add(m.index);
    from = m.index + (m[0].trim() === '' || /^\s/u.test(m[0]) ? 0 : m[0].length);
  }
  add(part.length);
  return out;
}

const OPENER =
  /^(?:(?:hey|hi|hello|ok|okay|so|um+|uh+|well|yeah|please|listen|look|now|and|also|right|alright)[\s,.:]+|(?:(?:i|we)(?:'d like| would like| want| need) (?:you )?to(?: (?:learn|remember|know|teach you)(?: how to)?(?: (?:this|that|something(?: new)?|a (?:new )?task))?)?|(?:can|could|will|would) you|you should|let me teach you(?: something(?: new)?| this)?|(?:teach yourself|learn|remember|memori[sz]e|note|save)(?: (?:this|that|the following|something(?: new)?|a new task))?|(?:a )?new task|here(?:'s| is) (?:how|a new task|a task|the thing))(?![\p{L}'])[\s,.:;–—-]*)+/iu;
/** How many letters of what was said only lead up to it: "hey I want you to", "Teach yourself this:". */
export const openerOf = (words: string): number => OPENER.exec(words.replace(/[’‘]/gu, "'"))?.[0].length ?? 0;

const RULE =
  /(?<!\p{L})(?:always|never|only|do not|don't|don’t|nothing|no more than|at most|at least|under|below|above|over|must|must not|without|leave out|skip|exclude|sort|rank|immer|nie|niemals|nur|höchstens|(?:max|min)(?:imum)?[.:]? [$€£]?\d+|\d[\d.,]* (?:\p{L}+ )?(?:max|min)(?:imum)?|siempre|nunca|solo|toujours|jamais)(?!\p{L})/iu;
export const isRule = (words: string): boolean => RULE.test(words) || isForeignLimit(words);

/**
 * What refuses all that comes after it in its part of a sentence. "Never forget to look" asks for the look, and "if you
 * don't find one look at Kestrel" does too.
 */
const REFUSES =
  /(?<!\p{L}|(?<!\p{L})(?:if|when|whenever|where|unless|because|wenn|falls)\s+(?:\p{L}+\s+)?)(?:(?:never|do not|don't|must not|should not|shouldn't|may not|cannot|can't|not to|nie|niemals|nunca|jamais)(?!\s+(?:ever\s+)?(?:forget|fail|hesitate|worry|mind)(?!\p{L}))(?:(?!(?<!\p{L})(?:but|instead|rather|then|so|aber|sondern)(?!\p{L})).)*|without(?:\s+\p{L}+)?)\s$/isu;
/** "Never book anything", when only "book anything" was quoted of it: the whole of what is refused there. */
export function refusalAt(said: readonly Said[], at: Span): Span | null {
  const words = said.find((s) => s.messageId === at.messageId)?.words ?? '';
  const part = clauses(words, { messageId: at.messageId, start: 0, end: words.length }).find(
    (c) => c.start <= at.start && at.start < c.end,
  );
  if (part === undefined) return null;
  const refused = REFUSES.exec(words.slice(part.start, at.start).replace(/[’‘]/gu, "'"));
  return refused === null
    ? null
    : { ...at, start: part.start + refused.index, end: Math.max(part.end, at.end) };
}

/**
 * The parts of what was said of which a word stands nowhere in what was made of it. A model that sums up leaves something
 * out now and then, and what the owner said is theirs to take back: "with my codes" is one word, and it matters. That
 * one looks at a place is said with the place.
 */
export function leftOut(said: readonly Said[], whole: readonly Span[], used: readonly Span[]): Span[] {
  return whole.flatMap((span) => {
    const words = said.find((s) => s.messageId === span.messageId)?.words ?? '';
    return clauses(words, span).filter((at) => {
      const part = words.slice(at.start, at.end);
      if (TALK.test(spokenPlainly(part))) return false;
      const opener = openerOf(part);
      const all = [...part.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu)].filter(
        (m) => m.index >= opener && meant(m[0]).size > 0,
      );
      const missing = all.filter((m) => {
        const start = at.start + m.index;
        return !used.some((u) => u.messageId === at.messageId && u.start <= start && start < u.end);
      });
      const isTaken = missing.length < all.length && !isRule(part);
      return missing.some((m) => !isTaken || !isAsking(m[0]));
    });
  });
}

/**
 * The sentences beside the statement that alone name a place of the task: "Cars at Rondo with my company codes." The writer
 * has taken the place from there, so what else they say of it is the task's too. One that holds a secret is the vault's, and
 * a question, or a wish for this once, teaches nothing.
 */
export function besideIt(said: readonly Said[], whole: readonly Span[], places: readonly Span[]): Span[] {
  const isTold = (at: Span): boolean =>
    whole.some((w) => {
      const own = said.find((s) => s.messageId === w.messageId);
      return own !== undefined && placeOf([{ ...own, words: wordsAt(said, w) }], wordsAt(said, at)) !== null;
    });
  const alone = places.filter((at) => !isTold(at));
  return said.flatMap(({ messageId, words, items, masked }) =>
    sentencesIn(words)
      .map(({ start, end }) => ({ messageId, start, end }))
      .filter((s) => {
        const text = spokenPlainly(words.slice(s.start, s.end));
        const holds = (x: { start: number; end: number }): boolean => x.start < s.end && s.start < x.end;
        return (
          alone.some((at) => at.messageId === messageId && holds(at)) &&
          !whole.some((w) => w.messageId === messageId && holds(w)) &&
          ![...items, ...masked].some(holds) &&
          !text.endsWith('?') &&
          !forOnce(text)
        );
      }),
  );
}
