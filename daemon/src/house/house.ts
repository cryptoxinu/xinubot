import type {
  ErrorCode,
  HouseActAnswer,
  HouseActOutcome,
  HouseAsk,
  HouseCandidatePatch,
  HouseHeld,
  HouseNow,
  HousePairAnswer,
  HousePart,
  HouseReadAnswer,
  HouseView,
  OwnerHouseNetwork,
  PartId,
} from '@xinu/proto';
import type { Described, HouseEvent, PairProof, Paired, Reach, Where } from '@xinu/proto/house';
import { XinuError } from '../errors.ts';
import { omit } from '../policy/case.ts';
import type { Reader } from '../engine/rows.ts';
import { noticeThread } from '../engine/health.ts';
import { dayName, ownerZone } from '../engine/zone.ts';
import type { UpRecord } from '../host/up.ts';
import type { NewId } from '../ids.ts';
import type { Logger } from '../log.ts';
import type { Nodes } from '../nodes/ports.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import type { By } from '../connections/attempt.ts';
import { ConnectionError, reasonOf } from '../connections/oauth.ts';
import { allRows, changeRow, isUnfinished } from '../connections/rows.ts';
import type { Connections } from '../connections/service.ts';
import type { Account } from '../connections/types.ts';
import {
  Accounts,
  HOME_SPACE,
  HOUSE_MAKER,
  type MakerAct,
  configOf,
  driverOf,
  makerAccounts,
  serviceOf,
  whyStopped,
} from './accounts.ts';
import { type Cause, Acts, type HeardAgain, type Started, type Target } from './acts.ts';
import { type Adopted, adopt, adoptFrom, askOldThings, forget, knowOldRooms, setReach } from './adopting.ts';
import { houseCard, labelsOf } from './cards.ts';
import type { Description } from './describe/check.ts';
import type { CodeRunner } from './describe/code.ts';
import { isNearOrigin, nearOf, originOf } from './describe/near.ts';
import type { Thing } from './describe/run.ts';
import { mendCards } from './doing.ts';
import { Edits } from './edits.ts';
import { Homes } from './far/homes.ts';
import { HeardThings, isNotMine } from './heard.ts';
import {
  asksAt,
  callHome,
  forgetNetworks,
  hasAsked,
  forgetHome,
  hasHome,
  isIn,
  marksOf,
  networkOf,
  saidNo,
  standsIn,
} from './home-network.ts';
import { Keeper } from './keeper.ts';
import { type HouseClient, HouseFaultError } from './links.ts';
import { Looks, type LooksOptions } from './looks.ts';
import { lastWord, lostOf } from './lost.ts';
import { type Ability, type Value, dangersIn, isAct, isOfNow, isOn, loudestOf } from './model.ts';
import type { Coded } from './makers/coded.ts';
import { codedFor, isSpoken, makerNamed } from './makers/index.ts';
import { HEARD_AS, type Known, SONOS, SONOS_PLAYS } from './makers/sonos/index.ts';
import { ByNear } from './near-way.ts';
import { type Home, Nears } from './nears.ts';
import { inParts, inRefs } from './plays-with.ts';
import type { HostSide, NearSide } from './ports.ts';
import {
  type PartRow,
  countSpokenTo,
  hasDevices,
  hasNearDevices,
  readBare,
  readGroups,
  readLinks,
  readNames,
  readPart,
  readParts,
  readRooms,
  shownPart,
} from './rows.ts';
import { called, sentence } from './sentence.ts';
import { type Doing, KEYS, type Unfinished, begin, finish, readUnfinished } from './unfinished.ts';
import { Use } from './use.ts';
import { changed, isUsable } from './values.ts';
import * as words from './words.ts';

export const SEARCH_MS = 30_000;
const FIND_MS = 5_000;
/** The program gives a device 90 seconds, and says itself how it ended. */
const PAIR_MS = 95_000;
const HEARD_MS = 10_000;
const READ_MS = 6_000;
const REMOVE_MS = 12_000;
const FORGET_MS = 30_000;
/** The program listens for a second, and mostly once more for a second thing of the same name. */
const WHERE_MS = 5_000;
/** Speakers announce themselves one after the other. They are asked together. */
const SPEAKERS_MS = 2_000;
/** One still of a camera, for a bot. */
const STILL_MS = 12_000;

/** How an adding ended, for `why` see `WHY_FAILED`. */
export type PairEnd = HousePairAnswer & { why?: words.WhyFailed };
const ended = (why: words.WhyFailed): PairEnd => ({ state: 'failed', words: words.WHY_FAILED[why], why });

export interface HouseOptions {
  host: HostSide;
  /** Starts what speaks to one thing at home (R-631). Without it no connector for such a thing is taken. */
  near?: NearSide;
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  newId: NewId;
  /** Called in the transaction in which a room came, went or changed: `home/house/rooms.json` follows. */
  onRooms?: (t: Tx) => void;
  /** Who looks at the house now. `make` is called only when somebody does. */
  live?: (key: string, make: () => HouseNow | null) => void;
  /** Where the owner looks at a camera, and whether that app is in front. Without it no camera is shown. */
  screen?: LooksOptions['screen'];
  /** A new thing stands ready to be added. */
  onReady?: (t: Tx) => void;
  /** The owner has added one. */
  onAdded?: (t: Tx) => void;
  /** The connector that a bot wrote is in force no more: its copy in `home/` goes. */
  onDropped?: (t: Tx, slug: string) => void;
  /** Without it no thing is reached through the account of its maker. */
  connections?: () => Connections;
  /** What runs a connector that is a program of a bot. Without it none is taken. */
  code?: () => CodeRunner | null;
  /** When the server was last away. Without it nobody knows how long that was. */
  up?: () => Pick<UpRecord, 'known'> | null;
  /** The further Macs of the owner, each of which can stand in a house of its own. Without them there is this one alone. */
  nodes?: () => Nodes | null;
}

/** The house as the rest of `xinud` knows it. */
export class House {
  readonly acts: Acts;
  readonly edits: Edits;
  readonly keeper: Keeper;
  readonly looks: Looks;
  /** Null where nothing can be connected. */
  readonly accounts: Accounts | null;
  /** The houses elsewhere. All else here is of the house of the server. */
  readonly homes: Homes;
  readonly #o: HouseOptions;
  readonly #nears: Nears | null;
  readonly #near: ByNear | null;
  readonly #heard: HeardThings;
  /** What the owner has asked for and waits for right now. All else that is not finished broke off. */
  readonly #atWork = new Set<number>();
  /** From the request through its last transaction, including time spent waiting for the program. */
  #pairing = 0;
  #removingAll = false;
  /** What broke off is being finished. Nothing new is asked before that. */
  #finishing: Promise<void> = Promise.resolve();
  /** What the program that runs has said of its files. */
  #damaged: Described['damaged'];
  readonly #use = new Use();
  /** Parts that are being read, so that two open screens ask a device once. */
  readonly #reading = new Set<string>();
  /** What is another than it was, and not told yet to who looks at it. Null: more than the values of parts. */
  readonly #moved = new Set<string | null>();
  /** What the rules of the house want to hear of (L92b). */
  #scene: (t: Tx, group: string, cause: Cause) => void = () => undefined;
  #placed: () => void = () => undefined;
  #silence: (t: Tx, parts: readonly string[]) => void = () => undefined;
  #held: (r: Reader, deviceId?: string) => HouseHeld | null = () => null;
  /** By this number the server came into the home for which everything here is. Null: into none yet. */
  #cameAt: number | null = null;
  /** The speakers are being added, by a tap on this one. */
  #adding: { ref: string; end: Promise<PairEnd> } | null = null;
  /** Things at home that are being added, by their key: a second tap gets the end of the first one. */
  readonly #founds = new Map<string, Promise<PairEnd>>();
  /** A speaker was heard anew, and all of them are asked a moment later. */
  #soon: { cancel(): void } | null = null;
  /** The chat asks about the network that the server is on. */
  #late: { cancel(): void } | null = null;

