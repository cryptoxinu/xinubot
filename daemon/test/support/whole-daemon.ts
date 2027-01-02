import './not-the-owners.ts';
import './no-lock.ts';
import assert from 'node:assert/strict';
import type { Phone } from '../../src/calls/line.ts';
import type { BrowserOptions } from '../../src/browser/module.ts';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import type { ApprovalBody, ApprovalCard, DeviceKind, JsonObject } from '@xinu/proto';
import type { SigningKey } from '@xinu/proto/keys';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import type { CheckoutOptions } from '../../src/checkout/module.ts';
import { systemClock } from '../../src/clock.ts';
import { type HelperLink, connectHelper } from '../../src/helper/host-ports.ts';
import { type DaemonModule, type Host, start } from '../../src/host.ts';
import { createLogger } from '../../src/log.ts';
import { registerFacts } from '../../src/policy/registries.ts';
import type { PushOptions } from '../../src/gateway/push/module.ts';
import type { Clock } from '../../src/ports.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { placeRestore } from '../../src/restore/place.ts';
import { dataDir, openDataDir } from '../../src/store/datadir.ts';
import type { OpenedStore, Tx } from '../../src/store/index.ts';
import { takeWriterLock } from '../../src/store/lock.ts';
import type { TryOutParts } from '../../src/try/out.ts';
import type { Known } from '../../src/update/ages.ts';
import type { ProvenanceCheck } from '../../src/update/provenance.ts';
import type { Tool } from '../../src/tools/types.ts';
import { type DaemonProcess, startDaemon } from './daemon-process.ts';
import { owner, signed } from './engine-start.ts';
import { FakeHelper, type FixtureMap, type SwitchMap } from './fake-helper.ts';
import { fakeModule } from './fake-start.ts';
import type { FakeVault } from './fake-vault.ts';
import type { FixtureWeb } from './fixture-web.ts';
import type { HostMemory } from './host-memory.ts';
import { turnBack } from '../../src/update/listener.ts';
import { takeOperatorBack } from '../../src/update/operator-back.ts';
import { hostedBy, signNotice } from './hosted.ts';
import { hearsLeftOut } from './left-out.ts';
import { until } from './model-lab.ts';
import { onEnd } from './on-end.ts';
import { freePort } from './program.ts';
import { quickStore } from './quick-store.ts';
import { ScriptedClients, type ScriptedDevice } from './scripted-client.ts';
import { ScriptedProvider, type Seen, type Turn } from './scripted-provider/script.ts';
import { type WireServer, wireServer } from './scripted-provider/wire-server.ts';
import { shipped } from './shipped.ts';
import { type Signer, signerOf } from './signer.ts';
import { type SignIn, putSignIn } from './sign-in.ts';
import { tempRoot } from './temp-store.ts';

/** The short form of the name: Xinu Host does not take the one with an account yet (contracts, section 8). */
export const KEY = 'provider.fake';
const keyOf = (id: string): string => `provider.${id.toLowerCase()}`;

/** An answer of one block that pauses in the middle, in the words of the wire, until the clock of the model has moved. */
export const inTwoHalves = (first: string, second: string): Turn => {
  const text = (words: string): JsonObject => ({
    ...{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: words } },
  });
  return {
    events: [
      {
        raw: [
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          text(first),
        ],
      },
      { stall_ms: 1000 },
      {
        raw: [
          text(second),
          { type: 'content_block_stop', index: 0 },
          {
            ...{ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null } },
            usage: { output_tokens: 12 },
          },
          { type: 'message_stop' },
        ],
      },
    ],
  };
};

