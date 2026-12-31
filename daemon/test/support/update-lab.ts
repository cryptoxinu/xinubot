import { type KeyObject, createHash, generateKeyPairSync, randomBytes, randomInt, sign } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type {
  Json,
  JsonObject,
  OwnerSigned,
  ReleaseEntry,
  UpdateSeen,
  UpdateState,
  UpdateStatus,
} from '@xinu/proto';
import { linkKeyOf, linkSecretOfCode } from '@xinu/proto/keys';
import { PROGRAMS, buildBundles } from '../../../tools/src/build.ts';
import { systemClock } from '../../src/clock.ts';
import { newestSchema } from '../../src/store/migrate.ts';
import { claimOf } from '../../src/update/provenance.ts';
import { type DaemonProcess, startDaemon } from './daemon-process.ts';
import type { FakeHelperOptions, FixtureMap, PermissionMap } from './fake-helper.ts';
import { DeskRefusal, FakeUpdateDesk } from './fake-update-desk.ts';
import { type FixtureWeb, startFixtureWeb } from './fixture-web.ts';
import { HOST_LINK, LinkWay, newLinkKey } from './link-way.ts';
import { GONE } from './on-end.ts';
import { ScriptedDevice, until } from './scripted-client.ts';
import { tempRoot } from './temp-store.ts';

export const REPOSITORY = 'example/xinubot';
const CHILD = join(import.meta.dirname, 'update-child.ts');
/**
 * Every Mac of these tests then has releases, which hold their start against what Xinu Host gives, where a build of this
 * tree lets it pass. `release.test.ts` does it always.
 */
const ALL_AS_RELEASE = process.env['XINU_UPDATE_AS_RELEASE'] === '1';

/** How often Xinu Host starts a new build before it lets it go. */
const STARTS = 2;

/** The only kind of key that a release lets approve. */
export const ENCLAVE = { approveKeyKind: 'enclave' } as const;

/** Longer than any step takes on a slow machine. What is not there by then does not come. */
const LIMIT_MS = 90_000;

/** A made-up build of Xinu Bot: which program it is, and what is wrong with it. */
export interface Build {
  version: string;
  main?: string;
  /** The runtime that lies beside `main` in a built app. */
  program?: string;
  args?: string[];
  /** `main` is `update-child.ts`, so it knows the internet of the test and can be updated too. */
  updates?: boolean;
  /** What macOS allows this build. */
  permissions?: PermissionMap;
}
export interface MadeUp {
  entry: ReleaseEntry;
  image: Buffer;
}

/** A place for releases that a key of the test signs. Nothing of it leaves this Mac. */
export class Shelf {
  readonly web: FixtureWeb;
  readonly ca: string;
  readonly #key: KeyObject;
  readonly pub: string;

  private constructor(web: FixtureWeb, folder: string) {
    this.web = web;
    this.ca = join(folder, 'authority.pem');
    writeFileSync(this.ca, web.ca);
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    this.#key = privateKey;
    this.pub = publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
  }
  static async open(t: TestContext): Promise<Shelf> {
    return new Shelf(await startFixtureWeb(t), dirname(tempRoot(t)));
  }

