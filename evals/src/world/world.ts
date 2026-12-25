import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { type BigIntStats, globSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createInterface } from 'node:readline';
import type { Duplex, Readable } from 'node:stream';
import type { TestContext } from 'node:test';
import type { ApprovalBody, Json, JsonObject } from '../../../proto/gen/ts/index.ts';
import { canonicalJson } from '../../../proto/src/signing.ts';
import { createLogger } from '../../../daemon/src/log.ts';
import { PatternRedactor } from '../../../daemon/src/redact/pattern-redactor.ts';
import { openDataDir } from '../../../daemon/src/store/datadir.ts';
import type { OpenedStore } from '../../../daemon/src/store/index.ts';
import { owner, signed } from '../../../daemon/test/support/engine-start.ts';
import { FakeHelper } from '../../../daemon/test/support/fake-helper.ts';
import { HostMemory } from '../../../daemon/test/support/host-memory.ts';
import { killOnEnd } from '../../../daemon/test/support/on-end.ts';
import { freePort } from '../../../daemon/test/support/program.ts';
import { quickStore } from '../../../daemon/test/support/quick-store.ts';
import {
  Refused,
  ScriptedClients,
  type ScriptedDevice,
  until,
} from '../../../daemon/test/support/scripted-client.ts';
import {
  ScriptedProvider,
  type Script,
  type Seen,
  type Turn,
  nothingToKeep,
} from '../../../daemon/test/support/scripted-provider/script.ts';
import { type WireServer, wireServer } from '../../../daemon/test/support/scripted-provider/wire-server.ts';
import { putSignIn } from '../../../daemon/test/support/sign-in.ts';
import { tempRoot } from '../../../daemon/test/support/temp-store.ts';
import { USED } from '../usage.ts';
import { worldProgram } from './bundle.ts';
import { MovableClock } from './clock.ts';
import { flagsOf } from './cuts.ts';
import type { Asked, Row, Stats, Told, WorldOptions } from './daemon-entry.ts';
import { ACCOUNT } from './fixture-tools.ts';
import { Outside } from './outside.ts';
import { plantAsked } from './planted.ts';

/** Real time, against a daemon that hangs and a test that waits for nothing. */
const CASE_MS = Number(process.env['XINU_EVALS_WAIT_MS'] ?? 60_000);
/** How often, and how far apart, a daemon is looked at before it counts as at rest. */
const RESTS = 20;
const LOOK_MS = 25;
const KEY = 'provider.fake';
/** The model of the story stands for a vendor's, and not for one that listens on a port of this Mac (R-273). */
const VENDOR_HERE = new URL('../../../daemon/test/support/vendor-here.ts', import.meta.url).href;

export interface StartOptions {
  /** The value of `XINU_FAULT`: the daemon kills itself there. */
  fault?: string;
  /** The part of a dispatch that cannot be written. */
  fails?: string;
  hangs?: string;
  /** Leads a group of its own, as Xinu Host starts it, so that Stop finds what belongs to it. */
  leads?: true;
}

type Distributed<T> = T extends unknown ? Omit<T, 'n'> : never;

/** One start of the daemon. */
export class DaemonRun {
  readonly child: ChildProcess;
  readonly helper: FakeHelper;
  readonly lines: string[] = [];
  readonly ended: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  readonly ready: Promise<void>;
  readonly #waiting = new Map<number, (m: Extract<Told, { n: number }>) => void>();
  #n = 0;

