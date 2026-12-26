import { XinuError } from '../../errors.ts';
import { type Day, absolute, withIsoDays } from '../dates.ts';
import { type Ledger, NONE_VALUE } from '../ledger.ts';
import { valueKey } from '../predicates.ts';
import { holds, plain } from '../tombstones.ts';
import type { Tx } from '../../store/index.ts';
import type { Fact, Reader } from '../types.ts';
import type { Placed } from './apply.ts';
import { type Decision, SAID, STATES, type Turn } from './decide.ts';
import { type Sentence, clausesOf, sentencesOf } from './own-words.ts';
import { type Place, plainQuotes, saysLittle } from './phrases.ts';

/** A sentence that code kept as it stood while no model answered, and where it stands in what is read now. */
interface Kept {
  row: Fact;
  message: string;
  /** On which it was said. */
  day: Day;
  sentence: Sentence;
}
const wordsOf = (text: string): string[] => plain(text).match(/[\p{L}\p{N}]+/gu) ?? [];

export function sentencesKept(r: Reader, ledger: Ledger, t: Turn): Kept[] {
  return (t.parts ?? []).flatMap((p) => {
    const rows = ledger
      .fromMessage(r, p.id)
      .filter((f) => f.validTo === null && f.predicate.startsWith(`${SAID}/`));
    const inside = sentencesOf(t.words).filter((s) => p.start <= s.start && s.start < p.end);
    return rows.flatMap((row): Kept[] => {
      const words = wordsOf(withIsoDays(row.value, p.day));
      const sentence = inside.find((s) => {
        const own = new Set(wordsOf(withIsoDays(s.text, p.day)));
        return words.every((w) => own.has(w));
      });
      return sentence === undefined ? [] : [{ row, message: p.id, day: p.day, sentence }];
    });
  });
}

/** What the owner has said of who knows such a sentence holds for what a reading makes of its message. */
export function asTheOwnerSaid(
  decisions: readonly Decision[],
  kept: readonly Kept[],
  space: string,
): Decision[] {
  return decisions.map((d) => {
    const s = d.do === 'which' ? d.statement : d;
    if (s.do !== 'keep' || !(s.scope === 'owner' || s.scope.startsWith('space:'))) return d;
    const by = kept.find((k) => k.message === d.from?.message && k.row.knownBy === 'owner')?.row;
    if (by === undefined || (by.knownTo === null && s.scope === 'owner')) return d;
    const known = {
      ...{ scope: `space:${space}`, space, knownTo: by.knownTo, knownBy: 'owner' as const },
    };
    return d.do === 'which' ? { ...d, statement: { ...d.statement, ...known } } : { ...d, ...known };
  });
}

/**
 * Such a sentence gives way to what a reading has made of it. What no row says of it stays: as a row of its own where it
 * can stand alone, and else as the whole sentence. Either way the sentence is tied to each of those rows, so that to
 * forget one of them leaves nothing that still says it.
 */
export function giveWay(
  t: Tx,
  ledger: Ledger,
  turn: Turn,
  kept: readonly Kept[],
  placed: readonly Placed[],
): void {
  for (const one of kept) {
    const { row, sentence } = one;
    const phrases = turn.phrases.filter((p) => p.sentence.start === sentence.start).map((p) => p.said);
    const clauses = clausesOf(sentence.text)
      .filter((c) => {
        const text = plainQuotes(sentence.text.slice(c.start, c.end)).toLowerCase();
        return !saysLittle(phrases.reduce((left, said) => left.replace(said, ' '), text));
      })
      .map((c) => ({
        ...c,
        by: placed.filter(
          ({ place }) => place.start < sentence.start + c.end && sentence.start + c.start < place.end,
        ),
      }));
    const made = [
      ...new Set(clauses.flatMap((c) => c.by.map(({ id }) => ledger.current(t, id)?.id ?? id))),
    ].filter((id) => id !== row.id);
    if (made.length === 0) continue;
    const left = leftOf(
      sentence.text,
      clauses.filter((c) => c.by.length === 0),
    );
    const said = made.flatMap((id) => ledger.read(t, id)?.value ?? []).filter((v) => v !== NONE_VALUE);
    const isWhole = !left.every(
      (text) => row.kind === 'fact' && standsAlone(text) && !said.some((v) => holds(plain(text), plain(v))),
    );
    const others = isWhole ? null : keepLeft(t, ledger, one, left);
    ledger.giveWay(t, row.id, [...made, ...(others ?? [])], { stays: others === null });
  }
}
/** What is left over of a sentence, clauses that stand side by side together. */
function leftOf(sentence: string, clauses: readonly Place[]): string[] {
  const runs: Place[] = [];
  for (const { start, end } of clauses) {
    const last = runs.at(-1);
    if (last?.end === start) last.end = end;
    else runs.push({ start, end });
  }
  return runs.map((r) =>
    sentence
      .slice(r.start, r.end)
      .replace(/^[\s,;:.–—-]*(?:(?:and|but)\s+)?/iu, '')
      .replace(/[\s,;:–—-]+$/u, ''),
  );
}
/** Each as a row of its own, or null when the ledger takes one of them not. */
function keepLeft(t: Tx, ledger: Ledger, { row, day }: Kept, left: readonly string[]): string[] | null {
  const { kind, scope, space, subject, origin, labels, sensitive, knownTo, knownBy, unsure, validFrom } = row;
  try {
    return t.savepoint(() =>
      left.map((text) => {
        const value = absolute(text, day);
        return ledger.write(t, {
          ...{ kind, scope, space, subject, origin, labels, sensitive, knownTo, knownBy, unsure, validFrom },
          ...{ predicate: `${SAID}/${valueKey(value)}`, value, source: row.source ?? '' },
        }).id;
      }),
    );
  } catch (e) {
    if (!(e instanceof XinuError) || !['invalid_argument', 'conflict'].includes(e.code)) throw e;
    return null;
  }
}
/** It goes on from what was said before it, or speaks of a thing that only the words before it name. */
const HANGS_ON =
  /^(?:because|although|though|while|whereas|so|which|who|whose|where|when|until|if|unless|since|as|than|or|then|now)(?!\p{L})|(?<!\p{L})(?:he|she|it|they|him|her|them|his|hers|its|theirs?|this|that|these|those|both|too|also)(?!\p{L})/iu;
const OF_THE_OWNER = /^(?:i|we|my|our)(?!\p{L})/iu;
/** Whether a clause says a thing by itself: it names what it speaks of, and says something of it. */
function standsAlone(text: string): boolean {
  const at = text.search(STATES);
  if (at < 0 || HANGS_ON.test(text)) return false;
  return OF_THE_OWNER.test(text) || !saysLittle(text.slice(0, at));
}
