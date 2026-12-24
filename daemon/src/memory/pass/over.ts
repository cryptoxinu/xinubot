import { type Predicate, amountsIn, predicateOf, secondOf, spoken } from '../predicates.ts';
import { plain } from '../tombstones.ts';
import type { Fact } from '../types.ts';
import { isOneSubject, namesOf, wordsIn } from './matter.ts';
import { clausesOf, sentencesOf } from './own-words.ts';
import type { Place } from './phrases.ts';

/** Kinds of things that come to an end by being paid, kept or called off. */
const MATTERS = ['debt', 'appointment', 'trip'] as const;

const SETTLED = new RegExp(
  [
    '(?<!\\p{L})(?:paid|pays?|gave|given|sent|got|received) (?:(?!not )[^\\s,;:!?]+ ){0,5}?back(?!\\p{L})',
    '(?<!\\p{L})(?:repaid|refunded|cancell?ed|settled(?! (?:on|in|down|for))|returned(?! (?:to|from|home)))(?!\\p{L})',
    '(?<!\\p{L})paid (?:it |them |that )?(?:off|in full)(?!\\p{L})',
    "(?:(?<!\\p{L})(?:is|are|was|were|been|all)|['’]s) (?:now |all |already |finally )?(?:done|paid|over|called off|off)(?!\\p{L})",
    '(?<!\\p{L})(?:called|call) (?:it |that |the \\p{L}+ )?off(?!\\p{L})',
    // Two people who owe each other nothing.
    '(?<!\\p{L})(?:even|square|quits)(?= ?(?:$|[^\\s\\p{L}]|(?:now|again|with)(?!\\p{L})))',
    '(?<!\\p{L})(?:owes? (?:\\p{L}+ )?nothing|no longer owes?|quitt|en paz|quittes?|siamo pari)(?!\\p{L})',
    // The same in the languages in which most owners write.
    '(?<!\\p{L})(?:zurückgezahlt|zurückbezahlt|zurückgegeben|zurückbekommen|beglichen|abbezahlt|bezahlt|erledigt|storniert|abgesagt)(?!\\p{L})',
    '(?<!\\p{L})(?:schulde\\p{L}* (?:\\p{L}+ )?nichts|geld (?:\\p{L}+ ){0,3}(?:zurück|wieder))(?!\\p{L})',
    '(?<!\\p{L})(?:devuelto|devolví|pagad[oa]|saldad[oa]|cancelad[oa]|remboursée?|réglée?|annulée?|rimborsat[oa]|pagat[oa]|annullat[oa])(?!\\p{L})',
  ].join('|'),
  'iu',
);
/** It has not happened yet, or not at all, or only a part of it has. */
const NOT_YET =
  /(?<!\p{L})(?:not|never|will|shall|would|should|must|might|may|want|have to|has to|need|needs|going to|if|when|until|once|half|part|some|most|partly|almost|nicht|noch|wird|werde|teil|hälfte|no(?! longer)|aún|pas|non)(?!\p{L})|n['’]t(?!\p{L})|['’]ll(?!\p{L})|\?\s*$/iu;
