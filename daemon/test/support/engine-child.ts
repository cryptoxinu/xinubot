/**
 * A daemon that a test kills. It has the real store and engine; a worker and an owner that only read rows, so that they go
 * on after a restart; and the counting service as its outside. It says on stdout what it has accepted, and `done` when
 * nothing is left to do.
 */
import fs, { writeSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { faultPoints, watchFaults } from '../../src/engine/fault.ts';
import {
  type Action,
  type RunContext,
  type RunOutcome,
  engineModule,
  onActionState,
  registerEffect,
} from '../../src/engine/module.ts';
import { actionsWhere, epochOf, isActive, runsWhere } from '../../src/engine/rows.ts';
import { type Host, start } from '../../src/host.ts';
import { createLogger } from '../../src/log.ts';
import type { Clock } from '../../src/ports.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { Mutations, type RouteInput, mount } from '../../src/routes.ts';
import { dataDir, openDataDir } from '../../src/store/datadir.ts';
import { type OpenedStore, type Tx, openStore } from '../../src/store/index.ts';
import { withoutHost } from '../../src/policy/host-view.ts';
import { takeWriterLock } from '../../src/store/lock.ts';
import { storeModule } from '../../src/store/module.ts';
import { serviceAt } from './counting-service.ts';
import { DevAuditSink } from './dev-audit.ts';
import { bytes, fixtureEffects, ownerOf } from './engine-start.ts';
import { FakeGate, decision } from './fake-gate.ts';
import { fakeModule } from './fake-start.ts';
import { Mortal } from './mortal.ts';
import { endWithParent } from './orphan.ts';
import { putItem, signLimit } from './signer.ts';
import { CARD, DEVICE, NO_LABELS, typed } from './temp-store.ts';

// What a killed process has written stays with the system, so waiting for the disk itself would test nothing here.
fs.fsyncSync = () => undefined;
syncBuiltinESMExports();
endWithParent();

const [root = '', port = '', client = '', began = '0'] = process.argv.slice(2);
/** Its clock runs faster than time, so that nobody waits for an undo time or a look-up. It goes on over a restart. */
const SPEED = 200;
const HOUR = 60 * 60_000;
const ACCOUNT = 'acc_0000000000000000000000TEST';
const clock: Clock = {
  now: () => Number(began) + Math.floor((Date.now() - Number(began)) * SPEED),
  elapsed: () => performance.now() * SPEED,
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
/** Dies at this write of its first message, such as `before 3`; `none` only counts them. */
const mortal = new Mortal(process.env['XINU_CHILD_WRITE'] ?? 'none');
let store!: OpenedStore;
let host!: Host;

const gate = new FakeGate(() => store);
// The policy turned stricter between the approval and the dispatch.
gate.second = (a) => decision(a.intentId?.startsWith('strict') === true ? 'ask' : 'allow');

/** What each message asks for: sends of its own, a draft for the owner, a helper. */
const TASKS: Record<string, (ctx: RunContext) => Promise<RunOutcome | null>> = {
  one: async (ctx) => (await model(ctx)) ?? (await send(ctx, 'plain')) ?? send(ctx, 'asked', { ask: true }),
  two: async (ctx) => (await draft(ctx, 'draft')) ?? send(ctx, 'after'),
  three: async (ctx) => (await send(ctx, 'strict')) ?? send(ctx, 'paid', { operation: 'write' }),
  four: async (ctx) => (await helper(ctx)) ?? send(ctx, 'own'),
  helper: (ctx) => send(ctx, 'helped'),
};
const read = <T>(fn: (r: Pick<Tx, 'prepare'>) => T): T => store.readTx(fn);
const waitsFor = (needs: 'approval' | 'draft_review' | 'child', ref: string): RunOutcome => ({
  ...{ state: 'needs_owner', needs, ref, until: clock.now() + 24 * HOUR },
});

async function work(ctx: RunContext): Promise<RunOutcome> {
  ctx.commit((t) => void ctx.takeInputs(t));
  const title = read((r) =>
    String(r.prepare('SELECT title FROM threads WHERE id = ?').get([ctx.run.threadId])?.['title']),
  );
  return (await TASKS[title]?.(ctx)) ?? { state: 'succeeded' };
}

function model(ctx: RunContext): Promise<null> {
  const step = ctx.beginStep({ kind: 'model' });
  const got = ctx.budget.reserve({
    runId: ctx.run.id,
    stepId: step.id,
    attempt: 1,
    amountMicro: 10,
    priceVersion: 1,
  });
  if (got.ok)
    ctx.budget.settle(got.id, {
      ...{ provider: 'p', model: 'm', input: 1, cachedRead: 0, cacheWrite: 0, output: 1, units: {} },
      ...{ requestBytes: 4, costMicro: 7, estimated: false },
    });
  ctx.endStep(step.id, { status: 'done' });
  return Promise.resolve(null);
}

const newest = (intent: string): Action | undefined =>
  read((r) => actionsWhere(r, 'intent_id = ?', [intent])).at(-1);
const OVER = new Set(['refused', 'expired', 'superseded', 'failed']);

/** Sends this once. Like a model that tries again, it asks anew for what was dropped; the engine keeps it from going twice. */
async function send(
  ctx: RunContext,
  what: string,
  o: { ask?: true; operation?: string } = {},
): Promise<RunOutcome | null> {
  const intentId = `${what}:${ctx.run.rootId}`;
  let a = newest(intentId);
  if (a?.state === 'confirmed') return null;
  if (a?.state === 'unconfirmed' || a?.state === 'dispatched') return { state: 'failed', reason: 'unknown' };
  if (a === undefined || OVER.has(a.state)) {
    const step = ctx.beginStep({
      kind: 'tool',
      tool: 'fixture',
      operation: 'send',
      argsDigest: `${what}${clock.now()}`,
    });
    a = await ctx.effects.propose(
      content(ctx, step.id, what, intentId, o.ask === true, o.operation ?? 'send'),
    );
  }
  if (a.state === 'proposed' && a.decision.answer === 'ask') {
    const { id, runId, stepId } = a;
    const card = read((r) => r.prepare('SELECT 1 AS n FROM cards WHERE action_id = ?').get([id]));
    if (card === undefined) await gate.requestApproval({ actionId: id, runId, stepId } as never);
    return waitsFor('approval', stepId);
  }
  if (a.state === 'proposed') {
    const { id } = a;
    ctx.commit((t) => ctx.states.approve(t, id, 'policy', { run: ctx.run.generation }));
  }
  try {
    a = await ctx.effects.dispatch(a.id, (key, _, action, payload) => out(key, action, payload));
  } catch (e) {
    const { code, details } = e as { code?: string; details?: { actionId?: string } };
    if (code === 'needs_approval' && details?.actionId !== undefined) return waitsFor('approval', a.stepId);
    throw e;
  }
  ctx.endStep(a.stepId, { status: 'done' });
  return a.state === 'confirmed' ? null : { state: 'failed', reason: a.state };
}

const out = (key: string, _: Action, payload: Uint8Array): ReturnType<typeof service.effect> =>
  service.effect(key, new TextDecoder().decode(payload), clock.now());

function content(
  ctx: { run: { id: string; rootId: string } },
  stepId: string,
  what: string,
  intentId: string,
  ask: boolean,
  operation: string,
): Parameters<RunContext['effects']['propose']>[0] {
  const isWrite = operation === 'write';
  return {
    ...{
      runId: ctx.run.id,
      stepId,
      tool: 'fixture',
      operation,
      machine: 'host',
      payload: bytes(`${what} ${ctx.run.rootId}`),
    },
    ...{ facts: { subject: null, risks: [] }, labels: NO_LABELS, decision: decision(ask ? 'ask' : 'allow') },
    ...{
      target: isWrite ? { path: what } : { channel: 'text', account: ACCOUNT, chat: what, attachments: [] },
    },
    ...{ binding: isWrite ? 0 : 1, epoch: store.head().epoch, expiresAt: clock.now() + 24 * HOUR, intentId },
  };
}

/** A draft that the owner sends from its card, as L13b will do it. */
async function draft(ctx: RunContext, what: string): Promise<RunOutcome | null> {
  const row = read((r) => r.prepare('SELECT id, state FROM drafts WHERE run_id = ?').get([ctx.run.id]));
  if (row?.['state'] === 'sent') return null;
  if (row !== undefined) return waitsFor('draft_review', String(row['id']));
  const frozen = await ctx.effects.freeze(
    content(ctx, 'stp_card', what, `${what}:${ctx.run.rootId}`, true, 'card_send'),
  );
  const id = `drf_${ctx.run.id.slice(4)}`;
  ctx.commit((t) => {
    const a = ctx.effects.insert(t, frozen);
    t.prepare(
      `INSERT INTO drafts (id, card_id, thread_id, run_id, intent_id, bot, space, channel, account_id, target, text_blob,
         with_signature, language, claims, voice, voice_version, voice_reason, exemplar_ids, model, model_revision,
         lint_version, lint, state, action_id, edited_at, rev, created_at)
       VALUES (?, '${CARD}', ?, ?, ?, 'primary', 'work', 'text', ?, '{}', 'b', 0, 'en', '[]', 'v', 1, 'r', '[]', 'm', '1', 1,
         '[]', 'open', ?, 0, 1, 0)`,
    ).run([id, ctx.run.threadId, ctx.run.id, a.intentId ?? '', ACCOUNT, a.id]);
  });
  return waitsFor('draft_review', id);
}

/** A run below this one, started once. */
function helper(ctx: RunContext): Promise<RunOutcome | null> {
  const child = read((r) => runsWhere(r, 'parent_id = ?', [ctx.run.id]))[0];
  if (child !== undefined) {
    if (child.state === 'succeeded') return Promise.resolve(null);
    const over = !isActive(child.state);
    return Promise.resolve(over ? { state: 'failed', reason: 'helper' } : waitsFor('child', child.id));
  }
  const id = `run_${ctx.run.id.slice(4, -4)}HE1P`;
  ctx.commit((t) => {
    newThread(t, 'helper', ctx.run.threadId);
    t.prepare(
      `INSERT INTO runs (id, root_id, parent_id, thread_id, bot, space, source, mode, attended, state, model, lane,
         budget_micro, spent_micro, generation, created_at)
       SELECT ?, ?, ?, id, 'primary', 'work', 'delegate', 'ask', 0, 'queued', '', 'native', 0, 0, 0, 0 FROM threads
       WHERE title = 'helper'`,
    ).run([id, ctx.run.rootId, ctx.run.id]);
    t.append({ type: 'run.state', threadId: ctx.run.threadId, payload: { runId: id, state: 'queued' } });
  });
  return Promise.resolve(waitsFor('child', id));
}

const threadId = (title: string): string =>
  `thr_${title
    .toUpperCase()
    .replaceAll(/[ILOU]/g, 'X')
    .padStart(26, '0')}`;
function newThread(t: Tx, title: string, privateTo: string | null = null): void {
  t.prepare(
    `INSERT OR IGNORE INTO threads (id, bot, space, title, session_no, labels, taint_sources, private_to, created_at)
     VALUES (?, 'primary', 'work', ?, 1, ?, '[]', ?, 0)`,
  ).run([threadId(title), title, JSON.stringify(NO_LABELS), privateTo]);
}

const fakes = fakeModule('fakes', {
  core: true,
  wire(h) {
    host = h;
    h.provide('gate', gate);
    h.provide('audit', new DevAuditSink());
    h.provide('worker', { execute: work });
    h.provide('hostProbe', { sample: () => Promise.resolve({ loadPerCore: 0, freeDiskBytes: 2 ** 40 }) });
    for (const spec of fixtureEffects(service, () => clock.now(), { cost: () => 5, timeoutMs: 1_000_000 }))
      registerEffect(spec);
    // The draft is closed in the transaction that confirms its send.
    onActionState('fixture', 'card_send', (t, a) => {
      if (a.state !== 'confirmed') return;
      const id = t.prepare("SELECT id FROM drafts WHERE action_id = ? AND state <> 'sent'").get([a.id])?.[
        'id'
      ];
      if (id === undefined) return;
      t.prepare("UPDATE drafts SET state = 'sent' WHERE id = ?").run([String(id)]);
      h.port('signals').reviewEnded(t, { ref: String(id), state: 'sent', actionId: a.id });
    });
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

/** The owner: sends each message until it is answered, approves what is asked, and sends what is held. */
const MESSAGES = ['one', 'two', 'three', 'four'];
async function write(m: Mutations, text: string): Promise<void> {
  const op = {
    deviceId: DEVICE,
    clientOpId: text,
    route: 'POST /threads/{id}/messages',
    bodyDigest: 'd',
  } as const;
  const answer = await m.answer(
    op,
    { params: {}, query: {}, body: { text } },
    { deviceId: DEVICE, kind: 'phone', epoch: 1 },
  );
  say(`accepted ${text} ${(answer.response as { runId: string }).runId}`);
  host.port('engine').notify(threadId(text));
}
async function decide(): Promise<void> {
  await sendAgain();
  const waiting = read((r) =>
    actionsWhere(
      r,
      `state = 'proposed' AND (id IN (SELECT action_id FROM cards WHERE kind = 'approval') OR id IN (SELECT action_id FROM drafts))`,
    ),
  );
  for (const a of waiting) {
    const id = `apr_${a.id.slice(4)}`;
    store.tx((t) => {
      t.prepare(
        `INSERT INTO approvals (id, action_id, decision, device_id, body, key_id, signature, expires_at, created_at)
         VALUES (?, ?, 'once', '${DEVICE}', '{}', 'k', 's', ?, ?)`,
      ).run([id, a.id, a.expiresAt, clock.now()]);
      host.port('actionStates').approve(t, a.id, `approval:${id}`, null);
    });
    host.port('signals').decided(a.id);
  }
  for (const a of read((r) =>
    actionsWhere(r, "state = 'approved' AND operation = 'card_send' AND undo_until IS NULL"),
  ))
    host.store.tx((tx) => host.port('signals').sendNow(tx, a.id));
}

/** A send that did not go out leaves its draft open (rule 34), and the owner sends it once more. */
async function sendAgain(): Promise<void> {
  const failed = read((r) =>
    actionsWhere(r, "state = 'failed' AND id IN (SELECT action_id FROM drafts WHERE state = 'open')"),
  );
  const effects = host.port('effects');
  for (const a of failed) {
    const run = { id: a.runId, rootId: a.runId };
    const frozen = await effects.freeze(
      content({ run }, 'stp_card', 'draft', a.intentId ?? '', true, 'card_send'),
    );
    store.tx((t) => {
      const again = effects.insert(t, frozen);
      t.prepare('UPDATE drafts SET action_id = ? WHERE action_id = ?').run([again.id, a.id]);
    });
  }
}

/** What is still to be done; empty at the end. */
const left = (): string[] =>
  read((r) => {
    const cards = (id: string): unknown =>
      r.prepare("SELECT 1 AS n FROM cards WHERE action_id = ? AND kind = 'notice'").get([id]);
    return [
      ...runsWhere(r, "state IN ('queued', 'running', 'needs_owner')")
        // Its draft may have gone out, so only the owner can say more.
        .filter((x) => x.needs !== 'draft_review' || newest(`draft:${x.rootId}`)?.state !== 'unconfirmed')
        .map((x) => `${x.id} ${x.state} ${x.needs ?? ''}`),
      ...actionsWhere(r, "state IN ('proposed', 'approved', 'dispatched')").map(
        (a) => `${a.id} ${a.state} ${a.intentId ?? ''}`,
      ),
      ...actionsWhere(r, "state = 'unconfirmed'")
        .filter((a) => cards(a.id) === undefined)
        .map((a) => `${a.id} no card`),
    ];
  });

let points = 0;
watchFaults((point) => {
  points += 1;
  // Nothing else runs between these two.
  if (point === 'before_accept_commit') mortal.armed = mortal.writes === 0;
  if (point === 'after_accept_commit') mortal.armed = false;
});
openDataDir(dir.root);
const daemon = await start({
  ...{ clock, log },
  entries: [
    { module: storeModule({ dir, redactor }) },
    { module: fakes },
    { module: engineModule({ folder: dir.root }), whenPaused: true },
  ],
  steps: {
    guard: () => undefined,
    helper: () => undefined,
    restore() {
      const lock = takeWriterLock(dir);
      return () => lock.release();
    },
    store: () => (store = withoutHost(openStore({ dir, clock, redactor, log, openDriver: mortal.open }))),
    serve: () => undefined,
  },
});
store.tx((t) => {
  for (const m of MESSAGES) newThread(t, m);
  t.prepare(
    `INSERT OR IGNORE INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
     VALUES (?, 'work', 'apple_messages', 'Messages', 'ok', 0, 1, 1, 1, '{}', 0)`,
  ).run([ACCOUNT]);
  // The process before this one signed them with a key that ended with it, and enrolled that key.
  if (t.prepare("SELECT 1 AS n FROM policy_items WHERE kind = 'limit'").get([]) !== undefined) return;
  for (const key of ['day', 'month']) {
    const value = { ceilingMicro: 1_000_000 };
    const signature = signLimit(ownerOf(t), { key, ...value, epoch: epochOf(t), at: 0 });
    putItem(t, { kind: 'limit', key, value, at: 0, signature });
  }
});
if (process.argv.includes('list')) {
  say(faultPoints().join(' '));
} else {
  const mutations = new Mutations({ store, clock, need: (m) => daemon.need(m) });
  const accepted = Promise.all(MESSAGES.map((m) => write(mutations, m)));
  await accepted;
  // On a busy computer it may take long. It is stuck only when it was given its turns and nothing at all went on.
  let seen = -1;
  let turns = 0;
  let since = 0;
  for (;;) {
    await decide();
    const open = left();
    if (open.length === 0) break;
    if (points !== seen) [seen, turns, since] = [points, 0, Date.now()];
    turns += 1;
    if (turns > 300 && Date.now() - since > 5000) {
      const actions = read((r) => actionsWhere(r, '1 = 1'));
      const each = actions.map((a) => `${a.intentId ?? ''} ${a.operation} ${a.state} ${a.stateReason ?? ''}`);
      say(`stuck: ${open.join('; ')} of ${each.join('; ')}`);
      process.exit(3);
    }
    await new Promise((resolve) => setTimeout(resolve, 3));
  }
  say(`points ${points}`);
  say(`writes ${mortal.writes}`);
}
await daemon.stop();
say('done');
process.exit(0);
