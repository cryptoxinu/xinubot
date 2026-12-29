import type { Labels } from '@xinu/proto';
import type { Tx } from '../store/index.ts';
import type { Ledger } from './ledger.ts';
import { MOST_VALUE } from './ledger.ts';
import { checkSensitive } from './files.ts';
import { placeOf } from './place.ts';
import { PREDICATES, hasMeasuredName, predicateKey, predicateOf, spoken, valueKey } from './predicates.ts';
import type { HybridRetriever } from './retrieve/retriever.ts';
import { isTombstoned } from './tombstones.ts';
import type { Fact, Kept, NewFact, Reader } from './types.ts';

/** One thing that an earlier assistant had written down of its owner (L15). */
export interface OldEntry {
  text: string;
  space: string;
  /** Who alone hears of it when it is sensitive. */
  bot: string;
  /** The day that it names itself. */
  since?: number;
  at: number;
  /** The import that it came with. */
  source: string;
  /** For the purge of what came in with it. */
  labels: Labels;
}
/** What an import may do in memory: ask that something be kept, and nothing else. */
export interface OldMemory {
  read(o: OldEntry): NewFact;
  /** Waits for the owner's yes, whatever it says. Throws for a secret and for what was forgotten. */
  propose(t: Tx, f: NewFact): Kept;
  isForgotten(r: Reader, f: NewFact): boolean;
  /** The fact in force that says the same of the same thing. */
  known(r: Reader, f: NewFact): Fact | null;
  /** The fact in force that says something else of the same thing. */
  against(r: Reader, f: NewFact): Fact | null;
  /** Whether a text says something of the kinds of R-025, or a value that is known to be sensitive. */
  isSensitive(r: Reader, text: string): boolean;
}
declare module '../host.ts' {
  interface PortMap {
    oldMemory: OldMemory;
  }
}

export const LONGEST_ENTRY = MOST_VALUE;
/** For a sentence of which nobody can say what kind of thing it is. It stands as it was written. */
const KNOWN = 'known';
const OWNER = String.raw`(?:the )?(?:user|owner|human)|i|he|she|they|my|his|her|their|your|you`;
const IS_OWNER = new RegExp(`^(?:${OWNER})$`, 'iu');
const quoted = (w: string): string => w.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
/** Registered relations, longest first. A single word needs a measured value of a named thing below. */
const VERBS = PREDICATES.flatMap((p) =>
  [p.slug.replaceAll('_', ' '), ...p.same].filter((w) => w.includes(' ') || p.each),
)
  .sort((a, b) => b.length - a.length)
  .map(quoted)
  .join('|');
const NAMED =
  /^(?:(?<whose>[^:]{1,60}?)(?:['’]s|(?<=\b(?:my|his|her|their|your))) +)?(?<what>[^:]{2,40}): +(?<value>\S.*)$/isu;
const IS =
  /^(?<whose>.{1,60}?)(?:['’]s|(?<=\b(?:my|his|her|their|your))) +(?<what>[\p{L} -]{2,40}?) (?:is|are) +(?<value>\S.*)$/isu;
const DOES = new RegExp(
  String.raw`^(?:(?<whose>${OWNER}|\p{Lu}[\p{L}\p{M}'’-]*(?: \p{Lu}[\p{L}\p{M}'’-]*)?) +)?(?:is +|am +|are +)?(?<what>${VERBS}) +(?<value>\S.*)$`,
  'isu',
);

/** What an entry is about. Only a kind that memory knows gets a key of its own; nothing is guessed from other words. */
function keyOf(text: string): { subject: string; predicate: string; value: string } {
  const line = text.replace(/\s+/g, ' ').trim();
  for (const form of [NAMED, IS, DOES]) {
    const { whose, what = '', value = '' } = form.exec(line)?.groups ?? {};
    if (what === '') continue;
    const said = value.replace(/\.$/, '');
    if (form === DOES && !what.includes(' ') && (!IS_OWNER.test(whose ?? '') || !hasMeasuredName(said)))
      continue;
    const predicate = predicateKey(what, said);
    if (predicateOf(predicate) === undefined) continue;
    const subject = whose?.trim() ?? 'owner';
    return { subject: IS_OWNER.test(subject) ? 'owner' : subject, predicate, value: said };
  }
  return { subject: 'owner', predicate: `${KNOWN}/${valueKey(line)}`, value: line };
}

export function oldMemory(o: { ledger: Ledger; retriever: Pick<HybridRetriever, 'stems'> }): OldMemory {
  const { ledger, retriever } = o;
  return {
    read({ text, space, bot, since, at, source, labels }) {
      const { subject, predicate, value } = keyOf(text);
      const named = retriever.stems.predicates(`${spoken(predicate)} ${value}`);
      const sensitive = [predicate, ...named].some((p) => (predicateOf(p)?.sensitive ?? null) !== null);
      const place = placeOf({
        ...{ ctx: { bot, space, threadId: '' }, about: 'person', subject, predicate: predicateOf(predicate) },
        ...{ sensitive, word: undefined, bothSpaces: false, shared: false },
      });
      return {
        ...{ kind: 'fact', subject, predicate, value, sensitive, unsure: false, ...place },
        // An import is for one space: also what is the same everywhere is known in the other one only from the owner.
        ...{ scope: `space:${space}`, space },
        validFrom: since === undefined ? at : Math.min(since, at),
        ...{ origin: 'imported', labels, source },
      };
    },
    propose(t, f) {
      const { direct, ...wish } = f;
      void direct;
      return ledger.write(t, wish);
    },
    isForgotten: (r, f) => isTombstoned(r, f),
    known: (r, f) => ledger.known(r, f),
    against: (r, f) => ledger.against(r, f),
    // Imported notes are not necessarily assertions. Even a fragment naming a sensitive predicate needs review.
    isSensitive: (r, text) =>
      retriever.stems.predicates(text).some((p) => (predicateOf(p)?.sensitive ?? null) !== null) ||
      !checkSensitive(r, retriever.stems, text).ok,
  };
}