  /** Lays a release out as GitHub does: one private manifest and the versioned files. */
  put(version: string, change: { entry?: Partial<ReleaseEntry>; proof?: string } = {}): MadeUp {
    const image = randomBytes(200_000);
    const sha256 = createHash('sha256').update(image).digest('hex');
    const entry: ReleaseEntry = {
      ...{ bundleId: 'org.example.host', version, build: 7, commit: 'c0'.repeat(20), sha256 },
      ...{ size: image.length, minMacos: '26.0', notes: `What ${version} brings.` },
      ...change.entry,
    };
    this.lay(entry, image, change.proof);
    return { entry, image };
  }
  /** What the owner of this shelf signs for a release. `about`: for other bytes than those. */
  proof(entry: ReleaseEntry, about: Partial<ReleaseEntry> = {}): string {
    const { version, commit, sha256: digest } = { ...entry, ...about };
    const said = JSON.stringify(claimOf({ repository: REPOSITORY, version, commit, digest }));
    const signature = sign(null, Buffer.from(said), this.#key).toString('base64url');
    return JSON.stringify({ said, signature });
  }
  /** Lays these files there, whatever they are: also those of somebody who has broken in. */
  lay(entry: ReleaseEntry, image: Buffer, proof = this.proof(entry)): void {
    const { version } = entry;
    const at = `api.github.com/repos/${REPOSITORY}-updates/contents`;
    const files = {
      'release.json': JSON.stringify({ host: entry }),
      [`mac-v${version}/Xinu-Host.dmg.sigstore.json`]: proof,
      [`mac-v${version}/Xinu-Host.dmg.0`]: image,
    };
    for (const [name, body] of Object.entries(files))
      this.web.set(`${at}/${name}?ref=main`, (_, request) =>
        request.headers.authorization === 'Bearer fixture_reader_only' &&
        request.headers.accept === 'application/vnd.github.raw+json'
          ? { body }
          : { status: 401 },
      );
  }
  proofStatus(version: string, status: number): void {
    this.web.set(
      `api.github.com/repos/${REPOSITORY}-updates/contents/mac-v${version}/Xinu-Host.dmg.sigstore.json?ref=main`,
      { status },
    );
  }
  enable(root: string): void {
    mkdirSync(join(root, 'run'), { recursive: true, mode: 0o700 });
    writeFileSync(join(root, 'run', 'update-reader'), 'fixture_reader_only', { mode: 0o600 });
  }
  images(): number {
    return this.web.asked.filter((a) => a.path.includes('.dmg.0')).length;
  }
  /** For `update-child.ts`. */
  args(): string[] {
    return ['--web', String(this.web.port), '--ca', this.ca, '--proof', this.pub];
  }
}

/** The programs of a build, with `update-child.ts` for the daemon. */
const CHILD_PROGRAMS = [
  { entry: 'daemon/test/support/update-child.ts', out: 'xinud.mjs' },
  ...PROGRAMS.filter((p) => p.out !== 'xinud.mjs'),
];
let built: Promise<string> | null = null;
/** `update-child.ts` bundled as the daemon of a release, once for a file of tests. */
function releaseChild(): Promise<string> {
  built ??= (async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'xinu-release-'));
    process.once('exit', () => rmSync(outDir, GONE));
    await buildBundles({ kind: 'release', outDir, programs: CHILD_PROGRAMS });
    return join(outDir, 'xinud.mjs');
  })();
  return built;
}

interface MacOptions {
  root?: string;
  /** Its builds are releases. */
  release?: boolean;
  /** The daemon opens no port, as in a build with the link, and the phone comes in over that. */
  linked?: boolean;
}

type Asked = 'order' | 'verify' | 'install' | 'back' | 'forget' | 'again';

/** One Mac with one installation: its data folder, the build in its place, and what Xinu Host does with both. */
export class UpdateMac {
  readonly t: TestContext;
  readonly shelf: Shelf;
  readonly root: string;
  readonly phone: ScriptedDevice;
  secrets: Record<string, string> = {};
  backup: FakeHelperOptions['backup'];
  /** What Xinu Host remembers of the owner's rules. It does not lie in the data folder. */
  memory: FakeHelperOptions['memory'];
  /** The vault of Xinu Host, which outlives a start of the daemon. Without it each start has an empty one. */
  vault: FakeHelperOptions['vault'];
  /** What lies in the place of the app, and the builds that a release may turn out to be. */
  placed: Build = { version: '1.0.0' };
  previous: Build | null = null;
  /** The newer one, which is kept while the one before waits. */
  newer: Build | null = null;
  readonly builds = new Map<string, Build>();
  seen: UpdateSeen = { state: 'none', updater: true, repository: REPOSITORY };
  /** Every call that Xinu Host got for an update. */
  readonly calls: { method: string; params: Json }[] = [];
  /** What the helper answers in place of its yes. */
  refuses: Partial<Record<Asked, string>> = {};
  /** Whether macOS starts Xinu Host at login. */
  startsAtLogin = true;
  daemon!: DaemonProcess;
  /** Checks the word of the owner itself, whatever the daemon has checked before. */
  readonly desk: FakeUpdateDesk;
  readonly #release: boolean;
  readonly #linked: boolean;
  /** Where the phone calls: over the link the end of it that lies at the phone. */
  #at: { port: number; named?: string } | null = null;
  #way: LinkWay | null = null;
  #linkKey: string | null = null;
  /** What Xinu Host does once the daemon has ended. */
  #next: (() => void) | null = null;