export interface WholeDaemon {
  host: Host;
  store: OpenedStore;
  port: number;
  /** The model: what it was asked, and what it says. */
  script: ScriptedProvider;
  server: WireServer;
  /** The Xinu Host that started it, with the vault that it keeps. */
  mac: FakeHelper;
  /** Its data folder, from which another one can start when this one has ended. */
  root: string;
  /** The log. */
  lines: string[];
  /** A phone that is paired, and holds an approval key. With `again` it is not paired yet. */
  phone: ScriptedDevice;
  /** More devices of the same daemon. */
  clients: ScriptedClients;
  rows(sql: string, ...params: (string | number)[]): Record<string, unknown>[];
  /** A new thread, made as an app makes one. */
  thread(): Promise<string>;
  /** So much time has passed at once. Timers that were set before go on as they are. */
  later(ms: number): void;
  /** So much time has passed at once, and what waited for a moment in it is called, as the timers of a computer do. */
  waited(ms: number): Promise<void>;
  /** When each thing that waits goes on, by the clock of the host that nobody can set. */
  due(): number[];
  /** The owner, or a time server, sets the time of day. No time passes. */
  setClock(by: number): void;
  /** Waits until a run has ended or waits for the owner, and gives its state. One that waits for another run goes on. */
  settled(runId: string, but?: string): Promise<string>;
  /** Sends a message from the phone and waits until its run rests. */
  ask(threadId: string, text: string): Promise<string>;
  /** After a restore: the owner enters the key of the model again, and signs again on the phone what it may do. */
  signIn(): void;
  /**
   * The yes of the owner on the phone, or on another device, for the one action that waits, or for the card shown. Gives
   * the run of the first. `task` signs the grant that the card offers.
   */
  approve(shown?: ApprovalCard, by?: ScriptedDevice, decision?: 'once' | 'task'): Promise<string>;
  /** Another device of the owner; it is not paired yet. */
  device(kind: DeviceKind): ScriptedDevice;
  stop(): Promise<void>;
  /**
   * Ends what runs here, and starts the real program, or `main`, as a process of its own on the same folder, port, keys and
   * model, so that a test can kill it. The phone goes on with it, and so do `settled` and `ask`. `host` and `store` have
   * ended, and the program keeps its database to itself, so `rows` reads only when it has ended too.
   */
  asProcess(env?: NodeJS.ProcessEnv, main?: string): Promise<DaemonProcess>;
}

/** Without an address its models are those of the script. */
type MoreSignIn = Omit<SignIn, 'baseUrl' | 'keyName'> & { baseUrl?: string };

/** A provider that is asked in the place of the script, and what it may cost in a day. */
export interface RealModel {
  at?: Pick<
    SignIn,
    'slug' | 'wire' | 'baseUrl' | 'model' | 'published' | 'capabilities' | 'background' | 'writing'
  >;
  key?: string;
  /** The signed day/month spending ceiling in micros. Default $100 when the whole `real` option is absent. */
  dayMicro?: number;
}

/** What the Mac of each data folder knows, which outlives a daemon. */
const macs = new Map<string, FakeHelper['memory']>();

/** The model for the role `background`, when a test wants one. */
export const BACKGROUND = 'background';

/**
 * The daemon with the modules that ship, all of them real, on a port of its own, started by a Xinu Host that the test plays. The model is a server on loopback that
 * speaks a vendor's format and plays a script; `modelClock` is what its pauses wait for. `name`: where the pairing code
 * says the daemon is, when that is not its own port. `turns` is a list that is played in order, or a function that answers
 * each request by what it asks.
 * `rules`: registers what the policy knows of the tools of the test.
 */
