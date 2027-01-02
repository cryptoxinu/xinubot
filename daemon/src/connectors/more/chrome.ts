import { randomUUID } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
import type { Json, JsonObject } from '@xinu/proto';
import { classify, type BrowserAct } from '../../browser/classify.ts';
import { ConnectionError } from '../../connections/oauth.ts';
import { XinuError } from '../../errors.ts';
import { clearForSocket } from '../../own-socket.ts';
import { insideQuotes } from '../../policy/outside-name.ts';
import type { Clock } from '../../ports.ts';
import { risksOf } from '../../tools/browser/payload.ts';
import { isObject, jsonOf } from '../shared/api-reader.ts';
import { type App, operation, text, word } from './tool.ts';

/** Chrome native messaging on Apple silicon and Intel Macs. */
export function frame(value: JsonObject): Buffer {
  const body = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
}
const gone = () => new XinuError('tool_failed', 'Click Xinu in Chrome on the tab you want to share.');
interface Request {
  id: string;
  end: (result?: Json) => void;
}
interface Session {
  socket: Socket;
  controls: Map<
    string,
    { origin: string; control: string; kind: string; visible: string; tag: string; money: string }
  >;
  run?: string;
  pending: Request | null;
}

/** One native port for the life of the shared document. Nothing listens on TCP. */
export class TabBridge {
  readonly #clean: (value: string) => string;
  constructor(clean: (value: string) => string = (s) => s) {
    this.#clean = clean;
  }
  #server: Server | undefined;
  readonly #ports = new Set<Socket>();
  #session: Session | null = null;
  async listen(path: string, clock: Clock): Promise<void> {
    // A start that was given up and tried again left one behind. Closing it takes its path away, so it goes first.
    this.stop();
    clearForSocket(path);
    const server = createServer((socket) => this.#accept(socket, clock));
    this.#server = server;
    await new Promise<void>((resolve, reject) => {
      // One that is stopped before it has begun says this alone.
      server.once('close', resolve);
      server.on('error', reject);
      server.listen(path, resolve);
    });
  }
  #accept(socket: Socket, clock: Clock): void {
    if (this.#ports.size >= 4) {
      socket.destroy();
      return;
    }
    this.#ports.add(socket);
    const one: Session = { socket, pending: null, controls: new Map() };
    const timer = clock.setTimer(10 * 60_000, () => socket.destroy());
    let bytes = Buffer.alloc(0);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      this.#ports.delete(socket);
      timer.cancel();
      if (this.#session === one) this.#session = null;
      one.pending?.end();
    });
    socket.on('data', (chunk: Buffer) => {
      bytes = Buffer.concat([bytes, chunk]);
      if (bytes.length < 4) return;
      const length = bytes.readUInt32LE();
      if (length > 256 * 1024 || bytes.length > 4 + length) {
        socket.destroy();
        return;
      }
      if (bytes.length < 4 + length) return;
      const msg = jsonOf(bytes.subarray(4));
      bytes = Buffer.alloc(0);
      if (!isObject(msg)) {
        socket.destroy();
        return;
      }
      if (msg['start'] === true && !this.#session) {
        this.#session = one;
        socket.write(frame({ ready: true }));
      } else if (one.pending && one.pending.id === msg['request']) {
        one.pending.end(msg['result']);
      } else socket.destroy();
    });
  }
  get active(): boolean {
    return this.#session?.socket.destroyed === false;
  }
  details(op: string, args: Record<string, string>, run: string) {
    const s = this.#session;
    const ref = args['ref'] ?? '';
    const control = s?.controls.get(ref);
    if (!this.active || s?.run !== run || !control)
      throw new XinuError('superseded', 'Read the shared page again.');
    const { origin, control: name, visible, tag, kind } = control;
    const act: BrowserAct =
      op === 'type' ? { kind: 'type', ref, text: args['text'] ?? '' } : { kind: 'click', ref };
    // This handoff never grants the planned-search exception or broad access to form values.
    const judged = classify(
      act,
      {
        role: tag,
        name,
        visibleText: visible,
        tag,
        inputType: kind,
        origin,
        submits: kind === 'submit',
        opensMenu: false,
        isPaging: false,
        isTab: false,
        isCalendar: false,
        opensFileChooser: false,
        takesText: tag === 'input' || tag === 'textarea',
        inNotice: false,
        isAccount: true,
      },
      null,
    );
    const label = insideQuotes(name.replace(/\s+/g, ' '));
    const action = act.kind === 'type' ? 'Type ' + JSON.stringify(act.text) + ' in' : 'Click';
    const amount =
      act.kind === 'click' && control.money
        ? '\nFrom the page\n' +
          control.money
            .split('\n')
            .map((line) => '“' + insideQuotes(line) + '”')
            .join('\n')
        : '';
    return {
      target: { ...control, class: judged.class },
      risks: risksOf(act, judged.class),
      payload: Buffer.from(`${action} “${label}” on ${origin}${amount}`),
      ...(act.kind === 'type' ? { typed: { origin, text: act.text } } : {}),
    };
  }
  ask(op: string, args: Record<string, string>, signal: AbortSignal, run: string): Promise<Json> {
    const s = this.#session;
    if (!s || s.socket.destroyed || s.pending || signal.aborted || (s.run !== undefined && s.run !== run))
      return Promise.reject(gone());
    s.run = run;
    if (op !== 'read') this.details(op, args, run);
    s.controls.clear();
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const abort = () => s.socket.destroy();
      signal.addEventListener('abort', abort, { once: true });
      s.pending = {
        id,
        end: (result) => {
          signal.removeEventListener('abort', abort);
          s.pending = null;
          if (!isObject(result) || signal.aborted || s !== this.#session) return reject(gone());
          const { site, items } = result;
          if (
            (op === 'read' || typeof result['stopped'] === 'string') &&
            typeof site === 'string' &&
            URL.canParse(site) &&
            /^https?:\/\//.test(site) &&
            new URL(site).origin === site &&
            Array.isArray(items)
          ) {
            const money =
              typeof result['money'] === 'string' ? this.#clean(result['money'].slice(-4010)) : '';
            for (const item of items.slice(0, 100)) {
              if (!isObject(item)) continue;
              const { ref, name, kind, visible, tag } = item;
              if (typeof ref === 'string' && typeof name === 'string' && typeof kind === 'string')
                s.controls.set(ref, {
                  origin: site,
                  money,
                  visible: typeof visible === 'string' ? visible.slice(0, 90) : '',
                  tag: typeof tag === 'string' ? tag.slice(0, 20) : '',
                  control: name.slice(0, 90),
                  kind: kind.slice(0, 30),
                });
            }
          } else if (op !== 'read' && !result['stopped'] && result['done'] !== true) return reject(gone());
          resolve(result);
        },
      };
      const { ref, text } = args;
      s.socket.write(frame({ request: id, op, ...(ref ? { ref } : {}), ...(text ? { text } : {}) }));
    });
  }
  disconnect(): void {
    for (const socket of this.#ports) socket.destroy();
    this.#session = null;
  }
  stop(): void {
    this.disconnect();
    this.#server?.close();
    this.#server = undefined;
  }
}