  constructor(t: TestContext, shelf: Shelf, o: MacOptions = {}) {
    const root = o.root ?? tempRoot(t);
    this.t = t;
    this.shelf = shelf;
    this.root = root;
    this.#release = o.release ?? ALL_AS_RELEASE;
    this.#linked = o.linked ?? false;
    this.phone = new ScriptedDevice(
      {
        daemon: () => this.#at ?? { port: this.daemon.port },
        ...{ clock: systemClock, random: (below) => randomInt(below) },
      },
      'phone',
    );
    t.after(() => this.phone.close());
    this.desk = new FakeUpdateDesk({
      ...{ bundleId: 'org.example.host', macos: '27.0', staging: join(root, 'update', 'staging') },
      key: (keyId) => {
        const { approve, id } = this.phone;
        return approve?.keyId === keyId ? { pub: approve.publicKey, deviceId: id } : null;
      },
      ...{ version: () => this.placed.version, previous: () => this.previous?.version ?? null },
      ...{ now: () => systemClock.now(), startsAtLogin: () => this.startsAtLogin },
    });
  }

  /** The same Mac once more, as it lies there now: for one case of many. */
  copy(to: string): UpdateMac {
    const root = join(to, 'data');
    cpSync(this.root, root, { recursive: true });
    const m = new UpdateMac(this.t, this.shelf, { root, release: this.#release });
    const { placed, previous } = this;
    Object.assign(m, { secrets: { ...this.secrets }, placed, previous, seen: { ...this.seen } });
    for (const [k, v] of this.builds) m.builds.set(k, v);
    m.adopt(this.phone);
    m.desk.copyFrom(this.desk);
    return m;
  }
  adopt(phone: ScriptedDevice): void {
    const { sign: key, approve, id, epoch, daemonPub } = phone;
    Object.assign(this.phone, { sign: key, approve, id, epoch, daemonPub });
  }

  #fixtures(): FixtureMap {
    const on =
      (name: Asked, fn: (p: JsonObject) => void) =>
      async (params: Json): Promise<Json> => {
        this.calls.push({ method: name, params });
        const reason = this.refuses[name];
        if (reason !== undefined) return { error: 'bad_signature', details: { reason } };
        const { epoch } = await this.daemon.helper.call('daemon.status', {});
        this.desk.noteEpoch(epoch);
        try {
          fn(params as JsonObject);
        } catch (e) {
          if (!(e instanceof DeskRefusal)) throw e;
          return { error: e.code, details: { reason: e.reason } };
        }
        return { ok: true };
      };
    return {
      // A build that is the shipped program does not know the internet of the test, and is told of no place for releases.
      'system.update.state': () => ({
        ...this.seen,
        ...(this.desk.ordered === null ? {} : { ordered: this.desk.ordered }),
        ...(this.placed.main === undefined || this.placed.updates === true ? {} : { repository: '' }),
      }),
      'system.update.order': on('order', ({ authority, release, until }) =>
        this.desk.order(
          authority as unknown as OwnerSigned,
          release as unknown as ReleaseEntry,
          until as number | undefined,
        ),
      ),
      'system.update.verify': on('verify', ({ digest }) => {
        const to = this.desk.verify(digest as string);
        // From now on it speaks of this update, and no more of how the last one ended.
        const previous = this.previous?.version;
        this.#sees({
          ...{ state: 'staged', from: this.placed.version, to },
          ...(previous === undefined ? {} : { previous }),
        });
      }),
      'system.update.install': on('install', ({ digest }) => {
        const to = this.desk.install(digest as string);
        this.#next = () => {
          const next = this.builds.get(to) ?? { version: to };
          const { version: from } = this.placed;
          this.#sees({ state: 'watching', from, to, previous: from });
          [this.previous, this.placed] = [this.placed, next];
        };
        this.#end();
      }),
      'system.update.back': on('back', ({ authority }) => {
        if (this.desk.back(authority as unknown as OwnerSigned) === null) return;
        this.#next = () => {
          this.#sees({ state: 'none' });
          if (this.previous !== null) this.placed = this.previous;
          this.previous = null;
        };
        this.#end();
      }),
      'system.update.forget': on('forget', () => this.desk.forget()),
      'system.update.again': on('again', () => {
        this.#next = () => {
          const { from = '', to = '' } = this.seen;
          this.#sees({ state: 'rescue', from, to });
          [this.previous, this.placed] = [this.placed, this.newer ?? this.placed];
          this.newer = null;
        };
        this.#end();
      }),
    };
  }
  /** What it says from now on; what is not named here it no longer says. */
  #sees(now: Pick<UpdateSeen, 'state' | 'from' | 'to' | 'reason' | 'previous' | 'again'>): void {
    const { updater, repository } = this.seen;
    this.seen = { updater, repository, ...now };
  }
  /** The orderly end that Xinu Host asks for after its answer has gone out. */
  #end(): void {
    setImmediate(() => void this.daemon.helper.call('daemon.shutdown', {}).catch(() => undefined));
  }

  /** Starts what lies in the place of the app. */
  async start(env: NodeJS.ProcessEnv = {}, rescues = false): Promise<DaemonProcess> {
    const { version, main, program, args = [], permissions } = this.placed;
    this.daemon = await startDaemon(this.t, {
      ...{ data: this.root, args: rescues ? ['--rescue'] : [], release: this.#release },
      main: main ?? (this.#release ? await releaseChild() : CHILD),
      ...(program === undefined ? {} : { program }),
      ...(this.#linked ? { port: null } : {}),
      helper: {
        ...{ fixtures: this.#fixtures(), secrets: this.secrets, appVersion: version },
        ...(permissions === undefined ? {} : { permissions }),
        ...(this.memory === undefined ? {} : { memory: this.memory }),
        ...(this.vault === undefined ? {} : { vault: this.vault }),
        ...(this.backup === undefined ? {} : { backup: this.backup }),
      },
      env: {
        XINU_TEST_ARGS: JSON.stringify([...this.shelf.args(), ...args]),
        ...(this.#release ? {} : { NODE_COMPILE_CACHE: join(tempRoot(this.t), '..', 'compiled') }),
        ...env,
      },
    });
    this.#way?.follow();
    this.secrets = Object.fromEntries(this.daemon.helper.secrets);
    this.memory = this.daemon.helper.memory;
    return this.daemon;
  }
  /** Starts it as Xinu Host does after the fifth fall: it only says what is wrong. */
  async inRescue(): Promise<DaemonProcess> {
    const d = await this.start({}, true);
    await this.#working(d);
    return d;
  }
  /** Until it serves. */
  async up(env: NodeJS.ProcessEnv = {}): Promise<DaemonProcess> {
    const d = await this.start(env);
    await this.#working(d);
    return d;
  }
  async #working(d: DaemonProcess): Promise<void> {
    let over = false;
    void d.ended.then(() => (over = true));
    while (!d.lines().some((l) => l.includes('"step":"work"'))) {
      if (over) throw new Error(`it did not come up: ${d.lines().slice(-5).join('\n')}`);
      await sleep(20);
    }
    if (this.#linkKey !== null) await this.#admits(this.#linkKey);
  }
  async down(): Promise<void> {
    this.daemon.child.kill('SIGTERM');
    await this.over();
  }
  /** Until the daemon that runs has ended. One that does not is a fault, and says what it did. */
  async over(): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
    const { daemon } = this;
    const late = new AbortController();
    try {
      return await Promise.race([
        daemon.ended,
        sleep(LIMIT_MS, null, { signal: late.signal }).then(() => {
          throw new Error(`the daemon did not end:\n${daemon.lines().slice(-8).join('\n')}`);
        }),
      ]);
    } finally {
      late.abort();
    }
  }
  async pair(): Promise<void> {
    if (this.#linked) await this.#pairFar();
    else await this.phone.pair((await this.daemon.helper.call('daemon.pairing_begin', {})).qr, ENCLAVE);
    await this.phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });
  }

  /** With the key of the code first, and then with its own, which is all that the daemon ever hears of. */
  async #pairFar(): Promise<void> {
    const way = new LinkWay(this.t, this.root, () => this.daemon.helper);
    this.#way = way;
    const dial = async (key: string): Promise<void> => {
      await this.#admits(key);
      this.#at = { port: (await way.dial(key)).port, named: 'xinu' };
    };
    const mine = newLinkKey();
    const { code, qr } = await this.daemon.helper.call('daemon.pairing_begin', { link: HOST_LINK });
    await dial(linkKeyOf(linkSecretOfCode(Buffer.from(code, 'base64url'))));
    const { deviceId = '', daemonPub = '' } = (
      await this.phone.raw('POST', '/pair/complete', this.phone.claim(qr, { ...ENCLAVE, linkPub: mine }), {
        unsigned: true,
      })
    ).body as Record<string, string>;
    this.phone.daemonPub = daemonPub;
    await this.phone.raw('POST', '/pair/complete', this.phone.answerPairing(deviceId, true), {
      unsigned: true,
    });
    await dial(mine);
    this.#linkKey = mine;
    await this.phone.wait();
  }
  /** Until Xinu Host has the word of the daemon that whoever calls with this key gets through. */
  #admits(key: string): Promise<void> {
    return until(() => {
      const { admitted } = this.daemon.helper;
      return admitted?.code === key || admitted?.devices.includes(key) === true;
    }, 'the list with this key');
  }

  /**
   * What Xinu Host does when the daemon has ended by its word or by itself, and the watch over a new build. It starts a
   * daemon that has ended again, a few times. `env` is for the first of them.
   */
  async hostGoesOn(env: NodeJS.ProcessEnv = {}): Promise<void> {
    await this.takes();
    if (this.seen.state !== 'watching') return void (await this.up(env));
    for (let n = 0; n < STARTS; n += 1) {
      const d = await this.start(n === 0 ? env : {});
      if (await this.#isGood(d)) {
        this.good();
        return;
      }
      d.child.kill('SIGKILL');
      await d.ended;
    }
    await this.returns();
  }
  /** The daemon has ended by its word, and what it asked for lies in the place of the app. Nothing is started yet. */
  async takes(): Promise<void> {
    await this.over();
    this.#next?.();
    this.#next = null;
  }
  /** The watch of Xinu Host is content with the build that runs. */
  good(): void {
    const { from, to } = this.seen;
    const previous = this.previous?.version;
    this.#sees({
      state: 'good',
      ...(from === undefined ? {} : { from }),
      ...(to === undefined ? {} : { to }),
      ...(previous === undefined ? {} : { previous }),
    });
  }
  /** Somebody installs a build at the Mac in the middle of an update, and that one stays. */
  byHand(build: Build): void {
    const { from = '', to = '' } = this.seen;
    [this.placed, this.previous] = [build, null];
    this.#sees({ state: 'none', from, to, reason: 'by_hand' });
  }
  /** The build before comes back, as the new one did not come up or fell again and again after it was good. */
  async returns(): Promise<void> {
    const { from = '', to = '' } = this.seen;
    if (this.previous !== null) [this.newer, this.placed] = [this.placed, this.previous];
    this.previous = null;
    this.#sees({ state: 'returned', from, to, reason: 'not_good', again: to });
    await this.up();
  }
  /** As the watch of Xinu Host judges it: it serves, and its row `update` is well, which takes the time of its trial. */
  async #isGood(d: DaemonProcess): Promise<boolean> {
    let over = false;
    void d.ended.then(() => (over = true));
    while (!over) {
      const said = await Promise.race([
        d.helper.call('daemon.status', {}).catch(() => null),
        d.ended.then(() => null),
      ]);
      const row = said?.components?.find((c) => c.component === 'update');
      if (row?.state === 'failed') return false;
      if (said?.serving === true && row?.state === 'ok') return true;
      await sleep(30);
    }
    return false;
  }

  status(): Promise<UpdateStatus> {
    return this.phone.call('GET', '/update') as unknown as Promise<UpdateStatus>;
  }
  /** The page is open until the release is there. */
  async offered(version: string): Promise<UpdateStatus> {
    return this.#until(async () => {
      const s = await this.status();
      return s.available?.version === version ? s : null;
    }, `the offer of ${version}`);
  }
  looked(): Promise<UpdateStatus> {
    return this.#until(async () => {
      const s = await this.status();
      return s.checkedAt === undefined ? null : s;
    }, 'a look');
  }
  /** Until the last file of an update that has ended is gone. */
  settled(): Promise<true> {
    return this.#gone('journal');
  }
  settledBack(): Promise<true> {
    return this.#gone('back');
  }
  #gone(name: string): Promise<true> {
    const path = join(this.root, 'update', `${name}.json`);
    return this.#until(() => Promise.resolve(existsSync(path) ? null : true), `end of ${name}`);
  }
  async rests(...states: UpdateState['state'][]): Promise<UpdateStatus> {
    return this.#until(async () => {
      const s = await this.status();
      return s.state !== undefined && states.includes(s.state.state) ? s : null;
    }, states.join(' or '));
  }
  async #until<T>(ask: () => Promise<T | null>, what: string): Promise<T> {
    const limit = performance.now() + LIMIT_MS;
    for (;;) {
      const got = await ask();
      if (got !== null) return got;
      if (performance.now() > limit)
        throw new Error(
          `no ${what}: ${JSON.stringify(await this.status())}\n${this.daemon.lines().slice(-8).join('\n')}`,
        );
      await sleep(50);
    }
  }
  signed(r: Pick<ReleaseEntry, 'version' | 'commit' | 'sha256'>, change: JsonObject = {}): JsonObject {
    const { version, commit, sha256: digest } = r;
    return this.phone.own({ kind: 'release', version, commit, digest, ...change }) as unknown as JsonObject;
  }
  sign(r: Pick<ReleaseEntry, 'version' | 'commit' | 'sha256'>, change: JsonObject = {}): Promise<JsonObject> {
    return this.phone.change('POST', '/update/start', { authority: this.signed(r, change) });
  }
  goBack(p: { version: string; dataFrom?: number }): Promise<JsonObject> {
    const { version, dataFrom } = p;
    const body = { kind: 'rollback', version, ...(dataFrom === undefined ? {} : { dataFrom }) } as const;
    return this.phone.change('POST', '/update/back', {
      authority: this.phone.own(body) as unknown as JsonObject,
    });
  }

  /** The state of the row by which Xinu Host judges the build that runs. */
  async row(): Promise<string | undefined> {
    const { components } = await this.daemon.helper.call('daemon.status', {});
    return components?.find((c) => c.component === 'update')?.state;
  }
  rowIs(state: string): Promise<true> {
    return this.#until(async () => ((await this.row()) === state ? true : null), `row ${state}`);
  }
  /** The owner writes this, and it lies in the data. */
  async write(text: string): Promise<string> {
    const { thread } = await this.phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });
    return (await this.phone.send((thread as { id: string }).id, text))['messageId'] as string;
  }
  /** The owner takes it out of everything with a signature, and it is done. */
  async purge(ref: string): Promise<void> {
    const authority = this.phone.own({ kind: 'purge', refs: [ref] }) as unknown as JsonObject;
    await this.phone.change('POST', '/memory/purge', { refs: [ref], authority });
    await this.purged();
  }
  purged(): Promise<string> {
    return this.#until(async () => (await this.told('purge_done')) || null, 'end of the purge');
  }

  /** Reads the database while no daemon has it. */
  rows(sql: string): string[] {
    const db = new DatabaseSync(join(this.root, 'xinu.db'), { readOnly: true });
    try {
      return db
        .prepare(sql)
        .all()
        .map((r) => Object.values(r).join(' '));
    } finally {
      db.close();
    }
  }
  /** Writes into the database while no daemon has it. */
  change(sql: string, ...values: (string | number | null)[]): void {
    const db = new DatabaseSync(join(this.root, 'xinu.db'));
    try {
      db.prepare(sql).run(...values);
    } finally {
      db.close();
    }
  }
  /** What the phone shows under this code now. */
  async told(code: string): Promise<string> {
    const { cards } = await this.phone.snapshot();
    return cards
      .map((c) => JSON.stringify(c.body))
      .filter((b) => b.includes(`"${code}"`))
      .join('\n');
  }
  /** Until the list of who may come in when nothing else can be read has this phone. */
  known(): Promise<true> {
    const path = join(this.root, 'run', 'door.json');
    return this.#until(
      () => Promise.resolve((existsSync(path) && readFileSync(path, 'utf8').includes(this.phone.id)) || null),
      'list with this phone',
    );
  }
  /** What the owner was told under this code, read while no daemon runs; empty when nothing was. */
  notice(code: string): string {
    return this.rows("SELECT body FROM cards WHERE kind = 'notice'")
      .filter((b) => (JSON.parse(b) as { code: string }).code === code)
      .join('\n');
  }
  /** What an update has left in the data folder. */
  left(): string[] {
    const names = (path: string): string[] => (existsSync(path) ? readdirSync(path) : []);
    return [
      ...names(join(this.root, 'update')).map((n) => `update/${n}`),
      ...names(join(this.root, 'previous')).map((n) => `previous/${n}`),
    ].sort();
  }
}

