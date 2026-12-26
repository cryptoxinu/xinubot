import type { JsonObject } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { Stems } from '../../memory/retrieve/stems.ts';
import { HIDDEN, plain } from '../../memory/tombstones.ts';
import { NeverBegun } from '../../tools/limits.ts';
import type { ActionFacts, ToolContext } from '../../tools/types.ts';
import { type Kept, type Says, gradesOf, withoutOwn } from './comparison.ts';
import { allowedBy } from './ordered.ts';
import { sentencesOf } from './sent-on.ts';
import { type KeptFact, shownTo } from './sources.ts';

/** A bot in a space: who asks or who is told. */
export interface Who {
  bot: string;
  space: string;
}
/** The run that tells it, and its thread. */
export interface Teller extends Who {
  id: string;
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
  /** The facts that the text tells, and that the owner is asked about. */
  about: string[];
  /** Sentences that may as well mean something else: they are told, and the owner reads it and can take it back. */
  doubts: string[];
  /** What it surely tells and nobody is asked about, as the owner has ordered it or has said yes before. */
  passed: Passed[];
  /** The owner has just read the whole of it on a card. */
  isSeen: boolean;
}
/** A fact with the sentences that tell it. */
export interface Passed {
  fact: string;
  said: string[];
}
type Whole = Pick<Said<object>, 'tells' | 'about' | 'doubts' | 'passed'>;
/** What a text says of a fact. `isSure`: it says that very thing, whether or not this run was shown it. */
interface Told {
  fact: Hidden;
  says: Exclude<Says, null>;
  isSure: boolean;
}
/** A fact that one bot knows and the other does not. */
type Hidden = Kept & KeptFact & { isStrict: boolean };
const RANK = { none: 0, maybe: 1, sure: 2 } as const;
const rank = (x: Says): number => RANK[x ?? 'none'];
const doubtOf = (shown: Says): Says => (shown === 'sure' ? 'maybe' : null);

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
  readonly #namesOf: (r: Reader, bot: string) => string[];
  readonly #keptSince: (r: Reader, threadId: string, to: Who) => number;

  constructor(o: {
    blob: (sha256: string) => Buffer | null;
    canUndo: (r: Reader, from: Teller, to: Who) => boolean;
    namesOf: (r: Reader, bot: string) => string[];
    keptSince: (r: Reader, threadId: string, to: Who) => number;
  }) {
    this.#blob = o.blob;
    this.#canUndo = o.canUndo;
    this.#namesOf = o.namesOf;
    this.#keptSince = o.keptSince;
  }

  /**
   * Whether the owner is asked before the whole text is told. What is only doubtful goes unasked while they are there to
   * read of it, and where it can be taken back: to a bot of theirs in the same space.
   */
  whole(r: Reader, o: Omit<Saying<string>, 'textOf'>): Whole {
    return this.#whole(r, o, keptFrom(r, o.from, o.to));
  }
  #whole(r: Reader, o: Omit<Saying<string>, 'textOf'>, kept: readonly Hidden[]): Whole {
    const { told, allowed } = this.#told(r, o, kept, o.parts);
    const passed = this.#passed(r, o, allowed);
    const goes = o.attended && o.from.space === o.to.space && this.#canUndo(r, o.from, o.to);
    const asked = told.filter((x) => !goes || x.says === 'sure' || x.fact.isStrict);
    if (asked.length > 0) {
      const about = asked.filter((x) => !x.fact.isStrict).map((x) => x.fact.id);
      return { tells: true, about: about.toSorted(), doubts: [], passed };
    }
    if (told.length === 0) return { tells: false, about: [], doubts: [], passed };
    const doubts = sentencesOf(o.parts).flatMap((s) =>
      this.#told(r, o, kept, s).told.length === 0 ? [] : [s.trim()],
    );
    return { tells: false, about: [], doubts: doubts.length === 0 ? [o.parts.trim()] : doubts, passed };
  }
  #passed(r: Reader, o: Pick<Saying<string>, 'from' | 'parts'>, allowed: readonly Told[]): Passed[] {
    return allowed
      .filter((x) => x.isSure)
      .map(({ fact }) => {
        const said = sentencesOf(o.parts).filter((s) => this.#says(r, o.from, [fact], s).length > 0);
        return { fact: fact.id, said: (said.length === 0 ? [o.parts] : said).map((s) => s.trim()) };
      });
  }
  /** Whether the one knows anything that the other has not been told. */
  knowsMore = (r: Reader, from: Who, to: Who): boolean => keptFrom(r, from, to).length > 0;

  /** The owner has asked for just this to be passed on as it is. For a fact whose bots they have named that is no yes. */
  asWished(r: Reader, o: Omit<Saying<string>, 'textOf'>): Whole {
    const kept = keptFrom(r, o.from, o.to);
    const said = this.#says(r, o.from, kept, o.parts);
    if (said.some((x) => x.fact.isStrict)) return this.#whole(r, o, kept);
    return { tells: false, about: [], doubts: [], passed: this.#passed(r, o, said) };
  }

  /** What the text says of these facts, and beside it what of that the owner has allowed with an order or a yes. */
  #told(
    r: Reader,
    { from, to }: Pick<Saying<string>, 'from' | 'to'>,
    kept: readonly Hidden[],
    text: string,
  ): { told: Told[]; allowed: Told[] } {
    const said = this.#says(r, from, kept, text);
    if (said.length === 0) return { told: [], allowed: [] };
    const yes = allowedBy(r, from.threadId, to, {
      ...{ names: this.#namesOf(r, to.bot), since: this.#keptSince(r, from.threadId, to) },
    });
    const told = said.flatMap((x) => {
      if (x.fact.isStrict) return [x];
      if (yes.facts.has(x.fact.id)) return [];
      const orders = yes.orders.filter(
        (order) => rank(gradesOf(this.#stems, order, [x.fact])[0]?.shown ?? null) >= rank(x.says),
      );
      if (orders.length === 0) return [x];
      return this.#says(r, from, [x.fact], withoutOwn(this.#stems, text, orders), text);
    });
    return { told, allowed: said.filter((x) => !told.some((y) => y.fact === x.fact)) };
  }
  #says(r: Reader, from: Teller, kept: readonly Hidden[], text: string, about = text): Told[] {
    let isShown: ((fact: KeptFact) => boolean) | null = null;
    return gradesOf(this.#stems, text, kept, about).flatMap(({ anywhere, shown }, n) => {
      const fact = kept[n];
      if (fact === undefined || rank(shown) === 0) return [];
      isShown ??= shownTo(r, from, this.#blob);
      // What it surely says is at least a doubt, also when only an earlier run was shown it: nobody else could have.
      const says = rank(shown) > rank(anywhere) && isShown(fact) ? shown : (anywhere ?? doubtOf(shown));
      return says === null ? [] : [{ fact, says, isSure: shown === 'sure' || anywhere === 'sure' }];
    });
  }

  /**
   * What goes over when nobody is there to be asked: the same without the sentences that tell it (R-543). The owner is asked
   * all the same when that leaves nothing of a part which has to be there, or when the rest still tells it.
   */
  said<T extends object>(r: Reader, o: Saying<T>): Said<T> {
    const kept = keptFrom(r, o.from, o.to);
    const whole = this.#whole(r, { ...o, parts: o.textOf(o.parts) }, kept);
    const asIs = { parts: o.parts, leftOut: [], ...whole, isSeen: false };
    if (!whole.tells || o.attended) return asIs;
    const tells = (text: string): boolean => this.#told(r, o, kept, text).told.length > 0;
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
      ? asIs
      : { ...asIs, ...this.#whole(r, { ...o, parts: o.textOf(parts) }, kept), parts, leftOut };
  }

  /** What the owner is asked about before it is told: the whole text. Their yes holds for these facts and that bot. */
  asks(to: Who, text: string, about: readonly string[], more: JsonObject = {}): ActionFacts {
    return {
      ...{ subject: null, risks: [], account: null, machine: 'host' },
      target: { bot: to.bot, ...more, tells: true, facts: [...about] },
      payload: new TextEncoder().encode(JSON.stringify({ text })),
    };
  }

  /**
   * What goes over, in the transaction that tells it: all that the owner has allowed, or what needs no yes. Nothing has
   * come to be known since the question that the owner was not asked about.
   */
  toSay<T extends object>(r: Reader, ctx: Pick<ToolContext, 'approved' | 'stepId'>, o: Saying<T>): Said<T> {
    if (ctx.approved?.target['tells'] === true) {
      this.requireStands(r, ctx.stepId, o);
      // Their yes is there, so all that it tells has passed by it.
      const { passed } = this.whole(r, { ...o, parts: o.textOf(o.parts) });
      return { parts: o.parts, leftOut: [], tells: true, about: [], doubts: [], passed, isSeen: true };
    }
    const said = this.said(r, o);
    if (!said.tells) return said;
    throw new XinuError(
      'policy_blocked',
      `this tells ${o.to.bot} something sensitive that it has not been told, and the owner is asked about it first; leave it out (reason sensitive)`,
      { reason: 'sensitive' },
    );
  }

  /** The yes on the card of this step is newer than the last word of the owner that something stays here. */
  requireStands(r: Reader, stepId: string, { from, to }: Pick<Saying<object>, 'from' | 'to'>): void {
    const yes = r
      .prepare(
        `SELECT max(p.created_at) AS at FROM actions a JOIN approvals p ON a.authorised_by = 'approval:' || p.id
         WHERE a.step_id = ?`,
      )
      .get([stepId]);
    if (Number(yes?.['at'] ?? 0) > this.#keptSince(r, from.threadId, to)) return;
    // With its reason, as "it was not done" alone would make the bot try it again.
    throw new NeverBegun(
      new XinuError(
        'policy_blocked',
        `the owner has said since that this stays from ${to.bot} (reason sensitive)`,
        {
          reason: 'sensitive',
        },
      ),
    );
  }

  close(): void {
    this.#stems.close();
  }
}

/** Also what was so before: an old address is as much theirs as the new one. */
function keptFrom(r: Reader, from: Who, to: Who): Hidden[] {
  if (from.bot === to.bot && from.space === to.space) return [];
  const rows = r
    .prepare(
      `SELECT f.id, f.scope, f.predicate, f.value, f.known_to, f.known_by, f.source_msg, t.bot, t.space FROM facts f
       LEFT JOIN threads t ON 'thread:' || t.id = f.scope
       WHERE f.sensitivity = 'sensitive' AND f.value <> '(none)' AND f.id NOT IN (${HIDDEN})`,
    )
    .all()
    .map((row) => ({
      ...{ id: String(row['id']), predicate: String(row['predicate']), value: String(row['value']) },
      sourceMsg: row['source_msg'] === null ? null : String(row['source_msg']),
      // The owner has said themselves who may know it, so no order in passing and no earlier yes says it for them.
      isStrict: row['known_by'] === 'owner' && row['known_to'] !== null,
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
