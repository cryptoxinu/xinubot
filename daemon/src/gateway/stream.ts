import type { EventRow, OwnerStateRow } from '../store/index.ts';
import type {
  CallNow,
  HouseFrame,
  HouseNow,
  JsonObject,
  MacFileRequest,
  MeetingAsked,
  NotesAsked,
  PlaceAsked,
} from '@xinu/proto';
import { validateStreamPresence } from '@xinu/proto/validators';
import type { RawData, WebSocket } from 'ws';
import type { Host } from '../host.ts';
import { Coalescer } from './coalesce.ts';
import type { Device, Devices } from './devices.ts';
import { isApp } from './permissions.ts';
import type { Delta, DeltaSink, LookScreen } from './ports.ts';
import type { PresenceBook } from './presence.ts';
import { Visibility, frameFor } from './private.ts';
import { stateEntry } from './state.ts';
import { PAGE, needsSnapshot } from './sync.ts';

/** A frame as text. The server is set to hand over buffers. */
export const textOf = (data: RawData): string => (Buffer.isBuffer(data) ? data.toString() : '');

/** Why the daemon closes a socket. */
export const CLOSE = {
  shutdown: 1001,
  refused: 1008,
  revoked: 4401,
  slow: 4408,
  snapshot: 4409,
  /** After a frame that says which side. */
  tooOld: 4426,
} as const;

/** Text is dropped above the first mark; the socket ends above the second (rule 19). */
const DROP_DELTAS = 1024 * 1024;
const TOO_SLOW = 4 * 1024 * 1024;
/** How much is handed to the socket ahead of time. The rest waits here, where its order can still change. */
const AHEAD = 64 * 1024;
/** How much of a gap is read at a time. A long one must not make its client look slow. */
const GAP_AHEAD = 256 * 1024;

export const PING_MS = 15_000;
export const DEAD_MS = 45_000;

interface Item {
  text: string;
  size: number;
  delta: boolean;
  canSend?: (() => boolean) | undefined;
}

/** One open `/stream`: the gap from the database, then live, through a queue of its own. */
class Client {
  readonly device: Device;
  readonly #ws: WebSocket;
  readonly #h: Host;
  readonly #states = new Map<string, Item>();
  #queue: Item[] = [];
  /** The bytes that wait here. */
  #waiting = 0;
  /** The bytes of owner state that wait here or that the socket has not sent yet. Nothing of the gap is in it. */
  #stateBytes = 0;
  #cursor: number;
  #live = false;
  #closed = false;
  readonly #joined: () => void;
  readonly #left: () => void;

  /** `joined` is called when it turns live. */
  constructor(h: Host, ws: WebSocket, device: Device, after: number, joined: () => void, left: () => void) {
    this.#joined = joined;
    this.#left = left;
    this.#h = h;
    this.#ws = ws;
    this.device = device;
    this.#cursor = after;
  }

