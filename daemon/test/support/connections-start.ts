import type { TestContext } from 'node:test';
import type {
  AccountsAnswer,
  ConnectionView,
  HelperMethod,
  HelperParams,
  HelperResults,
  JsonObject,
  RouteId,
} from '@xinu/proto';
import { connectionsModule } from '../../src/connections/module.ts';
import type { AccountHolds } from '../../src/connections/parts.ts';
import { registerConnectGuard } from '../../src/connections/registry.ts';
import type {
  AskService,
  Bundle,
  ConnectGuard,
  ConnectionReason,
  OAuthStart,
  SignInAnswer,
} from '../../src/connections/types.ts';
import { watchFaults } from '../../src/engine/fault.ts';
import { jobs } from '../../src/engine/registry.ts';
import { XinuError } from '../../src/errors.ts';
import { bare } from '../../src/gateway/errors.ts';
import { transients } from '../../src/gateway/ports.ts';
import type { Helper } from '../../src/helper/client.ts';
import type { DaemonModule, Host } from '../../src/host.ts';
import type { ReadOrder } from '../../src/policy/order-reader.ts';
import type { ReadOwner } from '../../src/policy/owner-reader.ts';
import type { DataDir } from '../../src/store/datadir.ts';
import { Tools } from '../../src/tools/registry.ts';
import { Dialer } from '../../src/web/egress/dialer.ts';
import { EgressLog } from '../../src/web/egress/log.ts';
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { FakeDevices } from './devices.ts';
import { type Told, type Waits, registerFakes } from './fake-connectors.ts';
import { FakeKeyService, PROFILES, startAuth } from './fake-auth/profiles.ts';
import type { FakeAuth, Person } from './fake-auth/server.ts';
import { type FixtureWeb, startFixtureWeb } from './fixture-web.ts';
import { type PolicyTest, policyStart } from './policy-start.ts';
import { confirm, setting, stage } from './policy-changes.ts';
import type { Signer } from './signer.ts';
import { tempRoot } from './temp-store.ts';

/** What Xinu Host keeps. It outlives the daemon, as the Keychain does. */
class Keychain {
  readonly secrets = new Map<string, string>();
  /** The calls that change something, in order. */
  readonly wrote: string[] = [];
  /** Waited for before each call; what it throws, the helper answers. */
  meets: (method: HelperMethod, name: string) => Promise<void> = () => Promise.resolve();

  /** `isAlive`: a daemon that was killed calls nothing any more. */
  helper(isAlive: () => boolean): Pick<Helper, 'call'> {
    const call = async (method: HelperMethod, params: JsonObject): Promise<JsonObject> => {
      await Promise.resolve();
      if (!isAlive()) return new Promise(() => undefined);
      const { name = '', value: given = '' } = params as Record<string, string>;
      await this.meets(method, name);
      if (method === 'system.secret_get') {
        const value = this.secrets.get(name);
        if (value === undefined) throw new XinuError('not_found', 'no such secret');
        return { value };
      }
      this.wrote.push(`${method} ${name}`);
      if (method === 'system.secret_store') this.secrets.set(name, given);
      else if (method === 'system.secret_delete') this.secrets.delete(name);
      else if (method === 'system.secret_put') {
        const { entry, value } = params['value'] as { entry: string; value: string };
        const b = JSON.parse(this.secrets.get(name) ?? '{}') as { entered?: JsonObject };
        this.secrets.set(name, JSON.stringify({ ...b, entered: { ...b.entered, [entry]: value } }));
      } else throw new XinuError('unsupported', `${method} is not played`);
      return {};
    };
    return {
      call: <M extends HelperMethod>(m: M, params: HelperParams[M]) =>
        call(m, params as JsonObject) as Promise<unknown> as Promise<HelperResults[M]>,
    };
  }
  bundle(id: string): Bundle | null {
    const text = this.secrets.get(`connector.${id}`);
    return text === undefined ? null : { slots: {}, ...(JSON.parse(text) as Partial<Bundle>) };
  }
}

/** Holds as L19a keeps them: which accounts an automation waits for. */
export class Holds implements AccountHolds {
  readonly on = new Set<string>();
  hold(_t: unknown, id: string): void {
    this.on.add(id);
  }
  release(_t: unknown, id: string): void {
    this.on.delete(id);
  }
}

