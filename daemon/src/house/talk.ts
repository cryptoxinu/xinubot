import type { CardRecord, HouseActOutcome, HouseAsk, HouseCard, Json, PartId } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import { modeOf } from '../policy/settings.ts';
import type { CallContext, Clock } from '../ports.ts';
import type { FirstMessage, HandlerAnswer, HandlerContext } from '../runtime/turn-handlers.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Cause, Started, Target } from './acts.ts';
import { UNDO_MS, houseCard, outcomeLine } from './cards.ts';
import { classOf } from './classes.ts';
import { type Command, houseCommands } from './commands.ts';
import type { House } from './house.ts';
import { type Ability, type Value, asAct } from './model.ts';
import { readGroups, readPart } from './rows.ts';
import { WHICH, leftOut, wouldDo } from './words.ts';

/** More parts than this are listed first, with "Do it" (R-475, point 4). */
export const MOST_AT_ONCE = 8;

export interface TalkParts {
  house: House;
  clock: Clock;
  log: () => Logger;
  store: () => Store;
}
/** What is done, for its card. `also`: a sentence that stands behind it, as what "everything" left out. */
interface Doing {
  targets: readonly Target[];
  cause: Cause;
  also?: string;
  /** Of an act that is no one value for all: a scene, or what is set back. */
  says?: { sent: string; done: string };
  /** Undo sets back and is not itself undone. */
  isUndo?: true;
}
type Place = { threadId: string; runId?: string };

/** The house in a chat: what the owner asks for in words that code reads, the card that says what came of it, and its buttons. */
export class HouseTalk {
  readonly #p: TalkParts;
  /** The last act of each card, which alone writes what came of it. */
  readonly #last = new Map<string, Started>();

  constructor(p: TalkParts) {
    this.#p = p;
  }

  // The words of the owner.

  /** Order 20 of the turn handlers: a sentence that is read in full is carried out with no model (rule 26). */
  handle(m: FirstMessage, ctx: HandlerContext): HandlerAnswer {
    const { house } = this.#p;
    const found = ctx.read((r) => {
      const view = house.view(r);
      const command = view.parts.length === 0 ? null : houseCommands.read(m.words, view, 'en');
      if (command === null) return null;
      const device = r.prepare('SELECT device_id FROM messages WHERE id = ?').get([m.id])?.['device_id'];
      return {
        command,
        cause: `you:${String(device)}` as const,
        isFree: modeOf(r, m.bot) === 'run_everything',
      };
    });
    if (found === null) return 'pass';
    const { command, cause, isFree } = found;
    return {
      handled: (t) =>
        void this.#carryOut(t, command, { threadId: m.threadId, runId: m.runId }, cause, isFree),
    };
  }

  #carryOut(t: Tx, c: Command, at: Place, cause: Cause, isFree: boolean): void {
    if (c.do === 'ask') {
      const ask = {
        kind: 'which' as const,
        parts: ids(c.parts),
        set: [{ ability: c.ability, value: c.value }],
        words: c.words,
      };
      this.#ask(t, at, WHICH, ask);
      return;
    }
    if (c.do === 'scene') {
      const name = readGroups(t).find((g) => g.id === c.group)?.name ?? '';
      const says = { sent: `${name}: not confirmed yet.`, done: `${name}: done.` };
      this.do(t, at, { targets: this.#p.house.targetsOf(t, c.group), cause, says });
      return;
    }
    const left = leftOut(c.left.filter((l) => l.why !== 'named').map((l) => nameIn(t, l.part)));
    const { ability, value } = c;
    if (c.parts.length === 0) {
      this.#put(t, at, { line: `Nothing to do.${left}`, parts: [] });
      return;
    }
    if (c.parts.length > MOST_AT_ONCE && !isFree) return this.askFirst(t, at, c.parts, ability, value, left);
    this.do(t, at, { targets: c.parts.map((part) => ({ part, ability, value })), cause, also: left });
  }

  /** The card that lists the parts before anything is done. */
  askFirst(t: Tx, at: Place, parts: readonly string[], ability: Ability, value: Value, also = ''): void {
    const line = `${wouldDo(parts.length, ability, value)}${also}`;
    this.#ask(t, at, line, { kind: 'do', parts: ids(parts), set: [{ ability, value }] });
  }
  #ask(t: Tx, at: Place, line: string, ask: HouseAsk): void {
    this.#put(t, at, { line, parts: ask.parts, ask });
  }

  // The card of an act.

  /** Does it, and puts the card that says so. What came of each part stands on the card once it is known. */
  do(t: Tx, at: Place, d: Doing): { started: Started; cardId: string } {
    const started = this.#p.house.start(t, d.targets, d.cause);
    const cardId = this.#put(t, at, this.#bodyOf(t, d, started, started.outcomes));
    this.#follow(cardId, d, started);
    return { started, cardId };
  }

