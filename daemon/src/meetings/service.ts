import type { MeetingLine, MeetingLinesAnswer, MeetingRecord, MeetingStart } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { MeetingMacs } from '../gateway/meetings.ts';
import { openThread } from '../gateway/open-thread.ts';
import { ownerActed } from '../gateway/owner-act.ts';
import { Visibility, hidden } from '../gateway/private.ts';
import type { Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import {
  type Meeting,
  addLines,
  addMeeting,
  askStop,
  endMeeting,
  listMeetings,
  openOn,
  orderNotes,
  readMeeting,
  recordOf,
  stopHeard,
  stopsFor,
} from './rows.ts';

/** What stands in the talk when the owner has ended the meeting. The app says the same words on the button's sheet. */
export const WRITE_UP = 'The meeting is over. Write up its notes.';
export const WRITE_AGAIN = 'More of the meeting has come in. Bring its notes up to date.';
/** A clock of a Mac may run ahead by so much before its word on a time is not taken. */
const AHEAD_MS = 10 * 60_000;

/** What is kept of an answered request: ids alone. `told`: talks whose bot has work now. `stop`: a Mac that is to stop. */
export interface Done {
  id: string;
  told: string[];
  stop?: string;
}

/** The meetings of the owner: what their Mac hears comes in here, and at the end the bot of the talk is told. */
export class Meetings {
  readonly #h: Host;
  readonly #macs: () => MeetingMacs;
  readonly #newId: ReturnType<typeof idMaker>;

  constructor(h: Host, macs: () => MeetingMacs) {
    this.#h = h;
    this.#macs = macs;
    this.#newId = idMaker(h.clock);
  }

  visible(r: Reader, id: string, deviceId: string): Meeting {
    const m = readMeeting(r, id);
    if (m === null || !new Visibility(r, deviceId).thread(m.threadId)) return hidden('meeting');
    return m;
  }
  record(r: Reader, id: string, deviceId: string): MeetingRecord {
    return recordOf(this.visible(r, id, deviceId));
  }
  list(
    r: Reader,
    deviceId: string,
    o: { before?: string; limit?: number },
  ): { meetings: MeetingRecord[]; more: boolean } {
    const seen = new Visibility(r, deviceId);
    const { meetings, more } = listMeetings(r, {
      ...{ limit: o.limit ?? 50, sees: (threadId) => seen.thread(threadId) },
      ...(o.before === undefined ? {} : { before: o.before }),
    });
    return { meetings: meetings.map(recordOf), more };
  }

  /** From the Mac that listens now. One that it still had open is over with that: a Mac listens to one at a time. */
  start(t: Tx, b: MeetingStart, deviceId: string): Done {
    const { threadId, bot, space } = this.#talk(t, b, deviceId);
    const now = this.#h.clock.now();
    const told = openOn(t, deviceId).flatMap((m) => this.#end(t, m, { at: now, deviceId }));
    for (const m of stopsFor(t, deviceId)) stopHeard(t, m.id);
    const id = this.#newId('mtg');
    const startedAt = Math.min(b.startedAt, now + AHEAD_MS);
    addMeeting(
      t,
      { id, threadId, deviceId, bot, space, title: b.title?.trim() ?? '', sound: b.sound, startedAt },
      now,
    );
    ownerActed(t, deviceId, now);
    return { id, told };
  }
  #talk(t: Tx, b: MeetingStart, deviceId: string): { threadId: string; bot: string; space: string } {
    if (b.threadId === undefined) {
      if (b.bot === undefined || b.space === undefined)
        throw new XinuError('invalid_argument', 'say in which talk, or with which bot in which space', {
          field: 'threadId',
        });
      const title = b.title?.trim() ?? '';
      const { thread } = openThread(t, this.#h, {
        ...{ bot: b.bot, space: b.space, title: title === '' ? 'Meeting' : title },
      });
      return { threadId: thread.id, bot: b.bot, space: b.space };
    }
    const row = t.prepare('SELECT bot, space, archived_at FROM threads WHERE id = ?').get([b.threadId]);
    if (row === undefined || !new Visibility(t, deviceId).thread(b.threadId)) return hidden('thread');
    if (row['archived_at'] !== null) throw new XinuError('conflict', 'the thread is archived');
    return { threadId: b.threadId, bot: String(row['bot']), space: String(row['space']) };
  }

  /** Only the Mac that listens says what was said there. What it could not send in time it may still send later. */
  heard(t: Tx, id: string, lines: readonly MeetingLine[], deviceId: string): MeetingLinesAnswer {
    const m = this.visible(t, id, deviceId);
    if (m.deviceId !== deviceId) return hidden('meeting');
    addLines(t, m, lines, this.#h.clock.now());
    return {
      ...{ lines: readMeeting(t, id)?.lines ?? 0, state: m.state },
      ...(m.stopAskedAt === undefined ? {} : { stop: true }),
    };
  }

  end(t: Tx, id: string, o: { at: number; deviceId: string }): Done {
    const m = this.visible(t, id, o.deviceId);
    const now = this.#h.clock.now();
    ownerActed(t, o.deviceId, now);
    if (m.deviceId === o.deviceId) stopHeard(t, id);
    else if (m.state === 'taking') {
      askStop(t, id, now);
      // It has the last words, and says itself when they are here.
      if (this.#macs().isOpen(m.deviceId)) return { id, told: [], stop: m.deviceId };
    }
    return { id, told: this.#end(t, m, { ...o, at: Math.min(o.at, now + AHEAD_MS) }) };
  }
  /** The app of this Mac is there again: it is told once more of each end that it has not answered for. */
  back(deviceId: string): void {
    for (const m of this.#h.store.readTx((r) => stopsFor(r, deviceId))) this.#macs().stop(deviceId, m.id);
  }
  /** It has gone, perhaps before it heard that a meeting is to end. What it still has comes when it is back. */
  away(deviceId: string): void {
    if (this.#h.store.readTx((r) => stopsFor(r, deviceId)).every((m) => m.state !== 'taking')) return;
    const told = this.#h.store.tx((t) =>
      stopsFor(t, deviceId)
        .filter((m) => m.state === 'taking')
        .flatMap((m) => this.#end(t, m, { at: m.stopAskedAt ?? this.#h.clock.now(), deviceId })),
    );
    this.tell({ id: '', told });
  }

  /** Gives the talk whose bot is told. Nobody is when nothing was said, or nothing more since it was told last. */
  #end(t: Tx, m: Meeting, o: { at: number; deviceId: string }): string[] {
    const isNews = m.lines > m.told && this.#canAnswer(t, m);
    endMeeting(t, m, { at: o.at, told: isNews ? m.lines : m.told });
    if (!isNews) return [];
    const { runId } = t.acceptOwnerMessage({
      // Named by the meeting and how far it has come, so that no other message of this device has the same name.
      ...{ deviceId: o.deviceId, clientOpId: `${m.id}-${m.lines}`, threadId: m.threadId },
      blocks: [{ type: 'text', text: m.told === 0 ? WRITE_UP : WRITE_AGAIN, inputKind: 'typed' }],
    });
    // Another meeting may have begun in this talk before that run comes to it.
    orderNotes(t, m.id, runId, this.#h.clock.now());
    return [m.threadId];
  }
  /** A talk that was put away, or a bot that is gone, writes nothing. What was said stays all the same. */
  #canAnswer(t: Tx, m: Meeting): boolean {
    const row = t.prepare('SELECT archived_at FROM threads WHERE id = ?').get([m.threadId]);
    if (row === undefined || row['archived_at'] !== null) return false;
    try {
      this.#h.optional('roster')?.require(t, m.bot, m.space);
      return true;
    } catch (e) {
      if (e instanceof XinuError) return false;
      throw e;
    }
  }

  /** After the commit. */
  tell({ id, told, stop }: Done): void {
    for (const threadId of told) this.#h.port('engine').notify(threadId);
    if (stop !== undefined) this.#macs().stop(stop, id);
  }
}