export interface ConnectionsTest extends PolicyTest {
  web: FixtureWeb;
  keychain: Keychain;
  auth: Record<keyof typeof PROFILES, FakeAuth>;
  keys: FakeKeyService;
  holds: Holds;
  told: Told[];
  /** Held here by a connector that ends something or catches up. */
  waits: Waits;
  guard: { reason: ReturnType<ConnectGuard> };
  list(by?: Signer): Promise<AccountsAnswer>;
  view(id: string): Promise<ConnectionView>;
  add(service: string, more?: JsonObject): Promise<ConnectionView>;
  /** Goes through a guide, with these entries at the step that asks for them. */
  setUp(id: string, entries: Record<string, string>): Promise<void>;
  open(id: string, more?: JsonObject, by?: Signer): Promise<OAuthStart>;
  finish(id: string, body: JsonObject, by?: Signer): Promise<SignInAnswer>;
  check(id: string, by?: Signer): Promise<SignInAnswer & JsonObject>;
  enter(id: string, values: Record<string, string>): Promise<void>;
  /** Everything between the tap and "Connected", as this person. */
  signIn(id: string, auth: FakeAuth, as: Person, o?: SignInOptions): Promise<SignInAnswer>;
  /** A new connection that works. */
  connect(service: string, auth: FakeAuth, as: Person, o?: SignInOptions): Promise<ConnectionView>;
  /** A route marked T, as the gateway runs it. `op`: the same one asks again. */
  transient<T>(route: RouteId, id: string, body: JsonObject, o?: { by?: Signer; op?: string }): Promise<T>;
  row(id: string): Record<string, unknown>;
  /** Everything that this installation has written down, but for the Keychain. */
  written(): string;
  /** The signed end of a pause. */
  resume(id: string): Promise<void>;
  /** The daemon is killed at this point, and `restarted` is over when the next one works. */
  killAt(point: string): { restarted: () => Promise<void>; happened: () => boolean };
  /** The daemon is killed and started again, and has put in order what the last one left. */
  restart(meanwhile?: (db: DatabaseSync) => void): Promise<void>;
  /** Runs a job of the daemon now. */
  job(name: string): Promise<void>;
}
export interface SignInOptions {
  space?: string;
  untick?: string[];
  parts?: string[];
  by?: Signer;
  /** Asked whether an account that looks private or like one of a firm belongs in this space, the owner says yes. */
  keep?: true;
}