  constructor(o: HouseOptions) {
    this.#o = o;
    const { clock, log, store } = o;
    this.#heard = new HeardThings(clock, o.near !== undefined);
    this.acts = new Acts({
      ...{ clock, log, store },
      send: async (m) => {
        const { via, home } = store().readTx((r) => readPart(r, m.part)) ?? {};
        if (via === undefined) {
          const { client } = home === undefined ? this.keeper : this.homes.of(home).keeper;
          return client.ask('act', m, m.deadlineMs + 200);
        }
        // A maker is asked by this process, which has looked at the signature itself. It is no business of theirs.
        return this.#throughMaker(via, omit(m, 'authority', 'sheet'));
      },
      moved: (part) => this.#say(part),
      again: (t, a) => this.#heardAgain(t, a),
      up: () => o.up?.() ?? null,
      far: (home) => store().readTx((r) => this.homes.far(r, home)),
    });
    this.homes = new Homes({
      ...{ clock, log, store, newId: o.newId, acts: this.acts },
      nodes: () => o.nodes?.() ?? null,
      notice: (t, line, parts, ask) => this.#notice(t, line, parts, ask),
      say: (...what) => this.#say(...what),
      onRooms: (t) => o.onRooms?.(t),
      onAdded: (t) => o.onAdded?.(t),
      onPlaced: () => this.#placed(),
    });
    this.edits = new Edits(o);
    const home = (): Home => {
      this.keeper.needHome();
      return { mark: this.keeper.mark ?? '', turn: this.keeper.changes };
    };
    this.#nears = o.near === undefined ? null : new Nears({ host: o.near, clock, log, home });
    this.#near =
      this.#nears === null
        ? null
        : new ByNear({
            ...{ nears: this.#nears, clock, home },
            where: (key, known) => this.#where(key, known),
            read: (fn) => store().readTx(fn),
            tx: (fn) => store().tx(fn),
            tell: (t, line) => this.#notice(t, line, []) !== null,
            askOwner: (t, line) => this.#notice(t, line, [], { kind: 'do', parts: [], set: [] }),
          });
    const { connections } = o;
    this.accounts =
      connections === undefined
        ? null
        : new Accounts({
            ...{ connections, clock, log, store },
            code: () => o.code?.() ?? null,
            took: (t, a, d, things, began) => this.#took(t, a, d, things, began),
            silent: (t, account) => this.#silent(t, account),
            gone: (t, account) => void this.forget(t, account),
            dropped: (t, slug) => o.onDropped?.(t, slug),
            other: () => this.#say(null),
            // However long one is silent, it stays: it is in a drawer, or in the other house.
            speakers: (r) => ({
              ...this.#heard.speakers(r),
              known: readParts(r).flatMap(speakerOf),
              tapped: this.#adding?.ref,
            }),
            ...(this.#near === null ? {} : { near: this.#near }),
          });
    this.looks = new Looks({
      ...{ clock, log, store, keeper: () => this.keeper },
      screen: o.screen ?? (() => undefined),
      stills: {
        needsReach: (via) => this.#ofMakers.needsReach(via),
        still: (via, ms, signal) => this.#ofMakers.still(via, ms, signal),
      },
    });
    this.keeper = new Keeper({
      ...{ host: o.host, clock, log },
      marks: () => store().readTx(marksOf),
      hasHome: () => store().readTx(hasHome),
      onSeen: (m) => store().tx((t) => standsIn(t, m, clock.now())),
      hasDevices: () =>
        store().readTx((r) => hasDevices(r) || hasNearDevices(r) || readUnfinished(r).length > 0),
      onUp: (all) => {
        store().tx((t) => this.#described(t, all));
        if (
          store()
            .readTx(this.#left)
            .some((d) => d.kind !== 'add')
        )
          this.#finishing = this.#finishing.then(() => this.#finish());
      },
      onEvent: (e) => {
        // It passes, and no transaction, no event and no log hears of it.
        if (e.event === 'frame' || e.event === 'look_end') this.looks.heard(e);
        else store().tx((t) => this.#event(t, e));
      },
      onDown: (why) => {
        this.looks.endAll('away');
        store().tx((t) => this.#down(t, why));
      },
      onMoved: () => {
        this.looks.endAll('away');
        this.#heard.clear();
      },
      onOther: () => {
        this.#isElsewhere();
      },
    });
  }

  /** Called when a scene is set, by whomever. */
  onScene(fn: (t: Tx, group: string, cause: Cause) => void): void {
    this.#scene = fn;
  }
  sceneRan(t: Tx, group: string, cause: Cause): void {
    if (readGroups(t).some((g) => g.id === group && g.kind === 'scene')) this.#scene(t, group, cause);
  }
  /** Called when the server is somewhere else, or when what speaks with the things came or went. */
  onPlaced(fn: () => void): void {
    this.#placed = fn;
  }
  /** In the transaction that loses contact, before a cached reading can finish a rule's wait. */
  onSilence(fn: (t: Tx, parts: readonly string[]) => void): void {
    this.#silence = fn;
  }
  /** Who says how many rules stand still, and why. Without a device: of those that are for all. */
  heldBy(fn: (r: Reader, deviceId?: string) => HouseHeld | null): void {
    this.#held = fn;
  }

  async begin(): Promise<void> {
    this.#o.store().tx((t) => {
      const parts = readParts(t);
      this.acts.begins(parts);
      this.#silence(
        t,
        parts.map((p) => p.id),
      );
      mendCards(t, this.acts.recover(t));
      knowOldRooms(t);
      askOldThings(t);
    });
    await this.keeper.begin();
    this.#asksLater();
    if (this.keeper.place === 'here') this.#cameAt = this.keeper.changes;
    await this.homes.begin();
  }
  end = async (): Promise<void> => {
    this.looks.endAll('away');
    this.#soon?.cancel();
    this.#late?.cancel();
    this.#o.store().tx((t) => {
      this.acts.dropAll(t);
      standsIn(t, 'unknown', this.#o.clock.now());
    });
    await Promise.all([this.keeper.end(), this.#nears?.end(), this.homes.end()]);
  };

  /** Whether a connector for one thing at home can be signed here at all (R-631, point 8). */
  get isNearOpen(): boolean {
    return this.#near !== null;
  }
  /** Null: by what was heard so far a connector for this thing may be written. Else why not, for the bot. */
  whyNoConnector(thing: string): string | null {
    if (this.#near === null)
      return 'a connector for one thing at home is not open in this version of Xinu Bot';
    const why = this.#o.store().readTx((r) => this.#heard.whyNoConnector(r, thing));
    if (why !== null || isNearOrigin(originOf(thing))) return why;
    return 'what this thing says of itself is longer than 80 characters, or has signs in it that no connector can hold';
  }
  /** The same once the home was asked: it is there now, and alone. Then what it calls itself, for the text to sign. */
  async thingAtHome(thing: string): Promise<{ shown: string } | { why: string }> {
    const why = this.whyNoConnector(thing);
    if (why !== null) return { why };
    const { found } = await this.#where(thing, null);
    // It has been heard anew, and may say something else of itself by now.
    const since = this.whyNoConnector(thing);
    if (since !== null) return { why: since };
    if (found === 'twice')
      return { why: 'two things at home say this of themselves, so nobody can tell which one is meant' };
    const shown = this.#heard.shownOf(thing);
    return found === 'none' || shown === null
      ? { why: 'this thing was heard before and does not answer now: it has to be on and at home' }
      : { shown };
  }
  /** `known`: the hash of its last address. Without one, or at another, the house listens twice as long. */
  #where(key: string, known: string | null): Promise<Where> {
    const last = known === null ? {} : { known };
    return this.keeper.using((c) => c.ask('where', { key, ...last }, WHERE_MS));
  }
  /** The answer to the question whether a thing is still theirs at another address. Null: this card asked something else. */
  answeredMove(t: Tx, card: string, isYes: boolean): string | null {
    return this.#near?.answered(t, card, isYes) ?? null;
  }

  // What the program tells.

  #described(t: Tx, all: Described): void {
    // It is told to forget all of it, so nothing of it comes back.
    if (readUnfinished(t).some((d) => d.kind === 'forget')) return;
    const added = all.paired.flatMap((p) => this.#adopted(t, p).added);
    const known = new Set(all.reach.map((r) => String(r.device)));
    for (const reach of all.reach) {
      const { device, state, since, isAwaited } = reach;
      setReach(t, device, state, since);
      const parts = partsOf(t, device);
      this.acts.awaits(parts, isAwaited === true);
      this.#listens(t, parts, reach);
    }
    // What the program does not hold cannot be reached: its part of the keys is gone, or could not be read yet.
    const now = this.#o.clock.now();
    for (const p of readParts(t).filter(isHome))
      if (!known.has(p.device)) setReach(t, p.device, 'no_answer', now);
    // What it says here is no answer to an act that is under way: that one is told by itself.
    for (const s of all.states)
      if (s.isOld) this.acts.kept(t, s);
      else if (!this.acts.isAsked(s.part, s.ability)) this.acts.told(t, s);
    this.#settleAdds(t, added, all.isUnread !== true);
    if (all.damaged !== undefined && all.damaged !== this.#damaged) this.#wasDamaged(t, all.damaged);
    this.#damaged = all.damaged;
    this.#say(null);
    this.#placed();
  }

  /** A file of the program was cut off, by a loss of power say. It goes on, and the owner is told what that means. */
  #wasDamaged(t: Tx, how: NonNullable<Described['damaged']>): void {
    this.#o.log().info('house.file_damaged', { how });
    if (hasDevices(t)) this.#notice(t, words.DAMAGED[how], []);
  }
  /** Gives the card. Null: there is no talk to put it in. */
  #notice(t: Tx, line: string, parts: string[], ask?: HouseAsk): string | null {
    const threadId = noticeThread(t, ['personal']);
    if (threadId === null) return null;
    const card = houseCard(t, { line, parts, ...(ask === undefined ? {} : { ask }) });
    return t.putCard({ kind: 'house', threadId, createdBy: 'engine', ...card });
  }

  /**
   * Tells who looks at the house now what is another in it. It goes out when the change has committed, is made only
   * when somebody looks, and is stored nowhere: who was away reads the house when he is back.
   */
  #say(...what: (string | null)[]): void {
    const { live, store } = this.#o;
    if (live === undefined) return;
    if (this.#moved.size === 0)
      queueMicrotask(() => {
        const moved = [...this.#moved];
        this.#moved.clear();
        for (const part of moved) live(part ?? '', () => store().readTx((r) => this.#nowOf(r, part)));
      });
    for (const w of what) this.#moved.add(w);
  }
  #nowOf(r: Reader, part: string | null): HouseNow | null {
    const rows = readParts(r);
    const parts = this.shown(rows);
    const { on, line } = this.#own(r, rows, parts);
    if (part === null) return { parts: [], line, on, again: true };
    const p = parts.find((x) => x.id === part);
    if (p === undefined) return null;
    const { id, reach, since, state, asked } = p;
    return { parts: [{ id, reach, since, state, ...(asked === undefined ? {} : { asked }) }], line, on };
  }

  #event(t: Tx, e: HouseEvent): void {
    if (e.event === 'state') this.acts.told(t, e.state, e.by);
    else if (e.event === 'reach') {
      const { device, state, since, isAwaited } = e.reach;
      const parts = partsOf(t, device);
      const isOther = this.acts.awaits(parts, isAwaited === true);
      this.#listens(t, parts, e.reach);
      if (setReach(t, device, state, since) || isOther) {
        this.#say(...parts);
        this.#placed();
      }
    } else if (e.event === 'paired') this.#settleAdds(t, this.#adopted(t, e.paired).added, false);
    else if (e.event === 'candidate') {
      if (this.#heard.took(t, e.candidate, e.gone === true)) {
        this.#say(null);
        if (e.gone !== true) this.#heardSpeaker(t, e.candidate.key);
        if (e.candidate.sign === 'matter_new' && e.gone !== true) this.#o.onReady?.(t);
      }
    } else if (e.event === 'heard' && JSON.stringify(this.#heard.counted) !== JSON.stringify(e.heard)) {
      this.#heard.counted = e.heard;
      this.#say(null);
    }
  }

  /** Whether the program listens to these now. Their silence began when they were last heard, and not when it was noticed. */
  #listens(t: Tx, parts: readonly string[], { state, since, isAwaited, heardAt }: Reach): void {
    if (heardAt !== undefined || isAwaited === true || state === 'no_answer' || state === 'away') {
      this.acts.fallSilent(parts, heardAt ?? since);
      this.#silence(t, parts);
    } else this.acts.areBack(parts);
  }
  /** A danger that is found when a thing is heard again goes on, so the owner hears of it, whatever the rules do. */
  #heardAgain(t: Tx, { part, value, since }: HeardAgain): void {
    const ms = this.#o.clock.now() - since;
    const found = dangersIn(value);
    const its = found.length === 0 ? null : readPart(t, part);
    const threadId = its === null ? null : noticeThread(t, ['personal']);
    if (its === null || threadId === null) return;
    const text = words.stillInDanger(its.name, found, since === 0 ? null : ms);
    t.putCard({
      ...{ kind: 'notice', threadId, createdBy: 'engine', labels: labelsOf([its]) },
      body: { code: 'house_danger', text, actions: ['open', 'ack'] },
    });
  }

  #adopted(t: Tx, p: Paired): Adopted {
    const rooms = readRooms(t).length;
    const adopted = adopt(t, p, { now: this.#o.clock.now(), newId: this.#o.newId });
    this.acts.forget(t, adopted.gone);
    if (readRooms(t).length !== rooms) this.#o.onRooms?.(t);
    if (adopted.added.length > 0 || adopted.gone.length > 0) changed(t, { links: [p.link.id] });
    return adopted;
  }

  /**
   * The server has come into a home of the owner, also straight from another one: then nobody says that it has left. Nothing
   * of before counts here: no program for a thing, no request, nothing that was heard and nothing that a thing was.
   */
  #stands(): void {
    const { changes: turn, place } = this.keeper;
    if (place !== 'here' || turn === this.#cameAt) return;
    this.#cameAt = turn;
    void this.#near?.leaveAll();
    this.#heard.clear();
    const now = this.#o.clock.now();
    const near = this.#o.store().tx((t) => {
      this.acts.dropHome(t, 'moved');
      const parts = readParts(t).filter((p) => p.via?.isNear === true);
      // What they are in the home before is no word of this one.
      for (const id of new Set(parts.map((p) => p.device))) setReach(t, id, 'no_answer', now);
      return parts.flatMap((p) => (p.via?.state === 'ok' ? [p.via.account] : []));
    });
    this.accounts?.lookAnew(near);
    this.#say(null);
  }
  #down(t: Tx, why: 'away' | 'lost'): void {
    this.#damaged = undefined;
    this.acts.dropHome(t, why);
    const parts = readParts(t)
      .filter(isHome)
      .map((p) => p.id);
    this.acts.fallSilent(parts, this.#o.clock.now());
    this.#silence(t, parts);
    this.#say(null);
    if (why === 'lost') return;
    void this.#near?.leaveAll();
    this.#heard.clear();
    const now = this.#o.clock.now();
    for (const id of new Set(
      readParts(t)
        .filter(isAtHome)
        .map((p) => p.device),
    ))
      setReach(t, id, 'away', now);
  }

  // What the accounts of makers tell.

  get #ofMakers(): Accounts {
    if (this.accounts === null) throw new XinuError('house_away', 'no account of a maker is here');
    return this.accounts;
  }
  /** Speakers name each other: here by the ids of the house, and there by those of their maker. */
  async #throughMaker(via: NonNullable<PartRow['via']>, m: MakerAct) {
    const all = (): PartRow[] =>
      this.#o.store().readTx((r) => readParts(r).filter((p) => p.via?.account === via.account));
    const value = inRefs(m.value, all());
    if (value === null) throw new XinuError('house_refused', 'these two cannot play together');
    const done = await this.#ofMakers.act(via, { ...m, value });
    const parts = all();
    // A group shown while it is being changed is the wish itself, not evidence of its outcome.
    const was = this.acts.isGrouping(m.part) ? undefined : parts.find((p) => p.id === m.part);
    const lowered = ('lowered' in done ? (done.lowered ?? []) : []).flatMap(({ ref, from, to }) => {
      const part = parts.find((p) => p.via?.ref === ref)?.id;
      return part === undefined ? [] : [{ part, from, to }];
    });
    const also = done.also.map((s) => ({ ...s, value: inParts(s.value, parts, was) }));
    return { ...done, also, lowered };
  }
  /** One that is new, or that was away: nobody has to say so, and its tile is right again. */
  #heardSpeaker(r: Reader, key: string): void {
    const account = key.startsWith(HEARD_AS) ? speakersAccount(r) : null;
    if (account === null || account.paused || this.#soon !== null) return;
    const isThere = readParts(r).some((p) => `${HEARD_AS}${p.via?.ref}` === key && p.reach === 'ok');
    if (isThere || isNotMine(r, key)) return;
    this.#soon = this.#o.clock.setTimer(SPEAKERS_MS, () => {
      this.#soon = null;
      this.accounts?.lookAnew([account.id]);
    });
  }
  #took(t: Tx, a: Account, d: Description, answer: readonly Thing[], began: number): void {
    const now = this.#o.clock.now();
    const rooms = readRooms(t).length;
    const told =
      d.code === undefined
        ? (Object.keys(d.abilities) as Ability[]).filter((x) => d.abilities[x]?.set === undefined)
        : (d.code.tells ?? []).filter((x) => d.code?.sets.includes(x) !== true);
    const tellsOnly = told.filter((x) => x !== 'sensor' && x !== 'energy');
    const from = {
      account: a.id,
      driver: driverOf(d),
      maker: d.name,
      kind: d.things.kind,
      limits: { tellsOnly, ...(isSpoken(d) ? { plays: [...SONOS_PLAYS] } : {}) },
      isNear: nearOf(d) !== null,
      ...this.#wordOf(d),
    };
    // A mark made while the other rooms were answering takes precedence over the earlier answer.
    const things = isSpoken(d)
      ? answer.filter((x) => !x.answers || !isNotMine(t, `${HEARD_AS}${x.ref}`))
      : answer;
    const { parts, added, gone } = adoptFrom(t, from, things, { now, newId: this.#o.newId });
    this.acts.forget(t, gone);
    const byRef = new Map(parts.map((p) => [p.via?.ref, p]));
    for (const thing of things) {
      const part = byRef.get(thing.ref);
      if (part === undefined) continue;
      if (!thing.answers) {
        setReach(t, part.device, 'no_answer', now);
        continue;
      }
      setReach(t, part.device, 'ok', now);
      // It answers. What it was before the last tap is no news.
      const lagsMs = isSpoken(d) ? 0 : undefined;
      const counts = thing.states.filter((s) => !this.acts.isOvertaken(part.id, s.ability, began, lagsMs));
      for (const s of counts) {
        const value = inParts(s.value, parts);
        this.acts.told(t, { ...s, value, part: part.id, at: now, source: 'read' }, 'maker');
      }
    }
    if (readRooms(t).length !== rooms) this.#o.onRooms?.(t);
    // Of a thing at home the program of the house has to hear where it is, from now on.
    if (added.length > 0) queueMicrotask(() => void this.keeper.settle());
    if (added.length > 0)
      this.#notice(
        t,
        words.handedOver(d.name, added.length) +
          words.sayWhatOf(added.filter((p) => p.limits.unsaid === true)),
        added.map((p) => p.id),
      );
    if (added.length > 0 || gone.length > 0)
      changed(t, { parts: [...added.map((p) => p.id), ...gone] as PartId[] });
    this.#say(null);
  }
  /** Who says what kind of thing it is: we, the thing itself where it announces the same, or a bot alone. */
  #wordOf(d: Description): { unsaid?: boolean } {
    if (makerNamed(d.slug) !== undefined) return {};
    const thing = nearOf(d);
    return { unsaid: thing === null || this.#heard.kindOf(thing) !== d.things.kind };
  }
  /** What a maker says of its things counts no more once it does not answer us. */
  #silent(t: Tx, account: string): void {
    const now = this.#o.clock.now();
    for (const p of readParts(t).filter((x) => x.via?.account === account)) {
      const isAway = p.via?.isNear === true && this.keeper.place === 'away';
      setReach(t, p.device, isAway ? 'away' : 'no_answer', now);
    }
    this.#say(null);
  }

  // Where it is.

  /** The owner has signed that the network they read of is their home. In another one by now it counts for neither. */
  isHome(t: Tx, { mark, passing }: Pick<OwnerHouseNetwork, 'mark' | 'passing'>): void {
    if (!isIn(this.keeper.seen, mark, passing === true)) throw new XinuError('conflict', words.OTHER_NETWORK);
    this.confirm(t, mark);
  }
  /** This network is a home of the owner from now on. Only their signature gets here, and a simulated house (rule 2). */
  confirm(t: Tx, mark: string): void {
    callHome(t, mark, isIn(this.keeper.seen, mark, true), this.#o.clock.now());
    changed(t, {});
    queueMicrotask(() => {
      this.#isElsewhere();
      void this.keeper.settle();
    });
  }
  /** It is not, and nobody asks about it again. */
  isNoHome(t: Tx, mark: string, forget = false): void {
    if (forget) {
      if (this.keeper.mark !== mark || !marksOf(t).includes(mark))
        throw new XinuError('conflict', words.OTHER_NETWORK);
      forgetHome(t, mark, this.#o.clock.now());
      queueMicrotask(() => this.keeper.forgotten(mark));
    }
    saidNo(t, mark, this.#o.clock.now());
    changed(t, {});
    if (!forget) queueMicrotask(() => this.#asksLater());
  }
  #isElsewhere(): void {
    this.#stands();
    this.#asksLater();
    this.#say(null);
    this.#placed();
  }
  /** Whoever does not open Rooms hears after a day that the server is on another network, and once (R-464, point 4). */
  #asksLater(): void {
    const { clock, store } = this.#o;
    this.#late?.cancel();
    this.#late = null;
    const asks = store().readTx((r) => asksAt(r, this.keeper.seen));
    if (asks === null) return;
    this.#late = clock.setTimer(Math.max(0, asks.at - clock.now()), () => {
      this.#late = null;
      store().tx((t) => {
        const due = asksAt(t, this.keeper.seen);
        if (due === null || due.at > clock.now()) return;
        // Without any talk it is asked at the next start.
        if (this.#notice(t, words.askNewHome(dayName(due.since, ownerZone(t))), []) !== null)
          hasAsked(t, clock.now());
      });
    });
  }

  // What a screen shows.

  view(r: Reader, deviceId?: string): HouseView {
    const rows = readParts(r);
    const parts = this.shown(rows);
    const candidates = [
      ...this.#heard.list(
        r,
        rows.some((p) => speakerOf(p).length > 0),
        thingsWithAccount(r),
      ),
      ...this.homes.candidates(r),
    ];
    const { on, line } = this.#own(r, rows, parts);
    const homes = this.homes.views(r, parts);
    const { hubs, speakers } = this.#heard.counted;
    const held = this.#held(r, deviceId);
    const network = networkOf(r, this.keeper.seen);
    const homeMark = this.keeper.place === 'here' ? this.keeper.mark : null;
    const often = this.#use.often(r, this.#o.clock.now(), new Set(parts.map((p) => p.id)));
    return {
      ...{ asOf: this.#o.clock.now(), place: this.keeper.place, parts, candidates, line },
      ...(homes.length === 0 ? {} : { homes }),
      bare: readBare(r),
      ...(often.length === 0 ? {} : { often }),
      ...(held === null ? {} : { held }),
      ...(network === null ? {} : { network }),
      ...(homeMark === null ? {} : { homeMark }),
      ...(this.#o.host.discoveryOff?.() === true ? { discoveryOff: true } : {}),
      ...{ rooms: readRooms(r), groups: readGroups(r), links: readLinks(r), names: readNames(r) },
      counts: {
        ...{ on, candidates: candidates.length, hubs, speakers },
        noAnswer: parts.filter((p) => p.reach === 'no_answer').length,
      },
    };
  }
  /** The sentence of the house of the server, and how much is on in it. Each house elsewhere has a sentence of its own. */
  #own(r: Reader, rows: readonly PartRow[], parts: readonly HousePart[]): { on: number; line: string } {
    const own = rows.filter((p) => p.home === undefined);
    const shown = parts.filter((p) => p.home === undefined);
    return { on: shown.filter(isOn).length, line: this.#line(r, own, shown) };
  }
  /**
   * For whoever looks, an app or a bot: what a part is by its own word, how sure that is, and what is being asked of it
   * beside that. All that leaves the module about a part goes through here.
   */
  shown(rows: readonly PartRow[]): HousePart[] {
    return rows.map((row) => {
      const asked = this.acts.askedOf(row.id);
      return { ...shownPart(row), ...this.#lostOf(row), ...(asked === undefined ? {} : { asked }) };
    });
  }
  /**
   * As `lostOf`, by what speaks with this one. What goes through the account of its maker is as it was once that account is
   * paused, or its key counts no more.
   */
  #lostOf(row: PartRow): Pick<HousePart, 'reach' | 'since'> | undefined {
    if (row.via !== undefined)
      return whyStopped(row) === null ? undefined : { reach: 'lost', since: lastWord(row) };
    if (row.home === undefined) return lostOf(row, this);
    // Without the part for further Macs nobody can say how a thing there is.
    const far = this.homes.find(row.home);
    return far === undefined ? { reach: 'lost', since: lastWord(row) } : far.lostOf(row);
  }
  #line(r: Reader, rows: readonly PartRow[], parts: readonly HousePart[]): string {
    const isAway = this.keeper.place === 'away';
    if (parts.length === 0) {
      if (this.#o.host.discoveryOff?.() === true)
        return 'Device discovery is off. Add an account in Connections.';
      const bare = readBare(r).filter((d) => d.home === undefined).length;
      if (bare > 0) return words.saysNothingYet(bare);
      if (isAway || networkOf(r, this.keeper.seen)?.asks === 'no') return words.NEVER_HOME;
      if (this.keeper.isUnsure) return words.NOT_KNOWN_YET;
      const candidates = this.#heard.list(r).length;
      return candidates === 0 ? words.NOTHING_YET : words.heard(candidates);
    }
    const stopped = [...new Set(rows.flatMap((p) => whyStopped(p) ?? []))];
    const of = (is: (p: PartRow) => boolean): HousePart[] => parts.filter((_, n) => is(rows[n] as PartRow));
    const going = of((p) => whyStopped(p) === null);
    const isOut = isAway || this.keeper.place === 'unknown' || this.keeper.isReconnecting;
    if (going.length === 0) return stopped.join(' ');
    // What goes through its maker answers wherever the server stands.
    const line =
      isOut && rows.some(isAtHome)
        ? [
            isAway ? words.NOT_HOME : this.keeper.isUnsure ? words.NOT_KNOWN_YET : words.RECONNECTING,
            ...there(of((p) => !isAtHome(p) && whyStopped(p) === null)),
          ]
        : [sentence(going)];
    return [...line, ...stopped].join(' ');
  }

  /** Rule 21: for a screen that opens, and for no other reason. */
  refresh(r: Reader): void {
    const isHere = this.keeper.place === 'here';
    const isNear = (p: PartRow): boolean => p.via?.isNear === true;
    const isOld = (p: PartRow): boolean =>
      p.state.length === 0 || p.state.some((s) => this.acts.isOld(p, s)) || (isNear(p) && p.reach === 'away');
    const old = readParts(r).filter((p) => !p.tells && isOld(p) && (isHere || !isNear(p)));
    this.accounts?.refresh(old.flatMap((p) => (p.via?.state === 'ok' ? [p.via.account] : [])));
    for (const p of old.filter((x) => x.via === undefined && this.#keeperOf(x)?.reach === 'here'))
      if (p.reach !== 'away' && !this.#reading.has(p.id)) void this.read(p.id).catch(() => undefined);
  }

  /** What keeps the program that speaks with this one. Null: nobody does. */
  #keeperOf = ({ home }: Pick<PartRow, 'home'>): Keeper | null =>
    home === undefined ? this.keeper : (this.homes.find(home)?.keeper ?? null);
  /** Asks one part once what it is. */
  async read(part: string): Promise<HouseReadAnswer> {
    const { store } = this.#o;
    const was = store().readTx((r) => readPart(r, part));
    if (was === null) throw new XinuError('not_found', 'no such part in the house');
    const stopped = whyStopped(was);
    if (stopped !== null) throw new XinuError('house_refused', stopped);
    if (isAtHome(was)) this.keeper.needHome();
    const keeper = this.#keeperOf(was);
    if (keeper === null) throw new XinuError('house_away', 'nothing here reaches that house');
    this.#reading.add(part);
    try {
      const told = await (was.via === undefined
        ? keeper.client.ask('read', { part }, READ_MS).then((x) => x.states)
        : this.#ofMakers.read(was.via.account).then(() => []));
      return store().tx((t) => {
        // Another Mac that was asked for one thing speaks of that one alone.
        for (const s of told)
          if (isUsable(s) && (was.home === undefined || s.part === part)) this.acts.told(t, s);
        const row = readPart(t, part);
        if (row === null) throw new XinuError('not_found', 'no such part in the house');
        const [shown = shownPart(row)] = this.shown([row]);
        return { part: shown, asOf: this.#o.clock.now() };
      });
    } finally {
      this.#reading.delete(part);
    }
  }

  /** What the owner has saved by a name in the app of the maker of this speaker. Nothing when nobody can tell now. */
  async favourites(part: string): Promise<string[]> {
    const row = this.#o.store().readTx((r) => readPart(r, part));
    if (row?.via === undefined || this.accounts === null || whyStopped(row) !== null) return [];
    try {
      return await this.accounts.favourites(row.via);
    } catch (e) {
      if (e instanceof XinuError || e instanceof ConnectionError) return [];
      throw e;
    }
  }

  /**
   * What a camera shows now, for one look of a bot (R-726). The owner has switched its picture on, and that still holds when
   * the picture is there.
   */
  async still(part: string, signal: AbortSignal): Promise<Uint8Array> {
    const row = this.#o.store().readTx((r) => readPart(r, part));
    if (row?.look === undefined) throw new XinuError('house_refused', 'this thing has no picture to show');
    if (!row.look.picture) throw new XinuError('house_refused', words.isDark(row.name));
    if (row.via === undefined) throw new XinuError('house_refused', words.ONLY_THEIRS);
    const why = whyStopped(row);
    if (why !== null) throw new XinuError('house_no_answer', why);
    const picture = await this.#ofMakers.still(row.via, STILL_MS, signal);
    const now = this.#o.store().readTx((r) => readPart(r, part))?.look;
    if (now?.picture !== true || now.rev !== row.look.rev)
      throw new XinuError('house_refused', 'this camera was changed meanwhile');
    return picture;
  }

  // What is done.

  start(t: Tx, targets: readonly Target[], cause: Cause, tTap?: number): Started {
    const { reach } = this.keeper;
    const started = this.acts.start(t, targets, {
      cause,
      reach,
      ...(tTap === undefined ? {} : { tTap }),
    });
    this.homes.waits(t, started, cause);
    return started;
  }
  /** Waits until each is confirmed or given up, or for `ms`: what is under way then is `sent`. */
  async ended(s: Started, ms?: number): Promise<HouseActOutcome[]> {
    const ended = await Promise.all(
      s.rows.map(async ({ id, part }): Promise<HouseActOutcome[]> => {
        const end = await this.acts.ended(id, ms);
        if (end !== null) return [end];
        return this.acts.isUnderWay(id) ? [this.acts.onItsWay(id, part)] : [];
      }),
    );
    return [...s.outcomes, ...ended.flat()];
  }
  answerOf(outcomes: HouseActOutcome[]): HouseActAnswer {
    const [first] = outcomes;
    if (first === undefined || outcomes.some((o) => isDone(o.result))) return { outcomes };
    const isFar = this.#o.store().readTx((r) => readPart(r, first.part))?.home !== undefined;
    const away: ErrorCode = this.keeper.place === 'here' || isFar ? 'house_away' : 'house_not_home';
    const codes = {
      refused: 'house_refused',
      failed: 'house_refused',
      no_answer: 'house_no_answer',
      away,
    } as const;
    const code = isDone(first.result) ? away : codes[first.result];
    return { outcomes, code, ...(first.words === undefined ? {} : { words: first.words }) };
  }

  /** What an act on a group or a scene is, for each of its parts. */
  targetsOf(r: Reader, group: string, ability?: Ability, value?: Value): Target[] {
    const g = readGroups(r).find((x) => x.id === group);
    if (g === undefined) throw new XinuError('invalid_argument', 'no such group in the house');
    if (g.kind === 'scene')
      return g.members.flatMap(({ part, set = [] }) =>
        set.map((s) => ({ part, ability: s.ability, value: s.value })),
      );
    if (ability === undefined || value === undefined)
      throw new XinuError('invalid_argument', 'a group is put to a value');
    const targets = g.members.flatMap(({ part }) => {
      const p = readPart(r, part);
      const can = p?.abilities.includes(ability) === true && isAct(ability, value, p.limits);
      return can ? [{ part, ability, value }] : [];
    });
    if (targets.length === 0) throw new XinuError('invalid_argument', 'nothing in this group can do that');
    return targets;
  }

  // Finding, adding, removing.

  /** `home`: in a house elsewhere, through the Mac there. */
  async find(home?: string): Promise<number> {
    if (home !== undefined) return this.homes.of(home).find();
    this.keeper.needHome();
    const until = this.keeper.search(SEARCH_MS);
    try {
      await this.keeper.using((c) => c.ask('find', { seconds: SEARCH_MS / 1000 }, FIND_MS));
    } catch (e) {
      // An empty list would say that nothing is there.
      if (e instanceof HouseFaultError && e.why === 'not_permitted')
        throw new XinuError('permission_missing', words.NOT_ALLOWED);
      throw e;
    }
    return until;
  }

  /** The code goes to the program and stands nowhere else (rule 10). */
  async pair(proof: PairProof, candidate?: string, by?: By, home?: string): Promise<PairEnd> {
    if (home !== undefined) return this.homes.of(home).pair(proof, candidate);
    this.keeper.needHome();
    if (candidate?.startsWith(HEARD_AS) === true && by !== undefined)
      return this.#addSpeakers(by, candidate.slice(HEARD_AS.length));
    const maker = candidate === undefined || !this.isNearOpen ? undefined : codedFor(candidate);
    if (candidate !== undefined && maker !== undefined && by !== undefined)
      return this.#addFound(by, candidate, maker);
    if (this.#removingAll) return { state: 'failed', words: words.PAIRING.failed };
    this.#pairing += 1;
    let asked: number | undefined;
    try {
      return await this.keeper.using(async (c) => {
        await this.#finishing;
        if (candidate !== undefined) await this.#heard.until(candidate, HEARD_MS);
        const about = candidate === undefined ? {} : { candidate };
        // Recovery can finish without succeeding. It also clears the old journal, so record the add only now.
        if (
          this.#o
            .store()
            .readTx(readUnfinished)
            .some((d) => d.kind === 'forget')
        )
          return { state: 'failed' as const, words: words.PAIRING.failed };
        const id = this.#begins('add');
        asked = id;
        const paired = await c.ask('pair', { ...about, proof }, PAIR_MS);
        const all = await c.ask('describe', {}, FIND_MS);
        return this.#o.store().tx((t) => {
          finish(t, id);
          return this.#added(t, paired, all);
        });
      });
    } catch (e) {
      const why = e instanceof HouseFaultError ? e.why : undefined;
      const id = asked;
      if (id !== undefined && why === undefined) {
        this.#o.log().error('house.broke_off', e);
        // Nobody knows whether the device was added. What the program holds says it, now or at its next start.
        this.#atWork.delete(id);
        void this.keeper.again();
        if (!(e instanceof XinuError)) throw e;
        return ended('broke_off');
      }
      if (id !== undefined) this.#o.store().tx((t) => finish(t, id));
      if (!(e instanceof XinuError)) throw e;
      if (why === 'full' || why === 'still_listed') return ended(why);
      const state = words.pairingOf(why);
      return { state, words: words.PAIRING[state] };
    } finally {
      this.#pairing -= 1;
      if (asked !== undefined) this.#atWork.delete(asked);
    }
  }

  /** One tap adds them all: each of them names the others. A second tap meanwhile gets the end of the first one. */
  async #addSpeakers(by: By, ref: string): Promise<PairEnd> {
    if (this.#o.store().readTx((r) => isNotMine(r, `${HEARD_AS}${ref}`))) return NOTHING_ADDED;
    const isIn = (r: Reader): boolean => readParts(r).some((p) => speakerOf(p).some((s) => s.ref === ref));
    for (let first = this.#adding; first !== null; first = this.#adding) {
      const end = await first.end;
      // One of another household did not come with it.
      if (first.ref === ref || end.state !== 'added' || this.#o.store().readTx(isIn)) return end;
    }
    // Set before anything is asked: who is asked goes by the one that was tapped.
    const adding = { ref, end: Promise.resolve().then(() => this.#addAll(by)) };
    this.#adding = adding;
    return adding.end.finally(() => (this.#adding = null));
  }
  /** It is an account like those of other makers, with no key. */
  async #addAll(by: By): Promise<PairEnd> {
    const { store, connections } = this.#o;
    if (this.accounts === null || connections === undefined || !this.isNearOpen) return NOTHING_ADDED;
    const there = store().readTx(speakersAccount);
    const service = serviceOf(SONOS);
    const [id = ''] =
      there !== null
        ? [there.id]
        : store().tx((t) => connections().create(t, { ...by, service, space: HOME_SPACE }));
    const known = (r: Reader): number => readParts(r).filter((p) => p.via?.account === id).length;
    const before = store().readTx(known);
    const none = (t: Tx): PairEnd => {
      if (there === null && known(t) === 0) connections().remove(t, id);
      return { state: 'no_answer', words: words.SPEAKERS_SILENT };
    };
    try {
      if (there === null) await connections().check(id, by);
      await this.accounts.look(id);
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      this.#o.log().info('house.no_speakers', { error: e.code });
      return store().tx(none);
    }
    return store().tx((t) => {
      const after = known(t);
      if (after === 0) return none(t);
      this.#o.onAdded?.(t);
      return { state: 'added', words: words.speakersIn(Math.max(0, after - before)) };
    });
  }

  /** One thing at home that code of ours speaks to. It is an account of its own, and a hub brings its things along. */
  #addFound(by: By, key: string, maker: Coded): Promise<PairEnd> {
    const under = this.#founds.get(key);
    if (under !== undefined) return under;
    const run = this.#addOne(by, key, maker).finally(() => this.#founds.delete(key));
    this.#founds.set(key, run);
    return run;
  }
  async #addOne(by: By, key: string, maker: Coded): Promise<PairEnd> {
    const { clock, connections, store } = this.#o;
    const { accounts } = this;
    if (accounts === null || connections === undefined || this.#removingAll) return NOTHING_ADDED;
    if (store().readTx((r) => isNotMine(r, key))) return NOTHING_ADDED;
    const there = store().readTx((r) => accountOf(r, key));
    let id = there?.id;
    const fails = (end: PairEnd): PairEnd =>
      store().tx((t) => {
        // Nobody has worked with it yet, so nothing of it stays.
        if (id !== undefined && there === null) connections().remove(t, id);
        return end;
      });
    try {
      const given = maker.pressed === undefined ? null : await accounts.pressed(maker, key);
      if (maker.pressed !== undefined && given === null) return ended('no_button');
      id = store().tx((t) => {
        const service = serviceOf(maker.d);
        const [made = ''] =
          there !== null ? [there.id] : connections().create(t, { ...by, service, space: HOME_SPACE });
        const config = { thing: key, ...(given === null ? {} : { pin: given.pin }) };
        return changeRow(t, clock, made, { config }).id;
      });
      // Its account waits in Connections for what the owner makes there.
      if (maker.d.key !== undefined && given === null) return ended('needs_token');
      if (given !== null) await connections().keep(id, { key: given.key });
      await connections().check(id, by);
      await accounts.look(id);
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      this.#o.log().info('house.not_added', { error: e.code });
      const isShut = maker.d.key === undefined && SHUT.has(reasonOf(e));
      return fails(isShut ? ended('has_password') : { state: 'no_answer', words: words.SILENT_THING });
    }
    const account = id;
    const own = store().readTx((r) => readParts(r).filter((p) => p.via?.account === account));
    const [first] = own;
    if (first === undefined) return fails(ended('empty'));
    return store().tx((t) => {
      this.#o.onAdded?.(t);
      const room = readRooms(t).find((r) => r.id === first.room)?.name ?? null;
      const line =
        own.length === 1 ? words.added([first.name], room) : words.handedOver(maker.d.name, own.length);
      return { state: 'added', words: line };
    });
  }

  #added(t: Tx, paired: Paired, all: Described): HousePairAnswer {
    const before = countSpokenTo(t);
    const { added, link } = this.#adopted(t, paired);
    this.#described(t, all);
    const n = countSpokenTo(t);
    const rooms = readRooms(t);
    const [first] = added;
    const isOneRoom = added.every((p) => p.room === first?.room);
    const room = isOneRoom ? rooms.find((r) => r.id === first?.room)?.name : undefined;
    const names = added.map((p) => p.name);
    const what =
      link.kind === 'fabric'
        ? words.added(names, room ?? null)
        : words.handedOver(words.label(link.name), added.length);
    // Said once, by the adding that makes them so many.
    const line = [
      what,
      ...(paired.unknownMaker ? [words.UNKNOWN_MAKER] : []),
      ...(before < words.MANY_DEVICES && n >= words.MANY_DEVICES ? [words.isMany(n)] : []),
    ].join(' ');
    this.#notice(
      t,
      line,
      added.map((p) => p.id),
    );
    this.#o.onAdded?.(t);
    return { state: 'added', words: line };
  }

  /**
   * Takes our controller off a device, or off a bridge with all that is behind it (rule 14). The rows stay until the program
   * has said that it is done; what gets no answer is asked again by itself (R-634).
   */
  async leave(ref: string): Promise<{ answered: boolean }> {
    const { isLink, bridge, home } = this.#o.store().readTx((r) => {
      const row = r.prepare('SELECT link_id, account_id, maker FROM house_devices WHERE id = ?').get([ref]);
      const links = readLinks(r);
      const own = links.find((l) => l.id === ref);
      if (row === undefined && own === undefined)
        throw new XinuError('not_found', 'no such device in the house');
      // Its account would bring it back at the next look.
      if (row !== undefined && row['account_id'] !== null)
        throw new XinuError('conflict', words.ofAccount(String(row['maker'] ?? 'the maker')));
      const link = links.find((l) => l.id === row?.['link_id']);
      return { isLink: own !== undefined, bridge: link, home: (own ?? link)?.home };
    });
    if (!isLink && bridge?.kind === 'bridge') throw new XinuError('conflict', words.behind(bridge.name));
    if (home !== undefined) return this.homes.of(home).leave(ref);
    this.keeper.needHome();
    const id = this.#begins('remove', ref);
    try {
      return await this.keeper.using(async (c) => {
        await this.#finishing;
        return this.#takenOff(c, ref);
      });
    } catch (e) {
      throw this.#brokeOff(e, id);
    } finally {
      this.#atWork.delete(id);
    }
  }
  async #takenOff(c: HouseClient, ref: string): Promise<{ answered: boolean }> {
    const isLast = !this.#o.store().readTx((r) => hasDevices(r, ref));
    try {
      return await c.ask('unpair', { ref, ...(isLast ? { last: true as const } : {}) }, REMOVE_MS);
    } catch (e) {
      // It holds no such thing, so there is nothing left to take off.
      if (e instanceof HouseFaultError && e.why === 'not_known') return { answered: true };
      throw e;
    }
  }
  /** What was asked for stands on record, and is asked again: now, or else when the program starts the next time. */
  #brokeOff(e: unknown, id: number): unknown {
    this.#o.log().error('house.broke_off', e);
    this.#atWork.delete(id);
    void this.keeper.again();
    if (!(e instanceof XinuError)) return e;
    return new XinuError('house_no_answer', words.REMOVING_BROKE_OFF);
  }
  /** The rows of what was left. */
  forget(t: Tx, ref: string): string[] {
    // Of whichever house: an id is that of one device.
    t.prepare("DELETE FROM house_doing WHERE kind = 'remove' AND ref = ?").run([ref]);
    const { devices, parts, rooms } = forget(t, ref);
    this.acts.forget(t, parts);
    if (rooms.length > 0) this.#o.onRooms?.(t);
    changed(t, { parts, ...(rooms.length === 0 ? {} : { rooms }) });
    queueMicrotask(() => void this.keeper.settle());
    return devices;
  }

  /**
   * "Remove the house" (rule 34): off every device, and then nothing of it is left here. The program is told to forget all
   * that it holds, whatever the rows say: a restored copy can know less than it does.
   */
  async removeAll(): Promise<{ unanswered: number; hasKeys?: true }> {
    const { store } = this.#o;
    if (this.#pairing > 0 || this.#removingAll)
      throw new XinuError('conflict', 'Wait for the house to finish adding or removing devices.');
    // The helper can still hold both keys after a restore with no device rows or files.
    if (!store().readTx(hasHome)) {
      // No network is his home, so the program cannot run. It forgets when it can, before anything else.
      store().tx((t) => {
        this.#dropRows(t);
        begin(t, 'forget', this.#o.clock.now(), KEYS);
      });
      return { unanswered: 0, hasKeys: true };
    }
    this.keeper.needHome();
    const id = this.#begins('forget');
    this.#removingAll = true;
    try {
      const gone = await this.keeper.using(async (c) => {
        await this.#finishing;
        return c.ask('forget', {}, FORGET_MS);
      });
      store().tx((t) => this.#dropRows(t));
      await this.keeper.settle();
      return gone;
    } catch (e) {
      throw this.#brokeOff(e, id);
    } finally {
      this.#removingAll = false;
      this.#atWork.delete(id);
    }
  }
  #dropRows(t: Tx): void {
    this.#heard.clear();
    this.#forgetHome(t);
    // The keys of its makers' accounts are keys of the house.
    for (const id of makerAccounts(t)) {
      this.forget(t, id);
      this.#o.connections?.().remove(t, id);
    }
    // A house elsewhere stays, with its rooms and with what its things are called.
    const isAlone = !readLinks(t).some((l) => l.home !== undefined);
    t.prepare('DELETE FROM house_rooms WHERE home IS NULL').run([]);
    const shared = isAlone ? ['house_groups', 'house_names'] : [];
    for (const table of [...shared, 'house_seen', 'house_presence', 'house'])
      t.prepare(`DELETE FROM ${table}`).run([]);
    forgetNetworks(t, this.#o.clock.now());
    // Those with an account go when its key has gone.
    this.accounts?.dropUnused(t, Number.MAX_SAFE_INTEGER);
    this.#o.onRooms?.(t);
    changed(t, {});
  }
  /** All that the program held, and whatever was not finished with it. */
  #forgetHome(t: Tx): void {
    for (const l of readLinks(t)) if (l.home === undefined) this.forget(t, l.id);
    t.prepare('DELETE FROM house_doing WHERE home IS NULL').run([]);
  }

  // What broke off.

  #begins(kind: Doing, ref: string | null = null): number {
    const id = this.#o.store().tx((t) => begin(t, kind, this.#o.clock.now(), ref));
    this.#atWork.add(id);
    return id;
  }
  /** What nobody waits for any more. */
  #left = (r: Reader): Unfinished[] => readUnfinished(r).filter((d) => !this.#atWork.has(d.id));
  /** Whether the device of an adding that broke off is ours can be seen in what the program holds. */
  #settleAdds(t: Tx, added: readonly PartRow[], isWhole: boolean): void {
    const adds = this.#left(t).filter((d) => d.kind === 'add');
    if (adds.length === 0 || (added.length === 0 && !isWhole)) return;
    for (const d of adds) finish(t, d.id);
    const line = added.length > 0 ? words.ADDED_AFTER_ALL : words.NOT_ADDED_AFTER_ALL;
    this.#notice(
      t,
      line,
      added.map((p) => p.id),
    );
    if (added.length > 0) this.#o.onAdded?.(t);
  }
  /** Asks the program once more for each removal that got no answer. One that fails again waits for the next start. */
  async #finish(): Promise<void> {
    const { store, log } = this.#o;
    for (const d of store().readTx(this.#left)) {
      if (d.kind === 'add') continue;
      try {
        await this.keeper.using((c) => (d.kind === 'forget' ? this.#forgets(c, d) : this.#removes(c, d)));
      } catch (e) {
        log().error('house.unfinished', e, { kind: d.kind });
      }
    }
  }
  async #forgets(c: HouseClient, { ref }: Unfinished): Promise<void> {
    await c.ask('forget', {}, FORGET_MS);
    this.#o.store().tx((t) => {
      // His rooms and his home may be new ones since then.
      if (ref === KEYS) this.#forgetHome(t);
      else this.#dropRows(t);
      this.#notice(t, words.HOUSE_REMOVED_AFTER_ALL, []);
    });
  }
  async #removes(c: HouseClient, { id, ref }: Unfinished): Promise<void> {
    if (ref === null) return;
    const { answered } = await this.#takenOff(c, ref);
    this.#o.store().tx((t) => {
      const own = readParts(t).find((p) => p.device === ref)?.name;
      const name = own ?? readLinks(t).find((l) => l.id === ref)?.name;
      this.forget(t, ref);
      finish(t, id);
      if (name !== undefined) this.#notice(t, words.removedAfterAll(name, answered), []);
    });
  }

  // What the owner says of what is only heard. The rest is in `edits`.

  patchCandidate(t: Tx, key: string, { notMine }: Omit<HouseCandidatePatch, 'clientOpId'>): void {
    this.#heard.notMine(t, key, notMine);
    if (notMine && (key.startsWith(HEARD_AS) || codedFor(key) !== undefined)) void this.#near?.stop(key);
    changed(t, { candidates: [key] });
  }
}

