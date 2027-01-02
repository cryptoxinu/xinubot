import type { FrameMeta } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { ComputerId, ComputerSource, StreamWant, Subscription, Viewer } from './types.ts';

/** The most that is ever asked of a source, whatever an app wants. From E16. */
export const MOST = { maxEdge: 1600, fps: 15, kbps: 20_000 } as const;
/** A row of the list (rule 2). */
export const SMALL = { maxEdge: 320, fps: 0.1, kbps: 100 } as const;
const SMALL_EACH_MS = 10_000;
export const VIEWERS = 3;
/** So many pictures are on their way to a device at once; behind them the newest one waits. */
export const WINDOW = 2;
/** When a picture needs this long to be seen, single pictures are better than a film that lags. */
export const SLOW_MS = 1500;
/** So many quick ones in a row bring the film back. */
const QUICK_MS = 600;
const QUICK = 5;
const STILL_EACH_MS = 1000;
/** Timers and pictures are never exactly in step. */
const SLACK_MS = 5;

export interface Watcher {
  viewer: Viewer;
  refused(error: XinuError): void;
  frame(m: FrameMeta, data: Uint8Array): void;
  mode(mode: 'live' | 'stills'): void;
}
interface Pending {
  meta: FrameMeta;
  data: Uint8Array;
}

/** One device that looks. What it has not seen yet decides what it gets next, so a slow one slows nobody else. */
class Seat {
  readonly #w: Watcher;
  readonly #clock: Clock;
  want: StreamWant;
  readonly #sent = new Map<number, number>();
  #next: Pending | null = null;
  #timer: { cancel(): void } | null = null;
  #lastAt = Number.NEGATIVE_INFINITY;
  /** What this line may still carry, in bytes. */
  #room: number;
  #roomAt: number;
  #isStills = false;
  #quick = 0;
  /** After a change of tab or of control only a whole picture may come. */
  #needsKey = true;

  constructor(w: Watcher, want: StreamWant, clock: Clock) {
    this.#w = w;
    this.want = want;
    this.#clock = clock;
    this.#roomAt = clock.elapsed();
    this.#room = this.#burst();
  }

