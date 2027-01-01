import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { randomBytes } from 'node:crypto';
import type { DeviceChanged, RouteId } from '@xinu/proto';
import { verifySignature } from '@xinu/proto/signing';
import { validateStreamHello } from '@xinu/proto/validators';
import { HEADERS, streamText } from '@xinu/proto/wire';
import { type WebSocket, WebSocketServer } from 'ws';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import { noTry } from '../try/way.ts';
import { httpError } from './errors.ts';
import { hexDigest, signAnswer } from './identity.ts';
import type { Serving } from './parts.ts';
import type { InTry } from './router.ts';
import type { Device } from './devices.ts';
import { type SocketRoute, type TryPort, sockets } from './ports.ts';
import type { Caller } from './server.ts';
import { CLOSE, DEAD_MS, PING_MS, textOf } from './stream.ts';
import { outside } from './versions.ts';

const HELLO_MS = 5000;
/** A client that does not answer the close of its socket loses it this long after. */
const CLOSE_MS = 3000;
const SMALL = 4 * 1024;
/** For the sockets of later lanes, which set their own limits below it. */
const LARGE = 16 * 1024 * 1024;

/** WebSockets: the same checks as any request, then a signed challenge, then the handler of the route. */
export class Upgrades {
  readonly #p: Serving;
  readonly #h: Host;
  readonly #small: WebSocketServer;
  readonly #large: WebSocketServer;
  readonly #open = new Map<WebSocket, { deviceId: string; route: RouteId }>();
  readonly #signatures = new WeakMap<IncomingMessage, string>();
  readonly #undo: () => void;

