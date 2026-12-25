import type { JsonObject } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { Stems } from '../../memory/retrieve/stems.ts';
import { HIDDEN, plain } from '../../memory/tombstones.ts';
import type { ActionFacts, ToolContext } from '../../tools/types.ts';
import { type Kept, type Says, gradesOf } from './comparison.ts';
import { sentencesOf } from './sent-on.ts';
import { type KeptFact, isAnyShown } from './sources.ts';

/** A bot in a space: who asks or who is told. */
export interface Who {
  bot: string;
  space: string;
}
/** Who tells it, and in which thread it was read. */
export interface Teller extends Who {
  threadId: string;
}
/** A text in its parts, as the tool was given them: strings and lists of them. */
export interface Saying<T> {
  from: Teller;
  to: Who;
  attended: boolean;
  parts: T;
  textOf: (parts: T) => string;
}
/** `leftOut`: the sentences that nobody was there to be asked about. */
export interface Said<T> {
  parts: T;
  leftOut: string[];
  /** The owner is to be asked before it is told. */
  tells: boolean;
  /** Sentences that may as well mean something else: they are told, and the owner reads it and can take it back. */
  doubts: string[];
}
type Whole = Pick<Said<object>, 'tells' | 'doubts'>;

/** For whoever has said it: what did not go over, and why. */
export const leftOutOf = ({ leftOut }: Pick<Said<object>, 'leftOut'>, name: string): JsonObject =>
  leftOut.length === 0
    ? {}
    : { leftOut, why: `${name} has not been told this, and nobody was there to be asked.` };

/**
 * What code can tell of a text that goes from one bot to another: whether something sensitive stands in it that the one may
 * know and the other may not (R-526, R-543). It compares words and numbers. A thing said in quite other words is not found.
 */
export class Telling {
  readonly #stems = new Stems();
  readonly #blob: (sha256: string) => Buffer | null;
  readonly #canUndo: (r: Reader, from: Teller, to: Who) => boolean;

  constructor(
    blob: (sha256: string) => Buffer | null,
    canUndo: (r: Reader, from: Teller, to: Who) => boolean,
  ) {
    this.#blob = blob;
    this.#canUndo = canUndo;
  }

  /**
   * Whether the owner is asked before the whole text is told. What is only doubtful goes unasked while they are there to
   * read of it, and where it can be taken back: to a bot of theirs in the same space.
   */
  whole(r: Reader, o: Omit<Saying<string>, 'textOf'>): Whole {
    return this.#whole(r, o, keptFrom(r, o.from, o.to));
  }
  #whole(r: Reader, o: Omit<Saying<string>, 'textOf'>, kept: readonly (Kept & KeptFact)[]): Whole {
    const says = this.#says(r, o.from, kept, o.parts);
    const goes = o.attended && o.from.space === o.to.space && this.#canUndo(r, o.from, o.to);
    if (says !== 'maybe' || !goes) return { tells: says !== null, doubts: [] };
    const doubts = sentencesOf(o.parts).flatMap((s) =>
      this.#says(r, o.from, kept, s) === null ? [] : [s.trim()],
    );
    return { tells: false, doubts: doubts.length === 0 ? [o.parts.trim()] : doubts };
  }
  #says(r: Reader, from: Teller, kept: readonly (Kept & KeptFact)[], text: string): Says {
    const grades = gradesOf(this.#stems, text, kept);
    const isSaid = (as: Says): boolean =>
      grades.some((g) => g.anywhere === as) ||
      isAnyShown(
        ...([r, from.threadId, kept.filter((_, n) => grades[n]?.shown === as), this.#blob] as const),
      );
    return isSaid('sure') ? 'sure' : isSaid('maybe') ? 'maybe' : null;
  }

  /**
   * What goes over when nobody is there to be asked: the same without the sentences that tell it (R-543). The owner is asked
   * all the same when that leaves nothing of a part which has to be there, or when the rest still tells it.
   */
  said<T extends object>(r: Reader, o: Saying<T>): Said<T> {
    const kept = keptFrom(r, o.from, o.to);
    const whole = this.#whole(r, { ...o, parts: o.textOf(o.parts) }, kept);
    if (!whole.tells || o.attended) return { parts: o.parts, leftOut: [], ...whole };
    const tells = (text: string): boolean => this.#says(r, o.from, kept, text) !== null;
    const leftOut: string[] = [];
    const without = (text: string): string =>
      sentencesOf(text)
        .filter((s) => {
          const isLeft = tells(s);
          if (isLeft) leftOut.push(s.trim());
          return !isLeft;
        })
        .join('')
        .trim();
    const entries = Object.entries(o.parts).map(([name, part]: [string, unknown]) => [
      name,
      typeof part === 'string'
        ? without(part)
        : (part as string[]).map(without).filter((text) => text !== ''),
    ]);
    const parts = Object.fromEntries(entries) as T;
    return entries.some(([, part]) => part === '') || tells(o.textOf(parts))
      ? { parts: o.parts, leftOut: [], ...whole }
      : { parts, leftOut, tells: false, doubts: [] };
  }

  /** What the owner is asked about before it is told: the whole text. */
  asks(to: Who, text: string, more: JsonObject = {}): ActionFacts {
    return {
      ...{ subject: null, risks: [], account: null, machine: 'host' },
      target: { bot: to.bot, ...more, tells: true },
      payload: new TextEncoder().encode(JSON.stringify({ text })),
    };
  }

  /**
   * What goes over, in the transaction that tells it: all that the owner has allowed, or what needs no yes. Nothing has
   * come to be known since the question that the owner was not asked about.
   */
  toSay<T extends object>(r: Reader, { approved }: Pick<ToolContext, 'approved'>, o: Saying<T>): Said<T> {
    if (approved?.target['tells'] === true) return { parts: o.parts, leftOut: [], tells: true, doubts: [] };
    const said = this.said(r, o);
    if (!said.tells) return said;
    throw new XinuError(
      'policy_blocked',
      `this tells ${o.to.bot} something sensitive that it has not been told, and the owner is asked about it first; leave it out (reason sensitive)`,
      { reason: 'sensitive' },
    );
  }

  close(): void {
    this.#stems.close();
  }
}

/** Also what was so before: an old address is as much theirs as the new one. */
function keptFrom(r: Reader, from: Who, to: Who): (Kept & KeptFact)[] {
  if (from.bot === to.bot && from.space === to.space) return [];
  const rows = r
    .prepare(
      `SELECT f.id, f.scope, f.predicate, f.value, f.known_to, f.source_msg, t.bot, t.space FROM facts f
       LEFT JOIN threads t ON 'thread:' || t.id = f.scope
       WHERE f.sensitivity = 'sensitive' AND f.value <> '(none)' AND f.id NOT IN (${HIDDEN})`,
    )
    .all()
    .map((row) => ({
      ...{ id: String(row['id']), predicate: String(row['predicate']), value: String(row['value']) },
      sourceMsg: row['source_msg'] === null ? null : String(row['source_msg']),
      isKnownBy(who: Who): boolean {
        const told = row['known_to'] === null ? null : (JSON.parse(String(row['known_to'])) as string[]);
        if (told !== null && !told.includes(who.bot)) return false;
        const places = ['owner', `space:${who.space}`, `bot:${who.bot}@${who.space}`];
        return (
          places.includes(String(row['scope'])) || (row['bot'] === who.bot && row['space'] === who.space)
        );
      },
    }));
  const known = new Set(rows.filter((k) => k.isKnownBy(to)).map((k) => plain(k.value)));
  return rows.filter((k) => k.isKnownBy(from) && !known.has(plain(k.value)));
}