  /**
   * Reads the gap in small pages as the socket takes them, and turns live in the same turn as it has read the last
   * event. Until then the gap does not make it look slow; what comes live meanwhile has the same limit as later.
   */
  replay(): void {
    if (this.#live || this.#closed) return;
    const { store } = this.#h;
    const rows = store.readEvents({ after: this.#cursor, limit: PAGE, maxBytes: GAP_AHEAD });
    store.readTx((r) => this.#take(rows, new Visibility(r, this.device.id)));
    this.#live = this.#cursor >= store.head().seq && this.#size() <= DROP_DELTAS;
    this.#pump();
    if (this.#live) this.#joined();
  }

  /** A commit. While the gap is read it is found in the database, so it is left to `replay`. */
  events(rows: readonly EventRow[], seen: Visibility): void {
    if (!this.#live || this.#closed) return;
    this.#take(rows, seen);
    this.#pump();
  }

  #take(rows: readonly EventRow[], seen: Visibility): void {
    for (const e of rows) {
      // A commit is told after it is in the database, so the last page can have held it.
      if (e.seq <= this.#cursor) continue;
      this.#cursor = e.seq;
      this.#add(JSON.stringify(frameFor(e, seen, this.#h.store, this.device.id)), false);
    }
  }

  delta(text: string): void {
    if (!this.#live || this.#closed || this.#size() > DROP_DELTAS) return;
    this.#add(text, true);
    this.#pump();
  }

  /** Behind the text that it takes back. A slow stream gets it too, as what it has had would stay there. */
  restart(text: string): void {
    if (!this.#live || this.#closed) return;
    this.#add(text, false);
    this.#pump();
  }

  /** Goes ahead of all that waits. Of one key only the newest is kept, in the place of the newest. */
  latest(key: string, text: string, canSend?: () => boolean): void {
    if (this.#closed) return;
    const item = { text, size: Buffer.byteLength(text), delta: false, canSend };
    const more = item.size - (this.#states.get(key)?.size ?? 0);
    this.#states.delete(key);
    this.#states.set(key, item);
    this.#waiting += more;
    this.#stateBytes += more;
    this.#pump();
  }

  /**
   * Of the pictures of a look only the newest waits, and its end takes their place. Sound never waits: late it would be
   * the sound of a moment that has passed, so a slow client goes without it.
   */
  look({ look, sound }: HouseFrame, text: string): void {
    if (sound === undefined) this.latest(`look ${look}`, text);
    else if (this.#live && !this.#closed && this.#waiting === 0 && this.#size() <= GAP_AHEAD)
      this.#ws.send(text, () => this.#sent(0));
  }

  /** A reply on another stream can end a question before this socket takes it. */
  withdraw(key: string, canSend: () => boolean): void {
    const item = this.#states.get(key);
    if (item?.canSend !== canSend) return;
    this.#states.delete(key);
    this.#waiting -= item.size;
    this.#stateBytes -= item.size;
  }

  ping(at: number, lookScreen?: string): void {
    if (this.#closed) return;
    this.#add(JSON.stringify({ type: 'ping', at, lookScreen }), false);
    this.#pump();
  }

  #add(text: string, delta: boolean): void {
    const item = { text, size: Buffer.byteLength(text), delta };
    this.#queue.push(item);
    this.#waiting += item.size;
  }

  #size(): number {
    return this.#waiting + this.#ws.bufferedAmount;
  }

  #pump(): void {
    if (this.#size() > DROP_DELTAS) {
      this.#queue = this.#queue.filter((i) => {
        if (i.delta) this.#waiting -= i.size;
        return !i.delta;
      });
    }
    if ((this.#live ? this.#size() : this.#stateBytes) > TOO_SLOW) {
      this.close(CLOSE.slow);
      return;
    }
    while (!this.#closed && this.#ws.bufferedAmount < AHEAD) {
      const [key] = this.#states.keys();
      const item = key === undefined ? this.#queue.shift() : this.#states.get(key);
      if (item === undefined) break;
      if (key !== undefined) this.#states.delete(key);
      this.#waiting -= item.size;
      const ofState = key === undefined ? 0 : item.size;
      if (item.canSend?.() === false) {
        // No send callback will account for this item or resume a gap.
        this.#stateBytes -= ofState;
        if (!this.#live && this.#waiting === 0) this.replay();
        continue;
      }
      this.#ws.send(item.text, () => this.#sent(ofState));
    }
  }

  #sent(ofState: number): void {
    if (this.#closed) return;
    this.#stateBytes -= ofState;
    if (this.#waiting > 0) this.#pump();
    else if (!this.#live) this.replay();
  }

  close(code: number): void {
    if (this.#closed) return;
    this.ended();
    this.#ws.close(code);
  }

  ended(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#queue = [];
    this.#states.clear();
    this.#waiting = 0;
    this.#stateBytes = 0;
    this.#left();
  }
}

/** What one device is asked, live, and answers by a request of its own. */
export type DeviceQuestion =
  | { type: 'files.request'; payload: MacFileRequest; canSend: () => boolean }
  | { type: 'place.asked'; payload: PlaceAsked }
  | { type: 'meeting.asked'; payload: MeetingAsked }
  | { type: 'notes.asked'; payload: NotesAsked; canSend: () => boolean };

/** All open streams. One commit goes to each, and none waits for another. */
export class Streams implements DeltaSink {
  readonly #h: Host;
  readonly #devices: Devices;
  readonly #presence: PresenceBook;
  readonly #clients = new Set<Client>();
  readonly #text: Coalescer;
  readonly #undo: (() => void)[];
  readonly #came: (deviceId: string) => void;
  readonly #left: (deviceId: string) => void;

  /** `came`: a device has a stream now. `left`: the last one of a device has ended. */
  constructor(o: {
    host: Host;
    devices: Devices;
    presence: PresenceBook;
    came?: (deviceId: string) => void;
    left?: (deviceId: string) => void;
  }) {
    this.#came = o.came ?? (() => undefined);
    this.#left = o.left ?? (() => undefined);
    this.#h = o.host;
    this.#devices = o.devices;
    this.#presence = o.presence;
    this.#text = new Coalescer(o.host.clock, (d, late) => this.#delta(d, late));
    const { store } = o.host;
    this.#undo = [store.onCommit((rows) => this.#commit(rows)), store.onState((rows) => this.#states(rows))];
  }

  push(d: Delta): void {
    this.#text.push(d);
  }

  restart({ threadId, messageId }: { threadId: string; messageId: string }): void {
    this.#text.drop(messageId);
    const payload = { messageId, blockIndex: 0, text: '', restart: true };
    const frame = JSON.stringify({ type: 'message.delta', threadId, payload, at: this.#h.clock.now() });
    this.#each((client, seen) => {
      if (seen.thread(threadId)) client.restart(frame);
    });
  }

  house(key: string, make: () => HouseNow | null): void {
    const apps = [...this.#clients].filter((c) => isApp(c.device.kind));
    const payload = apps.length === 0 ? null : make();
    if (payload === null) return;
    const text = JSON.stringify({ type: 'house.now', payload, at: this.#h.clock.now() });
    for (const client of apps) client.latest(`house ${key}`, text);
  }

  /** `always`: a slow stream gets it too, as nobody can read it later. */
  call(threadId: string, now: CallNow, o?: 'always'): void {
    const text = JSON.stringify({ type: 'call.now', payload: now, at: this.#h.clock.now() });
    this.#each((client, seen) => {
      if (!isApp(client.device.kind) || !seen.thread(threadId)) return;
      if (o === 'always') client.restart(text);
      else client.delta(text);
    });
  }

  /** Resolve the recipient once, at the tap. Even the end belongs only to that stream. */
  lookScreen(deviceId: string): LookScreen | undefined {
    for (const client of this.#clients) {
      if (client.device.id !== deviceId || !isApp(client.device.kind)) continue;
      const front = this.#presence.foreground(deviceId, client);
      if (front === undefined) continue;
      return {
        ...front,
        show: (payload) => {
          if (front.signal.aborted && payload.over === undefined) return;
          const text = JSON.stringify({ type: 'house.frame', payload, at: this.#h.clock.now() });
          client.look(payload, text);
        },
      };
    }
    return undefined;
  }

  /** To one device alone, and to nobody when it has gone. */
  ask(deviceId: string, q: DeviceQuestion): void | (() => void) {
    const { type, payload } = q;
    const text = JSON.stringify({ type, payload, at: this.#h.clock.now() });
    // Two runs can ask one device at a time, and neither question takes the place of the other.
    const key = q.type === 'place.asked' || q.type === 'files.request' ? `${type} ${q.payload.askId}` : type;
    const canSend = 'canSend' in q ? q.canSend : undefined;
    for (const client of this.#clients) {
      if (client.device.id === deviceId) client.latest(key, text, canSend);
    }
    if (canSend === undefined) return;
    return () => {
      for (const client of this.#clients) if (client.device.id === deviceId) client.withdraw(key, canSend);
    };
  }

  /** After the signed first frame. Null when the client was sent away for a snapshot. */
  open(ws: WebSocket, device: Device, hello: { epoch: number; after: number }): void {
    const { store, clock } = this.#h;
    const refused = needsSnapshot(store.head(), hello);
    if (refused !== null) {
      const { code, message, retryable, details = {} } = refused;
      ws.send(JSON.stringify({ code, message, retryable, details }));
      ws.close(CLOSE.snapshot);
      return;
    }
    const client: Client = new Client(
      this.#h,
      ws,
      device,
      hello.after,
      () => this.#text.joined(client),
      () => {
        this.#clients.delete(client);
        this.#presence.closed(device.id, client);
        if (!this.#presence.connected(device.id)) this.#left(device.id);
      },
    );
    this.#clients.add(client);
    this.#presence.opened(device.id, client);
    if (device.kind === 'mac') queueMicrotask(() => this.#h.optional('macFileLine')?.opened(device.id));
    let ping = clock.setTimer(PING_MS, function beat() {
      client.ping(clock.now());
      ping = clock.setTimer(PING_MS, beat);
    });
    ws.on('message', (data, binary) => {
      if (binary || !this.#frame(client, textOf(data))) client.close(CLOSE.refused);
    });
    ws.on('close', () => {
      ping.cancel();
      client.ended();
    });
    // Says that every change of owner state from here on arrives, so that the client can now read those before.
    client.ping(clock.now());
    client.replay();
    this.#came(device.id);
  }

  /** After its first frame a client reports presence and nothing else. */
  #frame(client: Client, text: string): boolean {
    if (!isApp(client.device.kind)) return false;
    let frame: unknown;
    try {
      frame = JSON.parse(text);
    } catch {
      return false;
    }
    if (!validateStreamPresence(frame)) return false;
    const screen = this.#presence.set(client.device.id, client, frame.presence === 'active');
    if (screen !== undefined) client.ping(this.#h.clock.now(), screen);
    if (isTimeZone(frame.timeZone)) {
      try {
        this.#devices.setTimeZone(client.device.id, frame.timeZone);
      } catch (e) {
        this.#h.log.error('gateway.time_zone', e);
      }
    }
    return true;
  }

  #commit(rows: readonly EventRow[]): void {
    for (const e of rows) {
      const p = e.payload as JsonObject;
      if (e.type === 'message.block') this.#text.drop(p['messageId'] as string, Number(p['blockIndex']));
      if (e.type === 'message.created') this.#text.drop((p['message'] as JsonObject)['id'] as string);
    }
    this.#each((client, seen) => client.events(rows, seen));
  }

  #states(rows: readonly OwnerStateRow[]): void {
    this.#each((client, seen) => {
      for (const r of rows)
        if (seen.stateKey(r.key))
          client.latest(
            `state ${r.key}`,
            JSON.stringify({ type: 'state.changed', payload: stateEntry(r), at: r.at }),
          );
    });
  }

  #delta(d: Delta, late: ReadonlyMap<object, number>): void {
    const { threadId, messageId, blockIndex } = d;
    // Only what says so may be read aloud before it is stored, and only by whoever has all that came before it.
    const at = d.isClean?.() === true ? d.at : undefined;
    const frame = (text: string, from = 0): string => {
      const payload = { messageId, blockIndex, text, ...(at === undefined ? {} : { cleanFrom: at + from }) };
      return JSON.stringify({ type: 'message.delta', threadId, payload, at: this.#h.clock.now() });
    };
    const whole = frame(d.text);
    this.#each((client, seen) => {
      if (!seen.thread(threadId)) return;
      const from = late.get(client) ?? 0;
      if (from < d.text.length) client.delta(from === 0 ? whole : frame(d.text.slice(from), from));
    });
  }

  #each(fn: (client: Client, seen: Visibility) => void): void {
    if (this.#clients.size === 0) return;
    this.#h.store.readTx((r) => {
      for (const client of this.#clients) fn(client, new Visibility(r, client.device.id));
    });
  }

  close(): void {
    for (const undo of this.#undo) undo();
    this.#text.close();
  }
}

function isTimeZone(name: string): boolean {
  if (!/^[A-Za-z]/.test(name)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}
