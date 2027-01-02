/**
 * A daemon with the agent loop that a test kills. The store, the engine, the model layer and the loop are real; the model
 * is a function that reads the conversation and goes on with what is left to do, so that it needs no memory of its own.
 * What it does outside goes to the counting service. It says on stdout what it has accepted and what was wrong with a
 * request, and `done` when nothing is left to do.
 */
import { writeSync } from 'node:fs';
import type { Json, JsonObject } from '@xinu/proto';
import { watchFaults } from '../../src/engine/fault.ts';
import { LONG_WORK } from '../../src/engine/go-on.ts';
import { legsOf } from '../../src/engine/legs.ts';
import { engineModule } from '../../src/engine/module.ts';
import { actionsWhere, isPaused, runsWhere } from '../../src/engine/rows.ts';
import { type Host, start } from '../../src/host.ts';
import { createLogger } from '../../src/log.ts';
import { modelsModule } from '../../src/models/module.ts';
import { NO_PRICE, PriceBook } from '../../src/models/prices.ts';
import type { Adapter, WireBlock, WireCall, WireEvent } from '../../src/models/wire.ts';
import type { Clock } from '../../src/ports.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { Mutations, type RouteInput, mount } from '../../src/routes.ts';
import { agentLoopModule, registerTurnHandler } from '../../src/runtime/module.ts';
import { dataDir, openDataDir } from '../../src/store/datadir.ts';
import { type OpenedStore, type Tx, cardRecord } from '../../src/store/index.ts';
import { takeWriterLock } from '../../src/store/lock.ts';
import { storeModule } from '../../src/store/module.ts';
import { serviceAt } from './counting-service.ts';
import { DevAuditSink } from './dev-audit.ts';
import { FakeGate, decision } from './fake-gate.ts';
import { FakePolicy } from './fake-policy.ts';
import { signed } from './engine-start.ts';
import { fakeModule } from './fake-start.ts';
import { ASKS_CHECKPOINT, checkpoint, shortLegs } from './checkpoints.ts';
import { Mortal, die } from './mortal.ts';
import { endWithParent } from './orphan.ts';
import { quickStore } from './quick-store.ts';
import { withoutHost } from '../../src/policy/host-view.ts';
import { DEVICE, NO_LABELS, typed } from './temp-store.ts';
import { factsOf, fakeTool, words } from './tool-start.ts';
import { refusalOf } from './wire-check.ts';
import { STANDS_FOR_VENDORS } from './stands-for-vendors.ts';

endWithParent();

const [root = '', port = '', client = '', began = '0'] = process.argv.slice(2);
/** Its clock runs faster than time, so that nobody waits for a look-up. It goes on over a restart. */
const SPEED = 100;
/**
 * The points of the loop itself: around the commit of a request, of its answer, of what a call waits for, of the receipt
 * that stands between the last two, of the end of a run, and of the two that lead long work from one leg to the next.
 */
const RUNTIME = ['ask', 'answer', 'park', 'receipt', 'terminal', 'checkpoint', 'leg'].flatMap((p) => [
  `before_${p}_commit`,
  `after_${p}_commit`,
]);
/**
 * Both clocks stand still within one turn of the event loop. A handler has 200 ms, which are two at this speed, and a call
 * has 60 s to begin, which are 600 ms: on a busy computer a process can lose more than that in the middle of a line.
 */
let turn: { day: number; elapsed: number } | null = null;
function time(): { day: number; elapsed: number } {
  if (turn === null) {
    turn = {
      day: Number(began) + Math.floor((Date.now() - Number(began)) * SPEED),
      elapsed: performance.now() * SPEED,
    };
    setImmediate(() => (turn = null));
  }
  return turn;
}
/** The calls whose time is over before their tool is called, each at its first try: as when the computer has no time for it. */
const late = new Set((process.env['XINU_CHILD_LATE'] ?? '').split(' ').filter(Boolean));
let lost = 0;
/** After how many steps a leg of long work is over, when that is not the usual number. */
const LEG_STEPS = Number(process.env['XINU_CHILD_LEG_STEPS'] ?? 0);
/** `stop` or `pause`, and the point at which the owner says it, such as `stop after_leg_commit`. It is killed soon after. */
const [says, saysAt] = (process.env['XINU_CHILD_SAYS'] ?? '').split(' ');
const PROVIDER = 'acc_0000000000000000000000FAKE';
const clock: Clock = {
  now: () => time().day + lost,
  elapsed: () => time().elapsed,
  setTimer(ms, fn) {
    const timer = setTimeout(fn, Math.min(ms / SPEED, 2 ** 31 - 1));
    return { cancel: () => clearTimeout(timer) };
  },
};
const say = (line: string): void => void writeSync(1, `${line}\n`);
const dir = dataDir(root);
const redactor = new PatternRedactor();
const log = createLogger({
  ...{ clock, redactor },
  write: (l) => {
    if (process.env['XINU_CHILD_LOG'] !== undefined) writeSync(2, `${l}\n`);
  },
});
const service = serviceAt(port, client);
/** Dies at this write to the database, such as `before 40`; `none` only counts them. */
const mortal = new Mortal(process.env['XINU_CHILD_WRITE'] ?? 'none');
let store!: OpenedStore;
let host!: Host;
const read = <T>(fn: (r: Pick<Tx, 'prepare'>) => T): T => store.readTx(fn);

