import type { TestContext } from 'node:test';
import type {
  ClientEntry,
  JsonObject,
  MessageBlock,
  MissedEntry,
  OwnerSigned,
  PairingOffer,
  Proof,
} from '@xinu/proto';
import { type SigningKey, keyIdOf, newKey } from '@xinu/proto/keys';
import type { DaemonModule, Host, Running, StartOptions } from '../../src/host.ts';
import { derivedFrom } from '../../src/helper/identity.ts';
import { signProof } from '../../src/gateway/identity.ts';
import { gatewayModule } from '../../src/gateway/module.ts';
import { type Address, loopback } from '../../src/gateway/loopback.ts';
import type {
  DecisionPort,
  IdentityKey,
  LedgerPort,
  Listener,
  PairingHost,
} from '../../src/gateway/ports.ts';
import { XinuError } from '../../src/errors.ts';
import type { LinkedRunsPort, PauseSwitch } from '../../src/engine/types.ts';
import { StoredAuditLog } from '../../src/audit/log.ts';
import { mountAudit } from '../../src/policy/routes.ts';
import type { AuditSink, EngineControl } from '../../src/ports.ts';
import type { Tx } from '../../src/store/index.ts';
import type { DataDir } from '../../src/store/datadir.ts';
import type { FakeClock } from './fake-clock.ts';
import { type FakeStart, fakeModule, fakeStart } from './fake-start.ts';
import { quickStore } from './quick-store.ts';
import { shipped } from './shipped.ts';
import { NO_LABELS } from './temp-store.ts';

export const identityOf = (key: SigningKey): IdentityKey => ({
  publicKey: () => key.publicKey,
  sign: (data) => Buffer.from(key.sign(data), 'base64url'),
  derive: (label) => derivedFrom(key.privateText(), label),
});

/** An engine that runs nothing, keeps what it was told, and stops a run at the words `stop` and `cancel`. */
export class FakeEngine implements EngineControl {
  readonly told: string[] = [];
  readonly #h: () => Host;

  constructor(host: () => Host) {
    this.#h = host;
  }

  notify(threadId: string): void {
    this.told.push(`notify ${threadId}`);
  }

  steer(runId: string, messageId: string): void {
    this.told.push(`steer ${runId} ${messageId}`);
  }

  stopsRun(threadId: string, blocks: MessageBlock[]): string | null {
    const [first] = blocks;
    if (first?.type !== 'text' || !['stop', 'cancel'].includes(first.text.toLowerCase())) return null;
    const row = this.#h().store.readTx((r) =>
      r.prepare("SELECT id FROM runs WHERE thread_id = ? AND state IN ('queued', 'running')").get([threadId]),
    );
    return row === undefined ? null : String(row['id']);
  }

  stopRunsOf(_: Tx, { runs }: { runs: readonly string[] }): number {
    this.told.push(`stop runs ${runs.length}`);
    return runs.length;
  }

  pause(by: string): Promise<void> {
    this.told.push(`pause ${by}`);
    return Promise.resolve();
  }

  resume(by: string): Promise<void> {
    this.told.push(`resume ${by}`);
    return Promise.resolve();
  }

  lookAgain(actionId: string): Promise<void> {
    this.told.push(`look again ${actionId}`);
    return Promise.resolve();
  }

  underWay(runId: string): boolean {
    const row = this.#h().store.readTx((r) => r.prepare('SELECT state FROM runs WHERE id = ?').get([runId]));
    return ['queued', 'running', 'needs_owner'].includes(String(row?.['state']));
  }

  cancel(runId: string, by: string): void {
    this.told.push(`cancel ${runId} ${by}`);
    this.#h().store.tx((t) => {
      const row = t.prepare('SELECT thread_id FROM runs WHERE id = ?').get([runId]);
      t.prepare("UPDATE runs SET state = 'cancelled' WHERE id = ?").run([runId]);
      // What the run was to read is its own, as the real engine has it.
      t.prepare(
        "UPDATE messages SET run_id = ? WHERE thread_id = ? AND role = 'owner' AND run_id IS NULL",
      ).run([runId, String(row?.['thread_id'])]);
      const payload = { runId, state: 'cancelled' } as const;
      t.append({ type: 'run.state', threadId: String(row?.['thread_id']), payload });
    });
  }
}

/** The switch of the engine: the row and the event, and the barrier that only memory holds. */
export class FakeSwitch implements PauseSwitch {
  barrier = false;
  /** Whether the barrier was up at each write. */
  readonly writes: { on: boolean; barrier: boolean }[] = [];
  readonly #h: () => Host;

  constructor(host: () => Host) {
    this.#h = host;
  }

