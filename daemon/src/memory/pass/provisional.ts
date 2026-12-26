import { withIsoDays } from '../dates.ts';
import type { Ledger } from '../ledger.ts';
import { plain } from '../tombstones.ts';
import type { Tx } from '../../store/index.ts';
import type { Fact, Reader } from '../types.ts';
import type { Placed } from './apply.ts';
import { type Decision, SAID, type Turn } from './decide.ts';
import { type Sentence, clausesOf, sentencesOf } from './own-words.ts';
import { plainQuotes, saysLittle } from './phrases.ts';

/** A sentence that code kept as it stood while no model answered, and where it stands in what is read now. */
interface Kept {
  row: Fact;
  message: string;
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
      return sentence === undefined ? [] : [{ row, message: p.id, sentence }];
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

/** Such a sentence gives way when a row says each of its clauses. Where one is left over, both stay: nothing is lost. */
export function giveWay(
  t: Tx,
  ledger: Ledger,
  turn: Turn,
  kept: readonly Kept[],
  placed: readonly Placed[],
): void {
  for (const { row, sentence } of kept) {
    const phrases = turn.phrases.filter((p) => p.sentence.start === sentence.start).map((p) => p.said);
    const clauses = clausesOf(sentence.text).filter((c) => {
      const text = plainQuotes(sentence.text.slice(c.start, c.end)).toLowerCase();
      return !saysLittle(phrases.reduce((left, said) => left.replace(said, ' '), text));
    });
    const by = clauses.map((c) =>
      placed.find(
        ({ place }) => place.start < sentence.start + c.end && sentence.start + c.start < place.end,
      ),
    );
    const [first] = by;
    if (first === undefined || by.includes(undefined)) continue;
    ledger.giveWay(t, row.id, ledger.current(t, first.id)?.id ?? first.id);
  }
}
