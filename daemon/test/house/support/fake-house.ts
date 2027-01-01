import { duplexPair } from 'node:stream';
import type { TestContext } from 'node:test';
import type { DeviceId, HouseKind, HouseLinkId, HouseNow, HouseState, PartId } from '@xinu/proto';
import type { Candidate, Described, PairProof, Paired, PairedPart, Reach, State } from '@xinu/proto/house';
import type { Cause } from '../../../src/house/acts.ts';
import { House, type HouseOptions } from '../../../src/house/house.ts';
import { Authorities } from '../../../src/house/local/authority.ts';
import { HouseError } from '../../../src/house/local/fault.ts';
import { HouseProgram } from '../../../src/house/local/program.ts';
import { ABILITIES, type Ability, type Value, asTold } from '../../../src/house/model.ts';
import type {
  ActResult,
  Channel,
  HostSide,
  HouseDriver,
  NearSide,
  Piece,
  Seen,
  Sign,
} from '../../../src/house/ports.ts';
import { idMaker } from '../../../src/ids.ts';
import type { Nodes } from '../../../src/nodes/ports.ts';
import { FakeClock } from '../../support/fake-clock.ts';
import { onEnd } from '../../support/on-end.ts';
import type { Tx } from '../../../src/store/index.ts';
import { tempStore } from '../../support/temp-store.ts';
import { lines } from './program.ts';

const pad = (n: number): string => String(n).padStart(26, '0');
export const prt = (n: number): PartId => `prt_${pad(n)}`;
export const dev = (n: number): DeviceId => `dev_${pad(n)}`;
export const FABRIC: HouseLinkId = `hl_${pad(1)}`;
export const BRIDGE: HouseLinkId = `hl_${pad(2)}`;
/** A further Mac of the owner, and with it the house in which it stands. */
export const LAKE = `dev_${pad(66)}`;

export interface FakePart {
  name: string;
  kind: HouseKind;
  told: Partial<Record<Ability, Value>>;
  tells?: boolean;
  room?: string;
  model?: string;
  limits?: PairedPart['limits'];
}

/** A look at one of its cameras. */
export interface FakeLook {
  part: string;
  sound: boolean;
  tell: (p: Piece) => void;
  signal: AbortSignal;
  /** The camera stops by itself, or fails. */
  ends: (e?: Error) => void;
}

/** A driver whose devices are numbers in a table. A test says what each of them answers, and what it tells by itself. */
export class FakeDriver implements HouseDriver {
  readonly name = 'matter';
  readonly abilities = ABILITIES;
  readonly #clock: Pick<FakeClock, 'now'>;
  readonly parts = new Map<string, FakePart & { device: DeviceId }>();
  readonly links = new Map<string, { link: Paired['link']; devices: Set<DeviceId> }>();
  /** Every request that got here, by its name. */
  readonly asked: string[] = [];
  /** What a part answers to an act. Without a word it does as it is told. */
  readonly answers = new Map<string, () => Promise<ActResult['result']>>();
  /** What is added by a code. */
  readonly codes = new Map<string, () => Paired>();
  leaves = true;
  /** Devices that sleep at the start and have not spoken yet. */
  readonly awaited = new Set<number>();
  /** What it says of its files at the next start. */
  damaged: Described['damaged'];
  /** Links of which it has not heard all that hangs on them. */
  readonly partial = new Set<string>();
  /** It cannot read yet what it keeps. */
  isUnread = false;
  /** What it says that it was told by part, when that is old. */
  readonly stored = new Map<string, State[]>();
  /** Set by a test: a removal gets no answer, or fails. */
  hold: (() => Promise<void>) | null = null;
  #tell: ((s: State, by?: 'switch' | 'maker') => void) | null = null;
  #reach: ((r: Reach) => void) | null = null;
  #paired: ((p: Paired) => void) | null = null;
  #anew: (() => void) | null = null;

  constructor(clock: Pick<FakeClock, 'now'>) {
    this.#clock = clock;
  }