  held: string | null = null;
  get isHeld(): boolean {
    return this.held !== null;
  }

  begin(): void {
    this.barrier = true;
  }

  hold(by: string): void {
    this.held = by;
  }

  write(t: Tx, on: boolean, by: string): void {
    this.writes.push({ on, barrier: this.barrier });
    const value = on ? '1' : '0';
    const { changes } = t
      .prepare("UPDATE meta SET value = ? WHERE key = 'paused' AND value <> ?")
      .run([value, value]);
    if (changes === 0) return;
    this.#h()
      .port('audit')
      .append(t, { kind: on ? 'pause' : 'resume', body: { by } });
    t.append({ type: on ? 'system.paused' : 'system.resumed', payload: { by } });
  }

  /** It knows of one pause alone, which its resume ends. */
  stillHeld(): null {
    return null;
  }

  after(): Promise<void> {
    const row = this.#h().store.readTx((r) => r.prepare("SELECT value FROM meta WHERE key = 'paused'").get());
    this.barrier = this.isHeld || row?.['value'] === '1';
    return Promise.resolve();
  }
}

/** Writes real rows, with hashes that chain nothing. `fails` makes each append throw. */
export class FakeAudit implements AuditSink {
  fails = false;
  readonly entries: { kind: string; body: JsonObject }[] = [];

  append(t: Tx, e: { kind: string; body: JsonObject }): void {
    if (this.fails) throw new XinuError('tool_failed', 'the audit log cannot be written');
    this.entries.push(e);
    const n = Number(t.prepare('SELECT ifnull(max(n), 0) + 1 AS n FROM audit_log').get()?.['n']);
    t.prepare(
      `INSERT INTO audit_log (n, prev_hash, hash, kind, body, salt, body_digest, at, created_at)
       VALUES (?, '', ?, ?, ?, '', '', 0, 0)`,
    ).run([n, `hash-${n}`, e.kind, JSON.stringify(e.body)]);
  }
}

/** Xinu Host as the daemon sees it: the owner's answer there, and the approval keys the helper holds. */
export class FakePairingHost implements PairingHost {
  /** What the owner does at the Mac; `silent` never answers. */
  owner: 'yes' | 'no' | 'silent' = 'yes';
  /** What the helper says to an enrolment. */
  helper: 'yes' | 'no' | 'fails' = 'yes';
  /** Whether closing a window fails. */
  fails = false;
  readonly asked: Parameters<PairingHost['confirm']>[0][] = [];
  readonly enrolled: { deviceId: string; keyId?: string; owner: OwnerSigned; offer: PairingOffer }[] = [];
  /** Runs while the helper works on an enrolment. */
  meanwhile: () => void | Promise<void> = () => undefined;
  readonly keys = new Map<string, 'active' | 'pending' | 'retired'>();
  readonly forgotten: string[] = [];
  readonly calls: string[] = [];
  /** The attempts whose window was closed from here. */
  readonly cancelled: string[] = [];
  readonly #h: () => Host;

  constructor(host: () => Host) {
    this.#h = host;
  }

  async confirm(p: Parameters<PairingHost['confirm']>[0]): Promise<boolean> {
    this.asked.push(p);
    if (this.owner === 'no') return false;
    if (this.owner === 'silent') return new Promise(() => undefined);
    const { approvePub } = JSON.parse(p.request.body) as { approvePub?: string };
    const keyId = approvePub === undefined ? undefined : keyIdOf(approvePub);
    const said = await this.#h()
      .port('pairing')
      .hostSaidYes(p.pairingId, ...(keyId === undefined ? [] : [keyId]));
    if (said === 'active' && keyId !== undefined) this.keys.set(keyId, 'active');
    return said === 'active';
  }

  cancel(pairingId: string): Promise<void> {
    this.cancelled.push(pairingId);
    return this.fails ? Promise.reject(new Error('the helper broke')) : Promise.resolve();
  }

  async enrol(p: {
    deviceId: string;
    keyId?: string;
    owner: OwnerSigned;
    offer: PairingOffer;
  }): Promise<boolean> {
    const isKnown = this.enrolled.some(
      (e) => e.deviceId === p.deviceId && this.keys.get(e.keyId ?? '') === 'active',
    );
    this.enrolled.push(p);
    // The first key of a device counts at once, as at Xinu Host.
    if (p.keyId !== undefined && this.helper !== 'no') this.keys.set(p.keyId, isKnown ? 'pending' : 'active');
    await this.meanwhile();
    if (this.helper === 'fails') throw new Error('the helper broke');
    return this.helper === 'yes';
  }