const NOTHING_ADDED: PairEnd = { state: 'failed', words: words.PAIRING.failed };
/** What a thing says that wants a password, where no key is known for it. */
const SHUT: ReadonlySet<unknown> = new Set(['expired', 'key_rejected']);
/** The accounts that are each for one thing at home, by code of ours. */
const foundOnes = (r: Reader): Account[] =>
  allRows(r).filter(
    (a) => a.kind === HOUSE_MAKER && a.state !== 'removing' && configOf(a).thing !== undefined,
  );
const accountOf = (r: Reader, thing: string): Account | null =>
  foundOnes(r).find((a) => configOf(a).thing === thing) ?? null;
/** One that has to be signed in to anew is added once more where it is heard. */
const thingsWithAccount = (r: Reader): Set<string> =>
  new Set(foundOnes(r).flatMap((a) => (a.state === 'ok' ? (configOf(a).thing ?? []) : [])));
/** The account through which the speakers of Sonos stand in the house. */
const speakersAccount = (r: Reader): Account | null =>
  allRows(r).find(
    (a) => a.connection?.service === serviceOf(SONOS) && a.state !== 'removing' && !isUnfinished(a),
  ) ?? null;
const speakerOf = (p: PartRow): (Known & { loudest: number; part: string })[] =>
  p.via !== undefined && p.driver === driverOf(SONOS)
    ? [{ ref: p.via.ref, name: p.name, loudest: loudestOf(p.limits), part: p.id }]
    : [];
/** Reached by the program in the home, and not through the account of its maker. */
const isHome = (p: PartRow): boolean => p.via === undefined && p.home === undefined;
/** The same, and what a connector of a bot speaks to there. */
const isAtHome = (p: PartRow): boolean => isHome(p) || p.via?.isNear === true;
const there = (parts: readonly HousePart[]): string[] => {
  const names = parts.filter((p) => isOfNow(p.reach)).map(called);
  return names.length === 0 ? [] : [words.stillAnswer(names)];
};
const partsOf = (r: Reader, device: string): PartId[] =>
  r
    .prepare('SELECT id FROM house_parts WHERE device_id = ? ORDER BY id')
    .all([device])
    .map((row) => String(row['id']));
/** It is so, or under way, or a newer wish has taken its place: no fault of the house. */
const isDone = (r: HouseActOutcome['result']): r is 'confirmed' | 'sent' | 'replaced' =>
  r === 'confirmed' || r === 'sent' || r === 'replaced';
