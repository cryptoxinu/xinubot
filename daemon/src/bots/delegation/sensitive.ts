import type { JsonObject } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { Stems } from '../../memory/retrieve/stems.ts';
import { HIDDEN, plain } from '../../memory/tombstones.ts';
import { NeverBegun } from '../../tools/limits.ts';
import type { ActionFacts, ToolContext } from '../../tools/types.ts';
import { type Kept, type Says, gradesOf } from './comparison.ts';
import { sentencesOf } from './sentences.ts';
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
  /** What it tells and nobody is asked about, as the owner has ordered it or has said yes before. */
  passed: Passed[];
  /** What the policy holds against the owner's words. Null: no order answers it, and a card asks. */
  forOrder: ActionFacts['tells'] | null;
  /** The owner has just read the whole of it on a card. */
  isSeen: boolean;
}
/** A fact with the sentences that tell it. */
export interface Passed {
  fact: string;
  said: string[];
}
type Whole = Pick<Said<object>, 'tells' | 'about' | 'doubts' | 'passed' | 'forOrder'>;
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
  readonly #spokenOf: (r: Reader, threadId: string, to: Who) => number;

  constructor(o: {
    blob: (sha256: string) => Buffer | null;
    canUndo: (r: Reader, from: Teller, to: Who) => boolean;
    namesOf: (r: Reader, bot: string) => string[];
    spokenOf: (r: Reader, threadId: string, to: Who) => number;
  }) {
    this.#blob = o.blob;
    this.#canUndo = o.canUndo;
    this.#namesOf = o.namesOf;
    this.#spokenOf = o.spokenOf;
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
      const telling = this.#sentences(r, o, asked);
      const isTheirs = asked.some((x) => x.fact.isStrict);
      const forOrder = isTheirs ? null : this.forOrder(r, o, telling.join(' '));
      return { tells: true, about: about.toSorted(), doubts: [], passed, forOrder };
    }
    const goesOver = { tells: false, about: [], passed, forOrder: null };
    if (told.length === 0) return { ...goesOver, doubts: [] };
    const doubts = sentencesOf(o.parts).flatMap((s) =>
      this.#told(r, o, kept, s).told.length === 0 ? [] : [s.trim()],
    );
    return { ...goesOver, doubts: doubts.length === 0 ? [o.parts.trim()] : doubts };
  }
  /** The sentences that tell these facts, or the whole where only all of it does. */
  #sentences(r: Reader, o: Pick<Saying<string>, 'from' | 'parts'>, told: readonly Told[]): string[] {
    const facts = told.map((x) => x.fact);
    const said = sentencesOf(o.parts).filter((s) => this.#says(r, o.from, facts, s).length > 0);
    return (said.length === 0 ? [o.parts] : said).map((s) => s.trim());
  }
  #passed(r: Reader, o: Pick<Saying<string>, 'from' | 'parts'>, allowed: readonly Told[]): Passed[] {
    return allowed.map((x) => ({ fact: x.fact.id, said: this.#sentences(r, o, [x]) }));
  }
  /**
   * What this act tells that bot, for the policy to hold against what the owner has said (R-708). Null when they have
   * spoken of the bot, or have taken something back from it, since they gave this work: then a card asks.
   */
  forOrder(r: Reader, { from, to }: Pick<Saying<string>, 'from' | 'to'>, what: string): Whole['forOrder'] {
    const given = r
      .prepare(
        `SELECT max(e.seq) AS seq FROM messages m
         JOIN events e ON e.thread_id = m.thread_id AND e.type = 'message.created' AND e.payload ->> '$.message.id' = m.id
         WHERE m.role = 'owner' AND m.run_id IN (?1, (SELECT root_id FROM runs WHERE id = ?1))`,
      )
      .get([from.id]);
    const isNewest = Number(given?.['seq'] ?? -1) >= this.#spokenOf(r, from.threadId, to);
    return isNewest ? { bot: this.#namesOf(r, to.bot).at(-1) ?? to.bot, what } : null;
  }
  /** Whether the one knows anything that the other has not been told. */
  knowsMore = (r: Reader, from: Who, to: Who): boolean => keptFrom(r, from, to).length > 0;

  /** What the text says of these facts, and beside it what of that the owner has allowed with an order or a yes. */
  #told(
    r: Reader,
    { from, to }: Pick<Saying<string>, 'from' | 'to'>,
    kept: readonly Hidden[],
    text: string,
  ): { told: Told[]; allowed: Told[] } {
    const said = this.#says(r, from, kept, text);
    if (said.length === 0) return { told: [], allowed: [] };
    const yes = this.#allowed(r, from.threadId, to);
    const passes = ({ fact }: Told): boolean => !fact.isStrict && yes.has(fact.id);
    return { told: said.filter((x) => !passes(x)), allowed: said.filter((x) => passes(x) && x.isSure) };
  }
  /**
   * The facts that this bot may be told since the owner last spoke of it (R-543): a card has told of them and they allowed
   * it, or it has heard them from this very chat already by their order.
   */
  #allowed(r: Reader, threadId: string, to: Who): ReadonlySet<string> {
    const facts = r
      .prepare(
        `SELECT DISTINCT f.value AS id FROM actions a JOIN approvals p ON a.authorised_by = 'approval:' || p.id,
           json_each(a.target, '$.facts') f
         WHERE a.tool IN ('consult_bot', 'spawn_task', 'task') AND a.target ->> 'tells' = 1
           AND a.target ->> 'bot' = ?1 AND coalesce(a.target ->> 'space', a.space) = ?2
           AND p.decision <> 'deny' AND p.seq >= ?3
           AND NOT EXISTS (SELECT 1 FROM devices d WHERE d.id = p.device_id AND d.is_owners = 0)
         UNION SELECT fact_id FROM told_facts WHERE bot = ?1 AND space = ?2 AND seq >= ?3 AND thread_id = ?4`,
      )
      .all([to.bot, to.space, this.#spokenOf(r, threadId, to), threadId]);
    return new Set(facts.map((f) => String(f['id'])));
  }
  #says(r: Reader, from: Teller, kept: readonly Hidden[], text: string): Told[] {
    let isShown: ((fact: KeptFact) => boolean) | null = null;
    return gradesOf(this.#stems, text, kept).flatMap(({ anywhere, shown }, n) => {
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
  asks(
    to: Who,
    text: string,
    { about, forOrder }: Pick<Whole, 'about' | 'forOrder'>,
    more: JsonObject = {},
  ): ActionFacts {
    return {
      ...{ subject: null, risks: [], account: null, machine: 'host' },
      target: { bot: to.bot, ...more, tells: true, facts: [...about] },
      payload: new TextEncoder().encode(JSON.stringify({ text })),
      ...(forOrder == null ? {} : { tells: forOrder }),
    };
  }

  /**
   * What goes over, in the transaction that tells it: all that the owner has allowed, or what needs no yes. Nothing has
   * come to be known since the question that the owner was not asked about.
   */
  toSay<T extends object>(r: Reader, ctx: Pick<ToolContext, 'approved' | 'stepId'>, o: Saying<T>): Said<T> {
    if (ctx.approved?.target['tells'] === true) {
      const passes = this.allowed(r, ctx.stepId, { ...o, parts: o.textOf(o.parts) });
      return { parts: o.parts, leftOut: [], tells: true, about: [], forOrder: null, ...passes };
    }
    const said = this.said(r, o);
    if (!said.tells) return said;
    throw new XinuError(
      'policy_blocked',
      `this tells ${o.to.bot} something sensitive that it has not been told, and the owner is asked about it first; leave it out (reason sensitive)`,
      { reason: 'sensitive' },
    );
  }

  /**
   * What passes with the yes of this step: a card that the owner has seen, or their order. Throws when they have spoken of
   * that bot since, or have taken something back from it: nobody has read yet what they said.
   */
  allowed(
    r: Reader,
    stepId: string,
    o: Omit<Saying<string>, 'textOf'>,
  ): Pick<Said<object>, 'doubts' | 'passed' | 'isSeen'> {
    const { from, to } = o;
    const yes = r
      .prepare(
        `SELECT max(p.seq) AS seen, max(e.seq) AS allowed FROM actions a
           LEFT JOIN approvals p ON a.authorised_by = 'approval:' || p.id
           LEFT JOIN events e ON e.thread_id = ?2 AND e.type = 'action.state'
             AND e.payload ->> '$.actionId' = a.id AND e.payload ->> '$.state' = 'approved'
         WHERE a.step_id = ?1`,
      )
      .get([stepId, from.threadId]);
    const seq = Number(yes?.['seen'] ?? yes?.['allowed'] ?? -1);
    if (seq < this.#spokenOf(r, from.threadId, to))
      // With its reason, as "it was not done" alone would make the bot try it again.
      throw new NeverBegun(
        new XinuError(
          'policy_blocked',
          `the owner has said since something about ${to.bot}, or that this stays here; read that first (reason sensitive)`,
          { reason: 'sensitive' },
        ),
      );
    const passed = this.#passed(r, o, this.#says(r, from, keptFrom(r, from, to), o.parts));
    return { doubts: [], passed, isSeen: yes?.['seen'] != null };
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
