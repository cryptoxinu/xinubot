import type { KnownKind } from '../models/facts.ts';
import { modelName } from '../models/names.ts';
import type { ModelRef, Skipped } from '../models/types.ts';
import type { AnsweredBy } from '../store/messages.ts';
import type { Cause, Decision, Out } from './automatic.ts';
import type { Today } from './bounds.ts';
import { clockWords, reasonOf, sameModel, sameRef, speaksFor } from './labels.ts';
import type { ByAutomatic } from './types.ts';

const CAUSES: Readonly<Record<Cause, string>> = {
  background: 'this is work in the background',
  automation: 'this runs by itself',
  part: 'this is a part of the work',
  write_out: 'it writes in your name',
  careful: 'you asked for care',
  quick: 'you asked for a quick answer',
  light: 'it is a quick question',
  hard: 'this is hard work',
  routine: 'this is a simple task',
  code: 'this is work on code',
  review: 'this is a review',
  stakes: 'much hangs on the answer',
  goes_on: 'it goes on with hard work',
  plain: 'it is an ordinary question',
  stays: 'it has just read this talk',
};

export const causeWords = (cause: Cause): string => `because ${CAUSES[cause]}`;

/** The reason of what nobody has asked anything special of. */
export const PLAIN = causeWords('plain');

export const dollars = (micro: number): string => `$${(micro / 1_000_000).toFixed(2)}`;

/** The name of a model, and that of its sign-in where only this tells it from the other. */
export function shownName(
  known: readonly KnownKind[],
  ref: ModelRef,
  names?: ReadonlyMap<string, string>,
): string {
  const kind = known.find((k) => sameRef(k.ref, ref)) ?? known.find((k) => sameModel(k.ref, ref));
  const name = kind?.name ?? modelName(ref.model);
  const signIn = ref.profile === undefined ? undefined : names?.get(ref.profile);
  return signIn === undefined ? name : `${name} (${signIn})`;
}

export interface WordParts {
  known: readonly KnownKind[];
  /** The names of the sign-ins. */
  names: ReadonlyMap<string, string>;
  today: Pick<Today, 'carefulFrom' | 'spent'>;
  now: number;
  zone: string;
}
/** What follows the name of the model in the line under an answer: one reason, the one that explains the most. */
export function because(d: Decision, w: WordParts): string {
  if (d.instead !== undefined) {
    const [first] = d.chain;
    const isAlike = first !== undefined && sameModel(first, d.instead.ref);
    const name = shownName(w.known, d.instead.ref, isAlike ? w.names : undefined);
    return `because ${name} ${outWords(d.instead.out, w)}`;
  }
  if (d.money === 'careful')
    return `because today's spending has reached ${dollars(w.today.carefulFrom ?? w.today.spent)}`;
  if (d.money === 'left') return 'because little of the money for this is left';
  return causeWords(d.cause);
}

/** Behind a name: why it cannot answer, and until when. */
export function outWords(out: Out, { now, zone }: Pick<WordParts, 'now' | 'zone'>): string {
  if (out.until === undefined || out.until <= now) return reasonOf(out);
  const what = out.why === 'quota' ? 'is at its limit' : 'cannot answer';
  return `${what} until ${clockWords(out.until, now, zone)}`;
}

/**
 * What the talk keeps with an answer. When another one of the chain has answered than the first, the line says what
 * became of that one.
 */
export function answeredBy(
  known: readonly KnownKind[],
  a: {
    ref: ModelRef;
    passed: readonly Skipped[];
    chain: readonly ModelRef[];
    automatic?: ByAutomatic;
  },
): AnsweredBy {
  const { ref, automatic } = a;
  const { provider, model, profile } = ref;
  const who = {
    ...{ provider, model, name: shownName(known, ref) },
    ...(profile === undefined ? {} : { profile }),
  };
  const [first] = a.chain;
  // One that is not of the chain was chosen for something else, as for a picture.
  if (automatic === undefined || first === undefined || !a.chain.some((c) => speaksFor(c, ref))) return who;
  const { work, because: why, offer } = automatic;
  const left = a.passed.find((s) => speaksFor(first, s.ref));
  const reason = left === undefined ? 'did not answer' : reasonOf(left);
  const line = speaksFor(first, ref) ? why : `because ${shownName(known, first)} ${reason}`;
  return {
    ...{ ...who, work, line: `${who.name}, ${line}` },
    ...(offer === undefined ? {} : { offer }),
  };
}
