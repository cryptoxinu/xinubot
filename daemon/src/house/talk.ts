import type { CardRecord, HouseAsk, HouseAskStep, HouseCard, HouseSetting, Json, PartId } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import { worksByMode } from '../policy/access.ts';
import { requiresProof } from '../policy/closed-app.ts';
import type { CallContext, Clock } from '../ports.ts';
import { ownWordsIn } from '../runtime/input.ts';
import type { FirstMessage, HandlerAnswer, HandlerContext } from '../runtime/turn-handlers.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Cause, Started, Target } from './acts.ts';
import { firstHouseQuestion } from './beside.ts';
import { type CardParts, type Happened, houseCard, setBackLine } from './cards.ts';
import { type Act, type Command, type RunScene, houseCommands } from './commands.ts';
import { type Doing, Doings, type Group, setBack, spaceOf } from './doing.ts';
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
import { FRESH_MS, type SignatureOrder, directOrder } from './orders.ts';
import { hasChoice, isEasy } from './classes.ts';
import { type PartRow, readGroups, readPart } from './rows.ts';
import {
  ONCE_OVER_NEVER,
  WHICH,
  askFor,
  isNeverOpened,
  notByProgram,
  leftOut,
  partName,
  saveLate,
  signFor,
  stillDo,
  together,
  wouldDo,
} from './words.ts';

/** More parts than this are listed first, and done after a tap (R-475, point 4). What one tap sets back is not counted. */
export const MOST_AT_ONCE = 8;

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
/** `note`: a sentence of ours that stands behind the question. */
interface Unsure extends Asked {
  note?: string;
}

/** The house in a chat: what the owner asks for in words that code reads, the card that says what came of it, and its buttons. */
export class HouseTalk {
  readonly #p: TalkParts;
  readonly #doings: Doings;
  /** Which house each talk was last about. */
  readonly last: LastHouse;
  #onAsked: (t: Tx, at: Place, targets: readonly Target[]) => void = () => undefined;

  constructor(p: TalkParts) {
    this.#p = p;
    this.#doings = new Doings(p);
    this.last = new LastHouse(() => p.clock.now());
  }

  /** Called for what a bot does in a talk, for whoever has to know what was spoken of last. */
  onAsked(fn: (t: Tx, at: Place, targets: readonly Target[]) => void): void {
    this.#onAsked = fn;
  }

  // The words of the owner.

