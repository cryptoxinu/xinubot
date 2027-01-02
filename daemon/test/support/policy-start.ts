import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import type {
  ApprovalBody,
  ApprovalCard,
  ApprovalDecision,
  BotRecord,
  GrantBody,
  Json,
  JsonObject,
  SignedAuthority,
  Labels,
  MandateBody,
  MessageBlock,
  OwnerBody,
  RouteId,
  TextBlock,
} from '@xinu/proto';
import { type BotsOptions, botsModule } from '../../src/bots/module.ts';
import type { Engine } from '../../src/engine/engine.ts';
import { engineModule, registerEffect } from '../../src/engine/module.ts';
import { type Reader, epochOf, readAction, readRun } from '../../src/engine/rows.ts';
import type { Action, HostProbe, Run, RunContext } from '../../src/engine/types.ts';
import { RunWorkspaces } from '../../src/engine/workspace.ts';
import type { DaemonModule, Host, ModuleEntry, PortMap, Running } from '../../src/host.ts';
import { idMaker } from '../../src/ids.ts';
import { OwnerSignedBodies } from '../../src/gateway/owner-signed.ts';
import { offerOf } from '../../src/policy/approvals.ts';
import { everydayOf } from '../../src/policy/mandates/rows.ts';
import { mint, putGrant } from '../../src/policy/minting.ts';
import { policyModule } from '../../src/policy/module.ts';
import type { ReadOwner } from '../../src/policy/owner-reader.ts';
import type { SecondLook } from '../../src/policy/second-look.ts';
import { modeOf } from '../../src/policy/settings.ts';
import {
  type ApprovalOutcome,
  type Decision,
  type LabelStore,
  type ProposedAction,
  storedFacts,
} from '../../src/policy/types.ts';
import type { CallContext } from '../../src/ports.ts';
import { routes } from '../../src/routes.ts';
import type { DataDir } from '../../src/store/datadir.ts';
import type { OpenedStore, SqlValue, Tx } from '../../src/store/index.ts';
import { unionLabels } from '../../src/store/tx.ts';
import { Tools } from '../../src/tools/registry.ts';
import type { Health } from '../../src/works.ts';
import { type Call, fixtureSpecs, fixtureSubjects } from '../fakes/fixture-tools.ts';
import { Counting } from './counting.ts';
import { type AtWork, type EngineTest, GB, atWork, queueRun, rest } from './engine-start.ts';
import type { FakeClock } from './fake-clock.ts';
import { type FakeStart, fakeModule, fakeStart } from './fake-start.ts';
import { takeOut } from './joins.ts';
import { signEveryday, signSheet } from './mandates.ts';
import { quickStore } from './quick-store.ts';
import { ScriptedWorker } from './scripted-worker.ts';
import { type Signer, enrol, newNonce, newSigner, putItem, signItem } from './signer.ts';
import { NO_LABELS, typed } from './temp-store.ts';

const HOUR = 60 * 60_000;
export const TAINTED: Labels = { ...NO_LABELS, untrusted: true };
export const PRIVATE: Labels = { ...NO_LABELS, private: true, privateSources: ['mail:box'] };
export const BOTH: Labels = { ...PRIVATE, untrusted: true };

/** Stands for the label store of the agent loop (L05): each thread holds what was read into it. */
export class FakeLabels implements LabelStore {
  readonly threads = new Map<string, ReturnType<LabelStore['read']>>();

  read(threadId: string): ReturnType<LabelStore['read']> {
    return structuredClone(this.threads.get(threadId) ?? { labels: NO_LABELS, sources: [] });
  }
  add(_t: Tx, threadId: string, l: Labels, stepId: string): void {
    const now = this.read(threadId);
    now.labels = unionLabels(now.labels, l);
    if (l.untrusted) now.sources.push({ stepId, tool: 'fixture_read', label: 'untrusted' });
    this.threads.set(threadId, now);
  }
  inherit(t: Tx, threadId: string, from: string): void {
    this.add(t, threadId, this.read(from).labels, '');
  }
  startSession(_t: Tx, threadId: string, carried: Labels): void {
    this.threads.set(threadId, { labels: carried, sources: [] });
  }
}

