import { randomBytes } from 'node:crypto';
import { type Server, createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import type { WebSocket as Socket, WebSocketServer as SocketServer } from 'ws';
import { Chrome } from './chrome.ts';
import { SCENES, type Scene, VIEWER, scene } from './scenes.ts';

// The socket library of the daemon, so that this spike brings nothing of its own.
const { WebSocketServer } = createRequire(new URL('../../../daemon/package.json', import.meta.url))('ws') as {
  WebSocketServer: typeof SocketServer;
};

export interface Look {
  edge: number;
  quality: number;
  /** The most frames a second that are asked of Chrome. 0: as many as it gives. */
  fps: number;
}
interface Viewer {
  ws: Socket;
  /** Frames that may be on their way at once. */
  window: number;
  sent: number;
  flying: Map<number, number>;
  next: Frame | null;
  dropped: number;
  frames: number;
  bytes: number;
  /** From sending a frame to the word that it was shown. */
  trips: number[];
}
interface Frame {
  n: number;
  arrived: number;
  wide: number;
  data: Buffer;
}
export interface Told {
  id: number;
  /** Per frame: number, bytes, change to shown, change to received, change to the server, time shown. */
  seen: [number, number, number, number, number, number][];
  taps: [number, number][];
  first: number | null;
  bestTrip: number;
}

/** One tab of Chrome, shown to whoever looks. The capture runs only while somebody does. */
export class ViewServer {
  readonly code = randomBytes(12).toString('hex');
  readonly #http: Server;
  readonly #viewers = new Set<Viewer>();
  readonly #profile: string;
  readonly #wanted = new Map<number, (t: Told) => void>();
  look: Look = { edge: 1280, quality: 60, fps: 0 };
  chrome: Chrome | null = null;
  #session = '';
  #scene: Scene = 'still';
  #n = 0;
  #last: Frame | null = null;
  #isOn = false;
  /** When the next word to Chrome is due. */
  #due = 0;
  #asked = 0;
  #starting: Promise<void> | null = null;
  /** Of all captures: 0 when nobody looks. */
  readonly counts = { frames: 0, bytes: 0, captures: 0, refused: 0 };
  onJoin: () => void = () => undefined;
  port = 0;

  constructor(profile: string) {
    this.#profile = profile;
    this.#http = createServer((req, res) => {
      const { pathname, searchParams } = new URL(req.url ?? '/', 'http://x');
      const name = SCENES.find((s) => pathname === `/scene/${s}`);
      const text = name !== undefined ? scene(name) : pathname === '/viewer' && searchParams.get('code') === this.code ? VIEWER : null;
      res.writeHead(text === null ? 404 : 200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
      res.end(text ?? '');
    });
    const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
    this.#http.on('upgrade', (req, socket, head) => {
      const { pathname, searchParams } = new URL(req.url ?? '/', 'http://x');
      if (pathname !== '/view' || searchParams.get('code') !== this.code) return void socket.destroy();
      wss.handleUpgrade(req, socket, head, (ws) => this.#join(ws, Number(searchParams.get('window') ?? 1)));
    });
  }
  async listen(host = '127.0.0.1', port = 0): Promise<void> {
    await new Promise<void>((ok) => this.#http.listen(port, host, ok));
    this.port = (this.#http.address() as AddressInfo).port;
  }
  get viewers(): number {
    return this.#viewers.size;
  }

  async wake(): Promise<void> {
    if (this.chrome !== null) return;
    const chrome = await Chrome.start(this.#profile);
    this.chrome = chrome;
    this.#session = await chrome.open(this.#address());
    chrome.on((e) => {
      if (e.method === 'Page.screencastFrame') this.#frame(e.params as { data: string; sessionId: number; metadata: { deviceWidth: number } });
    });
  }
  async sleep(): Promise<void> {
    this.#isOn = false;
    await this.chrome?.close();
    this.chrome = null;
  }
  async play(name: Scene): Promise<void> {
    this.#scene = name;
    await this.chrome?.goto(this.#session, this.#address());
  }
  #address(): string {
    return `http://127.0.0.1:${this.port}/scene/${this.#scene}`;
  }
  evaluate(code: string): Promise<unknown> {
    return this.chrome?.evaluate(this.#session, code) ?? Promise.resolve(null);
  }

  async capture(on: boolean): Promise<void> {
    if (this.chrome === null || on === this.#isOn) return;
    this.#isOn = on;
    if (!on) return void (await this.chrome.send('Page.stopScreencast', {}, this.#session));
    this.counts.captures++;
    const { edge, quality } = this.look;
    // While a page is on its way to another one Chrome refuses to begin ("Not attached to an active page").
    for (let tries = 0; this.#isOn; tries++)
      try {
        await this.chrome.send(
          'Page.startScreencast',
          { format: 'jpeg', quality, maxWidth: edge, maxHeight: edge },
          this.#session,
        );
        this.counts.refused += tries;
        return;
      } catch (e) {
        if (tries === 20) throw e;
        await new Promise((ok) => setTimeout(ok, 50));
      }
  }
  async setLook(look: Partial<Look>): Promise<void> {
    this.look = { ...this.look, ...look };
    if (!this.#isOn) return;
    await this.capture(false);
    await this.capture(true);
  }
  /** One picture by the other way, for the small ones of a list. */
  async small(edge: number, quality: number): Promise<Buffer> {
    const { cssVisualViewport: v } = (await this.chrome?.send('Page.getLayoutMetrics', {}, this.#session)) as {
      cssVisualViewport: { clientWidth: number; clientHeight: number; pageX: number; pageY: number };
    };
    const clip = { x: v.pageX, y: v.pageY, width: v.clientWidth, height: v.clientHeight, scale: edge / v.clientWidth };
    const r = await this.chrome?.send('Page.captureScreenshot', { format: 'jpeg', quality, clip }, this.#session);
    return Buffer.from(String(r?.['data']), 'base64');
  }

  #frame(f: { data: string; sessionId: number; metadata: { deviceWidth: number } }): void {
    const arrived = Date.now();
    const data = Buffer.from(f.data, 'base64');
    const frame = { n: ++this.#n, arrived, wide: f.metadata.deviceWidth, data };
    this.#last = frame;
    this.counts.frames++;
    this.counts.bytes += data.length;
    for (const v of this.#viewers) this.#offer(v, frame);
    // Chrome gives the next picture when this one is acknowledged, so a later word is a slower camera. It keeps two
    // or three on their way, so each word has its own turn: counted from the last word alone, twice as many came.
    const now = performance.now();
    this.#due = this.look.fps === 0 ? now : Math.max(now, this.#due + 1000 / this.look.fps);
    const wait = this.#due - now;
    const ack = (): void =>
      void this.chrome?.send('Page.screencastFrameAck', { sessionId: f.sessionId }, this.#session).catch(() => undefined);
    if (wait < 1) ack();
    else setTimeout(ack, wait);
  }
  #offer(v: Viewer, f: Frame): void {
    if (v.flying.size >= v.window) {
      if (v.next !== null) v.dropped++;
      v.next = f;
      return;
    }
    v.flying.set(f.n, performance.now());
    v.frames++;
    v.bytes += f.data.length;
    v.ws.send(JSON.stringify({ kind: 'frame', n: f.n, arrived: f.arrived, wide: f.wide }));
    v.ws.send(f.data);
  }

  #join(ws: Socket, window: number): void {
    const v: Viewer = { ws, window, sent: 0, flying: new Map(), next: null, dropped: 0, frames: 0, bytes: 0, trips: [] };
    this.#viewers.add(v);
    ws.on('error', () => undefined);
    ws.on('close', () => {
      this.#viewers.delete(v);
      if (this.#viewers.size === 0) void this.capture(false).catch(() => undefined);
    });
    ws.on('message', (d) => this.#message(v, JSON.parse(String(d)) as Record<string, unknown>));
    this.onJoin();
    this.#starting ??= this.wake().finally(() => (this.#starting = null));
    void this.#starting.then(async () => {
      if (this.#isOn && this.#last !== null) this.#offer(v, this.#last);
      else await this.capture(true);
    });
  }
  #message(v: Viewer, m: Record<string, unknown>): void {
    switch (m['kind']) {
      case 'time':
        return void v.ws.send(JSON.stringify({ kind: 'time', asked: m['asked'], at: Date.now() }));
      case 'ack': {
        const sent = v.flying.get(Number(m['n']));
        if (sent !== undefined) v.trips.push(performance.now() - sent);
        v.flying.delete(Number(m['n']));
        const { next } = v;
        v.next = null;
        if (next !== null) this.#offer(v, next);
        return;
      }
      case 'input':
        return void this.#tap(Number(m['x']), Number(m['y']));
      case 'told':
        this.#wanted.get(Number(m['id']))?.(m as unknown as Told);
        return;
    }
  }
  async #tap(x: number, y: number): Promise<void> {
    const size = (await this.evaluate('[innerWidth, innerHeight]')) as [number, number];
    const at = { x: Math.round(x * size[0]), y: Math.round(y * size[1]), button: 'left', clickCount: 1 };
    for (const type of ['mousePressed', 'mouseReleased'])
      await this.chrome?.send('Input.dispatchMouseEvent', { type, ...at }, this.#session);
  }

  tell(m: object): void {
    for (const v of this.#viewers) v.ws.send(JSON.stringify(m));
  }
  /** What each viewer that still answers has seen since the last `clear`. */
  async ask(): Promise<Told[]> {
    const all = [...this.#viewers].map((v) => {
      const id = ++this.#asked;
      return new Promise<Told | null>((ok) => {
        this.#wanted.set(id, ok);
        setTimeout(() => ok(null), 8000);
        v.ws.send(JSON.stringify({ kind: 'tell', id }));
      });
    });
    return (await Promise.all(all)).filter((t) => t !== null);
  }
  clear(): void {
    this.counts.frames = this.counts.bytes = 0;
    for (const v of this.#viewers) {
      v.frames = v.bytes = v.dropped = 0;
      v.trips = [];
    }
    this.tell({ kind: 'clear' });
  }
  stats(): { frames: number; bytes: number; dropped: number; trips: number[] }[] {
    return [...this.#viewers].map(({ frames, bytes, dropped, trips }) => ({ frames, bytes, dropped, trips }));
  }
  async close(): Promise<void> {
    for (const v of this.#viewers) v.ws.terminate();
    this.#http.close();
    this.#http.closeAllConnections();
    await this.sleep();
  }
}