  forget(deviceId: string, keyIds: string[]): Promise<void> {
    this.calls.push(`forget ${deviceId}`);
    this.forgotten.push(deviceId);
    for (const id of keyIds) this.keys.set(id, 'retired');
    return Promise.resolve();
  }

  retire(keyId: string, activates?: string): Promise<void> {
    this.calls.push(`retire ${keyId}${activates === undefined ? '' : ` for ${activates}`}`);
    this.keys.set(keyId, 'retired');
    if (activates !== undefined && this.keys.get(activates) === 'pending') this.keys.set(activates, 'active');
    return Promise.resolve();
  }
}

/** The ledger of L34, in memory. */
export class FakeLedger implements LedgerPort {
  readonly lines: MissedEntry[] = [];
  readonly waits = new Set<string>();
  readonly applied: ClientEntry[] = [];
  /** How many lines were handed out, all calls together. */
  handed = 0;
  readonly #h: () => Host;

  constructor(host: () => Host) {
    this.#h = host;
  }

  add(kind: MissedEntry['kind'], id: string, refs: string[]): Proof {
    const proof = signProof(this.#h().port('identity'), { v: 1, kind, id, refs });
    this.lines.push({ kind, id, refs, proof, n: this.lines.length + 1 });
    return proof;
  }

  pending(deviceId: string): boolean {
    return this.waits.has(deviceId);
  }

  deviceRevoked(_t: Tx, deviceId: string, keyIds: string[]): void {
    this.add('device', deviceId, keyIds);
  }

  revoked(deviceId: string, keyId: string): boolean {
    return this.lines.some(
      (l) => l.id === deviceId || l.id === keyId || (l.kind === 'device' && l.refs.includes(keyId)),
    );
  }

  keyRetired(_t: Tx, deviceId: string, keyId: string): void {
    this.add('key', keyId, [deviceId]);
  }

  hostApprovalOff(): void {}

  purged(_t: Tx, tombstoneId: string, refs: string[]): { n: number; proof: Proof } {
    const proof = this.add('purge', tombstoneId, refs);
    return { n: this.lines.length, proof };
  }

  apply(_t: Tx, deviceId: string, entries: ClientEntry[]): { applied: string[]; open: string[] } {
    this.waits.delete(deviceId);
    this.applied.push(...entries);
    return { applied: entries.map((e) => e.id), open: [] };
  }

  head(): number {
    return this.lines.length;
  }

  since(after: number, upTo: number, limit: number): MissedEntry[] {
    const lines = this.lines.filter((l) => l.n > after && l.n <= upTo).slice(0, limit);
    this.handed += lines.length;
    return lines;
  }

  proof(id: string): Proof | null {
    return this.lines.find((l) => l.id === id)?.proof ?? null;
  }
}

/** Takes the first decision on an action. The checks of the signature are L06. */
export class FakeDecisions implements DecisionPort {
  readonly taken: { actionId: string; decision: string }[] = [];

  #settle(
    t: Tx,
    d: { deviceId: string; actionId: string },
    decision: string,
  ): { id: string; undoUntil?: number } {
    const row = t.prepare("SELECT id FROM cards WHERE action_id = ? AND state = 'open'").get([d.actionId]);
    if (row === undefined) throw new XinuError('conflict', 'the action is decided');
    t.updateCard(String(row['id']), { state: 'resolved', resolvedBy: d.deviceId });
    this.taken.push({ actionId: d.actionId, decision });
    return { id: d.actionId };
  }