export async function wholeDaemon(
  t: TestContext,
  turns: Turn[] | ((seen: Seen) => Turn | undefined),
  o: {
    /** The data folder that an earlier daemon has left. Its phones are not known here, so a new one is paired. */
    root?: string;
    /** There is nothing in `root` yet, and it stays when the daemon ends. */
    isNew?: boolean;
    /** The most that a day and a month may cost, in millionths of a dollar. */
    ceilingMicro?: number;
    /** The spaces that may use the model; `personal` alone without it. */
    spaces?: string[];
    /**
     * Gives the role `background` a model of its own, and lets memory read what the owner said, behind each answer. Without it
     * the script is asked by the chat alone.
     */
    background?: boolean;
    /** The model `main` can see pictures. */
    sees?: true;
    backgroundSees?: true;
    /** `turns` answers also what is asked about an answer that may turn the order down. */
    judge?: true;
    /** `turns` answers also what the finders ask about new mail. */
    sorts?: true;
    tools?: Tool[];
    rules?: () => void;
    modelClock?: Clock;
    /** How far the time of day of this Mac is wrong at the start. */
    clockOff?: number;
    name?: (port: number) => Promise<string>;
    /** Puts another module in the place of one that ships. */
    swap?: (m: DaemonModule, root: string) => DaemonModule;
    /** In the place of the script, which then is asked nothing. For a live run, which the owner starts. */
    real?: RealModel;
    /** The folder that the owner chose for backups in Xinu Host, and the key of them. */
    backup?: { root: string; key: string };
    /** A data folder that is there already, and what Xinu Host keeps for it. Nothing is written into its database. */
    again?: {
      root: string;
      secrets?: Record<string, string>;
      /** The Mac that this folder comes from. The model of this test is at another port than its own was. */
      mac?: { memory: HostMemory; vault: FakeVault };
    };
    /** The keys of the phone, which makes its own without them. */
    phoneKeys?: { sign: SigningKey; approve: SigningKey };
    vault?: FakeVault;
    /** More sign-ins than the one of `fake`, whose model is `main`. */
    signIns?: MoreSignIn[];
    /** One more model that `fake` names in its list. What is not in the list counts as retired. */
    alsoLists?: string;
    /** The internet that the module `web` reaches, and the keys of the services on it. */
    web?: Pick<FixtureWeb, 'net' | 'ca'>;
    /** The services that the build knows, in the place of its own list. */
    directory?: unknown;
    /** Whether Google is offered with single files that the owner picks, whatever the switch of the build says. */
    googlePicked?: boolean;
    secrets?: Record<string, string>;
    /** How Chrome starts for a test: without a window, and with the certificate of the invented sites. */
    browser?: Omit<BrowserOptions, 'folder'>;
    /** Whether bots fill in forms on the web, whatever the switch of the build says. */
    forms?: boolean;
    /** A further Mac may help, whatever the switch of the build says. */
    helpers?: true;
    /** A bot may work in one of them. */
    lent?: true;
    /** Whether bots go on answering a conversation by themselves, whatever the switch of the build says. */
    answersAlone?: boolean;
    /** Whether bots use what the owner keeps in the vault, whatever the switch of the build says. */
    vaultUse?: boolean;
    /** A bot pays at a shop that the test plays, whatever the switch of the build says. */
    checkout?: CheckoutOptions;
    /** A phone line that is not real. Without one no bot can call. */
    phone?: Phone;
    /** Calls through the adapters of the build, whatever its switch says, and the port at which they are reached. */
    calls?: { port: number };
    /** Whether GitHub may start work, whatever the switch of the build says. */
    github?: boolean;
    importer?: true;
    /** Who plays Apple's push service. Its key is the secret `push.apns`. */
    apple?: PushOptions;
    /** The version of Xinu Host, what it does with an update, and how the origin of a release is proven. */
    update?: {
      version: string;
      fixtures: FixtureMap;
      proves: ProvenanceCheck;
      free?: () => Promise<number>;
      trialMs?: number;
    };
    /** What is known of the things outside that end one day, in the place of what this build knows. */
    ages?: () => Known;
    /** The program of a try-out, and what is free on the disk for one. */
    tries?: Pick<TryOutParts, 'open' | 'program' | 'laid' | 'free' | 'reserve'>;
    /** The version of Xinu Host where no update is played. */
    appVersion?: string;
    /** When the Mac has started. Without it Xinu Host says what it said before, or nothing. */
    bootTime?: number;
    /** What Xinu Host answers. */
    fixtures?: FixtureMap;
    /** What the owner has turned on in Xinu Host. */
    switches?: SwitchMap;
    /**
     * This computer belongs to somebody else, who calls themselves so. The phone has signed that, or `isUnsigned`. `back`:
     * they went back from that build.
     */
    hosted?: { operatorName: string; isUnsigned?: true; back?: { from: string; at: number } };
    /** What is free on the disk for a copy that comes back to it. */
    freeForCopy?: () => Promise<number>;
    /** The module of this name throws when it starts to work. */
    broken?: string;
    /** The modules of these names are not there. */
    without?: string[];
    /** The module of this name fails while it is wired. */
    unwired?: string;
    /** The module of this name fails after it has been wired, when all that it registers with others is there already. */
    torn?: string;
    /** The modules of these names are not there, and the start knows that they ought to be. */
    missing?: string | readonly string[];
  } = {},
): Promise<WholeDaemon> {
  const root = o.again?.root ?? o.root ?? tempRoot(t);
  const hasSetUp = o.root !== undefined && o.isNew !== true;
  const dir = dataDir(root);
  const redactor = new PatternRedactor();
  const lines: string[] = [];
  let passed = 0;
  let off = o.clockOff ?? 0;
  const timers = new Set<{ at: number; fire: () => void; ends: number; by: Error }>();
  const clock: Clock = {
    now: () => systemClock.now() + passed + off,
    elapsed: () => systemClock.elapsed() + passed,
    setTimer(ms, fn) {
      const cancel = (): void => {
        timers.delete(timer);
        real.cancel();
      };
      const fire = (): void => {
        cancel();
        fn();
      };
      const timer = { at: clock.elapsed() + ms, fire, ends: systemClock.elapsed() + ms, by: new Error() };
      const real = systemClock.setTimer(ms, fire);
      timers.add(timer);
      return { cancel };
    },
  };
  const { log, requireWhole } = hearsLeftOut(createLogger({ write: (l) => lines.push(l), clock, redactor }));
  const main = { model: 'main', contextTokens: 200_000, maxOutputTokens: 16_000 };
  const more = o.signIns ?? [];
  const known = more.flatMap((s) =>
    [s.model, ...(s.others ?? []), ...(s.background === undefined ? [] : [s.background])].map((model) => ({
      ...{ ...main, provider: s.slug, model, capabilities: s.capabilities ?? ['cache' as const] },
    })),
  );
  const ofFake = [
    'main',
    ...(o.background === true ? [BACKGROUND] : []),
    ...(o.alsoLists === undefined ? [] : [o.alsoLists]),
  ];
  const own = ofFake.map((model) => ({
    ...{ ...main, provider: 'fake', model },
    capabilities:
      (model === 'main' ? o.sees : o.backgroundSees) === true
        ? ['cache' as const, 'images' as const]
        : ['cache' as const],
  }));
  const script = new ScriptedProvider(
    {
      models: [...own, ...known],
      ...(o.judge === undefined ? {} : { judge: o.judge }),
      ...(o.sorts === undefined ? {} : { sorts: o.sorts }),
      ...(typeof turns === 'function' ? { turns: [], answer: turns } : { turns }),
    },
    clock,
  );
  const server = await wireServer(t, {
    ...{
      script,
      clock: o.modelClock ?? clock,
      provider: { ...Object.fromEntries(more.map((s) => [s.wire, s.slug])), anthropic: 'fake' },
    },
  });
  const before = o.again?.mac?.memory ?? macs.get(root);
  const vault = o.again?.mac?.vault ?? o.vault;
  const mac = new FakeHelper({
    fixtures: { ...o.fixtures, ...o.update?.fixtures },
    ...(o.switches === undefined ? {} : { switches: o.switches }),
    ...(o.appVersion === undefined ? {} : { appVersion: o.appVersion }),
    ...(o.update === undefined ? {} : { appVersion: o.update.version }),
    ...(before === undefined ? {} : { memory: before }),
    ...(vault === undefined ? {} : { vault }),
    secrets: {
      ...Object.fromEntries(more.map((s) => [keyOf(s.id), `the-key-of-${s.id}`])),
      [KEY]: o.real?.key ?? 'a-key-of-the-test',
      ...(o.backup === undefined ? {} : { 'backup.key': o.backup.key }),
      ...o.secrets,
      ...o.again?.secrets,
    },
    ...(o.backup === undefined ? {} : { backup: { root: o.backup.root, data: root } }),
  });
  if (o.hosted !== undefined) mac.hosted = hostedBy(o.hosted.operatorName, o.hosted.back);
  let { secrets } = mac;
  mac.memory.now = () => clock.now();
  mac.vault.releases.now = () => clock.now();
  mac.memory.bootTime = o.bootTime ?? mac.memory.bootTime;
  macs.set(root, mac.memory);
  let link!: HelperLink;

  /**
   * What the owner has set up: a key and a model for each space, the other sign-ins, and the limits. `by`: once more,
   * after a restore.
   */
  const setUp = (tx: Tx, by?: Signer): void => {
    const first = (o.spaces ?? ['personal']).map((space, n): MoreSignIn => ({
      ...{ id: n === 0 ? '' : String(n), space, label: 'A key', slug: 'fake', wire: 'anthropic' },
      ...{
        model: 'main',
        role: 'primary',
        ...(o.background === true && o.real === undefined ? { background: BACKGROUND } : {}),
      },
      ...(o.sees === true ? { capabilities: ['cache', 'images'] } : {}),
    }));
    let signedAt = 0;
    for (const s of [...first, ...more]) {
      // Two in one millisecond would be in the order of their names, and the second account could answer first.
      signedAt = Math.max(clock.now(), signedAt + 1);
      const isFirst = first.includes(s);
      const at = { keyName: isFirst ? KEY : keyOf(s.id), store: () => store, clock, at: signedAt };
      const signs = by === undefined ? {} : { by };
      putSignIn(tx, {
        baseUrl: server.baseUrl(s.wire),
        ...s,
        ...(isFirst ? o.real?.at : {}),
        ...at,
        ...signs,
        ...(o.hosted === undefined ? {} : { payer: 'self' as const }),
      });
    }
    const ceilingMicro = o.real?.dayMicro ?? o.ceilingMicro ?? 100_000_000;
    for (const key of ['day', 'month'])
      signed(tx, { kind: 'limit', key, value: { ceilingMicro }, at: clock.now() }, by);
  };

  let store!: OpenedStore;
  let host!: Host;
  const port = await freePort();
  const name = await o.name?.(port);
  const address = { port, ...(name === undefined ? {} : { name }) };
  const extra = fakeModule('tools-of-the-test', {
    core: true,
    wire(h) {
      host = h;
      h.extend('toolRegistry', (r) => {
        for (const tool of o.tools ?? []) {
          r.register(tool);
          registerFacts(tool.name, '*', []);
        }
      });
      o.rules?.();
    },
  });
  const web = o.web === undefined ? undefined : { net: o.web.net, ca: o.web.ca };
  const browser = o.browser === undefined ? {} : { browser: o.browser };
  const broken = (): Promise<void> => Promise.reject(new Error('broken by the test'));
  const tears = (): void => {
    throw new Error('broken by the test');
  };
  const tearsLate = (m: DaemonModule): DaemonModule => ({
    ...m,
    wire(h) {
      m.wire(h);
      h.extend('devices', tears);
    },
  });
  const missing = [o.missing ?? []].flat();
  const running = await start({
    ...{ clock, log },
    ...(missing.length === 0 ? {} : { expects: missing }),
    entries: [
      ...shipped(
        {
          ...{
            dir,
            redactor,
            address,
            hookPort: 0,
            importer: o.importer === true,
            connections: {
              directory: o.directory,
              ...(o.googlePicked === undefined ? {} : { googlePicked: o.googlePicked }),
            },
            ...(web === undefined ? {} : { web }),
          },
          ...browser,
          ...(o.forms === undefined ? {} : { forms: o.forms }),
          ...(o.helpers === undefined ? {} : { helpers: o.helpers }),
          ...(o.lent === undefined ? {} : { lent: o.lent }),
          ...(o.answersAlone === undefined ? {} : { answers: o.answersAlone }),
          ...(o.vaultUse === undefined ? {} : { vaultUse: o.vaultUse }),
          ...(o.checkout === undefined ? {} : { checkout: o.checkout }),
          ...(o.phone === undefined ? {} : { phone: o.phone }),
          ...(o.calls === undefined ? {} : { calls: o.calls }),
          ...(o.github === undefined ? {} : { github: o.github }),
          ...(o.apple === undefined ? {} : { apple: o.apple }),
          ...(o.ages === undefined ? {} : { ages: o.ages }),
          ...(o.tries === undefined ? {} : { tries: o.tries }),
          ...(o.update === undefined ? {} : { proves: o.update.proves }),
          ...(o.update?.free === undefined ? {} : { freeForUpdate: o.update.free }),
          ...(o.freeForCopy === undefined ? {} : { freeForCopy: o.freeForCopy }),
          ...(o.update?.trialMs === undefined ? {} : { trialMs: o.update.trialMs }),
        },
        () => link,
      )
        .filter((e) => !(o.without ?? []).includes(e.module.name) && !missing.includes(e.module.name))
        .map((e) => {
          const module = { ...(o.swap?.(e.module, root) ?? e.module) };
          if (module.name === 'memory' && o.background !== true) delete module.work;
          return { ...e, module };
        })
        .map((e) => (e.module.name === o.broken ? { ...e, module: { ...e.module, work: broken } } : e))
        .map((e) => (e.module.name === o.unwired ? { ...e, module: { ...e.module, wire: tears } } : e))
        .map((e) => (e.module.name === o.torn ? { ...e, module: tearsLate(e.module) } : e)),
      { module: extra },
    ],
    steps: {
      guard: () => void openDataDir(dir.root),
      helper: async () => {
        link = await connectHelper({ transport: mac.transport, clock, log });
        return () => link.client.close();
      },
      restore: async () => {
        const lock = takeWriterLock(dir);
        try {
          const version = link.health.appVersion;
          await takeOperatorBack(link.client, root, { version, now: clock.now() });
          await turnBack(root, version);
          await placeRestore(link.client, root, { log, version });
        } catch (e) {
          lock.release();
          throw e;
        }
        return () => lock.release();
      },
      store: () => {
        store = quickStore({ dir, clock, redactor, log });
        // The models of this test are elsewhere than those of the test before. A plan has no address.
        if (hasSetUp || o.again?.mac !== undefined)
          store.tx((tx) => {
            for (const { slug, wire } of [{ slug: 'fake', wire: 'anthropic' as const }, ...more])
              tx.prepare(
                `UPDATE accounts SET config = json_set(config, '$.provider.baseUrl', ?)
                 WHERE kind = 'provider' AND json_extract(config, '$.provider.slug') = ?
                   AND json_extract(config, '$.provider.kind') IS NOT 'plan_login'`,
              ).run([server.baseUrl(wire), slug]);
          });
        return store;
      },
      serve: (h) => h.port('gateway').listen(),
    },
  });
  let stopped: Promise<void> | null = null;
  let process: DaemonProcess | null = null;
  /** Whose timers of the daemon still run. One that is left keeps the process open, and acts on what is closed. */
  const left = (): string[] =>
    [...timers].flatMap(({ ends, by }) => {
      const own = (by.stack ?? '').split('\n').find((l) => /daemon\/src\/(?!clock\.ts)/.test(l));
      const ms = ends - systemClock.elapsed();
      return own === undefined || ms < 1_000 ? [] : [`${own.trim()}, for ${Math.round(ms / 1000)} s more`];
    });
  const stop = (): Promise<void> =>
    (stopped ??= running.stop().then(async () => {
      // What was cut off has a moment to clear up after itself.
      const end = systemClock.elapsed() + 2_000;
      while (left().length > 0 && systemClock.elapsed() < end)
        await new Promise<void>((resolve) => systemClock.setTimer(50, resolve));
      assert.deepEqual(left(), [], 'the daemon has stopped, and these timers go on');
    }));
  onEnd(t, stop);
  // Without the part that a test takes out, others may be out as well.
  if (o.unwired === undefined && o.torn === undefined && missing.length === 0) requireWhole();
  if (!hasSetUp && o.again === undefined) store.tx((tx) => setUp(tx));
  mac.memory.trust(owner);
  await host.port('hostRules').ask();

  const clients = new ScriptedClients(t, { port, clock });
  const phone = clients.device('phone');
  if (o.phoneKeys !== undefined) Object.assign(phone, o.phoneKeys);
  if (o.again === undefined) {
    // To the owner this is the first device. The one that signed the limits is a row of the test, and is asked nothing.
    const ofTest = store.readTx((r) => r.prepare('SELECT id, kind FROM devices').all());
    const be = (kind: (d: (typeof ofTest)[number]) => string): void =>
      store.tx((tx) => {
        for (const d of ofTest)
          tx.prepare('UPDATE devices SET kind = ? WHERE id = ?').run([kind(d), String(d['id'])]);
      });
    be(() => 'node');
    await phone.pair(host.port('pairing').begin().qr);
    be((d) => String(d['kind']));
    if (o.hosted !== undefined && o.hosted.isUnsigned !== true)
      await signNotice(phone, o.hosted.operatorName);
  }
  const rows: WholeDaemon['rows'] = (sql, ...params) => {
    if (stopped === null) return store.readTx((r) => r.prepare(sql).all(params));
    const db = new DatabaseSync(dir.database, { readOnly: true, timeout: 5_000 });
    try {
      return db.prepare(sql).all(...params);
    } finally {
      db.close();
    }
  };
  const yes = async (
    card: ApprovalCard,
    digest: string,
    by: ScriptedDevice,
    decision: 'once' | 'task',
  ): Promise<void> => {
    const { actionId, epoch, expiresAt, policyVersion, earlier } = card;
    const said: ApprovalBody = {
      ...{ v: 1, kind: 'approval', actionId, digest, decision, expiresAt, epoch, policyVersion },
      ...{ deviceId: by.id, nonce: by.nonce() },
      // The owner has seen on the card what may have gone before, and says yes despite it.
      ...(earlier.length === 0 ? {} : { despite: earlier.map((e) => e.id) }),
    };
    if (by.approve === null) throw new Error('this device cannot approve');
    const key = by.approve;
    const signed = (kind: 'approval' | 'grant', given: object): JsonObject => {
      const body = canonicalJson(given as JsonObject);
      return { kind, body, keyId: key.keyId, signature: key.sign(body) };
    };
    const grant = decision === 'once' ? undefined : (card.grant ?? assert.fail('the card offers no grant'));
    // A daemon that is a process of its own keeps its database to itself, so only an answer that needs the run asks for it.
    const runOf = (): string =>
      String(rows('SELECT run_id FROM actions WHERE id = ?', actionId)[0]?.['run_id']);
    const own = { deviceId: by.id, nonce: by.nonce(), issuedAt: clock.now() };
    await by.change('POST', `/actions/${actionId}/decision`, {
      ...{ decision, authority: signed('approval', said) },
      ...(grant === undefined
        ? {}
        : { grant: signed('grant', { ...grant, scope: 'task', runId: runOf(), ...own }) }),
    });
  };
  const x: WholeDaemon = {
    ...{ host, store, port, script, server, mac, root, lines, phone, clients, rows },
    later: (ms) => void (passed += ms),
    async waited(ms) {
      passed += ms;
      const due = [...timers].filter((x) => x.at <= clock.elapsed()).sort((a, b) => a.at - b.at);
      for (const timer of due) {
        if (timers.has(timer)) timer.fire();
        await Promise.resolve();
      }
    },
    due: () => [...timers].map((x) => x.at),
    setClock: (by) => void (off += by),
    stop,
    signIn: () =>
      store.tx((tx) => {
        if (phone.approve !== null) setUp(tx, signerOf(phone.id, phone.approve));
      }),
    async thread() {
      const { thread } = await phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });
      return (thread as { id: string }).id;
    },
    async settled(runId, but = 'queued') {
      const moves = ['queued', 'running', but];
      // What waits for another run goes on by itself.
      const state = (): string => {
        const [run] = rows('SELECT state, needs FROM runs WHERE id = ?', runId);
        return run?.['needs'] === 'child' ? 'running' : String(run?.['state']);
      };
      /** As the phone hears of it. */
      const heard = (): string => {
        const told = phone.applied().flatMap((e) => (e.type === 'run.state' ? [e.payload] : []));
        const last = told.findLast((p) => p.runId === runId);
        return last?.needs === 'child' ? 'running' : (last?.state ?? 'queued');
      };
      const look = process === null ? state : heard;
      // A daemon that is a process of its own shares the machine with the other tests, and reading a table starts one more.
      const end = clock.elapsed() + 120_000;
      while (process !== null && moves.includes(heard()) && clock.elapsed() < end) await phone.sync();
      // The other tests share the machine, and a run with a crash or a Chrome in it takes long enough by itself.
      await until(`the run rests, which was ${look()}`, () => !moves.includes(look()), 120_000);
      return look();
    },
    async ask(threadId, text) {
      return x.settled((await phone.send(threadId, text))['runId'] as string);
    },
    device: (kind) => clients.device(kind),
    async approve(shown, by = phone, decision = 'once') {
      if (shown !== undefined) {
        await yes(shown, sha256Hex(shown.digestInput), by, decision);
        return '';
      }
      const [card] = rows(
        `SELECT c.action_id, c.run_id, c.body, a.digest FROM cards c JOIN actions a ON a.id = c.action_id
         WHERE c.kind = 'approval' AND c.state = 'open'`,
      );
      if (card === undefined) throw new Error('nothing waits for a yes');
      await yes(JSON.parse(String(card['body'])) as ApprovalCard, String(card['digest']), by, decision);
      return String(card['run_id']);
    },
    async asProcess(env = {}, main) {
      await stop();
      const child = await startDaemon(t, {
        ...{ data: root, port, env, ...(main === undefined ? {} : { main }) },
        helper: {
          ...{ fixtures: o.fixtures ?? {}, secrets: Object.fromEntries(secrets), memory: mac.memory },
          ...(o.switches === undefined ? {} : { switches: o.switches }),
        },
      });
      // The Keychain outlives each of them.
      ({ secrets } = child.helper);
      // Its gateway listens before any module begins to work.
      await child.logged('start.step', { step: 'work' });
      process = child;
      void child.ended.then(() => (process = null));
      return child;
    },
  };
  return x;
}
