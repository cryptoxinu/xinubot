import type { CardRecord, HouseAsk, HouseAskStep, HouseCard, HouseSetting, Json, PartId } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import { worksByMode } from '../policy/access.ts';
import type { CallContext, Clock } from '../ports.ts';
import type { FirstMessage, HandlerAnswer, HandlerContext } from '../runtime/turn-handlers.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Cause, Started, Target } from './acts.ts';
import { type CardParts, type Happened, houseCard, setBackLine } from './cards.ts';
import { type Act, type Command, type RunScene, houseCommands } from './commands.ts';
import { Doings, type Group, setBack, spaceOf } from './doing.ts';
import { OWN } from './far/where.ts';
import {
  LastHouse,
  type OneHouse,
  type Reading,
  chosen,
  housesIn,
  nameOfHouse,
  readIn,
  saidBefore,
} from './far/which.ts';
import { NOT_THERE_ANY_MORE, WHICH_HOUSE, notInIt } from './far/words.ts';
import type { House } from './house.ts';
import { type PartRow, readGroups, readPart } from './rows.ts';
import { WHICH, askFor, leftOut, saveLate, stillDo, together, wouldDo } from './words.ts';

/** More parts than this are listed first, and done after a tap (R-475, point 4). */
export const MOST_AT_ONCE = 8;
/** A sentence that waited longer than this, behind a restart or a sleep of the Mac, is asked about first. */
const FRESH_MS = 2 * 60_000;

export interface TalkParts {
  house: House;
  clock: Clock;
  log: () => Logger;
  store: () => Store;
}
/** `card`: the card that asked, which then says what came of it. */
type Place = { threadId: string; runId?: string; card?: string };
/** What a bot asks for by itself. `taintSource`: what its run had read from outside. */
interface Asked extends Place {
  taintSource?: string;
}

/** The house in a chat: what the owner asks for in words that code reads, the card that says what came of it, and its buttons. */
export class HouseTalk {
  readonly #p: TalkParts;
  readonly #doings: Doings;
  /** Which house each talk was last about. */
  readonly last: LastHouse;

  constructor(p: TalkParts) {
    this.#p = p;
    this.#doings = new Doings(p);
    this.last = new LastHouse(() => p.clock.now());
  }

  // The words of the owner.

