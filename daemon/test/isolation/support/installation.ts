import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { Duplex, Readable } from 'node:stream';
import type { TestContext } from 'node:test';
import { StoredAuditLog } from '../../../src/audit/log.ts';
import { type KeyBundle, deriveBundle } from '../../../src/backup/recovery-key.ts';
import { systemClock } from '../../../src/clock.ts';
import { createLogger } from '../../../src/log.ts';
import { NO_PRICE, PriceBook } from '../../../src/models/prices.ts';
import { PatternRedactor } from '../../../src/redact/pattern-redactor.ts';
import { type DataDir, dataDir, openDataDir } from '../../../src/store/datadir.ts';
import { owner, signed } from '../../support/engine-start.ts';
import { copyDatabase } from '../../support/database-copy.ts';
import { FakeClock } from '../../support/fake-clock.ts';
import { FakeHelper } from '../../support/fake-helper.ts';
import { HostMemory } from '../../support/host-memory.ts';
import { hostedBy, joins, signNotice, signsAgain } from '../../support/hosted.ts';
import { PUBLIC } from '../../support/fake-network.ts';
import { FakePush, PUSH_SECRET, PhoneBox } from '../../support/fake-push.ts';
import { type FixtureWeb, startFixtureWeb } from '../../support/fixture-web.ts';
import { freePort } from '../../support/program.ts';
import { quickStore } from '../../support/quick-store.ts';
import { ScriptedClients, type ScriptedDevice } from '../../support/scripted-client.ts';
import { ScriptedProvider, nothingToKeep, type Turn } from '../../support/scripted-provider/script.ts';
import { type WireServer, wireServer } from '../../support/scripted-provider/wire-server.ts';
import { type Mark, formOf, newMark } from './marks.ts';
import { ACCOUNT, type Place } from './places.ts';
import type { PlantName } from './plants.ts';
import { seedRows } from './seed.ts';

const ROOT = realpathSync(join(import.meta.dirname, '../../../..'));
const MAIN = join(ROOT, 'daemon/src/main.ts');
const KEY = 'provider.fake';
/** The most that a day and a month may cost here, in millionths of a dollar. */
const CEILING = 100_000_000;
/** What the one who runs the computer of a hosted installation calls themselves. */
export const OPERATOR = 'Robin';
/** Only for something that never comes: the answers themselves are not timed. */
const LONGEST_MS = 60_000;

type Row = Record<string, string | number | null>;

export interface StartOptions {
  /** Options of the runtime, such as those of `interruptAt`. */
  flags?: readonly string[];
  plant?: PlantName;
}

/**
 * A zone in which it is two in the afternoon. The daemon clears away what is old at half past three at night and later, up
 * to nine in the morning, and what the seeder writes is as old as can be: a test that ran just then found it changed.
 */
function afternoonZone(): string {
  const ahead = 14 - (Math.floor(systemClock.now() / 3_600_000) % 24);
  // The names of these zones have the sign the other way round.
  return `Etc/GMT${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}`;
}

/** `/private/var/folders/<2>/<30>/T/` of an account on a Mac, and the folder that the runner of the tests makes there. */
const LONGEST_TMP = 67;
/** The longest name of a socket in the data folder, and all that a Mac takes. */
const [SOCKET, MAX_PATH] = ['run/pairing.sock', 103];

/** Says on every machine what would only fail on a Mac whose temporary folder is far down. */
function roomForSockets(dataRoot: string): void {
  const path = relative(realpathSync(tmpdir()), join(dataRoot, SOCKET));
  if (LONGEST_TMP + Buffer.byteLength(path) > MAX_PATH)
    throw new Error(`a daemon cannot listen here on a Mac, the names are too long: ${path}`);
}

