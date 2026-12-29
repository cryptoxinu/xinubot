import type { MeetingAsked, MeetingSaid } from '@xinu/proto';
import type { Host } from '../host.ts';
import { DeviceAsks, type NoAnswer } from './device-asks.ts';
import type { NotesMac, OwnerNotes } from './notes.ts';
import type { PresenceBook } from './presence.ts';
import { Visibility } from './private.ts';

/** The first time macOS asks the owner for the microphone, and then for the sound of the Mac. */
export const MEETING_WAIT_MS = 60_000;

export type MeetingQuestion = Omit<MeetingAsked, 'askId'>;
/** `private`: the talk is one that this Mac must not hear of. `away`: the app does not run there now. */
export type MeetingReply = MeetingSaid | NoAnswer | 'private' | 'away';

/** The Macs of the owner that can listen to a meeting. */
export interface MeetingMacs {
  /** The one in front of the owner first. */
  macs: OwnerNotes['macs'];
  isOpen(mac: string): boolean;
  ask(o: { mac: string; question: MeetingQuestion; signal: AbortSignal }): Promise<MeetingReply>;
  /**
   * The owner ends this one on another device, and no other. Nobody waits for the answer: the Mac says so itself when it
   * is over.
   */
  stop(mac: string, meetingId: string): void;
  /** Told of each device that has a line to here again, and of each that has none any more. */
  watch(o: { back: (deviceId: string) => void; away: (deviceId: string) => void }): void;
}

declare module '../host.ts' {
  interface PortMap {
    /** The Mac apps that take the notes of a meeting (W8). */
    meetingMacs: MeetingMacs;
  }
}

/** The way to the app that listens: a live question to one Mac, and its answer. What it hears comes by routes of its own. */
export class LiveMeetings implements MeetingMacs {
  readonly #h: () => Host;
  readonly #macs: OwnerNotes['macs'];
  readonly #presence: PresenceBook;
  readonly #tell: (deviceId: string, asked: MeetingAsked) => void;
  readonly #asks: DeviceAsks<MeetingSaid>;
  #watching: Parameters<MeetingMacs['watch']>[0] | null = null;

  constructor(o: {
    host: () => Host;
    macs: OwnerNotes['macs'];
    presence: PresenceBook;
    tell: (deviceId: string, asked: MeetingAsked) => void;
  }) {
    this.#h = o.host;
    this.#macs = o.macs;
    this.#presence = o.presence;
    this.#tell = o.tell;
    this.#asks = new DeviceAsks(() => o.host().clock);
  }

  macs: OwnerNotes['macs'] = (r): NotesMac[] => this.#macs(r);
  isOpen(mac: string): boolean {
    return this.#presence.connected(mac);
  }

  ask({ mac, question, signal }: Parameters<MeetingMacs['ask']>[0]): Promise<MeetingReply> {
    const { threadId } = question;
    const why = this.#h().store.readTx((r) => {
      if (this.macs(r).find((m) => m.id === mac)?.isOpen !== true) return 'away';
      return threadId === undefined || new Visibility(r, mac).thread(threadId) ? null : 'private';
    });
    if (why !== null) return Promise.resolve(why);
    return this.#asks.ask({
      ...{ deviceId: mac, waitMs: MEETING_WAIT_MS, signal },
      tell: (askId) => {
        this.#tell(mac, { askId, ...question });
      },
    });
  }
  stop(mac: string, meetingId: string): void {
    this.#tell(mac, { askId: 'none', what: 'stop', meetingId });
  }
  watch(o: Parameters<MeetingMacs['watch']>[0]): void {
    this.#watching = o;
  }

  answer(deviceId: string, said: MeetingSaid): void {
    this.#asks.answer(deviceId, said.askId, said);
  }
  came(deviceId: string): void {
    this.#told(() => this.#watching?.back(deviceId));
  }
  left(deviceId: string): void {
    this.#asks.left(deviceId, () => this.#presence.connected(deviceId));
    this.#told(() => this.#watching?.away(deviceId));
  }
  /** The end of a line is no place to fail at: the daemon may be on its way down. */
  #told(fn: () => void): void {
    try {
      fn();
    } catch (e) {
      this.#h().log.error('gateway.meetings', e);
    }
  }
  close(): void {
    this.#asks.close();
  }
}