// -- The owner's messages, and what the model does about each: answers in turn, each with its calls

type Call = [op: 'read' | 'note' | 'send' | 'ask' | 'strict' | 'wait', text: string];
const PLANS: Record<string, Call[][]> = {
  one: [
    [
      ['read', 'one-a'],
      ['read', 'one-b'],
      ['send', 'one-c'],
    ],
    [['ask', 'one-d']],
  ],
  // Written while the run of `one` may still be at work, in the same thread.
  more: [[['send', 'more-a']]],
  two: [
    [
      ['note', 'two-a'],
      ['send', 'two-b'],
      ['read', 'two-c'],
      ['note', 'two-d'],
    ],
    [['strict', 'two-e']],
  ],
  three: [
    [
      ['ask', 'three-a'],
      ['send', 'three-b'],
    ],
    [['wait', 'three-d']],
  ],
};
/** Code answers this one, so no model may ever be asked for its run. */
const HANDLED = 'rule';
const THREADS: Record<string, string> = {
  ...{ one: 'one', more: 'one', two: 'two', three: 'three' },
  [HANDLED]: HANDLED,
};
const MESSAGES = [...Object.keys(PLANS), HANDLED];
/** The call that is sent and then waits. */
const WAITS = 'three-d';

/** What a call is about; every call of the plans has one. */
const subject = (args: Json): string => (args as { text: string }).text;
const textOf = (b: WireBlock): string =>
  b.type === 'text' ? b.text : b.type === 'tool_result' ? b.content.map(textOf).join('\n') : '';
/** What was surely not done may be tried again; what nobody knows may not. */
const AGAIN =
  /not started|stopped by the owner|was not done|nothing was done|before anything was done|call it again/;

/** The calls that the conversation shows to be over. */
function over(call: WireCall): Set<string> {
  const results = new Map<string, string>();
  for (const m of call.messages)
    for (const b of m.content) if (b.type === 'tool_result') results.set(b.callId, textOf(b));
  const done = new Set<string>();
  for (const m of call.messages)
    for (const b of m.content) {
      if (b.type !== 'tool_call') continue;
      const text = subject(b.args);
      const result = results.get(b.id) ?? 'not started';
      if (!AGAIN.test(result)) done.add(text);
      if (result.includes('result unknown')) say(`unknown ${text}`);
      // Once its own receipt is there, so is the wait. A look-up after a kill before that knows only that it was sent.
      if (text === WAITS && /done: (?!read_back)/.test(result)) say(`bad end of a wait: ${result}`);
    }
  return done;
}

const said = (call: WireCall, text: string): number =>
  call.messages
    .filter((m) => m.role === 'user')
    .flatMap((m) => m.content)
    .filter((b) => b.type === 'text' && b.text.split('\n').includes(text)).length;

/** What follows on the user's side goes out as one message, its results first, as the adapters send it. */
function asSent(call: WireCall): { role: string; content: WireBlock[] }[] {
  const sent: { role: string; content: WireBlock[] }[] = [];
  for (const { role, content } of call.messages) {
    const last = sent.at(-1);
    if (role === 'user' && last?.role === 'user') last.content.push(...content);
    else sent.push({ role, content: [...content] });
  }
  const isResult = (b: WireBlock): boolean => b.type === 'tool_result';
  return sent.map(({ role, content }) => ({
    role,
    content: [...content.filter(isResult), ...content.filter((b) => !isResult(b))],
  }));
}