  /** Order 20 of the turn handlers: a sentence that is read in full is carried out with no model (rule 26). */
  handle(m: FirstMessage, ctx: HandlerContext): HandlerAnswer {
    const { clock } = this.#p;
    const found = ctx.read((r) => {
      const readings = this.#readings(r, m.words);
      const [first] = readings;
      if (first === undefined) return null;
      const { device, at, isTheirs } = originOf(r, m);
      const age = clock.now() - at;
      return {
        readings,
        one: chosen(r, readings, { device, last: this.last.in(m.threadId) }),
        cause: `you:${device}` as const,
        age,
        order: isTheirs ? directOrder(m.words, age) : ('not' as const),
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
  #inHouse(t: Tx, card: CardRecord, message: string, { home, c }: { home: string; c: CallContext }) {
    const end = (line: string): { final: HouseCard } => ({ final: { line, parts: [] } });
    const words = saidBefore(t, message);
    if (words === null) return end(NOT_THERE_ANY_MORE);
    const one = this.#readings(t, words).find((x) => x.house.id === home);
    if (one === undefined) return end(notInIt(nameOfHouse(t, home)));
    const row = t.prepare('SELECT bot FROM threads WHERE id = ?').get([card.threadId]);
    this.last.keep(card.threadId, home);
    const at = { threadId: card.threadId, card: card.id };
    const { at: saidAt, isTheirs } = originOf(t, { id: message, threadId: card.threadId, words });
    // The choice is part of the order, so it is held to the same proof.
    const isSure = isTheirs && isOwners(t, c.deviceId) && (!requiresProof(t) || c.provedAnswer === true);
    this.#carryOut(t, one, at, {
      cause: `you:${c.deviceId}`,
      // The tap is of now, and enough for what one tap sets back. What needs a signature goes by when it was ordered.
      age: 0,
      order: isSure ? directOrder(words, this.#p.clock.now() - saidAt) : 'not',
      isFree: worksByMode(t, { bot: String(row?.['bot']) }),
    });
    return 'stays' as const;
  }

  #carryOut(
    t: Tx,
    { means: c, house }: Reading<Command>,
    at: Place,
    { cause, age, isFree, order }: { cause: Cause; age: number; isFree: boolean; order: SignatureOrder },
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
    if (c.do === 'act' && c.isGuarded === true) return this.#guarded(t, at, c, cause, order);
    const wishes = c.do === 'several' ? c.steps : [c];
    const left = [...new Set(wishes.flatMap((w) => (w.do === 'act' ? w.left.map((l) => l.part) : [])))];
    const also = leftOut(left.flatMap((id) => readPart(t, id) ?? []).map(partName));
    // On a card that asks stands all that would be asked. Only what is to change makes them too many to do at once.
    const steps = wishes.map((w) => this.#stepOf(w, house)).filter((s) => s.parts.length > 0);
    const parts = new Set(wishes.flatMap((w) => (w.do === 'act' ? w.parts : [])));
    const others = [...parts].filter((id) => {
      const row = readPart(t, id);
      return row === null || !isEasy(row);
    });
    if (steps.length === 0) this.#put(t, at, { line: `Nothing to do.${also}`, parts: [] });
    else if (isLate) this.#askFirst(t, at, steps, { also, age });
    else if (others.length > MOST_AT_ONCE && !isFree) this.#askFirst(t, at, steps, { also });
    else this.#do(t, at, { groups: wishes.flatMap((w) => this.#groupsFor(t, w, house)), cause, also });
  }

  /** One thing that needs a signature (R-478): what the owner has chosen for it says what words alone may do. */
  #guarded(t: Tx, at: Place, c: Act, cause: Cause, order: SignatureOrder): void {
    const part = readPart(t, c.parts[0] ?? '');
    if (part === null) throw new XinuError('invalid_argument', 'no such part in the house');
    if (part.built === true) return this.says(t, at, notByProgram(part.name), [part.id]);
    const target = { part: part.id, ability: c.ability, value: c.value };
    if (hasChoice(part) && part.choice === 'never' && order === 'not')
      return this.says(t, at, isNeverOpened(part.name), [part.id]);
    if (part.home !== undefined && this.#p.house.homes.far(t, part.home)?.reach !== 'here') {
      const line = this.#p.house.homes.deferGuarded(t, part.home, target, cause);
      if (line !== null) return this.says(t, at, line, [part.id]);
    }
    const isSure = order === 'ordered';
    const { standing } = part;
    if (hasChoice(part) && part.choice === 'always' && standing !== undefined && isSure)
      return void this.#do(t, at, { groups: [{ targets: [{ ...target, authority: standing }] }], cause });
    this.askToSign(t, at, target, isSure);
  }
  /** The owner's face or finger signs just this act, even when they chose Never. */
  askToSign(t: Tx, at: Unsure, { part: id, ability, value }: Target, ordered: boolean): void {
    const part = readPart(t, id);
    if (part === null) throw new XinuError('invalid_argument', 'no such part in the house');
    const never = hasChoice(part) && part.choice === 'never';
    if (
      (ordered || never) &&
      at.runId !== undefined &&
      !firstHouseQuestion(t, at.runId, this.#p.clock.now(), 'order')
    )
      throw new XinuError('house_refused', 'One card already asked for this order.');
    const ask: HouseAsk = {
      kind: 'sign',
      parts: [part.id],
      set: [{ ability, value }],
      ...(ordered ? { ordered: true } : {}),
    };
    const note = never ? ONCE_OVER_NEVER : at.note;
    this.#put(t, at, {
      line: [signFor(part, { ability, value }), ...(note === undefined ? [] : [note])].join(' '),
      parts: [part.id],
      ability,
      ask,
      ...taint(at),
    });
  }
  /** It was signed on that card, so the card says what came of it. */
  signed(t: Tx, card: CardRecord, target: Target, cause: Cause): Started {
    const ask = card.kind === 'house' ? card.body.ask : undefined;
    const [set] = ask?.set ?? [];
    const isIt =
      ask?.kind === 'sign' &&
      ask.parts[0] === target.part &&
      set?.ability === target.ability &&
      JSON.stringify(set.value) === JSON.stringify(target.value);
    if (card.kind !== 'house' || !isIt)
      throw new XinuError('approval_mismatch', 'the card asks for another act');
    return this.#begin(t, card.id, { groups: [{ targets: [target] }], cause, ...taint(card.body) });
  }