export async function connectionsStart(
  t: TestContext,
  o: {
    guard?: ConnectGuard;
    isTest?: boolean;
    /** Where the document of this program is published. */
    document?: string;
    more?: (h: Host, ask: AskService) => void;
    /** Without the made-up services: the modules `beside` bring connectors of their own. */
    fakes?: false;
    /** Made-up services that this build does not have. */
    without?: readonly string[];
    /** Modules that work beside it. With them `more` provides the labels and the tools. */
    beside?: (dir: DataDir, web: FixtureWeb) => DaemonModule[];
    /** `ships`: the module that reads mail is one of those beside it. */
    mail?: 'made_up' | 'ships';
    /** The same of the calendars. */
    calendar?: 'made_up' | 'ships';
    /** The same of Slack. */
    slack?: 'made_up' | 'ships';
    /** Plays the model that reads an order of the owner. */
    readOrder?: ReadOrder;
    /** Plays the one that reads whether the owner has ordered an act. */
    readOwner?: ReadOwner;
  } = {},
): Promise<ConnectionsTest> {
  const web = await startFixtureWeb(t);
  const { beside } = o;
  const devices = new FakeDevices();
  const keychain = new Keychain();
  const told: Told[] = [];
  const none = (): Promise<void> => Promise.resolve();
  const waits = { stop: none, catchUp: none, proof: none };
  const guard: ConnectionsTest['guard'] = { reason: null };
  const holds = new Holds();
  const folder = tempRoot(t);
  mkdirSync(folder, { recursive: true });
  let life = { alive: true };
  let ops = 0;

  const module = connectionsModule({
    ...{ ca: web.ca, isTest: o.isTest ?? true },
    ...(o.document === undefined ? {} : { document: o.document }),
  });
  /** From here on nothing of the old process does anything: not its timers, not its calls. */
  const kill = (): void => {
    life.alive = false;
    void module.stop?.(0);
    inner.clock.forget();
  };
  const devicesWire = devices.wire;
  const inner = devices.of(
    await policyStart(t, {
      wire(h) {
        devicesWire(h);
        const mine = (life = { alive: true });
        h.provide('helper', keychain.helper(() => mine.alive) as Helper);
        h.provide('accountHolds', holds);
        const log = new EgressLog({
          path: join(folder, 'egress.jsonl'),
          clock: h.clock,
          room: () => undefined,
        });
        const dialer = new Dialer({ net: web.net, clock: h.clock, log, paused: () => false });
        const connect = dialer.connect.bind(dialer);
        dialer.connect = (...a) => (mine.alive ? connect(...a) : new Promise(() => undefined));
        h.provide('guardedDialer', dialer);
        const ask: AskService = (q) => h.port('connections').ask(q);
        if (o.fakes !== false)
          registerFakes(ask, {
            ...{ told, waits, mail: o.mail ?? 'made_up', calendar: o.calendar ?? 'made_up' },
            slack: o.slack ?? 'made_up',
            ...(o.without === undefined ? {} : { without: o.without }),
          });
        if (beside === undefined) h.provide('toolRegistry', new Tools());
        if (o.isTest !== false) registerConnectGuard('test', (...a) => o.guard?.(...a) ?? guard.reason);
        o.more?.(h, ask);
      },
      more: [{ module, whenPaused: true }],
      ...(o.readOrder === undefined ? {} : { readOrder: o.readOrder }),
      ...(o.readOwner === undefined ? {} : { readOwner: o.readOwner }),
      ...(beside === undefined ? {} : { tools: (dir: DataDir) => beside(dir, web) }),
    }),
  );
  t.after(() => watchFaults(null));

  const auth = Object.fromEntries(
    Object.entries(PROFILES).map(([k, profile]) => [k, startAuth(web, inner.clock, profile)]),
  ) as ConnectionsTest['auth'];
  const secret = 'the-secret-of-the-program';
  auth.google.clients.set(GOOGLE_CLIENT, secret);
  auth.microsoft.clients.set(MICROSOFT_CLIENT, null);
  auth.slack.clients.set(SLACK_CLIENT, null);
  const keys = new FakeKeyService(web);

  const x: ConnectionsTest = Object.assign(inner, {
    ...{ web, keychain, auth, keys, told, waits, guard, holds },
    list: (by?: Signer) => inner.route<AccountsAnswer>('GET /accounts', {}, inner.context(by)),
    async view(id: string) {
      const v = (await x.list()).accounts.find((a) => a.id === id);
      if (v === undefined) throw new Error('the list has no such account');
      return v;
    },
    async add(service: string, more: JsonObject = {}) {
      const said = await inner.route<AccountsAnswer>('POST /accounts', {
        body: { clientOpId: `add${++ops}`, service, space: 'personal', ...more },
      });
      const [v] = said.accounts;
      if (v === undefined) throw new Error('nothing was made');
      return v;
    },
    async transient<T>(route: RouteId, id: string, body: JsonObject, w: { by?: Signer; op?: string } = {}) {
      const { by = inner.phone, op: clientOpId = `op-t${++ops}` } = w;
      const h = transients.get(route);
      const store = inner.f.store;
      if (h === undefined || store === null) throw new Error(`nobody serves ${route}`);
      const { claimed, op } = store.claimOp({ deviceId: by.deviceId, clientOpId, route });
      const c = inner.context(by);
      try {
        const q = { params: { id }, query: {}, body: { clientOpId, ...body } };
        return (claimed ? await h.run(q, c) : h.present(op, c, q)).response as T;
      } catch (e) {
        // What a client would not see helps whoever reads a failed test.
        throw e instanceof Killed ? e : Object.assign(bare(e), { cause: e });
      }
    },
    open: (id: string, more: JsonObject = {}, by?: Signer) =>
      x.transient<OAuthStart>(
        ...([
          'POST /accounts/{id}/oauth/start',
          id,
          { redirect: { kind: 'loopback', port: 49391 }, ...more },
        ] as const),
        by === undefined ? {} : { by },
      ),
    finish: (id: string, body: JsonObject, by?: Signer) =>
      x.transient<SignInAnswer>('POST /accounts/{id}/oauth/finish', id, body, by === undefined ? {} : { by }),
    check: (id: string, by?: Signer) =>
      x.transient<SignInAnswer & JsonObject>(
        ...(['POST /accounts/{id}/reauth', id, { mode: 'check' }] as const),
        by === undefined ? {} : { by },
      ),
    async enter(id: string, values: Record<string, string>) {
      for (const [entry, value] of Object.entries(values))
        await inner.port('connections').enter(id, entry, value);
    },
    async signIn(id: string, at: FakeAuth, as: Person, w: SignInOptions = {}) {
      const redirect =
        'exactly' in at.profile.redirect ? { kind: 'app_scheme' } : { kind: 'loopback', port: 49391 };
      const { url } = await x.open(id, { redirect }, w.by);
      return x.finish(
        id,
        at.consent(url, { as, ...(w.untick === undefined ? {} : { untick: w.untick }) }),
        w.by,
      );
    },
    async connect(service: string, at: FakeAuth, as: Person, w: SignInOptions = {}) {
      const made = await x.add(service, {
        space: w.space ?? 'personal',
        ...(w.parts === undefined ? {} : { parts: w.parts }),
      });
      const guide = { google: GOOGLE_CLIENT, microsoft: MICROSOFT_CLIENT, slack: SLACK_CLIENT }[service];
      if (made.next === 'guide' && guide !== undefined) {
        const client = { client_id: guide, ...(service === 'google' ? { client_secret: secret } : {}) };
        await x.setUp(made.id, client);
      }
      const said = await x.signIn(made.id, at, as, w);
      const answer =
        w.keep === true && said.status === 'pending_identity' && said.why === 'space'
          ? await x.finish(made.id, { choiceId: said.choiceId, choice: 'keep' }, w.by)
          : said;
      if (answer.status !== 'connected')
        throw new Error(`the sign-in asks for ${'why' in answer ? answer.why : answer.status}`);
      return x.view(made.id);
    },
    async setUp(id: string, entries: Record<string, string>) {
      for (let i = 0; i < 20; i += 1) {
        const { step, next } = await x.view(id);
        if (next !== 'guide' || step === undefined) return;
        await x.enter(id, entries);
        await x.check(id);
      }
      throw new Error('the guide does not end');
    },
    written: () => rowsOf(inner.f.dir.database, folder) + inner.f.lines.join('\n'),
    async restart(meanwhile?: (db: DatabaseSync) => void) {
      kill();
      await inner.crash(meanwhile);
      await inner.clock.advance(0);
    },
    async job(name: string) {
      const job = jobs.get(name);
      if (job === undefined) throw new Error(`no job ${name}`);
      await job.fn();
    },
    row: (id: string) => inner.read((r) => r.prepare('SELECT * FROM accounts WHERE id = ?').get([id])) ?? {},
    async resume(id: string) {
      const asked = await stage(inner, setting(false, `connection.${id}.paused`));
      await confirm(inner, asked);
    },
    killAt(point: string) {
      let again: Promise<void> | null = null;
      watchFaults((at) => {
        if (at !== point) return;
        watchFaults(null);
        kill();
        again = inner.crash();
        throw new Killed();
      });
      return {
        happened: () => again !== null,
        async restarted() {
          if (again === null) throw new Error(`nothing came to ${point}`);
          await again;
          await inner.clock.advance(0);
        },
      };
    },
  });
  return x;
}
/** Every row of every table, as anybody who opens a copy of the files reads it: the store keeps its own locked. */
function rowsOf(path: string, folder: string): string {
  const copy = join(folder, 'copy.db');
  for (const end of ['', '-wal']) if (existsSync(path + end)) copyFileSync(path + end, copy + end);
  const db = new DatabaseSync(copy);
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%'")
      .all();
    return tables
      .map(({ name }) => JSON.stringify(db.prepare(`SELECT * FROM "${String(name)}"`).all(), textOf))
      .join('\n');
  } finally {
    db.close();
    for (const end of ['', '-wal', '-shm']) rmSync(copy + end, { force: true });
  }
}
const textOf = (_: string, v: unknown): unknown =>
  v instanceof Uint8Array ? Buffer.from(v).toString('utf8') : typeof v === 'bigint' ? String(v) : v;

/** For `assert.rejects`: refused for this reason. */
export const refused =
  (reason: ConnectionReason) =>
  (e: unknown): boolean =>
    e instanceof XinuError && e.details?.['reason'] === reason;
export const over = (e: unknown): boolean => e instanceof XinuError && e.code === 'conflict';

/** The end of a process. Nothing of it catches this and does anything outside any more. */
export class Killed extends Error {}

export const GOOGLE_CLIENT = '1234-abcd.apps.googleusercontent.com';
export const MICROSOFT_CLIENT = '00001111-aaaa-2222-bbbb-333344445555';
export const SLACK_CLIENT = '1111.2222';