  /** Order 20 of the turn handlers: a sentence that is read in full is carried out with no model (rule 26). */
  handle(m: FirstMessage, ctx: HandlerContext): HandlerAnswer {
    const { clock } = this.#p;
    const found = ctx.read((r) => {
      const readings = this.#readings(r, m.words);
      const [first] = readings;
      if (first === undefined) return null;
      const row = r.prepare('SELECT device_id, created_at FROM messages WHERE id = ?').get([m.id]);
      const device = String(row?.['device_id']);
      return {
        readings,
        one: isSame(readings) ? first : chosen(r, readings, { device, last: this.last.in(m.threadId) }),
        cause: `you:${device}` as const,
        age: clock.now() - Number(row?.['created_at'] ?? 0),
        isFree: worksByMode(r, { bot: m.bot }),
      };
    });
    if (found === null) return 'pass';
    const at = { threadId: m.threadId, runId: m.runId };
    const { one } = found;
    if (one === null)
      return { handled: (t) => void this.#askWhere(t, at, { message: m.id, among: found.readings }) };
    return {
      handled: (t) => {
        this.last.keep(m.threadId, one.house.id);
        this.#carryOut(t, one, at, found);
      },
    };
  }

  /** What the words mean in each house in which they mean something. Mostly there is one house. */
  #readings = (r: Reader, words: string): Reading<Command>[] =>
    readIn(words, housesIn(this.#p.house.view(r)), (said, { view }) =>
      view.parts.length === 0 ? null : houseCommands.read(said, view, 'en'),
    ).readings;

  /** One short question, and only when neither his words nor where he is tell it (R-683, point 6). */
  #askWhere(t: Tx, at: Place, { message, among }: { message: string; among: readonly Reading<Command>[] }) {
    const homes = among.map(({ house: { id, name } }) => ({ ...(id === OWN ? {} : { home: id }), name }));
    this.#put(t, at, {
      line: WHICH_HOUSE,
      parts: [],
      ask: { kind: 'house', message, homes, parts: [], set: [] },
    });
  }
  /** He has said which house: his own words count again, for that one, and the same card says what came of it. */
  #inHouse(t: Tx, card: CardRecord, message: string, { home, cause }: { home: string; cause: Cause }) {
    const end = (line: string): { final: HouseCard } => ({ final: { line, parts: [] } });
    const words = saidBefore(t, message);
    if (words === null) return end(NOT_THERE_ANY_MORE);
    const one = this.#readings(t, words).find((x) => x.house.id === home);
    if (one === undefined) return end(notInIt(nameOfHouse(t, home)));
    const row = t.prepare('SELECT bot FROM threads WHERE id = ?').get([card.threadId]);
    this.last.keep(card.threadId, home);
    const at = { threadId: card.threadId, card: card.id };
    this.#carryOut(t, one, at, { cause, age: 0, isFree: worksByMode(t, { bot: String(row?.['bot']) }) });
    return 'stays' as const;
  }

  #carryOut(
    t: Tx,
    { means: c, house }: Reading<Command>,
    at: Place,
    { cause, age, isFree }: { cause: Cause; age: number; isFree: boolean },
  ): void {
    if (c.do === 'ask') {
      const { ability, value, words } = c;
      const ask = { kind: 'which' as const, parts: ids(c.parts), set: [{ ability, value }], words };
      this.#put(t, at, { line: WHICH, parts: ask.parts, ask });
      return;
    }
    const isLate = age > FRESH_MS;
    if (c.do === 'save') {
      const only = lightsOf(house);
      const line = isLate ? saveLate(c.name, age) : this.#p.house.edits.saveScene(t, c.name, only).words;
      this.#put(t, at, { line, parts: [] });
      return;
    }
    const wishes = c.do === 'several' ? c.steps : [c];
    const left = [...new Set(wishes.flatMap((w) => (w.do === 'act' ? w.left.map((l) => l.part) : [])))];
    const also = leftOut(left.flatMap((id) => readPart(t, id)?.name ?? []));
    // On a card that asks stands all that would be asked. Only what is to change makes them too many to do at once.
    const steps = wishes.map((w) => this.#stepOf(t, w)).filter((s) => s.parts.length > 0);
    const parts = new Set(wishes.flatMap((w) => (w.do === 'act' ? w.parts : [])));
    if (steps.length === 0) this.#put(t, at, { line: `Nothing to do.${also}`, parts: [] });
    else if (isLate) this.#askFirst(t, at, steps, { also, age });
    else if (parts.size > MOST_AT_ONCE && !isFree) this.#askFirst(t, at, steps, { also });
    else this.#do(t, at, { groups: wishes.flatMap((w) => this.#groupsFor(t, w)), cause, also });
  }

  #stepOf(r: Reader, w: Act | RunScene): HouseAskStep {
    if (w.do === 'act')
      return { parts: ids([...w.parts, ...w.same]), set: [{ ability: w.ability, value: w.value }] };
    const members = readGroups(r).find((g) => g.id === w.group)?.members ?? [];
    return { scene: w.group, parts: members.map((m) => m.part), set: [] };
  }
  /** Those that seem to be so already are asked beside the others, and named only when they are silent. */
  #groupsFor(r: Reader, w: Act | RunScene): Group[] {
    if (w.do === 'scene' || w.parts.length === 0 || w.same.length === 0)
      return this.#groupsOf(r, [this.#stepOf(r, w)]);
    const { ability, value } = w;
    const targets = (parts: readonly string[]): Target[] => parts.map((part) => ({ part, ability, value }));
    return [{ targets: targets(w.parts) }, { targets: targets(w.same), isBeside: true }];
  }
  #groupsOf(r: Reader, steps: readonly HouseAskStep[]): Group[] {
    return steps.map(({ scene, parts, set }) => {
      if (scene === undefined)
        return { targets: parts.flatMap((part) => set.map((s) => ({ part: String(part), ...s }))) };
      const name = readGroups(r).find((g) => g.id === scene)?.name ?? '';
      const says = { sent: `${name}: sent and not confirmed yet.`, done: `${name}: done.` };
      return { targets: this.#p.house.targetsOf(r, scene), says, scene };
    });
  }

  /** The card that lists the parts before anything is done. */
  #askFirst(
    t: Tx,
    at: Asked,
    steps: readonly HouseAskStep[],
    { also = '', age }: { also?: string; age?: number } = {},
  ): void {
    const wishes = steps.flatMap(({ scene, parts, set }) => {
      if (scene !== undefined) return [`Set ${readGroups(t).find((g) => g.id === scene)?.name ?? ''}`];
      const rows = parts.flatMap((id): PartRow[] => [readPart(t, id)].filter((p) => p !== null));
      return set.map((s) => wouldDo(together(rows), s.ability, s.value));
    });
    const line = `${age === undefined ? askFor(wishes) : stillDo(wishes, age)}${also}`;
    const parts = [...new Set(steps.flatMap((s) => s.parts))];
    const [first] = steps;
    const isOne = steps.length === 1 && first?.scene === undefined;
    const ask: HouseAsk = {
      ...{ kind: 'do', parts, set: isOne ? (first?.set ?? []) : [] },
      ...(isOne ? {} : { steps: [...steps] }),
    };
    this.#put(t, at, { line, parts, ask, ...taint(at) });
  }
  /** What a bot would do to parts that he did not name. */
  askFirst(t: Tx, at: Asked, targets: readonly Target[]): void {
    const [first] = targets;
    if (first === undefined) throw new XinuError('invalid_argument', 'there is nothing to ask for');
    const { ability, value } = first;
    this.#askFirst(t, at, [{ parts: ids(targets.map((x) => x.part)), set: [{ ability, value }] }]);
  }
  // For `media/talk.ts`, which reads what is said of music.

  /** There is nothing to do, and the owner hears why. */
  say(t: Tx, at: Place, line: string): undefined {
    this.#put(t, at, { line, parts: [] });
  }
  /** Any of these can be meant. The answer holds for this once: "it" is no name for a thing. */
  which(t: Tx, at: Place, parts: readonly string[], set: HouseSetting): undefined {
    const ask = { kind: 'which' as const, parts: ids(parts), set: [set] };
    this.#put(t, at, { line: WHICH, parts: ask.parts, ask });
  }
  /** Does what a sentence of the owner asks, or asks first where any other sentence would. */
  carry(
    t: Tx,
    at: Place,
    targets: readonly Target[],
    { cause, age, isFree, also }: { cause: Cause; age: number; isFree: boolean; also: string },
  ): undefined {
    const isLate = age > FRESH_MS;
    if (isLate || (targets.length > MOST_AT_ONCE && !isFree)) {
      const wishes = [...new Map(targets.map((x) => [JSON.stringify(x.value), x])).values()];
      const steps = wishes.map(({ ability, value }) => ({
        parts: ids(
          targets.flatMap((x) => (JSON.stringify(x.value) === JSON.stringify(value) ? [x.part] : [])),
        ),
        set: [{ ability, value }],
      }));
      this.#askFirst(t, at, steps, { also, ...(isLate ? { age } : {}) });
    } else this.#do(t, at, { groups: [{ targets }], cause, also });
  }

  /** What a bot does, or a rule that the owner tries. */
  do(t: Tx, at: Asked, targets: readonly Target[], cause: Cause): Started {
    return this.#do(t, at, { groups: [{ targets }], cause, ...taint(at) });
  }
  /** One sentence of ours, with the things that it speaks of. */
  says(t: Tx, at: Place, line: string, parts: readonly string[]): void {
    this.#put(t, at, { line, parts });
  }

  #do(t: Tx, at: Place, d: Parameters<Doings['begin']>[1]): Started {
    return this.#doings.begin(t, d, (c) => this.#put(t, at, c)).started;
  }
  #put(t: Tx, { threadId, runId, card: cardId }: Place, c: CardParts): string {
    const space = String(t.prepare('SELECT space FROM threads WHERE id = ?').get([threadId])?.['space']);
    const card = houseCard(t, { ...c, space });
    if (cardId !== undefined) {
      t.updateCard(cardId, card);
      return cardId;
    }
    const at = { threadId, ...(runId === undefined ? {} : { runId }) };
    return t.putCard({ kind: 'house', createdBy: 'engine', ...at, ...card });
  }

  // Its buttons.

  answer(t: Tx, card: CardRecord, answer: Json, c: CallContext): 'stays' | { final: HouseCard } {
    if (card.kind !== 'house') throw new XinuError('invalid_argument', 'this is no card of the house');
    const { body } = card;
    const said = typeof answer === 'object' && answer !== null && !Array.isArray(answer) ? answer : {};
    const cause = `you:${c.deviceId}` as const;
    const action = typeof said['action'] === 'string' ? said['action'] : '';
    const { ask } = body;
    const isYesOrNo = action === 'do' || action === 'no';
    const moved = isYesOrNo ? this.#p.house.answeredMove(t, card.id, action === 'do') : null;
    if (moved !== null) return { final: { line: moved, parts: [] } };
    switch (action) {
      case 'undo':
        return { final: this.#undo(t, card.id, body, cause) };
      case 'no':
        if (ask === undefined) break;
        return { final: { line: 'Nothing was done.', parts: [] } };
      case 'do':
        if (ask?.kind !== 'do') break;
        this.#goOn(t, card.id, body, ask.steps ?? [{ parts: ask.parts, set: ask.set }], cause);
        return 'stays';
      case 'pick': {
        const part = ask?.parts.find((p) => p === said['part']);
        if (ask?.kind !== 'which' || part === undefined) break;
        // The same words never ask again (R-470, point 4).
        if (ask.words !== undefined) this.#p.house.edits.alias(t, ask.words, part);
        this.#goOn(t, card.id, body, [{ parts: [part], set: ask.set }], cause);
        return 'stays';
      }
      case 'house': {
        const home = typeof said['home'] === 'string' ? said['home'] : undefined;
        if (ask?.kind !== 'house' || ask.message === undefined) break;
        if (ask.homes?.some((h) => h.home === home) !== true) break;
        return this.#inHouse(t, card, ask.message, { home: home ?? OWN, cause });
      }
      default:
    }
    throw new XinuError('invalid_argument', 'the answer does not fit the card');
  }

  #goOn(t: Tx, cardId: string, body: HouseCard, steps: readonly HouseAskStep[], cause: Cause): void {
    // A thing that was taken out of the house since the card was made is no longer meant.
    const there = steps
      .map((s) => ({ ...s, parts: s.parts.filter((p) => readPart(t, p) !== null) }))
      .filter((s) =>
        s.scene === undefined ? s.parts.length > 0 : readGroups(t).some((g) => g.id === s.scene),
      );
    this.#doings.begin(t, { groups: this.#groupsOf(t, there), cause, ...taint(body) }, (c) => {
      t.updateCard(cardId, houseCard(t, { ...c, space: spaceOf(t, cardId) ?? 'personal' }));
      return cardId;
    });
  }

  /** Sets back what could be seen before the act, as one act. */
  #undo(t: Tx, cardId: string, { undo }: HouseCard, cause: Cause): HouseCard {
    if (undo === undefined) throw new XinuError('invalid_argument', 'there is nothing to take back');
    if (undo.until <= this.#p.clock.now())
      throw new XinuError('conflict', 'the time to take it back is over');
    // Of a value that was old when the act began he has not seen what it was, so it is said.
    const old = new Set(undo.before.flatMap((b) => (b.at === undefined ? [] : [b.part])));
    const says = {
      sent: 'Setting it back.',
      done: (all: readonly Happened[]) => setBackLine(all.filter((h) => old.has(h.part.id))),
    };
    const groups = [{ targets: setBack(t, undo.before), says }];
    let final: HouseCard | null = null;
    this.#doings.begin(t, { groups, cause, isUndo: true }, (c) => {
      final = houseCard(t, { ...c, space: spaceOf(t, cardId) ?? 'personal' }).body;
      return cardId;
    });
    return final ?? { line: says.sent, parts: [] };
  }
}

/** A scene over two houses is one wish, whichever of them is asked. What is saved is another thing in each. */
const isSame = (all: readonly Reading<Command>[]): boolean =>
  all.every((x) => x.means.do !== 'save') && new Set(all.map((x) => JSON.stringify(x.means))).size === 1;
/** Of one house beside others, what a scene of it keeps. Undefined: there is one house, and all of it counts. */
const lightsOf = ({ view }: OneHouse): string[] | undefined =>
  view.homes === undefined ? undefined : view.parts.filter((p) => !p.leaveAlone).map((p) => p.id);
const ids = (parts: readonly string[]): PartId[] => [...parts];
const taint = ({ taintSource }: { taintSource?: string }): { taintSource?: string } =>
  taintSource === undefined ? {} : { taintSource };