/** What the executor (L05) answers for one call. */
export interface Done {
  decision: Decision;
  action: Action | null;
  outcome: ApprovalOutcome | null;
}
interface Decide {
  by?: Signer;
  /** Changes of the body before it is signed. */
  body?: Partial<ApprovalBody>;
  /** Changes of the grant, or of the new term, that is signed with it; null sends none. */
  grant?: Partial<GrantBody> | null;
  /** Changes of the sheet that "From now on" signs. */
  sheet?: Partial<MandateBody>;
  deviceId?: string;
}

export interface PolicyTest {
  f: FakeStart;
  clock: FakeClock;
  labels: FakeLabels;
  worker: ScriptedWorker;
  service: Counting;
  /** What the Mac has free, as the engine is told. */
  host: Awaited<ReturnType<HostProbe['sample']>>;
  newId: ReturnType<typeof idMaker>;
  /** The device that signs unless a test says another. */
  phone: Signer;
  /** Accounts of the space `work`: a mailbox, a Slack workspace, a server and the owner's own texts. */
  mail: string;
  slack: string;
  server: string;
  texts: string;
  port<K extends keyof PortMap>(k: K): PortMap[K];
  read<T>(fn: (r: Reader) => T): T;
  tx<T>(fn: (t: Tx) => T): T;
  start(): Promise<void>;
  /** `meanwhile`: on the database that the old process left, before the next one opens it. */
  crash(meanwhile?: (db: DatabaseSync) => void): Promise<void>;
  /** `crash`, with work on the files while nothing has them open. */
  crashWith(files: () => void | Promise<void>): Promise<void>;
  health(): Health[];
  thread(space?: string, bot?: string): string;
  say(threadId: string, text: string | MessageBlock[], by?: Signer): string;
  run(id: string): Run;
  action(id: string): Action;
  /** A run that this one asked for, in a thread of its own. */
  child(of: string): string;
  /**
   * A run whose worker does what the test does. Its columns are set before it starts. `device`: the one that began it.
   * `words`: what began it, typed unless `heard` says how the app heard it, or the message as it is kept. `proof`: how it
   * was shown that they did, as `messages.proof` has it. `itself`: it began by itself, and the words are those of the
   * routine or the program.
   */
  atWork(
    o?: {
      thread?: string;
      device?: string;
      words?: string | MessageBlock[];
      proof?: string;
      heard?: NonNullable<TextBlock['heard']>;
      itself?: 'automation' | 'system';
      mode?: string;
    } & Record<string, SqlValue | MessageBlock[]>,
  ): Promise<AtWork>;
  /** The same for work that a time began: nobody watches it, and the owner has said nothing in it. */
  onTime(thread?: string): Promise<AtWork>;
  device(name: string, o?: Partial<Parameters<typeof enrol>[2]>): Signer;
  /** Judges a call as the executor does, without doing it. */
  judge(ctx: { run: Run }, call: Call, more?: Partial<ProposedAction>): Promise<Decision>;
  /** Judges, proposes, and approves by the policy or asks the owner. */
  propose(ctx: RunContext, call: Call): Promise<Done>;
  /** `propose`, and the effect when it was allowed. */
  act(ctx: RunContext, call: Call): Promise<Done>;
  send(ctx: RunContext, id: string): Promise<Action>;
  /** Signs what the last offer shows and gives it to the port that the gateway calls. */
  decide(actionId: string, decision: ApprovalDecision, o?: Decide): void;
  card(actionId: string): { id: string; state: string; body: ApprovalCard };
  cards(kind: string): { id: string; state: string; body: JsonObject }[];
  events(type: string): JsonObject[];
  /** A signed grant in force, whatever the policy would offer. */
  grant(o: Partial<GrantBody> & Pick<GrantBody, 'tool' | 'operation' | 'subject'>, by?: Signer): string;
  grantRow(id: string): { state: string; reason: SqlValue; uses: number };
  /** A policy item in force, as after a change that this device confirmed. */
  item(kind: string, key: string, value: Json | null, by?: Signer): void;
  /** The owner has signed "run everything" for this bot, unless that is in force already. */
  everything(bot: string): void;
  /** Makes these handles known at the account. */
  known(account: string, ...handles: string[]): void;
  context(s?: Signer, signed?: OwnerBody): CallContext;
  /** Calls a route as the gateway does: its transaction, and what comes after the commit. */
  route<T = JsonObject>(
    id: RouteId,
    q?: { params?: Record<string, string>; query?: JsonObject; body?: unknown },
    c?: CallContext,
  ): Promise<T>;
  /** Signs a body of the owner and calls the route with it. */
  signedRoute(
    id: RouteId,
    body: JsonObject,
    o?: { params?: Record<string, string>; by?: Signer; grants?: SignedAuthority[]; beside?: JsonObject },
  ): Promise<JsonObject>;
  auditRows(kind?: string): { n: number; kind: string; body: JsonObject }[];
}

