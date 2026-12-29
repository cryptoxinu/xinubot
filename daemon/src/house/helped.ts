import type { CardRecord, HouseCandidate } from '@xinu/proto';
import type { Connections } from '../connections/service.ts';
import { type ConnectionReason, mayPass } from '../connections/types.ts';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { readMeta, writeMeta } from '../gateway/meta.ts';
import type { Clock } from '../ports.ts';
import type { FirstMessage, HandlerAnswer, HandlerContext } from '../runtime/turn-handlers.ts';
import type { Tx } from '../store/index.ts';
import type { House } from './house.ts';
import { KNOWN_MAKERS, type KnownMaker, type Route, makerAskedFor, refusersIn } from './known-makers.ts';
import { readParts } from './rows.ts';
import * as words from './words.ts';

/** A notice with one step. Its "OK" shows the next one. */
export const HOUSE_STEP = 'house_step';
/** A step that nobody took goes after this time. */
const LASTS_MS = 24 * 60 * 60_000;
/** What was read of a maker longer ago than this is read again before anybody relies on it (rule 74). */
const OLD_MS = 365 * 24 * 60 * 60_000;

interface Step {
  maker: string;
  /** The way that it is on. Without it: by the code of Matter. */
  by?: 'near';
  /** From 0. */
  n: number;
}
interface Place {
  threadId: string;
  runId?: string;
}

/**
 * The helped way (R-467): "I have a Dreame vacuum" is answered by code from the list of makers, with what the house hears of
 * it, the way that there is, and then one step at a time. It says of nothing that it is connected: the thing says it.
 */
export class Helped {
  readonly #o: { house: House; clock: Clock; connections: () => Connections };

  constructor(o: { house: House; clock: Clock; connections: () => Connections }) {
    this.#o = o;
  }

