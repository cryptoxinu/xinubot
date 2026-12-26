import { type ChildProcess, spawn } from 'node:child_process';
import { createPrivateKey, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { type Socket, connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { TestContext } from 'node:test';
import { linkKeyOf } from '@xinu/proto/keys';
import type { FakeHelper } from './fake-helper.ts';
import { killOnEnd, onEnd } from './on-end.ts';
import { freePort } from './program.ts';
import { RelayOperator } from './relay-operator.ts';
import { until } from './scripted-client.ts';

const RELAY = join(import.meta.dirname, '../../../relay/src/main.ts');
const ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');
/** Every packet has to pass through the relay: nothing leaves these programs by UDP. */
const NO_UDP = '(version 1)(allow default)(deny network-outbound (remote udp "*:*"))';

/** Where the stock relay listens behind the door, as `relay/src/main.ts` has it. */
const RELAY_PORT = 3340;

const answers = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const s = connect(port, '127.0.0.1');
    const said = (is: boolean) => (): void => {
      s.destroy();
      resolve(is);
    };
    s.on('connect', said(true)).on('error', said(false));
  });

/** Lets the door end its relay, whose port the next one needs. */
async function endOf(door: ChildProcess): Promise<void> {
  if (door.exitCode === null && door.signalCode === null) {
    const gone = once(door, 'exit');
    door.kill('SIGTERM');
    await gone;
  }
  for (let tries = 0; await answers(RELAY_PORT); tries++) {
    if (tries === 250) throw new Error('the relay of this test did not end');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** The programs of `relay/test/sealed.sh`: `xlink`, which holds the real library, and the stock relay. */
export interface Programs {
  xlink: string;
  relay: string;
}
export const programs = (): Programs | null => {
  const { XINU_XLINK: xlink, XINU_RELAY: relay } = process.env;
  return xlink === undefined || relay === undefined ? null : { xlink, relay };
};

/** A daemon's sockets, with a record of every byte in front of them: here nothing is sealed any more. */
export class Doors {
  readonly seen: Buffer[] = [];
  joined = 0;
  readonly path: string;
  readonly #open = new Set<Socket>();

  /** `door`: where a caller goes now. Null: it is heard and gets no answer. */
  constructor(t: TestContext, folder: string, name: string, door: () => string | null) {
    this.path = join(folder, name);
    const server = createServer({ allowHalfOpen: true }, (caller) => {
      this.joined += 1;
      const path = door();
      const inside = path === null ? null : connect({ path, allowHalfOpen: true });
      const ends = inside === null ? [caller] : [caller, inside];
      const end = (): void => ends.forEach((s) => s.destroy());
      for (const s of ends) {
        this.#open.add(s);
        s.on('error', end).on('close', () => {
          this.#open.delete(s);
          end();
        });
        s.on('data', (piece: Buffer) => this.seen.push(piece));
      }
      if (inside !== null) caller.pipe(inside).pipe(caller);
    }).listen(this.path);
    onEnd(t, () => {
      for (const s of this.#open) s.destroy();
      server.close();
    });
  }
}

interface Said {
  program: ChildProcess;
  lines: Record<string, unknown>[];
}

/** The daemon behind the real library and our real relay, with the relay's operator between the relay and everybody. */
export class RealLink {
  readonly operator: RelayOperator;
  readonly doors: Doors;
  readonly host: string;
  /** Keys that the operator lets in besides those of the daemon's list. */
  readonly friends: string[] = [];
  readonly #t: TestContext;
  readonly #programs: Programs;
  readonly #secret: Uint8Array;
  readonly #folder: string;
  readonly #mac: FakeHelper;
  #listed: string[] = [];
  #sending: Promise<void> = Promise.resolve();

  private constructor(t: TestContext, p: Programs, o: { root: string; mac: FakeHelper; secret: Uint8Array }) {
    this.#t = t;
    this.#programs = p;
    this.#secret = o.secret;
    this.#mac = o.mac;
    this.host = linkKeyOf(o.secret);
    this.#folder = mkdtempSync(join(tmpdir(), 'xinu-way-'));
    onEnd(t, () => rmSync(this.#folder, { recursive: true, force: true }));
    // As in `xinu-link`: while a code is open, whoever comes with its key reaches the pairing routes only.
    this.doors = new Doors(t, this.#folder, 'd.sock', () =>
      join(o.root, 'run', o.mac.admitted?.code === undefined ? 'gateway.sock' : 'pairing.sock'),
    );
    this.operator = new RelayOperator(() => this.#door);
  }

  #door = 0;

  static async open(
    t: TestContext,
    p: Programs,
    o: { root: string; mac: FakeHelper; secret: Uint8Array },
  ): Promise<RealLink> {
    const link = new RealLink(t, p, o);
    await link.#start();
    return link;
  }

  get relay(): string {
    return `http://127.0.0.1:${this.operator.port}/`;
  }

  async #start(): Promise<void> {
    this.#door = await freePort();
    await this.operator.open(this.#t);
    const env = {
      ...{ PATH: process.env['PATH'], TMPDIR: this.#folder, PORT: String(this.#door) },
      ...{ RELAY_URL: this.relay, HOST_KEYS: this.host, RELAY_BIN: this.#programs.relay },
    };
    const door = spawn(process.execPath, [RELAY], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    onEnd(this.#t, () => endOf(door));
    let isReady = false;
    door.stdout.on('data', (d: Buffer) => (isReady ||= d.toString().includes('relay ready')));
    await until(() => isReady, 'our relay');
    this.#mac.onAdmitted = () => void this.listAgain();
    await this.listAgain();
    await this.serve(this.#secret, 'host', this.doors.path);
  }

  /** Tells the relay and the host who may call, as Xinu Host does. Each list is later than the one before it. */
  listAgain(): Promise<void> {
    const { devices = [], code } = this.#mac.admitted ?? {};
    const keys = [...devices, ...(code === undefined ? [] : [code]), ...this.friends];
    return (this.#sending = this.#sending.then(async () => {
      const file = join(this.#folder, 'allow');
      writeFileSync(`${file}.new`, `${keys.join('\n')}\n`);
      renameSync(`${file}.new`, file);
      const body = JSON.stringify({ v: 1, kind: 'relay_keys', relay: this.relay, at: Date.now(), keys });
      const key = createPrivateKey({
        ...{ key: Buffer.concat([ED25519, this.#secret]), format: 'der', type: 'pkcs8' },
      });
      const signature = sign(null, Buffer.from(`XINU1RELAYKEYS\n${body}`), key).toString('base64');
      const headers = { 'x-xinu-host': this.host, 'x-xinu-signature': signature };
      const { status } = await fetch(new URL('/keys', this.relay), { method: 'POST', headers, body });
      if (status !== 200) throw new Error(`the relay did not take the list: ${status}`);
      this.#listed = keys;
      // The next one must have a later time.
      await new Promise((resolve) => setTimeout(resolve, 2));
    }));
  }

  /** Waits until this key may call. */
  async listed(key: string): Promise<void> {
    await until(() => this.#listed.includes(key), 'the key on the list');
  }

  #xlink(args: string[]): Said {
    const program = spawn('/usr/bin/sandbox-exec', ['-p', NO_UDP, this.#programs.xlink, ...args], {
      ...{ stdio: ['ignore', 'pipe', 'inherit'], env: { TMPDIR: this.#folder } },
    });
    killOnEnd(this.#t, program);
    const said: Said = { program, lines: [] };
    createInterface(program.stdout as NodeJS.ReadableStream).on('line', (l) =>
      said.lines.push(JSON.parse(l) as Record<string, unknown>),
    );
    return said;
  }

  #keyFile(name: string, secret: Uint8Array): string {
    const file = join(this.#folder, `${name}.key`);
    writeFileSync(file, secret, { mode: 0o600 });
    return file;
  }

  /** A host with this key, whose callers go to this socket. */
  async serve(secret: Uint8Array, name: string, to: string): Promise<void> {
    const files = ['--key', this.#keyFile(name, secret), '--allow', join(this.#folder, 'allow')];
    const { lines } = this.#xlink(['host', ...files, '--to', to, '--relay', this.relay]);
    await until(() => lines.some((l) => 'online' in l), `${name} on the relay`);
    const id = lines.find((l) => 'id' in l)?.['id'];
    if (id !== linkKeyOf(secret)) throw new Error('the library names this key in another way');
  }

  /** The phone's end of the link: a port for the client of the test. */
  async dial(
    secret: Uint8Array,
    host = this.host,
  ): Promise<{ port: number; failures: () => string[]; end: () => void }> {
    const args = ['--key', this.#keyFile(`phone-${linkKeyOf(secret).slice(0, 8)}`, secret), '--host', host];
    const { program, lines } = this.#xlink(['pipe', ...args, '--relay', this.relay, '--dial', this.relay]);
    await until(() => lines.some((l) => 'port' in l), 'the end of the phone');
    return {
      port: Number(lines.find((l) => 'port' in l)?.['port']),
      failures: () => lines.flatMap((l) => (typeof l['failed'] === 'string' ? [l['failed']] : [])),
      end: () => void program.kill('SIGKILL'),
    };
  }
}
