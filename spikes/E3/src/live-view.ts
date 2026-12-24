import { randomBytes } from 'node:crypto';
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { CDPSession, Page } from 'playwright-core';

type Input = { kind: 'tap'; x: number; y: number } | { kind: 'scroll'; dy: number } | { kind: 'text'; text: string };
/** One tab over loopback: `GET /frames` streams length-prefixed JPEG frames, `POST /input` acts. Both need the code. */
export class LiveView {
  readonly code = randomBytes(16).toString('hex');
  readonly #page: Page;
  #cdp: CDPSession | undefined;
  #out: ServerResponse | undefined;
  readonly #server: Server;
  port = 0;
  constructor(page: Page) {
    this.#page = page;
    this.#server = createServer((req, res) => void this.#serve(req, res).catch(() => res.destroy()));
  }
  async start(): Promise<void> {
    await new Promise<void>((ok) => this.#server.listen(0, '127.0.0.1', ok));
    this.port = (this.#server.address() as AddressInfo).port;
  }
  async #serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.headers['x-code'] !== this.code) return void res.writeHead(401).end();
    if (req.url === '/input') {
      let s = '';
      for await (const d of req) s += String(d);
      const i = JSON.parse(s) as Input;
      if (i.kind === 'tap') await this.#page.mouse.click(i.x, i.y);
      else if (i.kind === 'scroll') await this.#page.mouse.wheel(0, i.dy);
      else await this.#page.keyboard.insertText(i.text);
      return void res.end('ok');
    }
    res.writeHead(200, { 'content-type': 'application/octet-stream' }).flushHeaders();
    this.#out = res;
    this.#cdp = await this.#page.context().newCDPSession(this.#page);
    this.#cdp.on('Page.screencastFrame', (f) => {
      const jpeg = Buffer.from(f.data, 'base64');
      const head = Buffer.alloc(4);
      head.writeUInt32BE(jpeg.length);
      // The next frame is asked for only once this one has left, so a slow viewer slows the camera and fills no memory.
      this.#out?.write(Buffer.concat([head, jpeg]), () => void this.#cdp?.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined));
    });
    await this.#cdp.send('Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: 1280, maxHeight: 1280 });
  }
  async stop(): Promise<void> {
    await this.#cdp?.send('Page.stopScreencast').catch(() => undefined);
    await this.#cdp?.detach().catch(() => undefined);
    this.#server.close();
    this.#server.closeAllConnections();
  }
}

export class Viewer {
  readonly frames: { at: number; bytes: number }[] = [];
  readonly #port: number;
  readonly #code: string;
  #req: ReturnType<typeof request> | undefined;
  constructor(port: number, code: string) {
    this.#port = port;
    this.#code = code;
  }
  watch(): Promise<number> {
    return new Promise((ok, bad) => {
      this.#req = request({ host: '127.0.0.1', port: this.#port, path: '/frames', headers: { 'x-code': this.#code } }, (res) => {
        let rest = Buffer.alloc(0);
        res.on('data', (d: Buffer) => {
          rest = Buffer.concat([rest, d]);
          while (rest.length >= 4 && rest.length >= 4 + rest.readUInt32BE(0)) {
            const n = rest.readUInt32BE(0);
            if (rest[4] !== 0xff || rest[5] !== 0xd8) throw new Error('not a JPEG');
            this.frames.push({ at: performance.now(), bytes: n });
            rest = rest.subarray(4 + n);
          }
        });
        res.on('error', () => undefined);
        ok(res.statusCode ?? 0);
      });
      this.#req.on('error', bad);
      this.#req.end();
    });
  }
  input(i: Input): Promise<void> {
    return new Promise((ok, bad) => {
      const r = request({ host: '127.0.0.1', port: this.#port, path: '/input', method: 'POST', headers: { 'x-code': this.#code } }, (res) => res.resume().on('end', ok));
      r.on('error', bad);
      r.end(JSON.stringify(i));
    });
  }
  stop(): void {
    this.#req?.destroy();
  }
}