  handle(m: FirstMessage, { read }: Pick<HandlerContext, 'read'>): HandlerAnswer {
    const maker = makerAskedFor(m.words);
    if (maker === null) return 'pass';
    if (maker.refuses === true) return { handled: (t) => this.refuses(t, m, maker.name) };
    if (!this.#isOld(maker) || read((r) => this.#standing(r, maker)) !== null)
      return { handled: (t) => void this.#answer(t, m, maker) };
    // No way and no step comes from an old row. The run goes on, and its model gets the row with `note`.
    return { also: (t) => void say(t, m, words.readsAgain(maker.name, maker.checked)) };
  }

  /** Says why nothing here speaks with this one, and what works in its place. */
  refuses(t: Tx, m: Pick<FirstMessage, 'threadId' | 'runId'>, name: string): undefined {
    const maker = KNOWN_MAKERS.find((k) => k.name === name);
    if (maker !== undefined) say(t, m, this.#refusal(maker));
  }
  #refusal = ({ said = '', instead = '' }: KnownMaker): string =>
    [said, this.#o.house.isNearOpen ? instead : ''].filter((s) => s !== '').join(' ');

  /**
   * For the model of a run: what an old row says, when the owner asks in it for the things of that maker, and what is so of
   * one that lets nothing like it in, wherever they name it.
   */
  note(r: Reader, said: readonly string[]): string {
    const makers = new Set(said.flatMap((s) => makerAskedFor(s) ?? []));
    const old = [...makers]
      .filter((m) => m.refuses !== true && this.#isOld(m) && this.#standing(r, m) === null)
      .map((m) => words.oldNote(m.name, m.checked, knownOf(m)));
    const shut = refusersIn(said).map((m) => words.shutNote(m.name, this.#refusal(m)));
    return [...old, ...shut].join('\n');
  }
  #isOld({ checked }: KnownMaker): boolean {
    return this.#o.clock.now() - Date.parse(checked) > OLD_MS;
  }

  #answer(t: Tx, m: FirstMessage, maker: KnownMaker): void {
    const at = { threadId: m.threadId, runId: m.runId };
    const there = this.#standing(t, maker);
    if (there !== null) return void say(t, m, there);

    const heard = this.#o.house.view(t).candidates.filter((c) => isOf(maker, c));
    const hears = heard.length === 0 ? '' : words.hears(maker.name, heard.length);
    const route = this.#routeOf(maker, heard);
    if (route === null) return void say(t, m, hears, words.cannotReach(maker.name), maker.said ?? '');
    const some = maker.routes.find((r) => r.by === 'matter')?.some;
    const isTapped = route.by === 'near' && route.service === undefined;
    if (!isTapped && (route.by === 'account' || route.by === 'near')) {
      const made = this.#o.connections().offer(t, { runId: m.runId, messageId: m.id }, route.service ?? '');
      const how = made === null ? words.IN_CONNECTIONS(maker.name) : '';
      const byCode = some === undefined ? '' : words.alsoByCode(some);
      return void say(t, m, hears, route.says ?? '', how, byCode);
    }
    const isHome = this.#o.house.keeper.place === 'here';
    const place = isHome ? '' : words.WHERE_THE_SERVER_IS;
    const byCode = !isTapped || some === undefined ? '' : words.alsoByCode(some);
    say(t, m, hears, route.says ?? route.some ?? '', byCode, maker.said ?? '', place);
    // One way at a time: what was begun for another thing is asked for again when it is wanted.
    for (const { id } of openSteps(t)) end(t, id, 'superseded');
    this.#put(t, at, { maker: maker.name, n: 0, ...(isTapped ? { by: 'near' as const } : {}) });
  }

  /** What there is to say of an account of this maker that stands already. */
  #standing(r: Reader, { name, routes }: KnownMaker): string | null {
    const services = routes.flatMap((x) => x.service ?? []);
    const all = this.#o.connections().inSpace(r, 'personal', null);
    const views = all.map((c) => c.view).filter((v) => services.includes(v.service));
    const own = readParts(r).filter((p) => views.some((v) => v.id === p.via?.account));
    if (views.some((v) => v.words === 'working')) return words.isConnected(name, own.length);
    if (views.some((v) => v.words === 'paused')) return words.onHold(name);
    const waits = views.find((v) => v.words === 'needs_you');
    if (waits === undefined) return null;
    const isLate = mayPass((waits.reason ?? null) as ConnectionReason | null);
    return isLate ? words.hasGoneSilent(name) : words.needsSignIn(name);
  }

  /**
   * The first way of the list that this build goes. A way that only some of its things have is taken when one of them is
   * heard to have it, or when there is no other.
   */
  #routeOf({ routes }: KnownMaker, heard: readonly HouseCandidate[]): Route | null {
    const { isNearOpen } = this.#o.house;
    const open = routes.filter(
      (r) => r.by === 'matter' || r.by === 'account' || (r.by === 'near' && isNearOpen),
    );
    const speaksMatter = heard.some((c) => c.sign === 'matter' || c.sign === 'matter_new');
    return open.find((r) => r.some === undefined || speaksMatter) ?? open[0] ?? null;
  }

  // One step a message (rule 66).

  #put(t: Tx, at: Place, step: Step): void {
    const steps = stepsOf(step);
    const text = steps[step.n];
    if (text === undefined) return;
    const said = steps.length === 1 ? text : words.stepOf(step.n + 1, steps.length, text);
    const id = putNotice(t, { code: HOUSE_STEP, text: said, ...at });
    if (id !== null) writeMeta(t, `house_step:${id}`, { ...step }, this.#o.clock.now());
  }
  /** He has done one step. */
  next(t: Tx, card: Pick<CardRecord, 'id' | 'threadId'>): void {
    const step = stepAt(t, card.id);
    drop(t, card.id);
    if (step !== null) this.#put(t, { threadId: card.threadId }, { ...step, n: step.n + 1 });
  }
  /** Something new stands ready: whatever leads up to that is done, and nobody has to say so. */
  ready(t: Tx): void {
    for (const { id, threadId } of openSteps(t)) {
      const step = stepAt(t, id);
      const last = step === null ? 0 : stepsOf(step).length - 1;
      if (step === null || step.by !== undefined || step.n >= last) continue;
      end(t, id, 'resolved');
      this.#put(t, { threadId }, { ...step, n: last });
    }
  }
  /** It is ours. The house says what it is on a card of its own. */
  added(t: Tx): void {
    for (const { id } of openSteps(t)) end(t, id, 'resolved');
  }
  endOld(t: Tx): void {
    for (const { id, at } of openSteps(t)) if (this.#o.clock.now() - at >= LASTS_MS) end(t, id, 'expired');
  }
}

const say = (t: Tx, { threadId, runId }: Pick<FirstMessage, 'threadId' | 'runId'>, ...said: string[]): void =>
  void t.putMessage({
    ...{ role: 'bot', source: 'bot', origin: 'system', threadId, runId },
    blocks: [{ type: 'text', text: said.filter((s) => s !== '').join(' ') }],
  });
/** All that a row says, in one line. A way that this build does not go is named as such. */
function knownOf({ routes, said }: KnownMaker): string {
  const ways = routes.map(({ by, says, some, steps = [] }) => {
    const isOpen = by === 'matter' || by === 'account';
    return isOpen ? [`By ${by}:`, says ?? '', some ?? '', ...steps].filter((s) => s !== '').join(' ') : '';
  });
  const open = ways.filter((w) => w !== '');
  return [...(open.length === 0 ? ['There was no way for Xinu Bot.'] : open), said ?? '']
    .filter((s) => s !== '')
    .join(' ');
}
const isOf = (maker: KnownMaker, c: HouseCandidate): boolean => {
  const called = c.maker?.toLowerCase();
  return maker.signs?.includes(c.sign) === true || maker.names.some((n) => n === called);
};
function stepsOf({ maker: name, by }: Step): string[] {
  const route = KNOWN_MAKERS.find((m) => m.name === name)?.routes.find((r) => r.by === (by ?? 'matter'));
  if (by === 'near') return [words.TAP_IT];
  return route === undefined ? [] : [...(route.steps ?? [words.LOOK_FOR_THE_MARK]), words.ADD_IT];
}

const openSteps = (r: Reader): { id: string; threadId: string; at: number }[] =>
  r
    .prepare(
      `SELECT id, thread_id, created_at FROM cards
       WHERE state = 'open' AND kind = 'notice' AND body ->> '$.code' = ? ORDER BY id`,
    )
    .all([HOUSE_STEP])
    .map((c) => ({ id: String(c['id']), threadId: String(c['thread_id']), at: Number(c['created_at']) }));
const stepAt = (r: Reader, id: string): Step | null =>
  readMeta<{ maker: string; n: number; by?: 'near' } | null>(r, `house_step:${id}`, null);
const drop = (t: Tx, id: string): void =>
  void t.prepare('DELETE FROM meta WHERE key = ?').run([`house_step:${id}`]);
function end(t: Tx, id: string, state: 'resolved' | 'superseded' | 'expired'): void {
  t.updateCard(id, state === 'resolved' ? { state, resolvedBy: null } : { state });
  drop(t, id);
}
