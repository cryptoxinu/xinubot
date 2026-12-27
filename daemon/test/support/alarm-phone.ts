import type {
  AlarmOrders,
  AlarmReport,
  AlarmStateRequest,
  HeldAnswer,
  Json,
  PushBody,
  UpcomingAnswer,
  UpcomingFiring,
} from '@xinu/proto';
import { noticeOfFiring } from '../../src/gateway/push/words.ts';
import type { ScriptedDevice } from './scripted-client.ts';

/** So long after its alarm the usual notice of the phone rings when nobody has heard the alarm. */
export const NET_MS = 60_000;

/** The last thing that the app does before it is killed. */
export const STEPS = [
  ...(['asked', 'listed', 'cleared', 'noted', 'set', 'kept', 'swapped', 'held'] as const),
] as const;
export type Step = (typeof STEPS)[number];
class Killed extends Error {}

/** The phone's own record of one alarm, written before it asks the system and again after it. */
interface Kept {
  command: number;
  rev: string;
  at: number;
  state: AlarmReport['state'];
  /** No usual notice of this phone stands behind it. */
  bare?: boolean;
}

/** A device that sets the usual reminders, as the app does in a wake. */
export class HoldingDevice {
  readonly it: ScriptedDevice;
  /** What rings here by itself, by firing. */
  readonly notices = new Map<string, Pick<UpcomingFiring, 'rev' | 'at' | 'text'>>();
  seq = 0;

  constructor(it: ScriptedDevice) {
    this.it = it;
  }

  async list(but: (f: UpcomingFiring) => boolean = () => false): Promise<UpcomingFiring[]> {
    const answer = await this.it.call('GET', '/reminders/upcoming?days=14&limit=48');
    const { seq, firings } = answer as unknown as UpcomingAnswer;
    this.seq = seq;
    this.notices.clear();
    for (const f of firings) if (!but(f)) this.notices.set(f.firingId, f);
    return firings;
  }
  async says(): Promise<HeldAnswer> {
    const held = [...this.notices].map(([firingId, { rev }]) => ({ firingId, rev }));
    const answer = await this.it.change('POST', '/reminders/held', {
      deviceId: this.it.id,
      seq: this.seq,
      held,
    });
    return answer as unknown as HeldAnswer;
  }
  /** Its app hears of a change and reads the list again. */
  async reads(): Promise<HeldAnswer> {
    await this.list();
    return this.says();
  }
}

/** A phone with alarms: what its app, its system and its notice extension do, by the rules of R-641. */
export class AlarmPhone extends HoldingDevice {
  readonly record = new Map<string, Kept>();
  /** The alarms that the system has, by firing. */
  readonly system = new Map<string, Kept>();
  /** The usual notice, a short time after an alarm, until that was heard. */
  readonly net = new Map<string, number>();
  readonly now: () => number;
  n = 0;
  known = 0;
  can: AlarmStateRequest['can'] = 'allowed';
  /** Whether the notice extension can read the list of the system. */
  canRead = true;
  /** Whether the system takes the usual notices of this phone. */
  hasNotices = true;
  /** What the system says to the next alarms. */
  takes: true | 'limit' | 'failed' = true;
  /** Every alarm that was ever set. */
  sets = 0;
  last: AlarmOrders | null = null;

  constructor(it: ScriptedDevice, now: () => number) {
    super(it);
    this.now = now;
  }

