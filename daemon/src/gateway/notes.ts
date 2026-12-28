import type { NotesAnswer, NotesAsked } from '@xinu/proto';
import type { Host } from '../host.ts';
import type { SqlDriver } from '../store/index.ts';
import { DeviceAsks, type NoAnswer } from './device-asks.ts';
import type { Devices } from './devices.ts';
import { isHeld } from './held.ts';
import type { PresenceBook } from './presence.ts';
import { Visibility } from './private.ts';

/** Notes has to open first, and macOS may ask the owner. Then a look takes less than a second. */
export const NOTES_WAIT_MS = 40_000;

/** A Mac of the owner with the Mac app. */
export interface NotesMac {
  id: string;
  name: string;
  /** 0: nobody knows. */
  seenAt: number;
  /** The app runs there now and has a connection. */
  isOpen: boolean;
}
export type NotesQuestion = Omit<NotesAsked, 'askId'>;
/** `private`: the talk is one that this Mac must not hear of. `away`: the app does not run there now. */
export type NotesSaid = NotesAnswer | NoAnswer | 'private' | 'away';
export interface OwnerNotes {
  /** The Macs that can be asked, the one in front of the owner first. */
  macs(r: Pick<SqlDriver, 'prepare'>): NotesMac[];
  /** One question to one Mac. `threadId`: the talk that it is for. */
  ask(o: {
    mac: string;
    threadId?: string;
    question: NotesQuestion;
    signal: AbortSignal;
    /** Checked at the front of the Mac queue and again as each socket takes the question. */
    checkScope?: () => void;
  }): Promise<NotesSaid>;
}

declare module '../host.ts' {
  interface PortMap {
    /** Apple's Notes, on a Mac where the owner is signed in (R-640). */
    ownerNotes: OwnerNotes;
  }
}

type TellMac = (deviceId: string, asked: NotesAsked, canSend: () => boolean) => void | (() => void);

/**
 * The way to Apple's Notes: a live question to the Mac app on one Mac, and its answer. No other device hears of either, and
 * nothing of them is kept here.
 */
export class MacNotes implements OwnerNotes {
  readonly #h: () => Host;
  readonly #devices: () => Devices;
  readonly #presence: PresenceBook;
  readonly #tell: TellMac;
  readonly #asks: DeviceAsks<NotesAnswer>;
  /** Each Mac waits for completion alone. Only the caller gets the answer. */
  readonly #line = new Map<string, Promise<void>>();

  constructor(o: {
    host: () => Host;
    devices: () => Devices;
    presence: PresenceBook;
    tell: TellMac;
  }) {
    this.#h = o.host;
    this.#devices = o.devices;
    this.#presence = o.presence;
    this.#tell = o.tell;
    this.#asks = new DeviceAsks(() => o.host().clock);
  }

  macs(r: Pick<SqlDriver, 'prepare'>): NotesMac[] {
    const active = new Map(this.#presence.active().map((a) => [a.deviceId, a.since]));
    const rank = (m: NotesMac): number => active.get(m.id) ?? 0;
    return this.#devices()
      .listIn(r)
      .filter((d) => d.kind === 'mac' && d.state === 'enrolled' && !isHeld(r, d.id))
      .map((d) => ({
        ...{ id: d.id, name: d.name, seenAt: d.lastSeenAt ?? 0, isOpen: this.#presence.connected(d.id) },
      }))
      .sort((a, b) => rank(b) - rank(a) || Number(b.isOpen) - Number(a.isOpen) || b.seenAt - a.seenAt);
  }

  ask(o: Parameters<OwnerNotes['ask']>[0]): Promise<NotesSaid> {
    const { mac } = o;
    const before = this.#line.get(mac) ?? Promise.resolve();
    const mine = before.then(() => this.#one(o));
    const done = (): void => {
      if (this.#line.get(mac) === tail) this.#line.delete(mac);
    };
    const tail = mine.then(done, done);
    this.#line.set(mac, tail);
    return mine;
  }
  async #one(o: Parameters<OwnerNotes['ask']>[0]): Promise<NotesSaid> {
    const { mac, threadId, question, signal } = o;
    // It is looked at now, and not when the question got in line.
    const why = this.#h().store.readTx((r) => {
      if (this.macs(r).find((m) => m.id === mac)?.isOpen !== true) return 'away';
      return threadId === undefined || new Visibility(r, mac).thread(threadId) ? null : 'private';
    });
    if (why !== null) return why;
    if (signal.aborted) return 'stopped';
    o.checkScope?.();
    return this.#asks.ask({
      deviceId: mac,
      waitMs: NOTES_WAIT_MS,
      signal,
      check: o.checkScope,
      tell: (askId, canSend) => this.#tell(mac, { askId, ...question }, canSend),
    });
  }

  answer(deviceId: string, said: NotesAnswer): void {
    this.#asks.answer(deviceId, said.askId, said);
  }

  /** The app was closed there, or its Mac went to sleep. */
  left(deviceId: string): void {
    this.#asks.left(deviceId, () => this.#presence.connected(deviceId));
  }

  close(): void {
    this.#asks.close();
  }
}