  #stepOf(w: Act | RunScene, house: OneHouse): HouseAskStep {
    if (w.do === 'act')
      return { parts: ids([...w.parts, ...w.same]), set: [{ ability: w.ability, value: w.value }] };
    const members = house.view.groups.find((g) => g.id === w.group)?.members ?? [];
    return { scene: w.group, parts: members.map((m) => m.part), set: [] };
  }
  /** Those that seem to be so already are asked beside the others, and named only when they are silent. */
  #groupsFor(r: Reader, w: Act | RunScene, house: OneHouse): Group[] {
    if (w.do === 'scene' || w.parts.length === 0 || w.same.length === 0)
      return this.#groupsOf(r, [this.#stepOf(w, house)]);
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
      return {
        targets: this.#p.house.targetsOf(r, scene).filter((x) => parts.includes(x.part)),
        says,
        scene,
      };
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
  /** Does what a sentence of the owner asks of speakers. Only one that comes late is asked about first. */
  carry(
    t: Tx,
    at: Place,
    targets: readonly Target[],
    { cause, age, also }: { cause: Cause; age: number; also: string },
  ): undefined {
    if (age > FRESH_MS) {
      const wishes = [...new Map(targets.map((x) => [JSON.stringify(x.value), x])).values()];
      const steps = wishes.map(({ ability, value }) => ({
        parts: ids(
          targets.flatMap((x) => (JSON.stringify(x.value) === JSON.stringify(value) ? [x.part] : [])),
        ),
        set: [{ ability, value }],
      }));
      this.#askFirst(t, at, steps, { also, age });
    } else this.#do(t, at, { groups: [{ targets }], cause, also });
  }

  /** What a bot does, or a rule that the owner tries. */
  do(t: Tx, at: Asked, targets: readonly Target[], cause: Cause): Started {
    this.#onAsked(t, at, targets);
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
        return this.#inHouse(t, card, ask.message, { home: home ?? OWN, c });
      }
      default:
    }
    throw new XinuError('invalid_argument', 'the answer does not fit the card');
  }

  #goOn(t: Tx, cardId: string, body: HouseCard, steps: readonly HouseAskStep[], cause: Cause): void {
    // A thing that was taken out of the house since the card was made is no longer meant.
    const there = steps
      .map((s) => ({ ...s, parts: s.parts.filter((p) => readPart(t, p) !== null) }))
      .filter(
        (s) => s.parts.length > 0 && (s.scene === undefined || readGroups(t).some((g) => g.id === s.scene)),
      );
    this.#begin(t, cardId, { groups: this.#groupsOf(t, there), cause, ...taint(body) });
  }
  /** Does it, and the card that asked for it says what comes of it. */
  #begin(t: Tx, cardId: string, d: Doing): Started {
    return this.#doings.begin(t, d, (c) => {
      t.updateCard(cardId, houseCard(t, { ...c, space: spaceOf(t, cardId) ?? 'personal' }));
      return cardId;
    }).started;
  }

  /** Sets back what could be seen before the act, as one act. */
  #undo(t: Tx, cardId: string, body: HouseCard, cause: Cause): HouseCard {
    const { undo } = body;
    if (undo === undefined) throw new XinuError('invalid_argument', 'there is nothing to take back');
    if (undo.until <= this.#p.clock.now())
      throw new XinuError('conflict', 'the time to take it back is over');
    // Of a value that was old when the act began he has not seen what it was, so it is said.
    const old = new Set(undo.before.flatMap((b) => (b.at === undefined ? [] : [b.part])));
    const says = {
      sent: 'Setting it back.',
      done: (all: readonly Happened[]) => setBackLine(all.filter((h) => old.has(h.part.id))),
    };
    const { targets, ...rest } = setBack(t, cardId, body, this.#doings.loweredBy(cardId));
    const groups = [{ targets, says }];
    let final: HouseCard | null = null;
    this.#doings.begin(t, { groups, cause, undo: rest }, (c) => {
      final = houseCard(t, { ...c, space: spaceOf(t, cardId) ?? 'personal' }).body;
      return cardId;
    });
    return final ?? { line: says.sent, parts: [] };
  }
}

/**
 * From which device a message came and when, and whether its words are the owner's own: only then can they order what needs
 * a signature. A first message has not yet been assigned to the run, so it is read by its id.
 */
function originOf(
  r: Reader,
  { id, threadId, words }: Pick<FirstMessage, 'id' | 'threadId' | 'words'>,
): { device: string; at: number; isTheirs: boolean } {
  const row = r
    .prepare(
      `SELECT m.device_id, m.created_at, m.blocks, m.proof, d.kind,
         m.source = 'owner' AND d.state = 'enrolled' AND d.is_owners = 1 AS theirs
       FROM messages m LEFT JOIN devices d ON d.id = m.device_id
       WHERE m.id = ? AND m.thread_id = ? AND m.role = 'owner'`,
    )
    .get([id, threadId]);
  const proof = String(row?.['proof']);
  const isTheirs =
    row?.['theirs'] === 1 &&
    !/^(closed|denied|over):/.test(proof) &&
    (!requiresProof(r) || /^(session|held):/.test(proof)) &&
    ownWordsIn({ blocks: row['blocks'], kind: row['kind'] })?.trim() === words.trim();
  return { device: String(row?.['device_id']), at: Number(row?.['created_at'] ?? 0), isTheirs };
}
const isOwners = (r: Reader, device: string): boolean =>
  r
    .prepare("SELECT 1 AS n FROM devices WHERE id = ? AND state = 'enrolled' AND is_owners = 1")
    .get([device]) !== undefined;
/** Of one house beside others, what a scene of it keeps. Undefined: there is one house, and all of it counts. */
const lightsOf = ({ view }: OneHouse): string[] | undefined =>
  view.homes === undefined ? undefined : view.parts.filter((p) => !p.leaveAlone).map((p) => p.id);
const ids = (parts: readonly string[]): PartId[] => [...parts];
const taint = ({ taintSource }: { taintSource?: string }): { taintSource?: string } =>
  taintSource === undefined ? {} : { taintSource };