/** The bots of a test that names no others. */
const BOTS = ['primary', 'main', 'other', 'writer', 'nobody', 'ada'].map((slug): BotRecord => ({
  ...{ slug, name: slug, state: 'active', primary: slug === 'primary', spaces: ['work', 'personal'] },
}));
const ACCOUNTS = [
  ['mail', 'mail'],
  ['slack', 'slack'],
  ['server', 'mcp'],
  ['texts', 'apple_messages'],
] as const;
/** An id in the alphabet of ids, which has no I, L, O and U. */
export const accountId = (name: string): string =>
  `acc_${name
    .toUpperCase()
    .replaceAll(/[ILOU]/g, 'X')
    .padStart(26, '0')}`;
const jsonOf = (v: unknown): JsonObject => JSON.parse(String(v)) as JsonObject;

/**
 * A daemon with the real store, engine, policy, audit log and grants in their real order, and with fakes for the agent
 * loop, the outside and the gateway. Everything between the call of a tool and its effect is the real code.
 */
export async function policyStart(
  t: TestContext,
  o: {
    wire?: (h: Host) => void;
    /** A gateway among `more` brings the check of what the owner signs. */
    signed?: 'by the gateway';
    more?: (DaemonModule | ModuleEntry)[];
    /** `real`: the module of the bots with its files, in place of a list. */
    bots?: (() => BotRecord[]) | 'real';
    /** The real tools: `wire` provides the labels, and these modules bring what it calls. */
    tools?: (dir: DataDir) => DaemonModule[];
    /** The last ones, which need the data folder of this test. */
    late?: (dir: DataDir) => DaemonModule[];
    /** Modules that need the folder and nothing of the tools. */
    beside?: (dir: DataDir) => DaemonModule[];
    /** Which build this is, the starters that it has, and the room that it finds. */
    ships?: Partial<Pick<BotsOptions, 'version' | 'starterOf' | 'free'>>;
    /** The data folder of an earlier one, with all that is in it. */
    dir?: DataDir;
    /** Plays the model that reads an order of the owner. */
    readOwner?: ReadOwner;
    /** Plays the second model that looks at an act before it goes. */
    secondLook?: SecondLook;
  } = {},
): Promise<PolicyTest> {
  const f = fakeStart(t, { dir: o.dir, open: quickStore });
  const labels = new FakeLabels();
  const worker = new ScriptedWorker();
  const service = new Counting();
  const free: PolicyTest['host'] = { loadPerCore: 0, freeDiskBytes: 100 * GB };
  const { clock } = f;
  let host: Host | null = null;
  let running: Running | null = null;
  let hasAccounts = o.dir !== undefined;
  const putAccounts = (t: Tx): void => {
    if (hasAccounts) return;
    hasAccounts = true;
    for (const [name, kind] of ACCOUNTS)
      t.prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, 'work', ?, ?, 'ok', 0, 1, 1, 1, '{}', ?)`,
      ).run([accountId(name), kind, name, clock.now()]);
  };
  /** Of the core tools the real bots want no more than this, where the real ones are not there. */
  const workspaces = fakeModule('workspaces', {
    wire: (h) => {
      const parts = { blobs: () => h.port('blobs'), store: () => h.store };
      h.provide('workspace', new RunWorkspaces({ dataRoot: f.dir.root, ...parts }));
    },
  });
  const fakes = fakeModule('fakes', {
    core: true,
    wire(h) {
      host = h;
      if (o.tools === undefined) h.provide('labels', labels);
      h.provide('worker', worker);
      h.provide('hostProbe', { sample: () => Promise.resolve({ ...free }) });
      for (const spec of fixtureSpecs(service, () => clock.now())) registerEffect(spec);
      fixtureSubjects();
      o.wire?.(h);
      const hostApproval = () => h.optional('hostApproval');
      if (o.signed === undefined) h.provide('ownerSigned', new OwnerSignedBodies({ clock, hostApproval }));
      if (o.bots === 'real') {
        if (o.tools === undefined) h.provide('toolRegistry', new Tools());
      } else h.provide('botList', { list: o.bots ?? (() => BOTS) });
    },
    reconcile(h) {
      // The stores of the tests begin as if there were none.
      if (h.optional('policyHost') !== null) h.store.tx((t) => t.prepare('DELETE FROM host_heard').run());
      // The real bots write them into their first commit, and are a core module: they do so as soon as they work.
      if (o.bots === 'real') h.store.tx(putAccounts);
      return Promise.resolve();
    },
  });
  const port = <K extends keyof PortMap>(k: K): PortMap[K] => {
    if (host === null) throw new Error('not started');
    return host.port(k);
  };
  const store = (): OpenedStore => {
    if (f.store === null) throw new Error('not started');
    return f.store;
  };
  const read = <T>(fn: (r: Reader) => T): T => store().readTx(fn);
  const tx = <T>(fn: (t: Tx) => T): T => store().tx(fn);
  const engine = (): Engine => port('engine') as Engine;
  const newId = idMaker(clock);
  let ops = 0;

  const start = async (): Promise<void> => {
    running = await f.start([
      fakes,
      {
        module: policyModule({
          dir: f.dir,
          ...(o.readOwner === undefined ? {} : { readOwner: o.readOwner }),
          ...(o.secondLook === undefined ? {} : { secondLook: o.secondLook }),
        }),
        whenPaused: true,
      },
      { module: engineModule({ folder: f.dir.root }), whenPaused: true },
      ...(o.bots === 'real'
        ? [
            {
              module: botsModule({ dir: f.dir, version: () => '1.0.0', ...o.ships }),
              whenPaused: true as const,
            },
          ]
        : []),
      ...(o.bots === 'real' && o.tools === undefined ? [{ module: workspaces }] : []),
      ...(o.more ?? []),
      ...(o.tools?.(f.dir) ?? []),
      ...(o.late?.(f.dir) ?? []),
      ...(o.beside?.(f.dir) ?? []),
    ]);
    await rest();
  };

  const p: PolicyTest = {
    ...{ f, clock, labels, worker, service, host: free, port, read, tx, start, newId },
    ...{ mail: accountId('mail'), slack: accountId('slack'), server: accountId('server') },
    ...{ texts: accountId('texts'), phone: newSigner(newId('dev')) },
    crash: (meanwhile) =>
      p.crashWith(() => {
        if (meanwhile === undefined) return;
        const db = new DatabaseSync(f.dir.database);
        meanwhile(db);
        db.close();
      }),
    async crashWith(files) {
      // The old process is gone: nothing of it may write or call any more.
      const e = engine();
      e.stopping = true;
      e.queue.close();
      e.wakes.close();
      f.abandon();
      running = null;
      await rest();
      // Nor does it wake again. Else each kill leaves one more that tries its closed database for ever.
      clock.forget();
      await files();
      await start();
    },
    health: () => running?.health() ?? [],
    thread(space = 'work', bot = 'primary') {
      const id = newId('thr');
      tx((t) =>
        t
          .prepare(
            `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, created_at)
             VALUES (?, ?, ?, 'A thread', 1, ?, '[]', ?)`,
          )
          .run([id, bot, space, JSON.stringify(NO_LABELS), clock.now()]),
      );
      return id;
    },
    say(threadId, text, by = p.phone) {
      const blocks = typeof text === 'string' ? typed(text) : text;
      const { runId } = tx((t) =>
        t.acceptOwnerMessage({ deviceId: by.deviceId, clientOpId: `op${++ops}`, threadId, blocks }),
      );
      engine().notify(threadId);
      return runId;
    },
    run: (id) => read((r) => readRun(r, id)),
    action: (id) => read((r) => readAction(r, id)),
    child(of) {
      const [parent, id, thread] = [p.run(of), newId('run'), p.thread()];
      tx((t) =>
        t
          .prepare(
            `INSERT INTO runs (id, root_id, parent_id, thread_id, bot, space, source, mode, attended, state, model, lane,
               budget_micro, spent_micro, generation, created_at)
             VALUES (?, ?, ?, ?, 'primary', 'work', 'owner', 'run_everything', 1, 'needs_owner', '', 'native', 0, 0, 0, 0)`,
          )
          .run([id, parent.rootId, of, thread]),
      );
      return id;
    },
    async atWork(runOf = {}) {
      const {
        thread = p.thread(),
        device = p.phone.deviceId,
        words = 'Go on',
        heard,
        proof,
        itself,
        mode,
        ...set
      } = runOf;
      const w = await atWork(p as unknown as EngineTest, () => {
        // The run is as it should be before the engine takes it up.
        const { runId } = tx((t) => {
          const made = t.acceptOwnerMessage({
            ...{ deviceId: device, clientOpId: `op${++ops}`, threadId: thread },
            blocks:
              typeof words !== 'string'
                ? words
                : heard === undefined
                  ? typed(words)
                  : [{ type: 'text', text: words, inputKind: 'spoken', heard }],
            ...(proof === undefined ? {} : { proof }),
          });
          if (itself !== undefined) {
            // Give takeOut the seed message too. Left pending, it would join the program's run as an order (R-699).
            t.prepare('UPDATE messages SET run_id = ? WHERE id = ?').run([made.runId, made.messageId]);
            t.putMessage({
              ...{ threadId: thread, runId: made.runId, role: 'system', source: itself, origin: 'system' },
              blocks: typeof words === 'string' ? typed(words) : words,
            });
            t.prepare('UPDATE runs SET source = ? WHERE id = ?').run([itself, made.runId]);
          }
          for (const [column, value] of Object.entries(set))
            t.prepare(`UPDATE runs SET ${column} = ? WHERE id = ?`).run([
              (value as SqlValue | undefined) ?? null,
              made.runId,
            ]);
          return made;
        });
        if (itself !== undefined) takeOut(p, p.run(runId));
        engine().notify(thread);
        return runId;
      });
      // The planner sets the mode when the run starts. The widest one counts as long as the owner's signature on it does.
      if (mode !== undefined)
        tx((t) => t.prepare('UPDATE runs SET mode = ? WHERE id = ?').run([mode, w.run.id]));
      if (mode === 'run_everything') p.everything(w.run.bot);
      return w;
    },
    onTime: (thread = p.thread()) =>
      atWork(p as unknown as EngineTest, () => {
        const id = queueRun({ ...p, e: { newId } } as unknown as EngineTest, { thread });
        tx((t) =>
          t
            .prepare(
              'UPDATE runs SET (bot, space) = (SELECT bot, space FROM threads WHERE id = ?) WHERE id = ?',
            )
            .run([thread, id]),
        );
        engine().notify(thread);
      }),
    device(name, more = {}) {
      const s = newSigner(newId('dev'));
      tx((t) => enrol(t, s, { at: clock.now(), ...more }));
      void name;
      return s;
    },
    judge: (ctx, call, more = {}) =>
      port('policy').evaluate({
        ...{ runId: ctx.run.id, stepId: 'stp_none', machine: 'host', intentId: `msg:${ctx.run.id}` },
        ...{ ...call, ...more },
      }),
    async propose(ctx, call) {
      const given: ProposedAction = {
        ...{
          runId: ctx.run.id,
          stepId: `stp_${++ops}`,
          machine: 'host',
          intentId: `msg:${ctx.run.id}:${ops}`,
        },
        ...call,
      };
      const decision = await port('policy').evaluate(given);
      if (decision.answer === 'block') return { decision, action: null, outcome: null };
      const binding =
        given.account === null
          ? 0
          : Number(
              read((r) => r.prepare('SELECT binding FROM accounts WHERE id = ?').get([given.account]))?.[
                'binding'
              ],
            );
      const action = await ctx.effects.propose({
        ...{ runId: given.runId, stepId: given.stepId, tool: given.tool, operation: given.operation },
        ...{
          machine: given.machine,
          target: given.target,
          payload: given.payload,
          facts: storedFacts(given),
        },
        ...{ labels: labels.read(ctx.run.threadId).labels, decision, binding },
        ...{ expiresAt: clock.now() + HOUR, epoch: read(epochOf), intentId: given.intentId ?? '' },
      });
      if (decision.answer === 'allow') {
        const by =
          decision.grantId === undefined ? ('policy' as const) : (`grant:${decision.grantId}` as const);
        ctx.commit((t) => port('actionStates').approve(t, action.id, by, { run: ctx.run.generation }));
        return { decision, action: p.action(action.id), outcome: null };
      }
      const outcome = await port('gate').requestApproval({ ...given, actionId: action.id });
      return { decision, action: p.action(action.id), outcome };
    },
    async act(ctx, call) {
      const done = await p.propose(ctx, call);
      return done.action?.state === 'approved'
        ? { ...done, action: await p.send(ctx, done.action.id) }
        : done;
    },
    send: (ctx, id) =>
      ctx.effects.dispatch(id, (key, _, __, payload) =>
        service.effect(key, new TextDecoder().decode(payload), clock.now()),
      ),
    decide(actionId, decision, d = {}) {
      const by = d.by ?? p.phone;
      const deviceId = d.deviceId ?? by.deviceId;
      const a = p.action(actionId);
      if (decision === 'deny') {
        tx((t) => port('decision').deny(t, { deviceId, actionId }));
        return;
      }
      const offer = read((r) => offerOf(r, a));
      const now = clock.now();
      const body: ApprovalBody = {
        ...{ v: 1, kind: 'approval', actionId, digest: a.digest, decision, epoch: a.epoch },
        ...{
          expiresAt: a.expiresAt,
          policyVersion: a.policyVersion,
          deviceId: by.deviceId,
          nonce: newNonce(),
        },
        ...((offer?.earlier.length ?? 0) === 0 ? {} : { despite: offer?.earlier.map((e) => e.id) ?? [] }),
        ...d.body,
      };
      const isSigned = d.grant !== null && offer !== null;
      const grant = isSigned &&
        decision === 'task' &&
        offer.grant !== undefined && {
          ...offer.grant,
          ...{ scope: 'task' as const, runId: a.runId },
          ...{ deviceId: by.deviceId, nonce: newNonce(), issuedAt: now },
          ...d.grant,
        };
      const sheet = isSigned && decision === 'always' && offer.selection;
      tx((t) =>
        port('decision').decide(t, {
          ...{ deviceId, actionId, decision, authority: by.authority('approval', body) },
          ...(grant === false ? {} : { grant: by.authority('grant', grant) }),
          ...(sheet === false || sheet === undefined
            ? {}
            : {
                selection: signSheet(by, sheet, {
                  ...{ now, term: d.grant ?? {}, sheet: d.sheet ?? {} },
                }),
              }),
        }),
      );
    },
    card(actionId) {
      const row = read((r) =>
        r
          .prepare(
            "SELECT id, state, body FROM cards WHERE action_id = ? AND kind = 'approval' ORDER BY id DESC",
          )
          .get([actionId]),
      );
      if (row === undefined) throw new Error('there is no approval card');
      return {
        ...{ id: String(row['id']), state: String(row['state']) },
        body: jsonOf(row['body']) as unknown as ApprovalCard,
      };
    },
    cards: (kind) =>
      read((r) => r.prepare('SELECT id, state, body FROM cards WHERE kind = ? ORDER BY id').all([kind])).map(
        (c) => ({
          ...{ id: String(c['id']), state: String(c['state']), body: jsonOf(c['body']) },
        }),
      ),
    events: (type) =>
      store()
        .readEvents({ after: 0, limit: 100_000 })
        .filter((e) => e.type === type)
        .map((e) => e.payload as JsonObject),
    grant({ tool, operation, subject, ...more }, by = p.phone) {
      const now = clock.now();
      const { bot = 'primary', space = 'work', scope } = more;
      const mandateId = read((r) => everydayOf(r, bot, space))?.id ?? newId('mnd');
      const body: GrantBody = {
        ...mint({
          ...{ grantId: newId('grt'), tool, operation, subject, bot: 'primary', space: 'work' },
          ...{ binding: 'account' in subject ? 1 : 0, epoch: read(epochOf), notAfter: now + 10 * 24 * HOUR },
        }),
        ...{ deviceId: by.deviceId, nonce: newNonce(), issuedAt: now },
        ...(scope === 'task' ? {} : { mandateId }),
        ...more,
      };
      tx((t) => {
        putGrant(t, port('audit'), by.authority('grant', body), body, now);
        if (scope === 'task') return;
        signEveryday(t, p.phone, { mandateId, bot, space, now, newId });
      });
      return body.grantId;
    },
    grantRow(id) {
      const row = read((r) =>
        r.prepare('SELECT state, state_reason, uses FROM grants WHERE id = ?').get([id]),
      );
      return {
        state: String(row?.['state']),
        reason: row?.['state_reason'] ?? null,
        uses: Number(row?.['uses']),
      };
    },
    item(kind, key, value, by = p.phone) {
      const [at, epoch] = [clock.now(), read(epochOf)];
      tx((t) => {
        if (value === null) t.prepare('DELETE FROM policy_items WHERE kind = ? AND key = ?').run([kind, key]);
        else
          putItem(t, {
            kind,
            key,
            value,
            at,
            by: by.deviceId,
            signature: signItem(by, { kind, key, value, epoch, at }),
          });
      });
    },
    everything(bot) {
      const mode = 'run_everything';
      if (read((r) => modeOf(r, bot)) !== mode) p.item('bot_permission', `${bot}.mode`, mode);
    },
    known: (account, ...handles) =>
      tx((t) => handles.forEach((h) => port('contactsSent').record(t, account, h, clock.now(), 'owner'))),
    context: (s = p.phone, signed) => ({
      ...{ deviceId: s.deviceId, kind: 'phone', epoch: read(epochOf) },
      ...(signed === undefined ? {} : { signed }),
    }),
    async route<T>(id: RouteId, q: Parameters<PolicyTest['route']>[1] = {}, c = p.context()) {
      const h = routes.get(id);
      if (h === undefined) throw new Error(`nobody serves ${id}`);
      const { params = {}, query = {}, body } = q;
      const prepared = await h.prepare?.({ params, query, body }, c);
      let answer: { response: unknown };
      try {
        answer = tx((t) => h.handle(t, { params, query, body }, c, prepared));
      } catch (e) {
        await h.undo?.(prepared, c);
        throw e;
      }
      const { response } = answer;
      await h.after?.(response, c);
      return (h.present === undefined ? response : tx((t) => h.present?.(t, response, c))) as T;
    },
    signedRoute(id, body, more = {}) {
      const { by = p.phone, params = {}, grants, beside } = more;
      const full = {
        ...{
          v: 1,
          expiresAt: clock.now() + 60_000,
          epoch: read(epochOf),
          deviceId: by.deviceId,
          nonce: newNonce(),
        },
        ...body,
      } as unknown as OwnerBody;
      const sent = { ...beside, authority: by.sign(full), ...(grants === undefined ? {} : { grants }) };
      return p.route(id, { params, body: sent }, p.context(by, full));
    },
    auditRows: (kind) =>
      read((r) => r.prepare('SELECT n, kind, body FROM audit_log ORDER BY n').all())
        .filter((a) => kind === undefined || a['kind'] === kind)
        .map((a) => ({ n: Number(a['n']), kind: String(a['kind']), body: jsonOf(a['body']) })),
  };

  await start();
  if (o.dir !== undefined) return p;
  tx((t) => {
    putAccounts(t);
    enrol(t, p.phone, { at: clock.now() });
  });
  return p;
}