export function chromeTab(b: TabBridge): App {
  return {
    descriptor: {
      id: 'chrome_tab',
      name: 'Your Chrome tab',
      aliases: ['my Chrome'],
      accountKind: 'chrome_tab',
      route: 'built_in',
      group: 'other',
      signIn: 'mac_permission',
      isUntried: true,
      note: 'On the Mac running the bot, pin Xinu in Chrome. Click it on one tab to share that page for up to ten minutes. Click again to stop. A new page needs another click.',
      can: { reads: ['the page you share'], asks: ['clicks or types in that page'] },
      identity: () =>
        Promise.resolve({ service: 'chrome_tab', principal: 'local', shown: 'Chrome on this Mac' }),
      proof: () =>
        b.active
          ? Promise.resolve({ account: 'Chrome', item: 'One page is shared.' })
          : Promise.reject(new ConnectionError('host_permission')),
      health: () => Promise.resolve(null),
      stop: () => {
        b.disconnect();
        return Promise.resolve();
      },
      removeBy: 'remove Xinu from Chrome.',
    },
    description:
      'Read the Chrome tab the owner just shared on this Mac. Click or type by the exact ref from that read. Ask for a new click on the extension after navigation.',
    operations: {
      read: operation('read', {}, []),
      // Of a page only its controls say whether something is gone afterwards, by what they are called.
      click: { ...operation('external_effect', { ref: word }, ['ref']), deletes: 'by_call' },
      type: { ...operation('external_effect', { ref: word, text }, ['ref', 'text']), deletes: 'by_call' },
    },
    details: (op, args, run) => b.details(op, args, run),
    call: (op, args, c, run) => b.ask(op, args, c.signal ?? new AbortController().signal, run),
  };
}
