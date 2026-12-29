import type { JsonObject, Labels } from '@xinu/proto';
import { withdrawSilence } from '../../capture/end.ts';
import { putNotice, noticeThread } from '../../engine/health.ts';
import type { Reader } from '../../engine/rows.ts';
import { dayOf, ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import { modeOf } from '../../policy/settings.ts';
import type { Clock } from '../../ports.ts';
import type { EventRow, Tx } from '../../store/index.ts';
import { NONE } from '../../tools/labels.ts';
import { atRest } from '../at-rest.ts';
import type { DefineParts } from '../define.ts';
import { pathOf } from '../files.ts';
import type { Keepers } from '../keeper.ts';
import { sourceOf } from '../query.ts';
import { refuse } from '../refuse.ts';
import { findCollection, maySee } from '../rows.ts';
import { requireSight } from '../store.ts';
import { type Collection, textOf } from '../types.ts';
import { changedWhat, heardIn, whatOf } from './ask.ts';
import { stateOf } from './course.ts';
import { periodOf, plusDays, spanOn } from './days.ts';
import {
  addAim,
  aimOfCard,
  aimsIn,
  deleteAim,
  deleteDropped,
  findAim,
  putCardOf,
  putDropped,
  putTold,
  putWhat,
} from './rows.ts';
import type { Aim, State, What } from './types.ts';
import {
  behindText,
  courseWords,
  droppedText,
  labelOf,
  overText,
  reachedText,
  setText,
  standWords,
} from './words.ts';

export const AIM_SET = 'aim_set';
export const AIM_DROPPED = 'aim_dropped';
export const AIM_BEHIND = 'aim_behind';
export const AIM_REACHED = 'aim_reached';
export const AIM_OVER = 'aim_over';

const MOST_AIMS = 20;
/** So long the owner can take back that they dropped one. */
const KEPT_MS = 30 * 24 * 60 * 60_000;

/** An aim with its tracker, and where it stands today. */
export interface Standing {
  aim: Aim;
  c: Collection;
  state: State;
  today: string;
}
/** What came of a sentence about an aim: its number, its tracker, and the line that the owner reads. */
interface Asked {
  aim: number;
  collection: string;
  says: string;
}
interface By {
  bot: string;
  space: string;
  threadId: string;
  runId: string;
}

/**
 * The aims of the owner (R-653). An aim is a number that they have said and nothing more: its figure is reckoned out of the
 * rows of a tracker whenever somebody looks, and it gives no bot any right. They hear of it when it falls behind, and when
 * it is reached.
 */
export class Aims {
  readonly #p: { clock: Pick<Clock, 'now'>; keepers: Pick<Keepers, 'ifThere'> };
  constructor(p: { clock: Pick<Clock, 'now'>; keepers: Pick<Keepers, 'ifThere'> }) {
    this.#p = p;
  }

  #today(r: Reader): string {
    return dayOf(this.#p.clock.now(), ownerZone(r)).name;
  }
  #state(r: Reader, c: Collection, what: What, day: string): State {
    return stateOf(r, c, this.#p.keepers, what, day);
  }
  /** Those that this bot may know of. */
  standing(r: Reader, at: { space: string; bot: string; collection?: string }): Standing[] {
    const today = this.#today(r);
    return aimsIn(r, at).flatMap((aim): Standing[] => {
      const c = findCollection(r, aim.space, aim.collection);
      if (c === null || !maySee(r, c, at.bot)) return [];
      return [{ aim, c, today, state: this.#state(r, c, aim.what, today) }];
    });
  }

  /** `aim` of the tracker tool: the owner sets one, says another number or another day, or drops it. */
  asked(t: Tx, a: JsonObject, by: By, parts: Pick<DefineParts, 'files' | 'home'>): Asked {
    const heard = heardIn(t, by, a['words']);
    if (a['aim'] !== undefined) return this.#change(t, a, by);
    if (a['drop'] === true) refuse('aim', 'is needed: the number of the one that is dropped');
    const slug = textOf(a['collection']);
    const found = findCollection(t, by.space, slug);
    // Unlike a first write, an aim never adds the asking bot to the writers of a template.
    const schema = found === null ? parts.files.schemaFrom(t, slug, null) : null;
    const c = requireSight(
      t,
      found ?? (schema === null ? null : { space: by.space, slug, schema }),
      slug,
      by.bot,
    );
    const today = this.#today(t);
    if (a['goal'] === undefined) refuse('goal', 'is needed: the number that the owner says');
    const what = whatOf(t, c, this.#p.keepers, a, { heard, today });
    requireRoom(t, by.space, slug, what);
    if (schema !== null) {
      if (modeOf(t, by.bot) === 'read_only')
        throw new XinuError('policy_blocked', 'this bot only reads', { reason: 'read_only' });
      if (parts.home().view(t)?.read(pathOf(by.space, slug)) != null)
        throw new XinuError('conflict', 'this name is taken by a file that is no tracker now', {
          reason: 'taken',
        });
      parts.files.put(t, {
        ...{ space: by.space, slug, schema, origin: 'system' },
        actor: { kind: 'bot', bot: by.bot, runId: by.runId },
      });
    }
    const n = addAim(t, {
      ...{ space: by.space, collection: slug, what, said: heard.id, bot: by.bot },
      createdAt: this.#p.clock.now(),
    });
    return this.#told(t, c, n, by, AIM_SET, setText(c, what, this.#state(t, c, what, today), today, null));
  }

  #change(t: Tx, a: JsonObject, by: By): Asked {
    const heard = heardIn(t, by, a['words']);
    const aim = findAim(t, Number(a['aim']));
    const c = aim === null ? null : findCollection(t, aim.space, aim.collection);
    if (
      aim === null ||
      c === null ||
      aim.droppedAt !== null ||
      aim.space !== by.space ||
      !maySee(t, c, by.bot)
    )
      throw new XinuError('not_found', 'there is no such aim in this space');
    const today = this.#today(t);
    if (a['drop'] === true) {
      putDropped(t, aim.n, this.#p.clock.now());
      return this.#told(t, c, aim.n, by, AIM_DROPPED, droppedText(c, aim.what, today));
    }
    const what = changedWhat(t, c, this.#p.keepers, aim.what, a, { heard, today });
    requireRoom(t, aim.space, aim.collection, what, aim.n);
    const before = { ...aim.what, said: aim.said, period: aim.period, told: aim.told };
    putWhat(t, aim.n, { what, before, said: heard.id, period: spanOn(what, today).since, told: null });
    const text = setText(c, what, this.#state(t, c, what, today), today, aim.what);
    return this.#told(t, c, aim.n, by, AIM_SET, text);
  }
  /** The one line of the owner, with its Undo. */
  #told(t: Tx, c: Collection, n: number, by: By, code: string, text: string): Asked {
    if (code === AIM_SET) withdrawSilence(t, c, this.#p.clock.now());
    const card = putNotice(t, {
      ...{ code, text, actions: ['undo', 'ack'], labels: labelsOf(c) },
      ...{ threadId: by.threadId, runId: by.runId },
    });
    putCardOf(t, n, card);
    return { aim: n, collection: c.slug, says: text };
  }

  /** The newest change of an aim goes back. One that was changed again since has the card of that change. */
  undo(t: Tx, cardId: string, code: string): void {
    const aim = aimOfCard(t, cardId);
    if (aim === null)
      throw new XinuError('conflict', 'it was changed since, or is not there any more', {
        reason: 'nothing_to_undo',
      });
    if (code === AIM_DROPPED) {
      requireRoom(t, aim.space, aim.collection, aim.what, aim.n, true);
      putDropped(t, aim.n, null);
    } else if (aim.before === null) deleteAim(t, aim.n);
    else {
      const { said = aim.said, period, told = null, ...what } = aim.before;
      requireRoom(t, aim.space, aim.collection, what, aim.n, true);
      putWhat(t, aim.n, { what, before: null, said, period: period ?? what.since, told });
    }
    putCardOf(t, aim.n, null);
    withdrawSilence(t, { space: aim.space, slug: aim.collection }, this.#p.clock.now());
  }

  /** Once a day. Of those that have fallen behind the owner hears one a day and space, that which is behind the most. */
  look(t: Tx): void {
    const now = this.#p.clock.now();
    const today = this.#today(t);
    deleteDropped(t, now - KEPT_MS);
    const behind = new Map<string, { aim: Aim; c: Collection; state: State; by: number }>();
    for (const old of aimsIn(t)) {
      const c = this.#awake(t, old);
      if (c === null) continue;
      const aim = this.#turned(t, c, old, today);
      const state = this.#state(t, c, aim.what, today);
      if (this.#reached(t, c, aim, state, today)) continue;
      if (state.isOver) {
        if (aim.told === null && !state.isReached) this.#tell(t, c, aim, AIM_OVER, overOf(c, aim, state));
        // It has no more to say, and stands in no list.
        putDropped(t, aim.n, now);
        continue;
      }
      if (aim.told === 'behind' && state.isOnCourse && hasMoved(state))
        putTold(t, aim.n, { ...aim, told: null });
      if (aim.told !== null || !state.isBehind || isPartial(aim.what, state)) continue;
      const by = Math.abs((state.due ?? 0) - state.level) / Math.abs(aim.what.goal.n - state.start);
      if (by > (behind.get(aim.space)?.by ?? 0)) behind.set(aim.space, { aim, c, state, by });
    }
    for (const { aim, c, state } of behind.values())
      if (this.#tell(t, c, aim, AIM_BEHIND, behindText(c, aim.what, state, today)))
        putTold(t, aim.n, { ...aim, told: 'behind' });
  }

  /** Rows have come or were put right: what is reached is told at once. */
  came(t: Tx, events: readonly EventRow[]): void {
    const today = this.#today(t);
    const changed = new Set(
      events.flatMap(({ type, payload }) => {
        const { space, collection } = payload as JsonObject;
        return type === 'record.changed' ? [`${textOf(space)}/${textOf(collection)}`] : [];
      }),
    );
    for (const aim of changed.size === 0 ? [] : aimsIn(t)) {
      const c = changed.has(`${aim.space}/${aim.collection}`) ? this.#awake(t, aim) : null;
      if (c === null) continue;
      const now = this.#turned(t, c, aim, today);
      this.#reached(t, c, now, this.#state(t, c, now.what, today), today);
    }
  }

  /** The tracker of an aim. Null for one that is put away: nobody keeps it, so its silence says nothing. */
  #awake(r: Reader, { space, collection }: Aim): Collection | null {
    return atRest(r, space).has(collection) ? null : findCollection(r, space, collection);
  }
  /** Of one that begins anew each week: what is said of the last one, and nothing is told of the new one yet. */
  #turned(t: Tx, c: Collection, aim: Aim, today: string): Aim {
    const { every } = aim.what;
    if (every === undefined) return aim;
    const { since: from } = spanOn(aim.what, today);
    if (from <= aim.period) return aim;
    const last = plusDays(from, -1);
    const state = this.#state(t, c, aim.what, last);
    if (aim.told === null && !state.isReached && !isPartial(aim.what, state))
      this.#tell(t, c, aim, AIM_OVER, overOf(c, aim, state));
    const next = { ...aim, period: from, told: null };
    putTold(t, aim.n, next);
    return next;
  }
  #reached(t: Tx, c: Collection, aim: Aim, state: State, today: string): boolean {
    if (!state.isReached || aim.told === 'reached') return false;
    if (!this.#tell(t, c, aim, AIM_REACHED, reachedText(c, aim.what, state, today))) return false;
    putTold(t, aim.n, { ...aim, told: 'reached' });
    // Without a last day nothing comes after it.
    if (state.until === undefined) putDropped(t, aim.n, this.#p.clock.now());
    return true;
  }

  /** Where the owner has set it, else in the newest talk of the space. False: there is none, and it is said another day. */
  #tell(t: Tx, c: Collection, { said, space }: Aim, code: string, text: string): boolean {
    const row = t
      .prepare(
        `SELECT x.id FROM messages m JOIN threads x ON x.id = m.thread_id
         WHERE m.id = ? AND x.archived_at IS NULL`,
      )
      .get([said]);
    const threadId = row === undefined ? noticeThread(t, [space]) : String(row['id']);
    if (threadId === null) return false;
    return putNotice(t, { ...{ code, text, threadId, actions: ['ack'] }, labels: labelsOf(c) }) !== null;
  }
}

/** Private, and with the tracker by its name, so that the words go when it goes. */
export const labelsOf = (c: Collection): Labels => ({
  ...{ ...NONE, private: true, privateSources: [sourceOf(c)], spaces: [c.space] },
});
/** What the bot reads of one with its tracker. */
export const saidOf = ({ aim, c, state, today }: Standing): JsonObject => ({
  aim: aim.n,
  says: `${labelOf(c, aim.what)}: ${standWords(c, aim.what, state, today)}${endOf(courseWords(c, aim.what, state))}`,
});
const endOf = (words: string): string => (words === '' ? '.' : `. ${words}.`);

const overOf = (c: Collection, { what }: Aim, state: State): string =>
  overText(c, what, state, state.until ?? '');
/** Set in the middle of a week or a month: what is missing of that one is nobody's fault. */
const isPartial = ({ every }: What, { from }: State): boolean =>
  every !== undefined && from > periodOf(every, from).from;
/** On the first day everything is on course. */
const hasMoved = ({ due, start }: State): boolean => due !== undefined && due !== start;
const isSameBut = (a: What, b: What): boolean =>
  JSON.stringify([a.counts, a.field, a.where, a.every, a.until]) ===
  JSON.stringify([b.counts, b.field, b.where, b.every, b.until]);

/** Count the other active aims in this transaction, before consuming an Undo or changing a tracker. */
function requireRoom(
  r: Reader,
  space: string,
  collection: string,
  what: What,
  except?: number,
  undo = false,
): void {
  const others = aimsIn(r, { space }).filter((x) => x.n !== except);
  const same = others.find((x) => x.collection === collection && isSameBut(x.what, what));
  if (same !== undefined) {
    if (undo) throw new XinuError('conflict', 'another aim already counts this', { reason: 'duplicate' });
    refuse(
      'aim',
      `is there already as number ${same.n}. When the owner wants it changed, give aim: ${same.n}`,
    );
  }
  if (others.length >= MOST_AIMS)
    throw new XinuError('conflict', `there are ${MOST_AIMS} aims already: the owner drops one first`, {
      reason: 'too_many',
    });
}