  get viewer(): Viewer {
    return this.#w.viewer;
  }
  #burst(): number {
    return (this.want.kbps * 1000) / 8;
  }

  offer(meta: FrameMeta, data: Uint8Array): void {
    // It replaces one that was not sent yet, and what that one was the first to say.
    this.#next = {
      meta: { ...meta, key: meta.key || this.#needsKey || this.#next?.meta.key === true },
      data,
    };
    this.#pump();
  }
  seen(n: number): void {
    const at = this.#sent.get(n);
    if (at === undefined) return;
    for (const m of [...this.#sent.keys()]) if (m <= n) this.#sent.delete(m);
    this.#judge(this.#clock.elapsed() - at);
    this.#pump();
  }
  /** What waits is of another time or place, and goes nowhere. */
  clear(): void {
    this.#next = null;
    this.#needsKey = true;
    // The device drops what it has as well, and says nothing of it any more.
    this.#sent.clear();
    this.#timer?.cancel();
    this.#timer = null;
  }

  #judge(ms: number): void {
    if (ms >= SLOW_MS) {
      this.#quick = 0;
      if (!this.#isStills) this.#mode(true);
      return;
    }
    this.#quick = ms <= QUICK_MS ? this.#quick + 1 : 0;
    if (this.#isStills && this.#quick >= QUICK) this.#mode(false);
  }
  #mode(isStills: boolean): void {
    this.#isStills = isStills;
    this.#quick = 0;
    this.#w.mode(isStills ? 'stills' : 'live');
  }

  #each(): number {
    if (this.#w.viewer.kind === 'small') return SMALL_EACH_MS;
    return this.#isStills ? STILL_EACH_MS : 1000 / this.want.fps;
  }
  #pump(): void {
    const next = this.#next;
    if (next === null || this.#timer !== null) return;
    const now = this.#clock.elapsed();
    // An answer that never comes: the line is slow, whatever the last ones said.
    if (this.#sent.size >= (this.#isStills ? 1 : WINDOW)) {
      if (!this.#isStills && now - Math.min(...this.#sent.values()) >= SLOW_MS) this.#mode(true);
      return;
    }
    this.#room = Math.min(this.#burst(), this.#room + ((now - this.#roomAt) * this.want.kbps) / 8);
    this.#roomAt = now;
    const early = this.#lastAt + this.#each() - now;
    // A picture that is larger than a second of the line goes out when the line has been free for a second.
    const lacking = Math.min(next.data.byteLength, this.#burst()) - this.#room;
    const wait = Math.max(early > SLACK_MS ? early : 0, lacking > 0 ? (lacking * 8) / this.want.kbps : 0);
    if (wait > 0) {
      this.#timer = this.#clock.setTimer(wait, () => {
        this.#timer = null;
        this.#pump();
      });
      return;
    }
    this.#next = null;
    this.#needsKey = false;
    this.#lastAt = now;
    this.#room -= next.data.byteLength;
    this.#sent.set(next.meta.n, now);
    this.#w.frame(next.meta, next.data);
  }
}

interface Place {
  key: string;
  sub: Subscription | null;
  seats: Set<Seat>;
  last: Pending | null;
}

export interface HubParts {
  id: ComputerId;
  source: ComputerSource;
  clock: Clock;
  log: () => Logger;
  /** The number of the present control, and what each device may see: everything, the check alone, or nothing. */
  gen: () => number;
  may: (v: Viewer) => 'all' | 'challenge' | 'none';
  /** The tab that it is shown, of the one it asks for. */
  tab: (v: Viewer, asked: string | undefined) => string | undefined;
}

/**
 * The pictures of one computer. One capture for each tab that somebody looks at, whoever they are and however many; none
 * without a viewer, and none for anybody but the owner while the owner holds it.
 */
export class Hub {
  readonly #p: HubParts;
  readonly #places = new Map<string, Place>();
  readonly #seats = new Map<Watcher, Seat>();
  #n = 0;

  constructor(p: HubParts) {
    this.#p = p;
  }

  get viewers(): number {
    return this.#seats.size;
  }
  /** The site of the page that this device sees. */
  originFor(sessionId: string | null): string | undefined {
    for (const p of this.#places.values())
      for (const s of p.seats) if (s.viewer.sessionId === sessionId) return p.last?.meta.origin;
    return undefined;
  }

  /** It throws `not_found` for a tab that is not of this computer, and then nothing has changed. */
  watch(w: Watcher, want: StreamWant): void {
    const there = this.#seats.get(w);
    const asked = bounded(w.viewer, want);
    if (there === undefined) {
      const seat = new Seat(w, asked, this.#p.clock);
      this.#sit(seat);
      this.#seats.set(w, seat);
      return;
    }
    const before = there.want;
    there.want = asked;
    try {
      if (this.#keyOf(there) === this.#placeOf(there)?.key) this.#ask(this.#placeOf(there));
      else {
        const old = this.#placeOf(there);
        // What waits is of the tab before, and the new one begins with a whole picture.
        there.clear();
        try {
          this.#sit(there);
        } catch (e) {
          old?.sub?.keyframe();
          throw e;
        }
        this.#stand(there, old);
      }
    } catch (e) {
      there.want = before;
      throw e;
    }
  }
  leave(w: Watcher): void {
    const seat = this.#seats.get(w);
    if (seat === undefined) return;
    this.#seats.delete(w);
    seat.clear();
    this.#stand(seat, this.#placeOf(seat));
  }
  seen(w: Watcher, n: number): void {
    this.#seats.get(w)?.seen(n);
  }

  /**
   * Control has changed, or the computer has begun anew. Every capture begins again, so nothing that was taken before
   * reaches anybody, and whoever may see nothing now has none.
   */
  again(): void {
    for (const seat of this.#seats.values()) seat.clear();
    for (const p of [...this.#places.values()]) {
      p.sub?.close();
      this.#places.delete(p.key);
    }
    for (const [watcher, seat] of this.#seats) {
      try {
        this.#sit(seat);
      } catch (e) {
        // A tab may have closed during sleep. Let the viewer ask again without it.
        if (e instanceof XinuError && e.code === 'not_found' && seat.want.at !== undefined) {
          this.leave(watcher);
          watcher.refused(e);
        } else this.#p.log().error('computers.subscribe', e);
      }
    }
  }
  close(): void {
    for (const p of this.#places.values()) p.sub?.close();
    for (const s of this.#seats.values()) s.clear();
    this.#places.clear();
    this.#seats.clear();
  }

  #placeOf(seat: Seat): Place | undefined {
    return [...this.#places.values()].find((p) => p.seats.has(seat));
  }
  #keyOf(seat: Seat): string | null {
    const may = this.#p.may(seat.viewer);
    if (may === 'none') return null;
    return JSON.stringify([seat.viewer.kind, may, this.#p.tab(seat.viewer, seat.want.at) ?? null]);
  }

  #sit(seat: Seat): void {
    const key = this.#keyOf(seat);
    if (key === null) return;
    const place = this.#places.get(key);
    if (place === undefined) {
      const made: Place = { key, sub: null, seats: new Set([seat]), last: null };
      this.#places.set(key, made);
      try {
        made.sub = this.#p.source.subscribe(this.#p.id, seat.viewer, this.#sum(made), (m, data) => {
          this.#frame(made, m, data);
        });
      } catch (e) {
        this.#places.delete(key);
        throw e;
      }
      return;
    }
    place.seats.add(seat);
    this.#ask(place);
    if (place.last === null) place.sub?.keyframe();
    else seat.offer({ ...place.last.meta, key: true }, place.last.data);
  }
  #stand(seat: Seat, place: Place | undefined): void {
    if (place === undefined) return;
    place.seats.delete(seat);
    if (place.seats.size > 0) return this.#ask(place);
    place.sub?.close();
    if (this.#places.get(place.key) === place) this.#places.delete(place.key);
  }

  /** One capture serves all: it is as good as the best of them can show. */
  #sum(p: Place): StreamWant {
    const wants = [...p.seats].map((s) => s.want);
    const most = (of: (w: StreamWant) => number): number => Math.max(...wants.map(of));
    const [, may, at] = JSON.parse(p.key) as [string, string, string | null];
    return {
      ...{ maxEdge: most((w) => w.maxEdge), fps: most((w) => w.fps), kbps: most((w) => w.kbps) },
      ...(at === null ? {} : { at }),
      ...(may === 'challenge' ? { cut: 'challenge' as const } : {}),
    };
  }
  #ask(p: Place | undefined): void {
    if (p !== undefined) p.sub?.want(this.#sum(p));
  }

  #frame(p: Place, m: FrameMeta, data: Uint8Array): void {
    // One of a capture that has ended, as at a change of control.
    if (this.#places.get(p.key) !== p) return;
    const isSmall = [...p.seats].some((s) => s.viewer.kind === 'small');
    if (isSmall && m.sensitive) return;
    this.#n += 1;
    const meta = { ...m, n: this.#n, gen: this.#p.gen() };
    p.last = { meta, data };
    for (const s of p.seats) s.offer(meta, data);
  }
}

const bounded = (v: Viewer, w: StreamWant): StreamWant => {
  const most = v.kind === 'small' ? SMALL : MOST;
  return {
    ...w,
    maxEdge: Math.min(w.maxEdge, most.maxEdge),
    fps: Math.min(w.fps, most.fps),
    kbps: Math.min(w.kbps, most.kbps),
  };
};