/** A build whose database has one more table than the one of this tree, or `tables` more. It is bundled once for a file of tests. */
export async function newerSchema(
  t: TestContext,
  version: string,
  o: { sick?: boolean; release?: boolean; updates?: boolean; tables?: number } = {},
): Promise<Build> {
  const { sick = false, release = ALL_AS_RELEASE, updates = false, tables = 1 } = o;
  const outDir = join(dirname(tempRoot(t)), 'newer');
  mkdirSync(outDir);
  const programs = updates ? CHILD_PROGRAMS : PROGRAMS;
  await buildBundles({ kind: release ? 'release' : 'development', outDir, programs });
  const migrations = join(outDir, 'migrations');
  for (let n = 1; n <= tables; n += 1) {
    const [next, name] = [String(newestSchema() + n).padStart(4, '0'), n === 1 ? 'planted' : `planted_${n}`];
    writeFileSync(
      join(migrations, `${next}_${name}.sql`),
      `CREATE TABLE ${name} (id TEXT PRIMARY KEY) STRICT;\n`,
    );
  }
  if (updates) return { version, main: join(outDir, 'xinud.mjs'), updates };
  if (!sick) {
    // The program as it is shipped, with a trial that a test can wait for.
    const main = join(outDir, 'xinud.mjs');
    const text = readFileSync(main, 'utf8');
    const short = text.replace(/\bTRIAL_MS = [^;,]+/, 'TRIAL_MS = 1500');
    if (short === text) throw new Error('the bundle has no TRIAL_MS');
    writeFileSync(main, short);
    return { version, main };
  }
  // It migrates, and then it falls.
  const main = join(outDir, 'sick.mjs');
  writeFileSync(
    main,
    `const write = process.stderr.write.bind(process.stderr);
process.stderr.write = (text) => {
  if (String(text).includes('"step":"store"')) process.exit(9);
  return write(text);
};
await import('./xinud.mjs');
`,
  );
  return { version, main };
}
