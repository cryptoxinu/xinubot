import type { HeldGone, NoticeBadge, NoticeGone, NoticeShow, StreamPing } from '@xinu/proto';
import { validateNoticeGot } from '@xinu/proto/validators';
import type { MacFileRequest } from '@xinu/proto';
import type { CallContext, Clock } from '../../ports.ts';
import type { NodeSocket, SocketHandler } from '../ports.ts';
import { CLOSE, PING_MS } from '../stream.ts';

/** So long has the app to say that it gave a notice to the system. After it nobody is at the other end of the line. */
export const GOT_MS = 10_000;

interface Line {
  socket: NodeSocket;
  /** The number that it was told last. */
  badge: number | null;
  /** By the id of what was sent and not confirmed. */
  waiting: Map<string, (isGot: boolean) => void>;
  ping: { cancel(): void };
}

/**
 * The Macs whose app runs, whether its window is open, locked or closed (rule 27 of L35). A Mac has no address at Apple:
 * its app keeps a line open, and what a phone gets as a push goes out over that.
 */
export class Macs implements SocketHandler {
  onOpen?: (id: string) => void;
  files(id: string, payload: MacFileRequest): void {
    this.#lines
      .get(id)
      ?.socket.send(JSON.stringify({ type: 'files.request', payload, at: this.#clock.now() }));
  }
  readonly #clock: Clock;
  readonly #came: (deviceId: string) => void;
  readonly #left: (deviceId: string) => void;
  readonly #lines = new Map<string, Line>();

  constructor(o: { clock: Clock; came: (deviceId: string) => void; left: (deviceId: string) => void }) {
    this.#clock = o.clock;
    this.#came = o.came;
    this.#left = o.left;
  }

  open(socket: NodeSocket, c: CallContext): void {
    if (c.kind !== 'mac') return socket.close(CLOSE.refused);
    const { deviceId } = c;
    const before = this.#lines.get(deviceId);
    // The app began anew before the end of its last line was noticed here.
    if (before !== undefined) this.#end(deviceId, before, CLOSE.shutdown);
    const line: Line = { socket, badge: null, waiting: new Map(), ping: { cancel: () => undefined } };
    this.#lines.set(deviceId, line);
    socket.onMessage((text) => this.#heard(line, text));
    socket.onClose(() => this.#end(deviceId, line));
    this.#beat(line);
    this.#came(deviceId);
    this.onOpen?.(deviceId);
  }

  /** The app ends a line that says nothing for 45 seconds, as it does with the stream. */
  #beat(line: Line): void {
    this.#say(line, { type: 'ping', at: this.#clock.now() });
    line.ping = this.#clock.setTimer(PING_MS, () => this.#beat(line));
  }

  #say(line: Line, frame: NoticeShow | NoticeGone | NoticeBadge | StreamPing): void {
    line.socket.send(JSON.stringify(frame));
  }

  #heard(line: Line, text: string): void {
    let frame: unknown = null;
    try {
      frame = JSON.parse(text);
    } catch {
      // As any other word that is not one of this line.
    }
    if (validateNoticeGot(frame)) line.waiting.get(frame.id)?.(true);
  }

  #end(deviceId: string, line: Line, code?: number): void {
    line.ping.cancel();
    for (const done of [...line.waiting.values()]) done(false);
    if (code !== undefined) line.socket.close(code);
    // The end of the socket comes here once more, and may come when this Mac has a new line.
    if (this.#lines.get(deviceId) !== line) return;
    this.#lines.delete(deviceId);
    this.#left(deviceId);
  }

  isOpen(deviceId: string): boolean {
    return this.#lines.has(deviceId);
  }

  get here(): string[] {
    return [...this.#lines.keys()];
  }

  /** So many were sent and are not confirmed yet. */
  get unheard(): number {
    return [...this.#lines.values()].reduce((n, line) => n + line.waiting.size, 0);
  }

  /** Whether the app has it. On a no it may have been shown all the same. */
  show(deviceId: string, notice: Omit<NoticeShow, 'type'>): Promise<boolean> {
    const line = this.#lines.get(deviceId);
    if (line === undefined) return Promise.resolve(false);
    // Its body has the number too, and that is the newer one.
    line.badge = notice.body.badge ?? line.badge;
    return this.#asked(line, { ...notice, type: 'show' }, () => this.#end(deviceId, line, CLOSE.slow));
  }

  /**
   * Whether the app took away what it had set by itself and is wrong by now. An app that is older than this word says
   * nothing to it, so its line stays.
   */
  takeBack(deviceId: string, id: string, held: HeldGone[]): Promise<boolean> {
    const line = this.#lines.get(deviceId);
    if (line === undefined) return Promise.resolve(false);
    return this.#asked(line, { type: 'gone', notices: [], id, held }, () => line.waiting.get(id)?.(false));
  }

  /** Until the app says that it has this one, its line ends, or `late` ends the wait. */
  #asked(line: Line, frame: (NoticeShow | NoticeGone) & { id: string }, late: () => void): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = this.#clock.setTimer(GOT_MS, late);
      line.waiting.set(frame.id, (isGot) => {
        line.waiting.delete(frame.id);
        timer.cancel();
        resolve(isGot);
      });
      this.#say(line, frame);
    });
  }

  gone(deviceId: string, notices: string[]): void {
    const line = this.#lines.get(deviceId);
    if (line !== undefined && notices.length > 0) this.#say(line, { type: 'gone', notices });
  }

  /** `count` is asked for each Mac, as one may not know of what is private to another device. */
  badges(count: (deviceId: string) => number, of: string[] = [...this.#lines.keys()]): void {
    for (const deviceId of of) {
      const line = this.#lines.get(deviceId);
      const badge = count(deviceId);
      if (line === undefined || line.badge === badge) continue;
      line.badge = badge;
      this.#say(line, { type: 'badge', badge });
    }
  }

  /** The gateway ends the sockets. Whoever waits for a word on one waits no longer. */
  close(): void {
    for (const [deviceId, line] of [...this.#lines]) this.#end(deviceId, line);
  }
}