/** Whether a provider would take this conversation, and whether each message of the owner stands in it once. */
function inspect(call: WireCall): void {
  const wrong = refusalOf(
    asSent(call).map((m) => ({
      role: m.role,
      content: m.content.map((b) => {
        if (b.type === 'tool_call') return { type: 'tool_use', id: b.id };
        if (b.type === 'tool_result') return { type: 'tool_result', tool_use_id: b.callId };
        return { type: b.type, text: b.type === 'text' ? b.text : 'state' };
      }),
    })),
  );
  if (wrong !== null) say(`bad request: ${wrong}`);
  for (const text of MESSAGES) {
    const times = said(call, text);
    if (times > 0) say(`read ${text}`);
    if (times > 1) say(`bad request: ${text} is there more than once`);
  }
}

/** Of the note that asks a model to go on after a cut answer. */
const LIMIT = 'your last answer reached its limit';
const USAGE = { input: 100, cachedRead: 0, cacheWrite: 0, output: 10, units: {} };
let answers = 0;
const model: Adapter = {
  async *stream(call): AsyncGenerator<WireEvent> {
    await call.transport.pass(Buffer.byteLength(JSON.stringify(call.messages)));
    inspect(call);
    const n = `${process.pid}_${++answers}`;
    const done = over(call);
    if (JSON.stringify(call.messages.at(-1)).includes(ASKS_CHECKPOINT)) {
      yield { type: 'text', index: 0, text: checkpoint(`Over: ${[...done].sort().join(', ')}.`), done: true };
      yield { type: 'finish', reason: 'end', usage: USAGE };
      return;
    }
    const next = MESSAGES.filter((m) => said(call, m) > 0)
      .flatMap((m) => PLANS[m] ?? [])
      .find((calls) => calls.some(([, text]) => !done.has(text)));
    // Its last answer to `two` comes in two parts, as the first one reaches its limit.
    const cut = next === undefined && said(call, 'two') > 0 && !JSON.stringify(call.messages).includes(LIMIT);
    const text = next !== undefined ? 'I go on.' : cut ? 'Nearly done,' : 'All is done.';
    const reason = next !== undefined ? 'tool_calls' : cut ? 'length' : 'end';
    say(`answer ${reason}`);
    yield { type: 'text', index: 0, text, done: true };
    for (const [i, [op, text]] of (next ?? []).entries())
      if (!done.has(text)) yield { type: 'tool_call', id: `id_${n}_${i}`, name: 'desk', args: { op, text } };
    yield { type: 'finish', reason, usage: USAGE };
  },
};

// -- The tool, its judge and the owner

const gate = new FakeGate(() => store);
// The policy turned stricter between the approval and the dispatch.
gate.second = (a) => decision(a.operation === 'strict' ? 'ask' : 'allow');
const policy = new FakePolicy(() => gate);
policy.allow('desk.read', 'desk.note', 'desk.send', 'desk.strict', 'desk.wait');

/**
 * More than a busy computer takes for a call. A call that is to be late uses up this time, and its run has 30 minutes in
 * all; what is left is still three seconds of real time for each call.
 */
const CALL_MS = late.size > 0 ? 300_000 : 1_000_000;
const outside = {
  effect: 'external_effect',
  timeoutMs: CALL_MS,
  does: async (args: JsonObject, { key = '' }: { key?: string }) =>
    words('sent', { receipt: await service.effect(key, subject(args), clock.now()) }),
} as const;
const desk = fakeTool(
  'desk',
  {
    read: { does: () => words('a page'), timeoutMs: 1_000_000 },
    note: {
      ...{ effect: 'internal_write', timeoutMs: 1_000_000 },
      async does(args, { stepId }) {
        await service.effect(stepId, subject(args), clock.now());
        return words('noted');
      },
    },
    ...{ send: outside, ask: outside, strict: outside },
    wait: {
      ...outside,
      does: async (args, ctx) => ({
        ...(await outside.does(args, ctx)),
        // There is room under every limit, so it ends as soon as the run waits.
        wait: { needs: 'limit', expiresAt: clock.now() + 1e9 },
      }),
    },
  },
  {
    facts(_, args) {
      if (late.delete(subject(args as Json))) {
        lost += CALL_MS + 1;
        say(`late ${subject(args as Json)}`);
      }
      return Promise.resolve(
        factsOf({
          target: { to: subject(args as Json) } as Json as never,
          payload: new TextEncoder().encode(JSON.stringify(args)),
        }),
      );
    },
    about: 'the outbox',
    lookup: (_, a) => service.look(a.id),
    resume: (_op, _args, _ctx, { by }) => Promise.resolve(words(`it was sent and went on after ${by}`)),
  },
);

