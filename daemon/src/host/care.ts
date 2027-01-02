import type { HelperResults, HostAnswer, HostPowerState } from '@xinu/proto';
import { noticeThread, putNotice } from '../engine/health.ts';
import { type Reader, isHeldBy } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { HostClient } from '../helper/host-ports.ts';
import type { Host } from '../host.ts';
import { type Tx, openOf } from '../store/index.ts';
import {
  FED_MS,
  type HostPower,
  PAUSED_BY_POWER,
  POWER_AT_FIRST,
  type PowerEffect,
  type PowerState,
  allowsBackground,
  powerStep,
} from './power.ts';
import {
  type HostReading,
  LID_ON_BATTERY,
  NOT_MEASURED,
  READINESS,
  type ReadinessId,
  type ReadinessRow,
  type ReadinessState,
  TITLES,
  installsUpdates,
  isLaptop,
  leaveIt,
  readinessStep,
  readyWords,
  setUpHost,
} from './readiness.ts';
import type { HostRestart } from './restart.ts';
import { hostState, setHostState } from './state.ts';
import type { TimeSaid } from './time-said.ts';

export const HOST_READINESS = 'host_readiness';
export const HOST_LID = 'host_lid';
const UNREAD_POWER: HostPower = { onMains: null, battery: null };
/** A look that comes to nothing is made again no sooner than this. */
const AGAIN_MS = 60_000;

export function powerFrom(said: HostPowerState | null): HostPower {
  if (said === null) return UNREAD_POWER;
  const { onMains, hasBattery, percent, source } = said;
  if (hasBattery !== false) return { onMains, battery: percent };
  // Without a battery it runs on something all the same when it is not on mains.
  return source === 'ups' || onMains === false
    ? { onMains, battery: percent, isUps: true }
    : { onMains, battery: 'none' };
}

/**
 * How this Mac is: read at each start, once an hour and when it is plugged in or out, with nothing kept running for it
 * (rules 8, 9 and 12). It only reads: every setting is the owner's to change.
 */
export class HostCare {
  readonly #h: Host;
  readonly #client: HostClient;
  readonly #restart: HostRestart;
  readonly #time: Pick<TimeSaid, 'offMs' | 'waitsFor'>;
  /** Of the newest reading, in the order in which Xinu Host took them. */
  #newest = -1;
  /** How often Xinu Host has said by itself how the Mac is fed. */
  #heard = 0;
  /** One look after the other: two at once could end in the wrong order. */
  #last: Promise<void> = Promise.resolve();
  #rows: ReadinessRow[] = [];
  #power: HostPower = UNREAD_POWER;
  #allows = true;
  #isStopped = false;
  /** While the Mac is plugged in with a battery that is still low. */
  #fed: { cancel(): void } | null = null;
  /** An older Xinu Host knows neither question, which is said once. */
  readonly #failed = new Set<string>();

  constructor(h: Host, client: HostClient, restart: HostRestart, time: Pick<TimeSaid, 'offMs' | 'waitsFor'>) {
    this.#time = time;
    this.#h = h;
    this.#client = client;
    this.#restart = restart;
  }

  /** Whether work that nobody waits for may begin. */
  allowsBackground(): boolean {
    return this.#allows;
  }

  begin(): void {
    this.#allows = this.#h.store.readTx((r) => allowsBackground(hostState(r, 'power') ?? POWER_AT_FIRST));
  }
  stop(): void {
    this.#isStopped = true;
    this.#fed?.cancel();
    this.#fed = null;
  }