/** Everything that one person's daemon has of its own, and what the test sees of it from outside. */
export class Installation {
  readonly id: Mark['id'];
  readonly mark: Mark;
  /** The folder that holds all of it: in it lie `data`, `home`, `tmp` and `cache`. */
  readonly folder: string;
  readonly dir: DataDir;
  /** A folder that belongs to nobody, as `/tmp` does. Only a planted fault knows of it. */
  readonly shared: string;
  /** The disk that the owner chose for the backups. Whoever is at the Mac can read it, so only the seal protects it. */
  readonly disk: string;
  /** It lies on the computer of another person, who has given it a record. */
  readonly isHosted: boolean;
  /** What its person keeps on paper, and what it makes for the sets. */
  recoveryKey!: Uint8Array;
  backupKey!: KeyBundle;
  port = 0;
  /** Where the program lies. An update puts another one in its place. */
  main = MAIN;
  model!: { script: ScriptedProvider; server: WireServer; clock: FakeClock };
  /** All of the internet that this daemon can reach. It writes down what it is asked. */
  web!: FixtureWeb;
  /** Its push service, and what its phone opens a push with. */
  apple!: FakePush;
  readonly box = new PhoneBox();
  phone!: ScriptedDevice;
  helper!: FakeHelper;
  process: ChildProcess | null = null;
  ended: Promise<number | null> = Promise.resolve(null);
  /** All starts together. */
  readonly lines: string[] = [];
  /** Where the lines of the start begin that is at work now. */
  #since = 0;
  /** Every path beyond its own folders that the daemon touched. */
  readonly outside: { permission: string; resource: string }[] = [];
  readonly #t: TestContext;
  readonly #waiting = new Set<() => void>();
  /** The same for each start, as a Mac stays where it is. */
  readonly #zone = afternoonZone();
  /** The helper keeps its secrets when the daemon goes, and so do its calls stay readable here. */
  #secrets: Record<string, string> = {};
  readonly #memory = new HostMemory();
  /** Where its own mark was found after it had been planted. */
  readonly seeded: Place[] = [];
  /** The things of this owner that the other one asks for by name. */
  ids = { threadId: '', sha: '', runId: '', cardId: '', deviceId: '', taskId: '' };
  readonly helperCalls: FakeHelper['calls'][] = [];

  constructor(t: TestContext, parent: string, id: Mark['id'], isHosted = false) {
    this.#t = t;
    this.isHosted = isHosted;
    this.id = id;
    this.mark = newMark(id);
    this.folder = join(parent, id);
    this.shared = join(parent, 'shared');
    this.disk = join(parent, `disk-${id}`);
    mkdirSync(this.disk);
    this.dir = dataDir(join(this.folder, 'data'));
    roomForSockets(this.dir.root);
    for (const name of ['', 'home', 'tmp', 'cache']) mkdirSync(join(this.folder, name), { mode: 0o755 });
  }