const fakes = fakeModule('fakes', {
  core: true,
  wire(h) {
    host = h;
    h.provide('gate', gate);
    h.provide('policy', policy);
    h.provide('audit', new DevAuditSink());
    h.provide('secretSource', { get: () => Promise.resolve('a key') });
    registerTurnHandler('rules', 1, ({ words: text, threadId, runId }) => {
      if (text !== HANDLED) return 'pass';
      const about = { threadId, runId, createdBy: 'engine', labels: NO_LABELS } as const;
      return {
        handled: (t) => void t.putCard({ ...about, kind: 'text', body: { markdown: 'Noted.' } }),
      };
    });
    if (LEG_STEPS > 0) shortLegs(h, LEG_STEPS);
    h.provide('hostProbe', { sample: () => Promise.resolve({ loadPerCore: 0, freeDiskBytes: 2 ** 40 }) });
    mount<RouteInput<{ text: string }>, { runId: string }>('POST /threads/{id}/messages', {
      handle(t, { body: { text } }) {
        const { runId } = t.acceptOwnerMessage({
          ...{ deviceId: DEVICE, clientOpId: text, threadId: threadId(text), blocks: typed(text) },
        });
        return { status: 202, response: { runId } };
      },
    });
  },
});
const withDesk = fakeModule('desk-of-the-test', { core: true, wire: (h) => tools(h) });
function tools(h: Host): void {
  h.extend('toolRegistry', (r) => {
    r.register(desk);
  });
}

const threadId = (text: string): string =>
  `thr_${(THREADS[text] ?? '')
    .toUpperCase()
    .replaceAll(/[ILOU]/g, 'X')
    .padStart(26, '0')}`;

async function write(m: Mutations, text: string): Promise<void> {
  const op = {
    ...{ deviceId: DEVICE, clientOpId: text, bodyDigest: 'd' },
    route: 'POST /threads/{id}/messages',
  } as const;
  const answer = await m.answer(
    op,
    { params: {}, query: {}, body: { text } },
    { deviceId: DEVICE, kind: 'phone', epoch: 1 },
  );
  say(`accepted ${text} ${(answer.response as { runId: string }).runId}`);
  host.port('engine').notify(threadId(text));
}

/** The owner approves whatever has a card, and lets work that waits go on. */
function decide(): void {
  const holds = read((r) =>
    r
      .prepare(
        "SELECT * FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ?",
      )
      .all([LONG_WORK]),
  );
  for (const c of holds) store.tx((t) => host.port('signals').answerHold(t, cardRecord(c), 'go_on', DEVICE));
  const waiting = read((r) =>
    actionsWhere(r, "state = 'proposed' AND id IN (SELECT action_id FROM cards WHERE kind = 'approval')"),
  );
  for (const a of waiting) {
    const id = `apr_${a.id.slice(4)}`;
    store.tx((t) => {
      t.prepare(
        `INSERT INTO approvals (id, action_id, decision, device_id, body, key_id, signature, expires_at, created_at)
         VALUES (?, ?, 'once', 'dev', '{}', 'k', 's', ?, ?)`,
      ).run([id, a.id, a.expiresAt, clock.now()]);
      host.port('actionStates').approve(t, a.id, `approval:${id}`, null);
    });
    host.port('signals').decided(a.id);
  }
}

/** What is still to be done; empty at the end. */
const left = (): string[] =>
  read((r) => [
    ...runsWhere(r, "state IN ('queued', 'running', 'needs_owner')").map(
      (x) => `${x.id} ${x.state} ${x.needs ?? ''}`,
    ),
    ...actionsWhere(r, "state IN ('proposed', 'approved', 'dispatched')").map(
      (a) => `${a.id} ${a.operation} ${a.state}`,
    ),
    ...actionsWhere(
      r,
      "state = 'unconfirmed' AND NOT EXISTS (SELECT 1 FROM cards c WHERE c.action_id = actions.id AND c.kind = 'notice')",
    ).map((a) => `${a.id} no card`),
  ]);