  /** `ended`: what else is open of a device whose trust has ended. */
  constructor(o: { parts: Serving; ended: (deviceId: string) => void }) {
    this.#p = o.parts;
    this.#h = o.parts.host();
    const made = (maxPayload: number): WebSocketServer => {
      const wss = new WebSocketServer({
        noServer: true,
        perMessageDeflate: false,
        clientTracking: false,
        maxPayload,
      });
      wss.on('headers', (headers, req) => {
        headers.push(`${HEADERS.daemonSignature}: ${this.#signatures.get(req) ?? ''}`);
      });
      return wss;
    };
    this.#small = made(SMALL);
    this.#large = made(LARGE);
    // After the streams, which were there first, have sent the event itself.
    this.#undo = this.#h.store.onCommit((rows) => {
      for (const e of rows) {
        if (e.type !== 'device.changed') continue;
        const { change, device } = e.payload as unknown as DeviceChanged;
        if (change === 'revoked') {
          this.#end(device.id, CLOSE.revoked);
          o.ended(device.id);
        }
        this.#p.devices.sendHostCalls();
      }
    });
  }

  /** Whether somebody takes sockets on this route, and is up. */
  async ready({ match }: Caller): Promise<void> {
    if (match.inTry !== undefined && this.#way(match.inTry) === null) throw noTry();
    if (match.id === 'WS /stream') return;
    const path = match.route.path as SocketRoute;
    if (sockets.get(path) === undefined)
      throw new XinuError('unsupported', 'no part of this version does this yet');
    await this.#p.owners.need(sockets.moduleOf(path));
  }

  accept(req: IncomingMessage, socket: Duplex, head: Buffer, caller: Caller): void {
    const { id } = caller.match;
    const { nonce } = caller.claims;
    const signed = signAnswer(this.#h.port('identity'), { nonce, status: 101, body: hexDigest('') });
    this.#signatures.set(req, signed);
    (id === 'WS /stream' ? this.#small : this.#large).handleUpgrade(req, socket, head, (ws) => {
      this.#challenge(ws, caller);
    });
  }

  #challenge(ws: WebSocket, caller: Caller): void {
    const { device } = caller;
    const { clock } = this.#h;
    this.#open.set(ws, { deviceId: device.id, route: caller.match.id });
    this.#watch(ws);
    const challenge = randomBytes(16).toString('base64url');
    const late = clock.setTimer(HELLO_MS, () => this.#close(ws, CLOSE.refused));
    ws.on('close', () => late.cancel());
    ws.once('message', (data, binary) => {
      late.cancel();
      try {
        const hello: unknown = binary ? null : JSON.parse(textOf(data));
        if (!validateStreamHello(hello)) return this.#close(ws, CLOSE.refused);
        const { epoch, after, protocol, signature } = hello;
        const text = streamText({ challenge, epoch, after, protocol });
        if (!verifySignature(text, signature, device.signPub)) {
          return this.#close(ws, CLOSE.refused);
        }
        // It can have been revoked since the upgrade.
        const now = this.#h.store.readTx((r) => this.#p.devices.find(r, device.id));
        if (now === null || now.revoked) return this.#close(ws, CLOSE.revoked);
        const not = outside(protocol);
        if (not !== null) {
          ws.send(JSON.stringify(httpError(not.error, '').body));
          return this.#close(ws, CLOSE.tooOld);
        }
        if (caller.match.inTry === undefined) this.#hand(ws, caller, { epoch, after });
        else {
          const way = this.#way(caller.match.inTry);
          if (way === null) return this.#close(ws, CLOSE.shutdown);
          way.join(ws, { deviceId: device.id, epoch, after, protocol });
        }
      } catch (e) {
        if (!(e instanceof SyntaxError || e instanceof XinuError)) this.#h.log.error('gateway.socket', e);
        this.#close(ws, CLOSE.refused);
      }
    });
    ws.send(JSON.stringify({ challenge }));
  }

  #way({ id }: InTry): ReturnType<TryPort['way']> {
    return this.#h.optional('tryOut')?.way(id) ?? null;
  }

  #hand(ws: WebSocket, { device, match }: Caller, hello: { epoch: number; after: number }): void {
    if (match.id === 'WS /stream') {
      this.#p.streams.open(ws, device, hello);
      return;
    }
    const handler = sockets.get(match.route.path as SocketRoute);
    handler?.open(
      {
        params: match.params,
        send: (text) => ws.send(text),
        sendBytes: (data) => ws.send(data, { binary: true }),
        onMessage: (fn) => void ws.on('message', (data, binary) => (binary ? undefined : fn(textOf(data)))),
        onClose: (fn) => void ws.on('close', () => fn()),
        close: (code) => this.#close(ws, code),
        waiting: () => ws.bufferedAmount,
      },
      { deviceId: device.id, kind: device.kind, epoch: hello.epoch },
    );
  }

  /** Pings, and ends a socket 45 seconds after the last thing that came on it (rule 20). */
  #watch(ws: WebSocket): void {
    const { clock } = this.#h;
    let heard = clock.now();
    const alive = (): void => void (heard = clock.now());
    ws.on('pong', alive);
    ws.on('ping', alive);
    ws.on('message', alive);
    // What is malformed closes the socket by itself.
    ws.on('error', () => undefined);
    const beat = (): void => {
      ws.ping();
      ping = clock.setTimer(PING_MS, beat);
    };
    const check = (): void => {
      const left = heard + DEAD_MS - clock.now();
      if (left <= 0) ws.terminate();
      else end = clock.setTimer(left, check);
    };
    let ping = clock.setTimer(PING_MS, beat);
    let end = clock.setTimer(DEAD_MS, check);
    ws.on('close', () => {
      ping.cancel();
      end.cancel();
      this.#open.delete(ws);
    });
  }

  #close(ws: WebSocket, code: number): void {
    ws.close(code);
    const timer = this.#h.clock.setTimer(CLOSE_MS, () => ws.terminate());
    ws.on('close', () => timer.cancel());
  }

  #end(deviceId: string, code: number): void {
    for (const [ws, of] of this.#open) if (of.deviceId === deviceId) this.#close(ws, code);
  }

  /** Ends each socket for which `ask` throws. */
  askAgain(ask: (route: RouteId, device: Device | null) => void): void {
    for (const [ws, { deviceId, route }] of this.#open) {
      try {
        ask(
          route,
          this.#h.store.readTx((r) => this.#p.devices.find(r, deviceId)),
        );
      } catch {
        this.#close(ws, CLOSE.refused);
      }
    }
  }

  /** Ends each socket with 1001 and waits for the ends that come at once. */
  async close(): Promise<void> {
    this.#undo();
    const { clock } = this.#h;
    await Promise.all(
      [...this.#open.keys()].map(
        (ws) =>
          new Promise<void>((resolve) => {
            const timer = clock.setTimer(CLOSE_MS / 3, () => {
              ws.terminate();
              resolve();
            });
            ws.on('close', () => {
              timer.cancel();
              resolve();
            });
            ws.close(CLOSE.shutdown);
          }),
      ),
    );
  }
}