const OWES_NOT = /(?<!\p{L})don['’]?t owe(?!\p{L})(?!.*\?\s*$)/iu;

/** Whether a clause says of something that it is settled, paid back, returned, cancelled or done. */
export const saysOver = (clause: string): boolean =>
  OWES_NOT.test(clause) || (SETTLED.test(clause) && !NOT_YET.test(clause));

/** Whether an item says nothing but that: "cancelled", "all paid back". */
export const isOnlyOver = (value: string): boolean =>
  value === '' || (value.split(/\s+/).length <= 4 && amountsIn(value).length === 0 && ENDS.test(value));
const ENDS =
  /(?<!\p{L})(?:paid|repaid|settled|cancell?ed|returned|refunded|done|over|off|back|zurückgezahlt|beglichen|bezahlt|erledigt|storniert|abgesagt|pagad[oa]|cancelad[oa]|remboursée?|réglée?|annulée?|pagat[oa])(?!\p{L})/iu;

/** The clauses in which a thing is said, with the end of the sentence, which can make a question of it. */
export function clauseOf(words: string, at: Place | null): string {
  const sentence = sentenceOf(words, at);
  if (at === null || sentence === undefined) return words;
  const parts = clausesOf(sentence.text).filter(
    (c) => sentence.start + c.start < at.end && at.start < sentence.start + c.end,
  );
  const text = sentence.text.slice(parts[0]?.start ?? 0, parts.at(-1)?.end);
  return sentence.text.endsWith('?') && !text.endsWith('?') ? `${text}?` : text;
}
const sentenceOf = (words: string, at: Place | null): ReturnType<typeof sentencesOf>[number] | undefined =>
  at === null ? undefined : sentencesOf(words).find((s) => s.start < at.end && at.start < s.end);

/** What people say around a thing that is over, which names nothing. */
const AROUND = new Set(
  `longer more anymore any already true done did stopped stop ended over gone gave given give sent returned have been
  since ago week last even square quits again finally money cash back everything everybody nothing anything off settled
  cancelled canceled repaid refunded yesterday thing whole full sum owes even she him geld alles nichts mehr quitt wir
  hat haben sein ihre ihren seine wieder zurück zurückgegeben zurückgezahlt zurückbezahlt zurückbekommen beglichen
  erledigt bezahlt gestern heute endlich mein meine meinen dass mich uns kein keine nicht nehme
  thats its dont doesnt ive theyre hes shes theres`.split(/\s+/),
);
const namesIn = (text: string, kind: Predicate | undefined): string[] =>
  wordsIn(text, kind).filter((w) => !AROUND.has(w));
/** What a row is called: its subject, its kind and its value. */
const namesOfRow = (f: Fact): string[] => {
  const own = `${f.subject === 'owner' ? '' : f.subject} ${f.value}`;
  return [...namesIn(own, undefined), ...namesIn(spoken(f.predicate), undefined)];
};
const isIn = (names: readonly string[], w: string): boolean =>
  names.some((n) => n === w || n === `${w}s` || `${n}s` === w);

/** The nearest words of the owner that name something: the clause of a thing, its sentence, or all of the message. */
function naming(words: string, at: Place | null, kind: Predicate | undefined): string {
  const near = [clauseOf(words, at), sentenceOf(words, at)?.text ?? ''];
  return near.find((text) => namesIn(text, kind).length > 0) ?? words;
}

/** Whether the owner's words name the row that the reading means, name something else, or name nothing: "that's off". */
export function isNamed(words: string, at: Place | null, row: Fact): 'yes' | 'no' | 'unsaid' {
  const said = namesIn(naming(words, at, undefined), undefined);
  if (said.length === 0) return 'unsaid';
  const kind = predicateOf(row.predicate);
  const things = said.filter((w) => wordsIn(w, kind).length > 0);
  // "No longer allergic to nuts" names nuts: that it is an allergy does not name the one to eggs.
  if (kind?.many === true && things.length > 0) {
    const own = [...namesOf(row.predicate, row.value, kind), ...namesIn(row.subject, kind)];
    return things.some((w) => isIn(own, w)) ? 'yes' : 'no';
  }
  return said.some((w) => isIn(namesOfRow(row), w)) ? 'yes' : 'no';
}

/** Whether a row is one of the things that end: a debt, a date, a trip, a promise that stands, any amount of money. */
export const isMatter = (f: Fact): boolean =>
  f.kind === 'promise'
    ? f.open === true
    : MATTERS.some((m) => m === predicateOf(f.predicate)?.slug) ||
      (predicateOf(f.predicate) === undefined &&
        amountsIn(f.value).some((a) => /[$€£¥]|usd|eur|gbp/i.test(a)));

// -- Debts

export const isDebt = (key: string): boolean => predicateOf(key)?.slug === 'debt';
const MONEY =
  /(?<!\p{L})(?:money|cash|debts?|loan|owes?|owed|even|square|quits|quitt|repaid|(?:paid|pay) (?:(?!for )\p{L}+ ){0,4}?back|geld|schuld\p{L}*|zurückgezahlt|zurückbezahlt|dinero|deuda|argent|dette|soldi|debito)(?!\p{L})/iu;
/** Whether a clause speaks of paying: "my book back" and "the dinner is off" end no debt. */
export const saysPaid = (clause: string): boolean =>
  saysOver(clause) && (MONEY.test(clause) || amountsIn(clause).length > 0);

const OWED_TO_ME =
  /(?<!\p{L})(?:owes? (?:me|us)|schulde[nt]? (?:mir|uns)|me debe|me doit|mi deve)(?!\p{L})/iu;
const OWED_BY_ME = /(?<!\p{L})(?:i|we)(?: \p{L}+)? owe(?!\p{L})|(?<!\p{L})ich schulde(?!\p{L})/iu;
/** Who owes, in words about a debt: the owner, somebody else, or it is not said. */
export const whoOwes = (text: string): 'me' | 'them' | null =>
  OWED_TO_ME.test(text) ? 'them' : OWED_BY_ME.test(text) ? 'me' : null;
/** Whose debt is over, by who paid. "Nora and I are even" does not say. */
function whoPaid(text: string): 'me' | 'them' | null {
  const owes = whoOwes(text.replace(/don['’]?t |no longer /giu, ''));
  if (owes !== null) return owes;
  if (/(?<!\p{L})(?:me|us|mir|uns|my money|mein geld)(?!\p{L})/iu.test(text)) return 'them';
  if (/(?<!\p{L})(?:even|square|quits|quitt)(?!\p{L})/iu.test(text)) return null;
  return /(?<!\p{L})(?:i|we|ich|wir)(?!\p{L})/iu.test(text) ? 'me' : null;
}

const sumOf = (amount: string): string => amount.replace(/[.,](?=\d{3}(?!\d))/g, '').replace(/[^\d.,]/g, '');
/** Names of people stand with a capital, and not after an article. */
const PERSON =
  /(?<!(?:the|a|an|my|your|for|der|die|das|den|dem|ein|eine|einen|mein|meine|für) )(?<!\p{L})\p{Lu}\p{L}+/gu;

/**
 * The open debts that words about paying can be of: whom they name, who paid, and the sum and the reason when they say
 * one. `sure`: they fit one debt and no other.
 */
export function debtsPaid(
  words: string,
  at: Place | null,
  rows: readonly Fact[],
): { rows: Fact[]; sure: boolean } {
  const kind = predicateOf('debt');
  const clause = naming(words, at, kind);
  const said = namesIn(clause, kind);
  const people = (text: string): string[] =>
    (text.match(PERSON) ?? []).map(plain).filter((w) => namesIn(w, kind).length > 0);
  const sums = amountsIn(clause).map(sumOf);
  const payer = whoPaid(clause);
  const scored = rows.flatMap((f) => {
    const names = namesOfRow(f);
    const owes = isOneSubject(f.subject, 'owner') ? (whoOwes(f.value) ?? 'me') : 'them';
    if (payer !== null && payer !== owes) return [];
    const mine = amountsIn(f.value).map(sumOf);
    if (sums.length > 0 && mine.length > 0 && !sums.some((s) => mine.includes(s))) return [];
    const here = people(clause);
    const called = people(`${f.subject} ${f.value}`);
    const there = called.length > 0 ? called : namesIn(secondOf(f.predicate).replaceAll('_', ' '), kind);
    if (here.length > 0 && there.length > 0 && !here.some((p) => isIn(there, p))) return [];
    const n = said.filter((w) => isIn(names, w)).length;
    const isSum = sums.length > 0 && mine.length > 0;
    return n === 0 && (said.length > 0 || !isSum) ? [] : [{ f, n: n + (isSum ? 1 : 0) }];
  });
  const best = scored.filter((x) => x.n === Math.max(...scored.map((y) => y.n))).map((x) => x.f);
  // "For the taxi" is a debt of its own when the known one is for the tickets.
  const reason = /(?<!\p{L})(?:for|für|por|pour|per)(?!\p{L})(.*)/iu.exec(clause)?.[1] ?? '';
  const why = namesIn(reason, kind).filter((w) => !people(clause).includes(w));
  const fits = why.length === 0 || best.some((f) => why.some((w) => isIn(namesOfRow(f), w)));
  return { rows: best, sure: best.length === 1 && fits };
}