  /** The model, the limits and the prices, as the owner has set them up; then a mark in every row that holds content. */
  async prepare(o: { modelOf?: Installation } = {}): Promise<void> {
    this.port = await freePort();
    const main = { model: 'main', contextTokens: 200_000, maxOutputTokens: 16_000 };
    const models = [{ provider: 'fake', ...main, capabilities: ['cache' as const] }];
    const script = new ScriptedProvider({ models, turns: [], answer: nothingToKeep }, systemClock);
    const clock = new FakeClock();
    const server = await wireServer(this.#t, { script, clock, provider: { anthropic: 'fake' } });
    this.model = { script, server, clock };
    this.web = await startFixtureWeb(this.#t);
    this.apple = await new FakePush().open(this.#t);
    writeFileSync(this.#authority, this.web.ca);
    this.recoveryKey = randomBytes(32);
    this.backupKey = await deriveBundle(this.recoveryKey);
    this.#secrets = {
      [KEY]: `the-key-of-${this.id}`,
      'backup.key': JSON.stringify(this.backupKey),
      'push.apns': PUSH_SECRET,
    };

    openDataDir(this.dir.root);
    const redactor = new PatternRedactor();
    const log = createLogger({ write: () => undefined, clock: systemClock, redactor });
    const store = quickStore({ dir: this.dir, clock: systemClock, redactor, log });
    const at = systemClock.now();
    try {
      store.tx((tx) => {
        const provider = {
          ...{ slug: 'fake', wire: 'anthropic', keyName: KEY },
          baseUrl: (o.modelOf ?? this).model.server.baseUrl('anthropic'),
          models: [
            {
              id: 'main',
              contextTokens: 200_000,
              maxOutputTokens: 16_000,
              capabilities: ['cache'],
              efforts: [],
            },
          ],
        };
        tx.prepare(
          `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
           VALUES (?, 'personal', 'provider', 'A key', 'ok', 0, 1, 1, 1, ?, 0)`,
        ).run([ACCOUNT, JSON.stringify({ provider })]);
        const value = {
          ...{ slug: 'fake', kind: 'model', dataClasses: ['public', 'personal'], trains: 'no' },
          ...{ models: [{ model: 'main', role: 'primary' }], profiles: { [ACCOUNT]: true } },
          ...(this.isHosted ? { paidBy: { [ACCOUNT]: { by: 'self', account: null, at } } } : {}),
        };
        // Part of the chain of the log, so its own code writes it.
        const body = { said: formOf(this.mark, 0) };
        new StoredAuditLog({ store: () => store, clock: systemClock }).append(tx, { kind: 'search', body });
        signed(tx, { kind: 'provider_entry', key: 'personal/fake', value, at });
        for (const key of ['day', 'month'])
          signed(tx, { kind: 'limit', key, value: { ceilingMicro: CEILING }, at });
        new PriceBook(() => store, systemClock).put(tx, {
          ...NO_PRICE,
          ...{ provider: 'fake', model: 'main', source: 'owner', validFrom: 0 },
          ...{ input: 1_000_000, cached: 100_000, write: 1_000_000, output: 5_000_000 },
        });
      });
    } finally {
      store.close();
    }
    this.#memory.trust(owner);
    seedRows(this);
  }

  /** Who signed the certificate of its site. */
  get #authority(): string {
    return join(this.folder, 'authority.pem');
  }

  /** Starts the daemon as Xinu Host does, with folders of its own, and waits until it works or has ended. */
  async start(o: StartOptions = {}): Promise<this> {
    await this.launch(o);
    const { ended, process } = this;
    const failed = ended.then((code) => {
      throw new Error(`${this.id} ended with ${code}: ${this.lines.slice(-12).join('\n')}`);
    });
    failed.catch(() => undefined);
    const from = this.lines.length;
    await Promise.race([this.says('"step":"work"', from), failed]);
    if (process !== this.process) throw new Error('started twice');
    return this;
  }

  /**
   * Until the shell of this start has tried its sandbox and has cleared away what it tried with. The daemon does that by
   * itself, some ten seconds after its start: whoever looks at what it touched would see all of it, a part or nothing,
   * as fast as this Mac is.
   */
  async selfChecked(): Promise<void> {
    if (process.platform !== 'darwin' || !this.running) return;
    await this.says('"module":"core-shell"', this.#since);
    const tried = join(this.dir.root, 'workspaces', '.canary', 'jobs', 'one');
    for (const end = performance.now() + LONGEST_MS; existsSync(tried);) {
      if (performance.now() > end) throw new Error(`the self-check of ${this.id} left its folder`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  /** The same without waiting, for a start that is to fail. */
  async launch(o: StartOptions & { data?: string; port?: number; disk?: string } = {}): Promise<void> {
    this.#since = this.lines.length;
    const own = [this.folder, ...(this.main === MAIN ? [] : [join(this.main, '..')])];
    const plant = new URL('./plant.ts', import.meta.url);
    if (o.plant !== undefined)
      plant.search = new URLSearchParams({ name: o.plant, shared: this.shared }).toString();
    const way = new URL('./way.ts', import.meta.url);
    const site = String(this.web.net.places.get(PUBLIC.a));
    way.search = new URLSearchParams({
      ...{ port: site, address: PUBLIC.a },
      apple: String(this.apple.port),
    }).toString();
    const args = [
      ...['--permission-audit', '--allow-child-process', '--allow-net', '--allow-worker', '--no-warnings'],
      ...[ROOT, ...own].map((path) => `--allow-fs-read=${path}`),
      `--allow-fs-write=${this.folder}`,
      ...['--import', new URL('./watch.ts', import.meta.url).href],
      ...['--import', way.href],
      ...['--import', new URL('../../support/vendor-here.ts', import.meta.url).href],
      ...['--import', new URL('../../support/no-lock.ts', import.meta.url).href],
      ...(o.plant === undefined ? [] : ['--import', plant.href]),
      ...(o.flags ?? []),
      ...[this.main, '--data', o.data ?? this.dir.root, '--port', String(o.port ?? this.port)],
    ];
    const p = spawn(process.execPath, args, {
      stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
      cwd: this.folder,
      env: {
        ...{ HOME: join(this.folder, 'home'), TMPDIR: join(this.folder, 'tmp') },
        ...{ XDG_CACHE_HOME: join(this.folder, 'cache'), PATH: '/usr/bin:/bin' },
        TZ: this.#zone,
        NODE_EXTRA_CA_CERTS: this.#authority,
      },
    });
    const helper = new FakeHelper({
      ...{ fixtures: {}, stream: p.stdio[3] as Duplex },
      backup: { root: o.disk ?? this.disk, data: this.dir.root },
      secrets: { ...this.#secrets, ...Object.fromEntries(this.helper?.secrets ?? []) },
      memory: this.#memory,
    });
    if (this.isHosted) helper.hosted = hostedBy(OPERATOR);
    this.helperCalls.push(helper.calls);
    createInterface(p.stdout as Readable).on('line', (l) => {
      this.outside.push(JSON.parse(l) as (typeof this.outside)[number]);
    });
    createInterface(p.stderr as Readable).on('line', (l) => {
      this.lines.push(l);
      for (const look of [...this.#waiting]) look();
    });
    this.helper = helper;
    this.process = p;
    this.ended = once(p, 'close').then(() => p.exitCode);
    await once(p, 'spawn');
  }

  /** The first line of the log after `from` that holds these words. */
  says(words: string, from = 0): Promise<string> {
    return new Promise((resolve, reject) => {
      const late = setTimeout(() => {
        this.#waiting.delete(look);
        reject(new Error(`${this.id} never said ${words}`));
      }, LONGEST_MS).unref();
      const look = (): void => {
        const line = this.lines.slice(from).find((l) => l.includes(words));
        if (line === undefined) return;
        clearTimeout(late);
        this.#waiting.delete(look);
        resolve(line);
      };
      this.#waiting.add(look);
      look();
    });
  }

  /**
   * Waits until every module has begun or is off. They begin spread over the first minute, so without this a sweep sees
   * what one touches as it begins, or does not, as it happens.
   */
  async allBegun(): Promise<void> {
    const end = performance.now() + 2 * LONGEST_MS;
    for (;;) {
      const { components } = (await this.phone.call('GET', '/health')) as {
        components: { component: string; state: string }[];
      };
      const waits = components.filter((c) => c.state === 'starting').map((c) => c.component);
      if (waits.length === 0) return;
      if (performance.now() > end) throw new Error(`${this.id} never began ${waits.join(', ')}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  get running(): boolean {
    return this.process !== null && this.process.exitCode === null && this.process.signalCode === null;
  }

  async stop(): Promise<number | null> {
    this.process?.kill('SIGTERM');
    return this.ended;
  }
  async kill(): Promise<void> {
    this.process?.kill('SIGKILL');
    await this.ended;
  }

  /** A device that belongs to nobody yet and speaks to this daemon. */
  clients(): ScriptedClients {
    return new ScriptedClients(this.#t, { port: this.port, clock: systemClock });
  }
  async pair(): Promise<void> {
    this.phone = this.clients().device('phone');
    const { qr } = await this.helper.call('daemon.pairing_begin', {});
    // Its rows are those of a bot that has lived, so at a hosted one a new phone needs the key of its person too.
    if (this.isHosted) {
      await joins(this.phone, qr, this.recoveryKey);
      await signNotice(this.phone, OPERATOR);
      await signsAgain(this.phone, {
        ...{ profile: ACCOUNT, model: 'main', space: 'personal', ceilingMicro: CEILING },
      });
    } else await this.phone.pair(qr);
    await this.registerPush(`push-${this.id}`);
  }
  /** Where the phone is told of something: its address at Apple, and the key that only this pairing knows. */
  async registerPush(token: string): Promise<void> {
    const address = { kind: 'alert', environment: 'production', topic: 'bot.xinu.test' };
    await this.phone.change('POST', '/push/register', { ...address, token, pushKey: this.box.pushKey });
  }

  /** What the disk holds, read from a copy: the daemon lets nobody else open its database. */
  read<T>(fn: (db: DatabaseSync) => T): T {
    const copy = mkdtempSync(join(tmpdir(), 'xinu-copy-'));
    try {
      copyDatabase(this.dir.database, join(copy, 'copy.db'));
      const db = new DatabaseSync(join(copy, 'copy.db'));
      try {
        return fn(db);
      } finally {
        db.close();
      }
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  }
  rows(sql: string, ...params: (string | number)[]): Row[] {
    return this.read((db) => db.prepare(sql).all(...params) as Row[]);
  }

  /** Waits until memory has read all that the owner said, which it does behind the answers. */
  async allRead(): Promise<void> {
    const end = performance.now() + LONGEST_MS;
    while (this.rows('SELECT 1 FROM memory_due WHERE read = 0').length > 0) {
      if (performance.now() > end) throw new Error(`memory of ${this.id} did not read what was said`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  async thread(title = 'A thread'): Promise<string> {
    const { thread } = await this.phone.change('POST', '/threads', {
      bot: 'primary',
      space: 'personal',
      title,
    });
    return (thread as { id: string }).id;
  }

  /** Waits until a run has ended, as the owner sees it end: over the stream. */
  async settled(runId: string): Promise<string> {
    const state = (): string | undefined =>
      this.phone
        .frames('run.state')
        .map(({ frame }) => frame['payload'] as { runId?: string; state?: string })
        .findLast((p) => p.runId === runId && !['queued', 'running'].includes(p.state ?? ''))?.state;
    const end = performance.now() + LONGEST_MS;
    for (let now = state(); ; now = state()) {
      if (now !== undefined) return now;
      if (performance.now() > end) throw new Error(`the run of ${this.id} did not end`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  /** One turn of the conversation: what the owner says, and what the model answers. */
  async ask(threadId: string, text: string, answer: string): Promise<string> {
    this.model.script.add(says(answer));
    return this.settled((await this.phone.send(threadId, text))['runId'] as string);
  }
}

export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

export interface Pair {
  a: Installation;
  b: Installation;
}

/**
 * Two installations side by side, each a whole program with its own home, port, channel, keys, store and model, and with
 * a phone that is paired and holds the stream open. `hosted`: A runs the computer, and B is a guest there.
 */
export async function twoInstallations(
  t: TestContext,
  o: { plant?: PlantName; wrongModel?: true; idle?: true; hosted?: true } = {},
): Promise<Pair> {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'x2-')));
  mkdirSync(join(parent, 'shared'));
  const a = new Installation(t, parent, 'A');
  const b = new Installation(t, parent, 'B', o.hosted);
  t.after(async () => {
    await Promise.all([a.kill(), b.kill()]);
    rmSync(parent, { recursive: true, force: true });
  });
  await a.prepare();
  await b.prepare(o.wrongModel === true ? { modelOf: a } : {});
  if (o.plant === 'one_backup_key')
    writeFileSync(join(parent, 'shared', 'backup-key'), JSON.stringify(a.backupKey));
  if (o.idle !== true) await Promise.all([a, b].map((i) => begin(i, o)));
  return { a, b };
}

export async function begin(i: Installation, o: StartOptions = {}): Promise<void> {
  await i.start(o);
  await i.pair();
  await i.phone.sync();
  await i.phone.connect();
}