  #bodyOf(
    t: Tx,
    d: Doing,
    s: Started,
    outcomes: readonly HouseActOutcome[],
  ): Parameters<typeof houseCard>[1] {
    const [first] = d.targets;
    if (first === undefined) return { line: 'Nothing to do.', parts: [] };
    const parts = [...new Set(d.targets.map((x) => x.part))].flatMap((id) => readPart(t, id) ?? []);
    const waiting = s.rows.filter((r) => !outcomes.some((o) => o.part === r.part)).map((r) => r.part);
    const failed = new Set<string>(outcomes.filter((o) => o.result !== 'confirmed').map((o) => o.part));
    const line = outcomeLine(
      parts,
      outcomes,
      { ...first, ...(d.says === undefined ? {} : { says: d.says }) },
      waiting,
    );
    const until = this.#p.clock.now() + UNDO_MS;
    const before = d.isUndo === true ? [] : s.before.filter((b) => !failed.has(b.part));
    return {
      line: `${line}${d.also ?? ''}`,
      parts: parts.map((p) => p.id),
      ...{ ability: first.ability, undo: { until, before } },
    };
  }

  #follow(cardId: string, d: Doing, s: Started): void {
    if (s.rows.length === 0) return;
    this.#last.set(cardId, s);
    void this.#p.house
      .ended(s)
      .then((outcomes) =>
        this.#p.store().tx((t) => {
          const row = t.prepare('SELECT body FROM cards WHERE id = ?').get([cardId]);
          // Another act of this card has begun meanwhile, or the change that put it there was taken back.
          if (row === undefined || this.#last.get(cardId) !== s) return;
          this.#last.delete(cardId);
          const { undo } = JSON.parse(String(row['body'])) as HouseCard;
          const next = this.#bodyOf(t, d, s, outcomes);
          const { body, labels } = houseCard(t, {
            ...next,
            ...(next.undo === undefined || undo === undefined
              ? {}
              : { undo: { until: undo.until, before: next.undo.before } }),
          });
          t.updateCard(cardId, { body, labels });
        }),
      )
      .catch((e: unknown) => this.#p.log().error('house.card', e));
  }

  #put(t: Tx, at: Place, c: Parameters<typeof houseCard>[1]): string {
    const { body, labels } = houseCard(t, c);
    return t.putCard({ kind: 'house', createdBy: 'engine', ...at, labels, body });
  }

  // Its buttons.

  answer(t: Tx, card: CardRecord, answer: Json, c: CallContext): 'stays' | { final: HouseCard } {
    if (card.kind !== 'house') throw new XinuError('invalid_argument', 'this is no card of the house');
    const { body } = card;
    const said = typeof answer === 'object' && answer !== null && !Array.isArray(answer) ? answer : {};
    const cause = `you:${c.deviceId}` as const;
    const action = typeof said['action'] === 'string' ? said['action'] : '';
    switch (action) {
      case 'undo':
        return { final: this.#undo(t, card.id, body, cause) };
      case 'no':
        if (body.ask === undefined) break;
        return { final: { line: 'Nothing was done.', parts: [] } };
      case 'do':
        if (body.ask?.kind !== 'do') break;
        this.#goOn(t, card.id, body.ask, body.ask.parts, cause);
        return 'stays';
      case 'pick': {
        const part = body.ask?.parts.find((p) => p === said['part']);
        if (body.ask?.kind !== 'which' || part === undefined) break;
        // The same words never ask again (R-470, point 4).
        if (body.ask.words !== undefined) this.#p.house.alias(t, body.ask.words, part);
        this.#goOn(t, card.id, body.ask, [part], cause);
        return 'stays';
      }
      default:
    }
    throw new XinuError('invalid_argument', 'the answer does not fit the card');
  }

  #goOn(t: Tx, cardId: string, ask: HouseAsk, parts: readonly string[], cause: Cause): void {
    const targets = parts.flatMap((part) =>
      ask.set.map((s) => ({ part, ability: s.ability, value: s.value })),
    );
    const d = { targets, cause };
    const started = this.#p.house.start(t, targets, cause);
    const { body, labels } = houseCard(t, this.#bodyOf(t, d, started, started.outcomes));
    t.updateCard(cardId, { body, labels });
    this.#follow(cardId, d, started);
  }

  /** Sets back what the act changed, as one act, and nothing that needs a signature (rule 28). */
  #undo(t: Tx, cardId: string, body: HouseCard, cause: Cause): HouseCard {
    const { undo } = body;
    if (undo === undefined) throw new XinuError('invalid_argument', 'there is nothing to take back');
    if (undo.until <= this.#p.clock.now())
      throw new XinuError('conflict', 'the time to take it back is over');
    const targets = undo.before.flatMap(({ part, ability, value }): Target[] => {
      const p = readPart(t, part);
      const act = asAct(ability, value);
      if (p === null || act === null || classOf(p.kind, ability, act, p.limits) === 'guarded') return [];
      return [{ part, ability, value: act }];
    });
    const says = { sent: 'Setting it back.', done: 'Set back as it was.' };
    const d = { targets, cause, says, isUndo: true as const };
    const started = this.#p.house.start(t, targets, cause);
    this.#follow(cardId, d, started);
    return houseCard(t, this.#bodyOf(t, d, started, started.outcomes)).body;
  }
}

const ids = (parts: readonly string[]): PartId[] => [...parts];
const nameIn = (r: Reader, part: string): string => readPart(r, part)?.name ?? '';