  decide(t: Tx, d: Parameters<DecisionPort['decide']>[1]): { id: string; undoUntil?: number } {
    return { ...this.#settle(t, d, d.decision), undoUntil: 1_800_000_010_000 };
  }

  deny(t: Tx, d: { deviceId: string; actionId: string }): { id: string } {
    return this.#settle(t, d, 'deny');
  }
}

export interface FakeGateway {
  f: FakeStart;
  clock: FakeClock;
  dir: DataDir;
  /** The daemon's key. The same in every start. */
  identity: SigningKey;
  /** Where the daemon listens now. */
  port: number;
  host: Host;
  running: Running;
  engine: FakeEngine;
  switch: FakeSwitch;
  audit: FakeAudit;
  mac: FakePairingHost;
  ledger: FakeLedger;
  decisions: FakeDecisions;
  stop(): Promise<void>;
  /** Stops the daemon and starts it on the same data folder. */
  restart(): Promise<void>;
  thread(o?: { privateTo?: string; title?: string; space?: string }): string;
  /** Rows of a query. */
  rows(sql: string, ...params: (string | number)[]): Record<string, unknown>[];
}

export interface GatewayOptions {
  /** Ports of later lanes to leave out. */
  without?: ('decision' | 'pairingHost')[];
  ledger?: boolean;
  /** The policy, the agent loop and the engine as `modules.ts` has them, in the place of the fakes. */
  realEngine?: boolean;
  modules?: DaemonModule[];
  /** Another recogniser for the vault's intake. */
  recognise?: Parameters<typeof gatewayModule>[0]['recognise'];
  /** Registers something as a module of its own, in its `wire`. */
  wire?: (h: Host) => void;
  address?: Address;
  /** Another way to the host than the port. */
  listener?: Listener;
  release?: boolean;
  buildKind?: StartOptions['buildKind'];
  /** A module may be left out of this start. */
  mayBeShort?: true;
}

const REAL: ReadonlySet<string> = new Set([...['models', 'agent-loop', 'policy', 'engine', 'views']]);

/** The gateway in a daemon with the real store, on a port of its own, with fakes for the lanes beside it. */
export async function fakeGateway(t: TestContext, o: GatewayOptions = {}): Promise<FakeGateway> {
  const f = fakeStart(t, { open: quickStore });
  const identity = newKey();
  const { without = [], address = { port: 0 } } = o;
  const g = { f, clock: f.clock, dir: f.dir, identity } as FakeGateway;
  const h = (): Host => g.host;
  g.engine = new FakeEngine(h);
  g.switch = new FakeSwitch(h);
  g.audit = new FakeAudit();
  g.mac = new FakePairingHost(h);
  g.ledger = new FakeLedger(h);
  g.decisions = new FakeDecisions();
  const beside = (): DaemonModule =>
    fakeModule('beside', {
      core: true,
      wire(host) {
        g.host = host;
        host.provide('identity', identityOf(identity));
        if (o.realEngine === true) {
          const none = (): Promise<never> =>
            Promise.reject(new XinuError('provider_auth', 'there is no key'));
          host.provide('secretSource', { get: none });
        } else {
          host.provide('engine', g.engine);
          // What it marks is stopped by the `cancel` behind it.
          host.provide('linkedRuns', { cancelIn: () => undefined } as unknown as LinkedRunsPort);
          host.provide('pauseSwitch', g.switch);
          host.provide('audit', g.audit);
          mountAudit(new StoredAuditLog({ store: () => host.store, clock: f.clock }));
        }
        if (!without.includes('pairingHost')) host.provide('pairingHost', g.mac);
        if (!without.includes('decision') && o.realEngine !== true) host.provide('decision', g.decisions);
        if (o.ledger === true) host.provide('ledgerPort', g.ledger);
        o.wire?.(host);
      },
    });
  const begin = async (): Promise<void> => {
    const listener = o.listener ?? loopback(address);
    const modules = [
      beside(),
      ...(o.realEngine === true
        ? shipped({ dir: f.dir, redactor: f.redactor, address }).filter(({ module }) => REAL.has(module.name))
        : []),
      ...(o.modules ?? []),
      gatewayModule({
        ...{ listener, release: o.release ?? false },
        ...(o.recognise === undefined ? {} : { recognise: o.recognise }),
      }),
    ];
    g.running = await f.start(modules, {
      ...(o.buildKind === undefined ? {} : { buildKind: o.buildKind }),
      ...(o.mayBeShort === undefined ? {} : { mayBeShort: o.mayBeShort }),
      steps: { serve: (host) => host.port('gateway').listen() },
    });
    // The address of the code is the one a client is given.
    const { pairingId, qr } = without.includes('pairingHost')
      ? { pairingId: '', qr: '{"host":":0"}' }
      : g.host.port('pairing').begin();
    g.port = Number((JSON.parse(qr) as { host: string }).host.split(':')[1]);
    if (!without.includes('pairingHost')) g.host.port('pairing').cancel(pairingId);
  };
  g.stop = async () => {
    const stopped = g.running.stop();
    await f.clock.advance(3000);
    await stopped;
  };
  g.restart = async () => {
    await g.stop();
    await begin();
  };
  g.thread = ({ privateTo, title = 'A thread', space = 'work' } = {}) => {
    const id = `thr_${String(++made).padStart(26, '0')}`;
    g.host.store.tx((tx) => {
      const labels = JSON.stringify(NO_LABELS);
      tx.prepare(
        `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, private_to, created_at)
         VALUES (?, 'primary', ?, ?, 1, ?, '[]', ?, ?)`,
      ).run([id, space, title, labels, privateTo ?? null, f.clock.now()]);
    });
    return id;
  };
  g.rows = (sql, ...params) =>
    g.host.store.readTx((r) =>
      r
        .prepare(sql)
        .all(params)
        .map((row) => ({ ...row })),
    );
  await begin();
  return g;
}
let made = 0;
