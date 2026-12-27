import { type AddressInfo, type Server, type Socket, connect, createServer } from 'node:net';

export interface LineKind {
  /** There and back, in milliseconds. */
  trip: number;
  /** Down to the viewer, in kilobits a second. The way up has a quarter of it. */
  kbps: number;
  /** Bytes that wait on the way before the sender is held up, as in the buffer of a router. */
  buffer: number;
}
export const LINES = {
  home: { trip: 6, kbps: 60_000, buffer: 256_000 },
  mobile: { trip: 60, kbps: 12_000, buffer: 256_000 },
  weak: { trip: 140, kbps: 1500, buffer: 128_000 },
  poor: { trip: 300, kbps: 400, buffer: 64_000 },
  stalled: { trip: 60, kbps: 1, buffer: 64_000 },
} as const satisfies Record<string, LineKind>;
export type LineName = keyof typeof LINES;

/** A slower way to a server on this Mac: a fixed delay, a rate, and a buffer that holds the sender up when it is full. */
export class Line {
  readonly #server: Server;
  readonly #sockets = new Set<Socket>();
  port = 0;

  private constructor(to: number, kind: LineKind) {
    this.#server = createServer((near) => {
      const far = connect({ host: '127.0.0.1', port: to, noDelay: true });
      near.setNoDelay(true);
      this.#pass(far, near, kind.kbps, kind);
      this.#pass(near, far, kind.kbps / 4, kind);
      for (const s of [near, far]) {
        this.#sockets.add(s);
        s.on('error', () => undefined);
        s.on('close', () => {
          this.#sockets.delete(s);
          near.destroy();
          far.destroy();
        });
      }
    });
  }
  static async open(to: number, kind: LineKind): Promise<Line> {
    const l = new Line(to, kind);
    await new Promise<void>((ok) => l.#server.listen(0, '127.0.0.1', ok));
    l.port = (l.#server.address() as AddressInfo).port;
    return l;
  }
  #pass(from: Socket, to: Socket, kbps: number, kind: LineKind): void {
    let free = 0;
    let waiting = 0;
    // Timers of different lengths may ring out of turn; the pieces must not.
    const queue: Buffer[] = [];
    from.on('data', (d: Buffer) => {
      // In pieces, so that a big picture does not arrive all at once at its end.
      for (let at = 0; at < d.length; at += 1400) {
        const piece = d.subarray(at, at + 1400);
        const now = performance.now();
        free = Math.max(free, now) + (piece.length * 8) / kbps;
        waiting += piece.length;
        queue.push(piece);
        setTimeout(
          () => {
            const first = queue.shift();
            if (first === undefined) return;
            waiting -= first.length;
            if (!to.destroyed) to.write(first);
            if (waiting < kind.buffer / 2) from.resume();
          },
          free - now + kind.trip / 2,
        );
      }
      if (waiting > kind.buffer) from.pause();
    });
  }
  close(): void {
    this.#server.close();
    for (const s of this.#sockets) s.destroy();
  }
}

/** The server on one more address of this Mac, for a phone: straight through, with no delay. */
export async function share(to: number, host: string): Promise<{ port: number; close: () => void }> {
  const open = new Set<Socket>();
  const server = createServer({ noDelay: true }, (near) => {
    const far = connect({ host: '127.0.0.1', port: to, noDelay: true });
    for (const [s, other] of [[near, far], [far, near]] as const) {
      open.add(s);
      s.on('error', () => undefined);
      s.on('close', () => {
        open.delete(s);
        other.destroy();
      });
    }
    near.pipe(far);
    far.pipe(near);
  });
  await new Promise<void>((ok, bad) => server.once('error', bad).listen(0, host, ok));
  return {
    port: (server.address() as AddressInfo).port,
    close: () => {
      server.close();
      for (const s of open) s.destroy();
    },
  };
}