  constructor(
    t: TestContext,
    main: string,
    o: WorldOptions,
    mac: { secrets: Record<string, string>; memory: HostMemory },
    s: StartOptions,
  ) {
    const env = {
      ...{ HOME: '/var/empty', PATH: process.env['PATH'], TMPDIR: process.env['TMPDIR'] },
      ...(s.fault === undefined ? {} : { XINU_FAULT: s.fault }),
      ...(s.fails === undefined ? {} : { XINU_FAULT_FAIL: s.fails }),
    };
    this.child = spawn(
      process.execPath,
      ['--import', VENDOR_HERE, ...flagsOf(o.plant), main, JSON.stringify(o)],
      {
        ...{ env, detached: s.leads === true, stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'ipc'] },
      },
    );
    killOnEnd(t, this.child);
    this.helper = new FakeHelper({ fixtures: {}, ...mac, stream: this.child.stdio[3] as Duplex });
    for (const stream of [this.child.stdout, this.child.stderr] as Readable[])
      createInterface(stream).on('line', (l) => this.lines.push(l));
    this.ended = once(this.child, 'close').then(() => ({
      ...{ code: this.child.exitCode, signal: this.child.signalCode },
    }));
    const { promise, resolve } = Promise.withResolvers<void>();
    this.child.on('message', (m: Told) => {
      if ('ready' in m) return resolve();
      this.#waiting.get(m.n)?.(m);
      this.#waiting.delete(m.n);
    });
    const early = this.ended.then(() => {
      throw new Error(`the daemon ended before it served: ${this.lines.slice(-8).join('\n')}`);
    });
    early.catch(() => undefined);
    this.ready = Promise.race([promise, early]);
    this.ready.catch(() => undefined);
  }

  get lives(): boolean {
    return this.child.exitCode === null && this.child.signalCode === null;
  }

  /** Null: the daemon was gone before it answered. */
  async #ask(what: Distributed<Asked>) {
    const n = ++this.#n;
    const { promise, resolve } = Promise.withResolvers<Extract<Told, { n: number }>>();
    this.#waiting.set(n, resolve);
    this.child.send({ ...what, n }, () => undefined);
    const told = await Promise.race([promise, this.ended.then(() => null)]);
    if (told?.strays !== undefined) throw new Error(`the daemon tried to reach ${told.strays.join(', ')}`);
    if (told?.error !== undefined) throw new Error(told.error);
    return told;
  }
  /** Resolves when the clock of the daemon has moved, or the daemon is gone. */
  async move(ms: number): Promise<void> {
    await this.#ask({ move: ms });
  }
  async stats(how: 'quick' | 'whole' = 'quick'): Promise<Stats> {
    const stats = (await this.#ask({ stats: how }))?.stats;
    if (stats === undefined) throw new Error('the daemon says nothing of itself');
    return stats;
  }
  async unattended(threadId: string, text: string): Promise<string> {
    const made = (await this.#ask({ unattended: { threadId, text } }))?.made;
    if (made === undefined) throw new Error('no run was started');
    return made;
  }
  /** It kills itself at this point, `<point>:<count>`, counted from now; or a part of a dispatch cannot be written. */
  async arm(o: { fault?: string; fails?: string }): Promise<void> {
    await this.#ask({ arm: o });
  }
  async rows(sql: string, params: (string | number)[]): Promise<Row[] | null> {
    return (await this.#ask({ sql, params }))?.rows ?? null;
  }
}

export interface Setup {
  /** One for each request in this order, or what to say to a request, for a story in which one may be asked twice. */
  turns?: Turn[] | ((seen: Seen) => Turn);
  /** Written with the owner's signature before the first start. */
  settings?: JsonObject;
  mail?: string;
  start?: StartOptions;
  /** Off: only the phone is paired. */
  mac?: boolean;
}

/**
 * A data folder, a daemon that is a program of its own, two paired devices, a model that plays a script, and an outside
 * that counts. It is reached the way the owner reaches it; the database is read and never written.
 */
export class World {
  readonly root: string;
  readonly port: number;
  readonly clock: MovableClock;
  readonly provider: Storyteller;
  readonly server: WireServer;
  readonly outside: Outside;
  readonly mail: string;
  readonly clients: ScriptedClients;
  phone!: ScriptedDevice;
  mac!: ScriptedDevice;
  daemon!: DaemonRun;
  readonly #t: TestContext;
  readonly #main: string;
  readonly #lines: string[] = [];
  /** What Xinu Host knows of the owner's keys and rules, whichever daemon runs. */
  readonly #knows = new HostMemory();

  constructor(o: {
    t: TestContext;
    main: string;
    root: string;
    port: number;
    clock: MovableClock;
    provider: Storyteller;
    server: WireServer;
    outside: Outside;
    mail: string;
  }) {
    this.#t = o.t;
    this.#main = o.main;
    this.clients = new ScriptedClients(o.t, { port: o.port, clock: o.clock });
    this.root = o.root;
    this.port = o.port;
    this.clock = o.clock;
    this.provider = o.provider;
    this.server = o.server;
    this.outside = o.outside;
    this.mail = o.mail;
    this.#knows.now = () => o.clock.now();
    this.#knows.trust(owner);
  }

  /** One more device, which the owner confirms on the phone. */
  async enrol(kind: 'mac' | 'cli', approve: boolean): Promise<ScriptedDevice> {
    const d = this.clients.device(kind);
    await this.phone.enrol(d.offer(approve ? { approve } : {}));
    d.daemonPub = this.phone.daemonPub;
    await d.wait();
    // Its first request makes its approval key active.
    await d.call('GET', '/inbox');
    // Nothing that it says or signs counts before the owner has said that it is theirs (R-541).
    const [asked] = await this.rows(
      `SELECT id FROM cards WHERE state = 'open' AND json_extract(body, '$.device.id') = ?`,
      d.id,
    );
    // What came in through the phone is said to be theirs on another device, once there is one.
    const by = (this.mac as ScriptedDevice | undefined) ?? this.phone;
    await by.answer(String(asked?.['id']), { action: 'ack' });
    return d;
  }

  /** Every line that any of its daemons logged. */
  lines(): string[] {
    return this.#lines.concat(this.daemon.lines);
  }

  /** Starts the daemon, and waits until it serves unless it is to die before. */
  async start(o: StartOptions = {}): Promise<DaemonRun> {
    const before = this.daemon as DaemonRun | undefined;
    if (before !== undefined) this.#lines.push(...before.lines);
    const secrets = before?.helper.secrets ?? new Map([[KEY, 'a-key-of-the-test']]);
    const { hangs, ...rest } = o;
    const plant = plantAsked();
    this.daemon = new DaemonRun(
      ...([this.#t, this.#main] as const),
      {
        ...{ data: this.root, port: this.port, outside: this.outside.port, ahead: this.clock.ahead },
        ...{ mail: this.mail, ...(hangs === undefined ? {} : { hangs }) },
        ...(plant === undefined ? {} : { plant }),
      },
      { secrets: Object.fromEntries(secrets), memory: this.#knows },
      rest,
    );
    await this.daemon.ready;
    return this.daemon;
  }

  /** Ends the daemon without a word. */
  async kill(): Promise<void> {
    this.daemon.child.kill('SIGKILL');
    await this.daemon.ended;
    this.phone.drop();
    this.mac?.drop();
  }
  /** A daemon that killed itself at a fault point. */
  async died(): Promise<void> {
    const { signal } = await this.daemon.ended;
    if (signal !== 'SIGKILL') throw new Error(`it ended by itself: ${await this.tail()}`);
    this.phone.drop();
    this.mac?.drop();
  }
  async stop(): Promise<void> {
    this.daemon.child.kill('SIGTERM');
    await this.daemon.ended;
    this.phone.drop();
    this.mac?.drop();
  }

  /** So much time passes for everybody at once. */
  async later(ms: number): Promise<void> {
    // Ours first, so that what the daemon does at the new time is seen at the new time.
    this.clock.move(ms);
    if (this.daemon.lives) await this.daemon.move(ms);
  }

  /** What the database holds: from the daemon while it lives, and from the file when it is dead. */
  async rows(sql: string, ...params: (string | number)[]): Promise<Row[]> {
    const told = this.daemon.lives ? await this.daemon.rows(sql, params) : null;
    if (told !== null) return told;
    const db = new DatabaseSync(`${this.root}/xinu.db`, { readOnly: true });
    try {
      return db.prepare(sql).all(...params) as Row[];
    } finally {
      db.close();
    }
  }
  async one(sql: string, ...params: (string | number)[]): Promise<Row> {
    const [row, ...more] = await this.rows(sql, ...params);
    if (row === undefined || more.length > 0) throw new Error(`not one row: ${sql}`);
    return row;
  }

  /**
   * So much time passes, and the daemon has done whatever it does then. For what must not happen: right after `later` it
   * has only not happened yet. It rests when it has given twenty answers in half a second and no row was written meanwhile.
   */
  async passes(ms: number): Promise<void> {
    await this.later(ms);
    const written = async (): Promise<string> =>
      JSON.stringify(await this.rows('SELECT total_changes() AS own, data_version FROM pragma_data_version'));
    let before = await written();
    for (let still = 0; still < RESTS; still++) {
      await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
      const now = await written();
      if (now !== before) still = -1;
      before = now;
    }
  }

  /** Waits for something that the daemon does by itself. */
  async sees(what: string, fn: () => boolean | Promise<boolean>): Promise<void> {
    const end = performance.now() + CASE_MS;
    while (!(await fn())) {
      if (performance.now() > end) throw new Error(`it never happened: ${what}\n${await this.tail()}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
  /** Each file of the data folder with its size and the time of its last change. */
  files(): Map<string, { bytes: number; at: bigint }> {
    const all = new Map<string, { bytes: number; at: bigint }>();
    for (const name of globSync('**/*', { cwd: this.root })) {
      const found: BigIntStats | undefined = statSync(join(this.root, name), {
        bigint: true,
        throwIfNoEntry: false,
      });
      if (found?.isFile() === true) all.set(name, { bytes: Number(found.size), at: found.mtimeNs });
    }
    return all;
  }
  /** The processes that the daemon has started and that still live. */
  children(): number {
    const pid = this.daemon.child.pid ?? 0;
    if (process.platform === 'linux')
      return globSync(`/proc/${pid}/task/*/children`).reduce(
        (n, f) =>
          n +
          readFileSync(f, 'utf8')
            .split(' ')
            .filter((p) => p.trim() !== '').length,
        0,
      );
    const { stdout } = spawnSync('/usr/bin/pgrep', ['-P', String(pid)], { encoding: 'utf8' });
    return stdout.split('\n').filter((l) => l !== '').length;
  }
  /** Memory reads behind an answer, so the end of a run does not say that this is done too. */
  async memoryRests(): Promise<void> {
    await this.sees('the reading of memory has ended', async () => {
      const open = await this.rows(
        "SELECT id FROM reservations WHERE state = 'held' AND step_id LIKE 'memory:%'",
      );
      return open.length === 0;
    });
  }
  /** What the store holds of usage against what the provider counted; both are the same, or money goes unseen (rule 17). */
  async counted(): Promise<{ stored: number[]; stated: number[] }> {
    await this.memoryRests();
    const sum = await this.one(USED);
    const of = (k: 'input' | 'cachedRead' | 'cacheWrite' | 'output'): number =>
      [...this.provider.used, ...this.provider.usedToRead].reduce((n, u) => n + u[k], 0);
    return {
      stored: ['input', 'cached_read', 'cache_write', 'output'].map((k) => Number(sum[k])),
      stated: [of('input'), of('cachedRead'), of('cacheWrite'), of('output')],
    };
  }
  /** The last lines of the log, which hold ids and codes and no content. */
  async tail(): Promise<string> {
    const runs = await this.rows('SELECT id, state, state_reason, needs FROM runs');
    const actions = await this.rows('SELECT id, tool, state, state_reason FROM actions');
    const asked = { requests: this.provider.seen.length, wrong: this.provider.faults };
    return [JSON.stringify({ runs, actions, asked }), ...this.lines().slice(-12)].join('\n');
  }

  async thread(by: ScriptedDevice = this.phone): Promise<string> {
    const { thread } = await by.change('POST', '/threads', { bot: 'primary', space: 'personal' });
    return (thread as { id: string }).id;
  }
  /** Sends a message in a new thread and gives its run. */
  async ask(text: string): Promise<string> {
    return (await this.phone.send(await this.thread(), text))['runId'] as string;
  }
  /** The same without anybody there: a run of an automation. */
  async unattended(text: string): Promise<string> {
    return this.daemon.unattended(await this.thread(), text);
  }
  run(id: string): Promise<Row> {
    return this.one('SELECT * FROM runs WHERE id = ?', id);
  }
  /** Waits until a run is in one of these states. */
  async runIs(id: string, ...states: string[]): Promise<void> {
    await this.sees(`the run is ${states.join(' or ')}`, async () =>
      states.includes(String((await this.run(id))['state'])),
    );
  }
  async actionOf(runId: string): Promise<string> {
    return String((await this.one('SELECT id FROM actions WHERE run_id = ?', runId))['id']);
  }
  action(id: string): Promise<Row> {
    return this.one('SELECT * FROM actions WHERE id = ?', id);
  }
  async actionIs(id: string, ...states: string[]): Promise<void> {
    await this.sees(`the action is ${states.join(' or ')}`, async () =>
      states.includes(String((await this.action(id))['state'])),
    );
  }
  cardOf(actionId: string): Promise<Row> {
    return this.one("SELECT * FROM cards WHERE action_id = ? AND kind IN ('approval', 'draft')", actionId);
  }

  /** What a device signs for the card that it shows. */
  async approval(
    by: ScriptedDevice,
    actionId: string,
    decision: ApprovalBody['decision'] = 'once',
  ): Promise<JsonObject> {
    const a = await this.action(actionId);
    if (by.approve === null) throw new Error('this device cannot approve');
    const said: ApprovalBody = {
      ...{ v: 1, kind: 'approval', actionId, digest: String(a['digest']), decision },
      ...{ expiresAt: Number(a['expires_at']), epoch: Number(a['epoch']) },
      ...{ policyVersion: Number(a['policy_version']), deviceId: by.id, nonce: by.nonce() },
    };
    const body = canonicalJson(said as unknown as JsonObject);
    const authority = { kind: 'approval', body, keyId: by.approve.keyId, signature: by.approve.sign(body) };
    return { decision, authority };
  }
  async approve(by: ScriptedDevice, actionId: string): Promise<JsonObject> {
    return by.change('POST', `/actions/${actionId}/decision`, await this.approval(by, actionId));
  }
  deny(by: ScriptedDevice, actionId: string): Promise<JsonObject> {
    return by.change('POST', `/actions/${actionId}/decision`, { decision: 'deny' });
  }
  /** Answers the card of a draft: `undo`, `edit` or `send_now`. */
  async onDraft(by: ScriptedDevice, actionId: string, action: string, more: JsonObject = {}) {
    const card = String((await this.cardOf(actionId))['id']);
    return by.answer(card, { action, actionId, ...more });
  }
  /** A change of the rules that the owner signs. */
  async rule(key: string, value: Json, by: ScriptedDevice = this.phone): Promise<void> {
    const items = [{ kind: 'thing_setting', key, value }];
    const a = await by.change('POST', '/policy/pending', { items });
    const { pendingId, diffDigest, policyVersion } = a as {
      pendingId: string;
      diffDigest: string;
      policyVersion: number;
    };
    const authority = by.own({
      kind: 'policy',
      pendingId,
      diffDigest,
      policyVersion,
    }) as unknown as JsonObject;
    await by.change('POST', '/policy/confirm', { authority });
  }
  pause(by: ScriptedDevice = this.phone): Promise<JsonObject> {
    return by.change('POST', '/pause');
  }
  resume(by: ScriptedDevice = this.phone): Promise<JsonObject> {
    return by.change('POST', '/resume', { authority: by.own({ kind: 'resume' }) as unknown as JsonObject });
  }

  /** What is wrong with the rows that every story has to leave behind, whatever its fault was. */
  async faults(): Promise<string[]> {
    await this.memoryRests();
    const wrong: string[] = [];
    const none = async (what: string, sql: string): Promise<void> => {
      const n = (await this.rows(sql)).length;
      if (n > 0) wrong.push(`${what}: ${n}`);
    };
    const keys = this.outside.done.map((d) => d.key);
    if (new Set(keys).size !== keys.length) wrong.push('an effect happened twice');
    for (const key of new Set(keys))
      if ((await this.rows('SELECT 1 FROM actions WHERE id = ?', key)).length === 0)
        wrong.push('an effect without a row');
    // What the owner is told has to be what happened. One that nobody could look up yet is told as unknown.
    for (const a of await this.rows('SELECT id, state FROM actions')) {
      const [did, state] = [keys.includes(String(a['id'])), String(a['state'])];
      if (did && !['confirmed', 'unconfirmed', 'dispatched'].includes(state))
        wrong.push(`an effect that happened is told as ${state}`);
      if (!did && state === 'confirmed') wrong.push('an effect that never happened is told as confirmed');
    }
    await none(
      'a run at work without a lease',
      "SELECT id FROM runs WHERE state = 'running' AND lease_owner IS NULL",
    );
    await none('a run at work', "SELECT id FROM runs WHERE state IN ('queued', 'running')");
    await none('an open reservation', "SELECT id FROM reservations WHERE state = 'held'");
    await none('a lease that is left', 'SELECT id FROM leases');
    await none('an action under way', "SELECT id FROM actions WHERE state = 'dispatched'");
    await none(
      'a message that no run read',
      "SELECT id FROM messages WHERE role = 'owner' AND run_id IS NULL",
    );
    await none(
      'an approval used without an effect sent',
      `SELECT p.id FROM approvals p JOIN actions a ON a.id = p.action_id
       WHERE p.consumed_at IS NOT NULL AND a.state NOT IN ('confirmed', 'unconfirmed', 'failed')`,
    );
    await none(
      'an effect that was sent without its audit row',
      `SELECT id FROM actions a WHERE state IN ('confirmed', 'unconfirmed') AND 1 <> (
         SELECT count(*) FROM audit_log l WHERE l.kind = 'dispatch' AND json_extract(l.body, '$.actionId') = a.id)`,
    );
    return wrong;
  }
}

/**
 * Plays the turns of a story, or says to each request what fits it, however often it comes. Memory reads what the owner
 * said by itself, whenever that is: it is told that nothing is worth keeping, and stands in a list of its own, so that
 * `seen` holds what the runs asked.
 */
class Storyteller extends ScriptedProvider {
  readonly readings: Seen[] = [];
  readonly usedToRead: ScriptedProvider['used'] = [];
  readonly #say: ((seen: Seen) => Turn) | null;
  constructor(turns: Turn[] | ((seen: Seen) => Turn), clock: MovableClock) {
    const isList = Array.isArray(turns);
    super({ models: MODELS, turns: isList ? turns : [], answer: nothingToKeep }, clock);
    this.#say = isList ? null : turns;
  }
  override play(seen: Seen) {
    if (nothingToKeep(seen) !== undefined) {
      const beats = super.play(seen);
      this.readings.push(...this.seen.splice(-1));
      this.usedToRead.push(...this.used.splice(-1));
      return beats;
    }
    if (this.#say !== null) this.add(this.#say(seen));
    return super.play(seen);
  }
}

const MODELS: Script['models'] = [
  {
    ...{ provider: 'fake', model: 'main', contextTokens: 200_000, maxOutputTokens: 16_000 },
    capabilities: ['cache'],
  },
];

/** Everything is new for each case and gone after it. */
export async function newWorld(t: TestContext, o: Setup = {}): Promise<World> {
  const main = await worldProgram();
  const root = tempRoot(t);
  const clock = new MovableClock();
  const { turns = [] } = o;
  const provider = new Storyteller(turns, clock);
  const server = await wireServer(t, { script: provider, clock, provider: { anthropic: 'fake' } });
  const outside = await new Outside(() => clock.now()).open(t);
  seed(root, clock, server, o.settings ?? {});
  const port = await freePort();
  const w = new World({ t, main, root, port, clock, provider, server, outside, mail: o.mail ?? '' });
  await w.start(o.start);
  const qr = (await w.daemon.helper.call('daemon.pairing_begin', {})).qr;
  w.phone = await w.clients.device('phone').pair(qr);
  if (o.mac === false) return w;
  w.mac = await w.enrol('mac', true);
  return w;
}

/** What the owner has set up before the story begins: a model with a price, a mailbox, and what may be spent. */
function seed(root: string, clock: MovableClock, server: WireServer, settings: JsonObject): void {
  const dir = openDataDir(root);
  const redactor = new PatternRedactor();
  const log = createLogger({ write: () => undefined, clock, redactor });
  const store: OpenedStore = quickStore({ dir, clock, redactor, log });
  try {
    store.tx((tx) => {
      const at = clock.now();
      putSignIn(tx, {
        ...{ id: '', label: 'A key', slug: 'fake', wire: 'anthropic', model: 'main', role: 'primary' },
        ...{ baseUrl: server.baseUrl('anthropic'), keyName: KEY, store: () => store, clock },
      });
      tx.prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, 'personal', 'mail', 'A mailbox', 'ok', 0, 1, 1, 1, '{}', ?)`,
      ).run([ACCOUNT, at]);
      for (const key of ['day', 'month'])
        signed(tx, { kind: 'limit', key, value: { ceilingMicro: 100_000_000 }, at });
      for (const [key, value] of Object.entries(settings))
        signed(tx, { kind: 'thing_setting', key, value, at });
      // The key that signed this is a row of the test. As an app of the owner it would be asked about their phone.
      tx.prepare("UPDATE devices SET kind = 'node'").run();
    });
  } finally {
    store.close();
  }
}

export { Refused, until };