function prepare(t: Tx): void {
  for (const m of new Set(Object.values(THREADS)))
    t.prepare(
      `INSERT OR IGNORE INTO threads (id, bot, space, title, session_no, labels, taint_sources, created_at)
       VALUES (?, 'primary', 'work', ?, 1, ?, '[]', 0)`,
    ).run([threadId(m), m, JSON.stringify(NO_LABELS)]);
  t.prepare(
    `INSERT OR IGNORE INTO devices (id, name, kind, host_installed, state, sign_pub, sign_key_id, namespaces,
       capabilities, last_seen_at, created_at) VALUES (?, 'p', 'phone', 0, 'enrolled', 'own', 'own', '[]', '[]', 1, 1)`,
  ).run([DEVICE]);
  const provider = {
    ...{ slug: 'fake', wire: 'openai_compatible', baseUrl: 'http://127.0.0.1:1001/v1' },
    models: [
      { id: 'main', contextTokens: 200_000, maxOutputTokens: 16_000, capabilities: ['cache'], efforts: [] },
    ],
  };
  t.prepare(
    `INSERT OR IGNORE INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
     VALUES (?, 'personal', 'provider', 'A key', 'ok', 0, 1, 1, 1, ?, 0)`,
  ).run([PROVIDER, JSON.stringify({ provider })]);
  const entry = {
    ...{ slug: 'fake', kind: 'model', dataClasses: ['public', 'personal', 'work'], trains: 'no' },
    ...{ models: [{ model: 'main', role: 'primary' }], profiles: { [PROVIDER]: true } },
  };
  // The process before this one signed them with a key that ended with it, and enrolled that key.
  if (t.prepare('SELECT 1 AS n FROM policy_items').get([]) === undefined) {
    signed(t, { kind: 'provider_entry', key: 'work/fake', value: entry, at: 0 });
    for (const key of ['run', 'day', 'month', 'unattended_day'])
      signed(t, { kind: 'limit', key, value: { ceilingMicro: 100_000_000 }, at: 0 });
  }
  if (t.prepare('SELECT 1 AS n FROM prices').get([]) === undefined)
    new PriceBook(() => store, clock).put(t, {
      ...NO_PRICE,
      ...{ provider: 'fake', model: 'main', source: 'owner', validFrom: 0 },
      ...{ input: 1_000_000, cached: 100_000, write: 1_000_000, output: 5_000_000 },
    });
}

const points = new Map<string, number>();
let hasSaid = false;
watchFaults((p) => {
  points.set(p, (points.get(p) ?? 0) + 1);
  if (hasSaid || p !== saysAt) return;
  const isOver =
    'EXISTS (SELECT 1 FROM run_legs l WHERE l.run_id = runs.id AND l.leg = runs.leg AND l.ended_at > 0)';
  const working = "state = 'running' AND leg IS NOT NULL";
  // First one whose leg is over, if there is one.
  const [run] = read((r) => [...runsWhere(r, `${working} AND ${isOver}`), ...runsWhere(r, working)]);
  if (run === undefined) return;
  hasSaid = true;
  const legs = read((r) => legsOf(r, run.id)).length;
  if (says === 'pause') void host.port('engine').pause(DEVICE);
  else host.port('engine').cancel(run.id, DEVICE);
  say(`stopped ${run.id} ${legs}`);
  // In the middle of whatever follows from it.
  setTimeout(die, 1 + (process.pid % 20));
});
openDataDir(dir.root);
const daemon = await start({
  ...{ clock, log },
  entries: [
    { module: storeModule({ dir, redactor }) },
    { module: fakes },
    { module: engineModule({ folder: dir.root }), whenPaused: true },
    {
      module: modelsModule({
        ...STANDS_FOR_VENDORS,
        list: { vendors: [] },
        load: () => Promise.resolve(model),
      }),
    },
    { module: agentLoopModule() },
    { module: withDesk },
  ],
  steps: {
    guard: () => undefined,
    helper: () => undefined,
    restore() {
      const lock = takeWriterLock(dir);
      return () => lock.release();
    },
    store() {
      store = withoutHost(quickStore({ dir, clock, redactor, log, openDriver: mortal.open }));
      store.tx(prepare);
      mortal.armed = true;
      return store;
    },
    serve: () => undefined,
  },
});
// The owner was back before this start.
if (read(isPaused)) await host.port('engine').resume(DEVICE);
const mutations = new Mutations({ store, clock, need: (m) => daemon.need(m) });
await Promise.all(MESSAGES.map((m) => write(mutations, m)));
// On a busy computer it may take long. It is stuck only when it was given its turns and nothing at all was written.
let seen = -1;
let turns = 0;
let since = 0;
for (;;) {
  decide();
  const open = left();
  if (open.length === 0) break;
  if (mortal.writes !== seen) [seen, turns, since] = [mortal.writes, 0, Date.now()];
  turns += 1;
  if (turns > 300 && Date.now() - since > 5000) {
    say(`stuck: ${open.join('; ')}`);
    process.exit(3);
  }
  await new Promise((resolve) => setTimeout(resolve, 3));
}
// A stop can leave so little to do that all of it is over before that.
if (hasSaid) die();
say(`points ${[...points.values()].reduce((n, k) => n + k, 0)}`);
for (const p of RUNTIME) say(`${p} ${points.get(p) ?? 0}`);
say(`writes ${mortal.writes}`);
await daemon.stop();
say('done');
process.exit(0);