  /** Puts a device of one part into the house, or as many as are given. */
  has(n: number, part: FakePart, link: Paired['link'] = MATTER): this {
    // Its own copy: what it tells later is not told of the next house.
    this.parts.set(prt(n), { ...part, told: { ...part.told }, device: dev(n) });
    const at = this.links.get(link.id) ?? { link, devices: new Set() };
    at.devices.add(dev(n));
    this.links.set(link.id, at);
    return this;
  }
  loses(n: number): void {
    this.parts.delete(prt(n));
    for (const { devices } of this.links.values()) devices.delete(dev(n));
  }

  #state = (part: string, ability: Ability, value: Value, source: HouseState['source']): State => ({
    ...{ part, ability, value, at: this.#clock.now(), source },
  });
  tells(n: number, ability: Ability, value: Value, by?: 'switch' | 'maker'): void {
    const part = this.parts.get(prt(n));
    if (part !== undefined) part.told[ability] = value;
    this.#tell?.(this.#state(prt(n), ability, value, 'told'), by);
  }
  isNow(n: number, state: Reach['state'], more: Pick<Reach, 'isAwaited' | 'heardAt'> = {}): void {
    this.#reach?.({ device: dev(n), state, since: this.#clock.now(), ...more });
  }
  isAnew = (): void => this.#anew?.();
  says(link: string): void {
    const p = this.of(link);
    if (p !== undefined) this.#paired?.(p);
  }

  of(link: string): Paired | undefined {
    const at = this.links.get(link);
    if (at === undefined) return undefined;
    return {
      ...(this.partial.has(link) ? { isPart: true as const } : {}),
      link: at.link,
      devices: [...at.devices].map((id) => {
        const own = [...this.parts].filter(([, p]) => p.device === id);
        const [, first] = own[0] ?? [];
        return {
          ...{ id, kind: first?.kind ?? 'other', maker: 'Fake' },
          ...(first?.room === undefined ? {} : { room: first.room }),
          ...(first?.model === undefined ? {} : { model: first.model }),
          parts: own.map(([part, p]) => ({
            ...{ id: part, name: p.name, kind: p.kind, tells: p.tells ?? true },
            abilities: Object.keys(p.told) as Ability[],
            ...(p.limits === undefined ? {} : { limits: p.limits }),
          })),
        };
      }),
    };
  }

  find = (signs: readonly Sign[]): Candidate[] =>
    signs
      .filter(({ type }) => type.startsWith('matter'))
      .map((s) => ({
        ...{ key: `matter:${s.host}`, sign: s.type, driver: 'matter', shown: '', known: false, way: 'code' },
      }));
  knows = (): boolean => true;
  #isAwaited = (device: string): boolean => [...this.awaited].some((n) => dev(n) === device);
  paired = (): Paired[] => [...this.links.keys()].flatMap((l) => this.of(l) ?? []);
  states = (): State[] =>
    [...this.parts].flatMap(
      ([id, p]) =>
        this.stored.get(id) ??
        (Object.entries(p.told) as [Ability, Value][]).map(([a, v]) => ({
          ...this.#state(id, a, v, 'told'),
          ...(this.#isAwaited(p.device) ? { isOld: true as const } : {}),
        })),
    );
  reaches = (): Reach[] =>
    [...this.links.values()].flatMap((l) =>
      [...l.devices].map((device) => {
        const isAwaited = this.#isAwaited(device);
        const since = this.#clock.now();
        return isAwaited
          ? { device, state: 'sleeping' as const, since, isAwaited }
          : { device, state: 'ok' as const, since };
      }),
    );

  pair(_: Candidate | null, proof: PairProof): Promise<Paired> {
    this.asked.push('pair');
    const made = 'code' in proof ? this.codes.get(proof.code) : undefined;
    return made === undefined ? Promise.reject(new HouseError('wrong_code')) : Promise.try(made);
  }
  holds = (ref: string): boolean =>
    this.paired().some((p) => p.link.id === ref || p.devices.some((d) => d.id === ref));
  /** Whether each removal was said to be the last one. */
  readonly lasts: boolean[] = [];
  async forget(): Promise<number> {
    this.asked.push('forget');
    await this.hold?.();
    const count = this.links.size;
    this.links.clear();
    this.parts.clear();
    return this.leaves ? 0 : count;
  }
  async unpair(ref: string, _: AbortSignal, isLast = false): Promise<boolean> {
    this.asked.push('unpair');
    this.lasts.push(isLast);
    await this.hold?.();
    for (const [id, { link, devices }] of [...this.links]) {
      for (const d of [...devices])
        if (id === ref || d === ref) {
          devices.delete(d);
          for (const [part, p] of [...this.parts]) if (p.device === d) this.parts.delete(part);
        }
      // A bridge with nothing behind it is still ours.
      if (id === ref || (link.kind === 'fabric' && devices.size === 0)) this.links.delete(id);
    }
    return this.leaves;
  }
  async act(
    part: string,
    ability: Ability,
    value: Value,
    o?: { quiet?: boolean; isSigned?: boolean },
  ): Promise<ActResult> {
    const how = `${o?.quiet === true ? ' quiet' : ''}${o?.isSigned === true ? ' signed' : ''}`;
    this.asked.push(`act ${ability} ${JSON.stringify(value)}${how}`);
    const result = (await this.answers.get(part)?.()) ?? 'confirmed';
    const p = this.parts.get(part);
    if (result === 'confirmed' && p !== undefined) p.told[ability] = asTold(ability, value, p.told[ability]);
    return { result, at: this.#clock.now() };
  }
  read(part: string): Promise<State[]> {
    this.asked.push('read');
    const told = Object.entries(this.parts.get(part)?.told ?? {}) as [Ability, Value][];
    return Promise.resolve(told.map(([a, v]) => this.#state(part, a, v, 'read')));
  }
  watch(
    tell: (s: State, by?: 'switch' | 'maker') => void,
    reach: (r: Reach) => void,
    paired: (p: Paired) => void,
    anew: () => void,
  ): () => void {
    [this.#tell, this.#reach, this.#paired, this.#anew] = [tell, reach, paired, anew];
    return () => {
      this.#tell = null;
      this.#reach = null;
      this.#paired = null;
      this.#anew = null;
    };
  }
  /** Every look that was asked of a camera, in their order. */
  readonly looks: FakeLook[] = [];
  look(part: string, o: Pick<FakeLook, 'sound' | 'tell' | 'signal'>): Promise<void> {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    this.looks.push({ part, ...o, ends: (e) => (e === undefined ? resolve() : reject(e)) });
    o.signal.addEventListener('abort', () => resolve());
    return promise;
  }
  start = (): Promise<void> => Promise.resolve();
  stop = (): Promise<void> => Promise.resolve();
}
export const MATTER: Paired['link'] = { id: FABRIC, driver: 'matter', kind: 'fabric', name: 'Matter' };
export const HUB: Paired['link'] = { id: BRIDGE, driver: 'matter', kind: 'bridge', name: 'Hall bridge' };

/** What is added to the program in the house elsewhere. */
export const THERE: Paired['link'] = { ...MATTER, id: `hl_${pad(3)}` };

/** The host's side, with the program in this process. It counts how often it was started. */
export class FakeHost implements HostSide {
  readonly #make: (channel: Channel) => HouseProgram;
  readonly #clock: Pick<FakeClock, 'now'>;
  #mark: Seen;
  #moved: ((m: Seen) => void) | null = null;
  #end: (() => void) | null = null;
  starts = 0;
  stops = 0;
  /** Set by a test: the program does not start. */
  isBroken = false;

  constructor(mark: string | null, clock: Pick<FakeClock, 'now'>, make: (channel: Channel) => HouseProgram) {
    this.#clock = clock;
    this.#mark = asMark(mark, clock.now());
    this.#make = make;
  }
  mark = (): Promise<Seen> => Promise.resolve(this.#mark);
  get seen(): Seen {
    return this.#mark;
  }
  onMark(fn: (m: Seen) => void): void {
    this.#moved = fn;
  }
  /** `passing`: nothing tells that network from another one. `since`: when the connection came up. */
  moves(to: string | null, passing = false, since = this.#clock.now()): void {
    this.#mark = asMark(to, since, passing);
    this.#moved?.(this.#mark);
  }
  async start(): Promise<Channel> {
    this.starts += 1;
    if (this.isBroken) throw new Error('it does not start');
    const [mine, theirs] = duplexPair();
    const ends: (() => void)[] = [];
    const channel = { stream: mine, onEnd: (fn: () => void) => void ends.push(fn) };
    const program = this.#make({ stream: theirs, onEnd: () => undefined });
    this.#end = () => {
      this.#end = null;
      void program.stop();
      mine.destroy();
      for (const fn of ends) fn();
    };
    // It says that it is ready once somebody listens.
    queueMicrotask(() => void program.start());
    return Promise.resolve(channel);
  }
  stop(): Promise<void> {
    this.stops += 1;
    this.#end?.();
    return Promise.resolve();
  }
  /** The program ends by itself. */
  dies(): void {
    this.#end?.();
  }
}
/** `unknown` is no name of a network: Xinu Host cannot tell yet. */
const asMark = (mark: string | null, since: number, passing = false): Seen =>
  mark === null || mark === 'unknown' ? mark : { mark, link: 'wifi', since, ...(passing ? { passing } : {}) };

const signOf = (s: Partial<Sign> & { host: string }): Sign => ({
  ...{ type: 'matter_new', name: s.host, address: '127.0.0.1', port: 1, text: {} },
  ...s,
});
/** The port of the further Macs with one of them, which the owner has let help with the house it stands in. */
export function oneMac(host: FakeHost): Nodes {
  const none = (): never => {
    throw new Error('no files here');
  };
  const signed = { id: LAKE, name: 'Lake house', mark: 'lake' };
  return {
    isOpen: true,
    list: () => [{ id: LAKE, name: 'A laptop', online: host.seen !== null, lastSeenAt: 0 }],
    desks: { isOpen: false, may: none, can: none, call: none, end: none, hears: none },
    files: { macs: () => [], folders: none, list: none, find: none, read: none },
    onChange: () => undefined,
    houseOf: (_, id) => (id === LAKE ? signed : null),
    hostOf: () => host,
    mayPair: () => undefined,
  };
}
export const putLake = (x: Tx): void => {
  x.prepare(
    `INSERT INTO devices (id, name, kind, host_installed, state, sign_pub, sign_key_id, namespaces, capabilities,
       last_seen_at, created_at) VALUES (?, 'A laptop', 'node', 0, 'enrolled', 'lake', 'lake', '[]', '[]', 1, 1)`,
  ).run([LAKE]);
  x.prepare("INSERT INTO house_homes (id, name, created_at) VALUES (?, 'Lake house', 1)").run([LAKE]);
};

/** The house of `xinud` over a fake driver, on a clock that a test moves. */
export async function fakeHouse(
  t: TestContext,
  o: {
    mark?: string | null;
    confirmed?: boolean;
    named?: true;
    has?: (d: FakeDriver) => void;
    /** With it a connector for one thing at home can be signed here. */
    near?: NearSide;
    connections?: HouseOptions['connections'];
    /** With it another Mac stands in the lake house, where these things are. */
    there?: (d: FakeDriver) => void;
    /** The devices of the owner that look at a camera. */
    screen?: HouseOptions['screen'];
  } = {},
) {
  const { store, clock, blobs } = tempStore(t);
  let end = (): Promise<void> => Promise.resolve();
  // Before the store is closed, as in the daemon.
  onEnd(t, () => end());
  const log = lines();
  const driver = new FakeDriver(clock);
  o.has?.(driver);
  let hear: ((s: Sign) => void) | null = null;
  /** Who answers when the house asks where a thing is. */
  const isThere: Sign[] = [];
  /** Why nobody in the home can be asked, while that is so. */
  const asks: { fails: Error | null } = { fails: null };
  const signs = {
    open: (_: unknown, tell: (s: Sign) => void) => {
      hear = tell;
      return () => (hear = null);
    },
    ask: () => (asks.fails === null ? Promise.resolve() : Promise.reject(asks.fails)),
    hear: (type: string, tell: (s: Sign) => void) => {
      for (const s of isThere) if (s.type === type) tell(s);
      return () => undefined;
    },
  };
  let hearThere: ((s: Sign) => void) | null = null;
  const hearsThere: typeof signs.open = (_, tell) => {
    hearThere = tell;
    return () => (hearThere = null);
  };
  /** What the program knows of the owner's keys. `support/owner.ts` says them to it, as Xinu Host does. */
  const authorities = new Authorities(clock);
  const authoritiesThere = new Authorities(clock);
  const host = new FakeHost(
    o.mark === undefined ? 'home' : o.mark,
    clock,
    ({ stream }) => new HouseProgram({ stream, signs, drivers: [driver], clock, log, authorities }),
  );
  const lake = new FakeDriver(clock);
  o.there?.(lake);
  const lakeHost = new FakeHost(
    'lake',
    clock,
    ({ stream }) =>
      new HouseProgram({
        ...{ stream, drivers: [lake], clock, log, authorities: authoritiesThere },
        signs: { ...signs, open: hearsThere },
      }),
  );
  if (o.there !== undefined) store.tx(putLake);
  const newId = idMaker(clock);
  /** What a phone that looks at the house was told live: the last word on each key, and how often there was one. */
  const live: { last: Map<string, HouseNow>; count: number; told: (now: HouseNow) => void } = {
    ...{ last: new Map(), count: 0, told: () => undefined },
  };
  const look = (key: string, make: () => HouseNow | null): void => {
    const now = make();
    if (now === null) return;
    live.last.set(key, now);
    live.count += 1;
    live.told(now);
  };
  const make = (): House =>
    new House({
      ...{ host, clock, log: () => log, store: () => store, newId, live: look },
      ...(o.near === undefined ? {} : { near: o.near }),
      ...(o.connections === undefined ? {} : { connections: o.connections }),
      ...(o.there === undefined ? {} : { nodes: () => oneMac(lakeHost) }),
      ...(o.screen === undefined ? {} : { screen: o.screen }),
    });
  const house = make();
  if (o.confirmed !== false) store.tx((x) => house.confirm(x, 'home'));
  await house.begin();
  await house.keeper.settle();
  if (o.there !== undefined) {
    await house.homes.of(LAKE).keeper.settle();
    await house.find(LAKE);
  }
  // What is there from the start was added before.
  if (driver.parts.size > 0 || lake.parts.size > 0) {
    await house.find();
    await clock.advance(31_000);
    // By the owner. A name that a device gave itself stands in quotation marks.
    if (o.named === true) store.tx((x) => x.prepare("UPDATE house_parts SET name_by = 'owner'").run([]));
  }
  end = house.end;
  return {
    ...{
      house,
      host,
      driver,
      authorities,
      clock,
      store,
      blobs,
      log,
      make,
      live,
      isThere,
      asks,
      lake,
      lakeHost,
    },
    authoritiesThere,
    hears: (s: Partial<Sign> & { host: string }) => hear?.(signOf(s)),
    /** The same at the lake house. */
    hearsThere: (s: Partial<Sign> & { host: string }) => hearThere?.(signOf(s)),
    view: () => store.readTx((r) => house.view(r)),
    part: (n: number) => store.readTx((r) => house.view(r)).parts.find((p) => p.id === prt(n)),
    /** The one thread, in which a notice of the house stands. */
    hasThread: () =>
      store.tx((x) =>
        x
          .prepare(
            `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, created_at)
             VALUES (?, 'main', 'personal', 'A thread', 1, '{"private":false,"untrusted":false,"spaces":[]}', '[]', 1)`,
          )
          .run([`thr_${'0'.repeat(26)}`]),
      ),
    /** What the notices of the house say. */
    said: () =>
      store
        .readTx((r) => r.prepare("SELECT body FROM cards WHERE kind = 'house' ORDER BY id").all([]))
        .map((c) => (JSON.parse(String(c['body'])) as { line: string }).line),
    log_: () => store.readTx((r) => r.prepare('SELECT * FROM house_log ORDER BY id').all([])),
    act: (n: number, ability: Ability, value: Value, cause: Cause = 'you:dev_1') =>
      store.tx((x) => house.start(x, [{ part: prt(n), ability, value }], cause, clock.now() - 20)),
  };
}