  /** In the transaction of the owner's "Resume": plugged in, nothing is lost by going on, whatever the level is. */
  goOn(t: Tx): void {
    if (this.#power.onMains !== true || !isHeldBy(t, 'power')) return;
    this.#do(t, { do: 'resume', by: PAUSED_BY_POWER });
    setHostState(t, 'power', { phase: 'normal', isSaid: true }, this.#h.clock.now());
    openOf(t).afterCommit.push(() => {
      this.#allows = true;
      this.#lookAgain(null);
      this.#h.optional('staysAwake')?.again();
    });
  }

  look(): Promise<void> {
    const next = this.#last.then(() => this.#look());
    this.#last = next.catch(() => undefined);
    return next;
  }
  async #look(): Promise<void> {
    if (this.#isStopped) return;
    const heard = this.#heard;
    const [power, set] = await Promise.all([this.#ask('system.power'), this.#ask('system.readiness')]);
    if (this.#isStopped) return;
    // What Xinu Host said while it was asked is newer than an answer that carries no number, or than none.
    const isLate = heard !== this.#heard;
    if (power === null ? !isLate : this.#isNewest(power, isLate)) this.#power = powerFrom(power);
    this.#judge(set);
    await this.#feed();
  }

  /** Xinu Host says that the Mac was plugged in or out, or that its battery has changed. */
  async powerChanged(said: HostPowerState): Promise<void> {
    if (this.#isStopped || !this.#isNewest(said, false)) return;
    this.#heard += 1;
    const before = this.#power;
    this.#power = powerFrom(said);
    await this.#feed();
    // The other rows hang on it too: what a closed lid does, and which time to sleep counts.
    if (before.onMains !== this.#power.onMains) await this.look();
  }

  /** An older reading never takes the place of a newer one. `isLate` decides about one of an older Xinu Host. */
  #isNewest({ n }: HostPowerState, isLate: boolean): boolean {
    if (n === undefined) return !isLate;
    if (n <= this.#newest) return false;
    this.#newest = n;
    return true;
  }

  async #ask<M extends 'system.power' | 'system.readiness'>(method: M): Promise<HelperResults[M] | null> {
    try {
      const said = await this.#client.call(method, {});
      this.#failed.delete(method);
      return said;
    } catch (e) {
      if (!this.#failed.has(method)) this.#h.log.error('host.look', e, { method });
      this.#failed.add(method);
      return null;
    }
  }

  #judge(set: HelperResults['system.readiness'] | null): void {
    const { store, clock } = this.#h;
    const posture = this.#h.optional('hostStatus')?.health()?.posture ?? [];
    const reading: HostReading = {
      power: this.#power,
      sleepAfterMinutes: set?.sleepAfterMinutes ?? null,
      lidClosed: set?.lidClosed ?? null,
      hasDisplay: set?.hasDisplay ?? null,
      restartsAfterPowerCut: set?.restartsAfterPowerCut ?? null,
      installsUpdates: installsUpdates(posture),
      clockOffMs: this.#time.offMs(),
      clockWaits: this.#time.waitsFor(),
      loginDoorOpen: set?.loginDoorOpen ?? null,
    };
    this.#rows = store.tx((t) => {
      const now = clock.now();
      const before = hostState(t, 'readiness') ?? { rows: {}, isLidSaid: false };
      const { state, rows, notices } = readinessStep(before.rows, reading, NOT_MEASURED, now);
      // Without any talk nobody would read it, so it is said once there is one.
      const canTell = noticeThread(t) !== null;
      const saysLid = canTell && !before.isLidSaid && isLaptop(this.#power);
      if (canTell && notices.length > 0) tellRows(t, notices);
      if (saysLid) tellLid(t);
      const next = {
        rows: canTell ? state : notSaid(state, notices),
        isLidSaid: before.isLidSaid || saysLid,
      };
      if (JSON.stringify(next) !== JSON.stringify(before)) setHostState(t, 'readiness', next, now);
      this.#sayMoved(t, rows);
      return rows;
    });
  }

  /** "Set up" is read again when what it shows has changed. */
  #sayMoved(t: Tx, rows: readonly ReadinessRow[]): void {
    const at = (all: readonly ReadinessRow[]): string | null => setUpHost(all).next;
    if (this.#rows.length === 0 || at(this.#rows) === at(rows)) return;
    const state = at(rows) === null ? 'ok' : 'degraded';
    t.append({ type: 'health.changed', payload: { component: 'host.ready', state } });
  }

  /** The steps of the battery (rule 12). What a crash cuts off is done at the next look. */
  async #feed(): Promise<void> {
    const { store, clock } = this.#h;
    const pause = this.#h.port('pauseSwitch');
    const now = clock.now();
    const { effects, state } = store.tx((t) => {
      const before = hostState(t, 'power') ?? POWER_AT_FIRST;
      const { state, effects: due } = powerStep(before, this.#power, isHeldBy(t, 'power'), now);
      const told = due.find((e) => e.do === 'tell')?.percent ?? tellsOf(before);
      for (const e of due) this.#do(t, e);
      const next = { ...withoutTells(state), ...(told === undefined ? {} : { tells: told }) };
      if (JSON.stringify(next) !== JSON.stringify(before)) setHostState(t, 'power', next, now);
      this.#allows = allowsBackground(state);
      return { effects: due, state };
    });
    this.#lookAgain(state.fed === undefined ? null : state.fed.since + FED_MS - now);
    if (effects.some((e) => e.do === 'pause' || e.do === 'resume')) await pause.after();
    // Not before everything has stopped: nothing on its way is cut off by a Mac that falls asleep.
    this.#h.optional('staysAwake')?.again();
    store.tx((t) => {
      const s = hostState(t, 'power');
      if (s?.tells === undefined) return;
      t.append({
        type: 'host.low_power',
        payload: { percent: s.tells, ...(s.isUps === true ? { source: 'ups' as const } : {}) },
      });
      setHostState(t, 'power', withoutTells(s), clock.now());
    });
  }

  /** Nothing says that a level has not changed, so that is looked at when its time is over. */
  #lookAgain(ms: number | null): void {
    this.#fed?.cancel();
    this.#fed = null;
    if (ms === null || this.#isStopped) return;
    this.#fed = this.#h.clock.setTimer(
      Math.max(AGAIN_MS, ms),
      () => void this.look().catch((e: unknown) => this.#h.log.error('host.power', e)),
    );
  }

  #do(t: Tx, e: PowerEffect): void {
    if (e.do === 'notice') putNotice(t, { code: e.code, text: e.text });
    else if (e.do !== 'tell') this.#h.port('pauseSwitch').write(t, e.do === 'pause', e.by);
    // Somebody else may hold it still, and then no event says that the battery is no reason any more.
    if (e.do === 'resume')
      t.append({ type: 'health.changed', payload: { component: 'host.battery', state: 'ok' } });
  }

  /** "Leave it" (rule 10). */
  leave(t: Tx, id: string): void {
    const known = READINESS.find((x) => x === id);
    if (known === undefined) throw new XinuError('not_found', 'no such row');
    const before = hostState(t, 'readiness') ?? { rows: {}, isLidSaid: false };
    const rows = leaveIt(before.rows, known);
    if (rows === before.rows) throw new XinuError('conflict', 'there is nothing wrong with it', { row: id });
    setHostState(t, 'readiness', { ...before, rows }, this.#h.clock.now());
  }

  /** The rows of the last look, with what the owner has said since. */
  view(r: Reader): HostAnswer {
    const rows = this.now(r);
    const { next } = setUpHost(rows);
    return {
      rows: rows.map((x) => ({ ...x, title: TITLES[x.id] })),
      ready: readyWords(rows),
      ...(next === null ? {} : { next }),
      restart: this.#restart.view(r),
    };
  }
  /** The same rows, for Health, "Set up" and the question in a talk. */
  now(r: Reader): ReadinessRow[] {
    const chosen = hostState(r, 'readiness')?.rows ?? {};
    return this.#rows.map((x) => ({ ...x, isChosen: chosen[x.id]?.isChosen === true }));
  }
}

const tellsOf = (s: PowerState & { tells?: number }): number | undefined => s.tells;
const withoutTells = (s: PowerState & { tells?: number }): PowerState => {
  const rest = { ...s };
  delete rest.tells;
  return rest;
};

function tellRows(t: Tx, rows: readonly ReadinessRow[]): void {
  const [first] = rows;
  const text =
    rows.length === 1
      ? `This Mac cannot be left alone as it is. ${first?.detail ?? ''}`
      : ['This Mac cannot be left alone as it is:', ...rows.map((r) => `${TITLES[r.id]}: ${r.detail}`)].join(
          '\n',
        );
  putNotice(t, {
    ...{ code: HOST_READINESS, text, actions: ['open', 'ack'] },
    opens: { place: 'host', values: { row: first?.id ?? '' } },
  });
}
const tellLid = (t: Tx): void =>
  void putNotice(t, {
    code: HOST_LID,
    text: `${LID_ON_BATTERY} Your bots then wait until it is opened. Keep it plugged in when you close it, or leave the lid open.`,
  });

/** Nobody could be told, so it is news at the next look too. */
const notSaid = (state: ReadinessState, notices: readonly ReadinessRow[]): ReadinessState => {
  const ids = new Set<ReadinessId>(notices.map((r) => r.id));
  return Object.fromEntries(
    Object.entries(state).map(([id, row]) => [
      id,
      ids.has(id as ReadinessId) ? { ...row, isNoticed: false } : row,
    ]),
  );
};