  /** What the record says, compared with the list of the system. */
  #compare(): void {
    for (const [id, k] of this.record) {
      if (k.state !== 'setting' && k.state !== 'set') continue;
      // Without the permission none has rung, whatever the system says.
      if (this.can !== 'allowed') k.state = 'gone';
      else if (this.system.has(id)) k.state = 'set';
      else k.state = k.state === 'set' && k.at <= this.now() ? 'rang' : 'gone';
    }
  }
  statement(): AlarmStateRequest {
    this.#compare();
    this.n = Math.max(this.now(), this.n + 1);
    const alarms = [...this.record].map(([firingId, { command, rev, state, bare }]) => ({
      ...{ firingId, command, rev, state },
      ...(state === 'set' && bare === true ? { bare } : {}),
      ...(state === 'refused' ? { reason: 'limit' as const } : {}),
    }));
    return {
      clientOpId: `op-${this.n}`,
      deviceId: this.it.id,
      n: this.n,
      known: this.known,
      can: this.can,
      alarms,
    };
  }
  async tell(statement = this.statement()): Promise<AlarmOrders> {
    const answer = await this.it.call('POST', '/alarms/state', statement as unknown as Json);
    this.last = answer as unknown as AlarmOrders;
    return this.last;
  }

  /** Whether an order is newer than what this phone knows of the firing. */
  isNew(firingId: string, command: number): boolean {
    return command > (this.record.get(firingId)?.command ?? 0);
  }
  /**
   * The app runs: it says what stands, sets the usual reminders, carries out what it is told and says so. `until`: it is
   * killed right after that step.
   */
  async wakes(until?: Step): Promise<void> {
    const at = (step: Step): void => {
      if (until === step) throw new Killed();
    };
    try {
      const { set, clear } = await this.tell();
      at('asked');
      const going = new Set(clear.map((c) => c.firingId));
      const isAlarm = ({ firingId, rev }: UpcomingFiring): boolean => {
        const k = this.record.get(firingId);
        return this.can === 'allowed' && k?.state === 'set' && k.rev === rev && !going.has(firingId);
      };
      await this.list(isAlarm);
      for (const [id, k] of this.record) {
        if (k.state !== 'set') {
          // The usual one is back. After its time only this is left.
          if (k.at > this.now()) this.net.delete(id);
        } else this.#putNet(id, k);
      }
      at('listed');
      for (const { firingId, command } of clear) {
        if (!this.isNew(firingId, command)) continue;
        this.#take(firingId);
        const k = this.record.get(firingId);
        if (k !== undefined) Object.assign(k, { command, state: k.at > this.now() ? 'gone' : 'stopped' });
        this.known = Math.max(this.known, command);
      }
      at('cleared');
      for (const { firingId, command, rev, at: due } of set) {
        if (!this.isNew(firingId, command)) continue;
        this.#take(firingId);
        const kept: Kept = { command, rev, at: due, state: 'setting' };
        this.record.set(firingId, kept);
        this.known = Math.max(this.known, command);
        at('noted');
        if (this.takes !== true) {
          kept.state = 'refused';
          continue;
        }
        this.system.set(firingId, kept);
        this.sets++;
        at('set');
        kept.state = 'set';
        at('kept');
        this.#putNet(firingId, kept);
        this.notices.delete(firingId);
        at('swapped');
      }
      await this.says();
      at('held');
      await this.tell();
    } catch (e) {
      if (!(e instanceof Killed)) throw e;
    }
  }
  #putNet(firingId: string, k: Kept): void {
    k.bare = !this.hasNotices;
    if (this.hasNotices) this.net.set(firingId, k.at + NET_MS);
    else this.net.delete(firingId);
  }
  #take(firingId: string): void {
    this.system.delete(firingId);
    this.net.delete(firingId);
  }

  /** What makes a sound at the time of this firing, with nobody near it: the alarm, else what the phone holds itself. */
  sounds(firingId: string): string[] {
    const alarm = this.system.get(firingId);
    const isHeard = alarm !== undefined && this.can === 'allowed';
    return [
      ...(isHeard ? ['alarm'] : []),
      ...(this.notices.has(firingId) ? ['notice'] : []),
      ...(!isHeard && this.net.has(firingId) ? ['net'] : []),
    ];
  }
  /** The time of the alarm goes by and the owner stops it. */
  stops(firingId: string): void {
    this.#take(firingId);
    const k = this.record.get(firingId);
    if (k !== undefined) k.state = 'stopped';
  }
  /** Whether a push for this reminder makes a sound here, as the notice extension decides. */
  isLoud(firingId: string, body: PushBody, level: string): boolean {
    if (level === 'passive') return false;
    const k = this.record.get(firingId);
    if (k === undefined || k.command !== body.alarm || k.at > this.now()) return true;
    if (k.state === 'set' && k.bare === true) return true;
    if (k.state === 'setting') return !(this.canRead && this.system.has(firingId));
    return !['set', 'rang', 'stopped'].includes(k.state);
  }
}
export const noticeIdOf = noticeOfFiring;
