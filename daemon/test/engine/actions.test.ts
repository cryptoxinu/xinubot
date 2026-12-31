import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { ActionContent, ActionState, RunState, SendTarget } from '@xinu/proto';
import { actionDigest } from '@xinu/proto/signing';
import {
  type Action,
  type NewAction,
  type SiteTarget,
  actionContent,
  desktopDestination,
  epochChanged,
  intentOf,
  onActionState,
  onArchive,
  registerDesktopTarget,
  registerEffect,
  registerSystemJob,
  sendKeys,
} from '../../src/engine/module.ts';
import { findSpec } from '../../src/engine/registry.ts';
import { keysUnder } from '../../src/engine/send-keys.ts';
import { RUN_MOVES, moveRun } from '../../src/engine/run-states.ts';
import type { Tx } from '../../src/store/index.ts';
import { type AtWork, type EngineTest, allowed, atWork, engineStart, rest } from '../support/engine-start.ts';
import { decision } from '../support/fake-gate.ts';
import { race } from '../support/race.ts';
import { codeIs } from '../support/temp-store.ts';

const SRC = join(import.meta.dirname, '..', '..', 'src');
const sources = (): { file: string; text: string }[] =>
  globSync('**/*.ts', { cwd: SRC }).map((file) => ({ file, text: readFileSync(join(SRC, file), 'utf8') }));
const filesWith = (what: RegExp): string[] =>
  sources()
    .filter((s) => what.test(s.text))
    .map((s) => s.file)
    .sort();

const STATES: readonly ActionState[] = [
  ...(['proposed', 'approved', 'dispatched', 'confirmed', 'unconfirmed', 'failed'] as const),
  ...(['refused', 'expired', 'superseded'] as const),
];
/** An action in that state, by hand. */
async function actionIn(
  x: EngineTest,
  w: AtWork,
  state: ActionState,
  o: Partial<NewAction> = {},
): Promise<Action> {
  const a = await x.e.effects.propose(x.draft(w.ctx, { stepId: x.e.newId('stp'), ...o }));
  const by = state === 'proposed' ? null : 'policy';
  x.tx((t) =>
    t.prepare('UPDATE actions SET state = ?, authorised_by = ? WHERE id = ?').run([state, by, a.id]),
  );
  return x.action(a.id);
}

test('action.transition_table', async (t) => {
  const x = await engineStart(t);
  const w = await atWork(x);
  const { states } = x.e;
  const receipt = { level: 'submitted' as const, ref: {}, at: 1 };
  const gen = { run: w.run.generation };
  const moves: [string, ActionState[], ActionState, (t: Tx, id: string) => void][] = [
    ['approve', ['proposed'], 'approved', (tx, id) => states.approve(tx, id, 'policy', gen)],
    ['refuse', ['proposed'], 'refused', (tx, id) => states.refuse(tx, id, 'no', null)],
    ['expire', ['proposed', 'approved'], 'expired', (tx, id) => states.expire(tx, id)],
    ['supersede', ['proposed', 'approved'], 'superseded', (tx, id) => states.supersede(tx, id, 'undone')],
    ['dispatch', ['approved'], 'dispatched', (tx, id) => states.dispatch(tx, id, id, gen)],
    ['confirm', ['dispatched'], 'confirmed', (tx, id) => states.confirm(tx, id, receipt, null)],
    ['unconfirm', ['dispatched'], 'unconfirmed', (tx, id) => states.unconfirm(tx, id, 'timeout', null)],
    ['fail', ['dispatched'], 'failed', (tx, id) => states.fail(tx, id, 'not_applied', null)],
    ['resolve', ['unconfirmed'], 'confirmed', (tx, id) => states.resolve(tx, id, 'confirmed', 'owner')],
    ['resolve', ['unconfirmed'], 'failed', (tx, id) => states.resolve(tx, id, 'failed', 'lookup')],
  ];
  for (const from of STATES)
    for (const [name, froms, to, move] of moves) {
      const a = await actionIn(x, w, from);
      const events = x.events('action.state').length;
      if (froms.includes(from)) {
        x.tx((tx) => move(tx, a.id));
        assert.equal(x.state(a.id), to, `${name} from ${from}`);
        assert.equal(x.events('action.state').length, events + 1);
      } else {
        assert.throws(() => x.tx((tx) => move(tx, a.id)), codeIs('conflict'), `${name} from ${from}`);
        assert.deepEqual(x.action(a.id), a);
        assert.equal(x.events('action.state').length, events);
      }
    }
  await w.end();

  // A write of `state`, or one whose columns a search cannot see. Other columns have writers elsewhere.
  const writesState = /UPDATE actions\s+SET\s(?:(?!\bWHERE\b)[^`"])*?(?:\bstate\s*=|\$\{)/;
  assert.deepEqual(filesWith(writesState), ['engine/action-states.ts']);
  for (const [sql, found] of [
    ["`UPDATE actions SET receipt = ?, state = 'failed' WHERE id = ?`", true],
    ["`UPDATE actions\n SET state_reason = ? WHERE state = 'approved'`", false],
    ["'UPDATE actions SET facts = ? WHERE id = ?'", false],
  ] as const)
    assert.equal(writesState.test(sql), found, sql);
  // What the policy keeps on the row (0007): the offer, a decision that was judged again, and the times.
  const policy = ['approvals', 'card-answers', 'trace', 'transitions'].map((f) => `policy/${f}.ts`);
  const written = /UPDATE actions\s+SET (?:offer|decision|dispatched_at|confirmed_at) = /;
  // A clock that was set right takes back the times that it had written.
  assert.deepEqual(filesWith(written), ['engine/periods.ts', ...policy]);
  assert.deepEqual(
    filesWith(/UPDATE actions/).filter((f) => !f.startsWith('engine/')),
    policy,
  );
  assert.deepEqual(filesWith(/INSERT INTO actions/), ['engine/freeze.ts']);
  assert.deepEqual(filesWith(/states\.(dispatch|dispatchWith|confirm|fail)\(/), ['engine/effects.ts']);
});

test('run.transition_table', async (t) => {
  const x = await engineStart(t);
  const listed: Record<string, string[]> = {
    queued: ['running', 'cancelled', 'failed'],
    running: [
      'running',
      'needs_owner',
      'succeeded',
      'nothing_to_do',
      'failed',
      'cancelled',
      'outcome_unknown',
      'out_of_budget',
    ],
    needs_owner: ['running', 'cancelled', 'outcome_unknown', 'out_of_budget', 'failed'],
  };
  x.e.queue.close();
  const id = x.say(x.thread(), 'Hello');
  const all = Object.keys(RUN_MOVES) as RunState[];
  for (const from of all)
    for (const to of all) {
      x.tx((tx) => tx.prepare('UPDATE runs SET state = ? WHERE id = ?').run([from, id]));
      const move = (): unknown => x.tx((tx) => moveRun(tx, x.run(id), to));
      if (listed[from]?.includes(to) === true) {
        move();
        assert.equal(x.run(id).state, to);
      } else assert.throws(move, codeIs('conflict'), `${from} to ${to}`);
    }
  // A caller that saw an older generation changes nothing.
  x.tx((tx) => tx.prepare("UPDATE runs SET state = 'running', generation = 3 WHERE id = ?").run([id]));
  const old = { ...x.run(id), generation: 2 };
  assert.throws(() => x.tx((tx) => moveRun(tx, old, 'succeeded')), codeIs('conflict'));
  // `try/strip.ts` ends what was at work in the copy for a try-out, before anything has begun on it. `runtime/noticing.ts`
  // writes the row of a look at the day and ends it in the same transaction, so nothing ever works on it.
  const writers = ['engine/run-states.ts', 'runtime/noticing.ts', 'try/strip.ts'];
  assert.deepEqual(filesWith(/UPDATE runs SET (\$\{|state =)/), writers);
});

test('digest.fields', async (t) => {
  const vectors = JSON.parse(
    readFileSync(join(SRC, '..', '..', 'proto', 'vectors', 'signing-v1.json'), 'utf8'),
  ) as { type: string; input: ActionContent; sha256?: string; valid?: boolean }[];
  const contents = vectors.filter((v) => v.type === 'ActionContent' && v.valid !== false);
  assert.ok(contents.length > 0);
  for (const v of contents) {
    const row = { ...v.input, payloadBlob: v.input.payloadSha256 } as unknown as Action;
    assert.equal(actionDigest(actionContent(row)), v.sha256);
  }

  const x = await engineStart(t);
  const w = await atWork(x);
  const given = x.draft(w.ctx);
  const digest = async (o: Partial<NewAction>): Promise<string> =>
    (await x.e.effects.freeze({ ...given, ...o })).digest;
  const first = await digest({});
  const bytes = Uint8Array.from(given.payload);
  bytes[0] = (bytes[0] ?? 0) ^ 1;
  for (const [what, o] of Object.entries({
    operation: { operation: 'card_send' },
    machine: { machine: 'other' },
    binding: { binding: 2 },
    target: { target: { ...given.target, chat: 'chat-2' } },
    payload: { payload: bytes },
  }))
    assert.notEqual(await digest(o), first, what);
  for (const [what, o] of Object.entries({
    epoch: { epoch: given.epoch + 1 },
    expiry: { expiresAt: given.expiresAt + 1 },
    step: { stepId: 'stp_other' },
    intent: { intentId: 'msg:other' },
  }))
    assert.equal(await digest(o), first, what);
  const a = await x.e.effects.propose(given);
  assert.equal(a.digest, first);
  assert.equal(actionDigest(actionContent(a)), first);
  for (const field of ['bot', 'space'] as const)
    assert.notEqual(actionDigest(actionContent({ ...a, [field]: 'other' })), first, field);

  // A row that was changed behind the back of the engine does not go out.
  x.tx((tx) => {
    x.e.states.approve(tx, a.id, 'policy', { run: w.run.generation });
    tx.prepare("UPDATE actions SET machine = 'other' WHERE id = ?").run([a.id]);
  });
  await assert.rejects(x.send(w.ctx, a.id), codeIs('approval_mismatch'));
  assert.deepEqual([x.state(a.id), x.service.done.length], ['superseded', 0]);
  await w.end();
});

test('send_keys.table', async (t) => {
  const mail = (o: object = {}): SendTarget =>
    ({
      ...{ channel: 'mail', account: 'acc_1', to: ['a@x.test', 'b@x.test'], cc: ['c@x.test'], bcc: [] },
      ...{ subject: 'Lunch', attachments: [] },
      ...o,
    }) as unknown as SendTarget;
  const x = await engineStart(t, {
    wire: () =>
      registerDesktopTarget('apple_messages', (account, [to]) =>
        Promise.resolve({ channel: 'text', account: account.id, chat: to } as unknown as SendTarget),
      ),
  });
  const keys = sendKeys(mail(), 'See you at noon');
  const same: [string, SendTarget, string][] = [
    ['the order of recipients', mail({ to: ['b@x.test', 'a@x.test'] }), 'See you at noon'],
    ['their role', mail({ to: ['a@x.test'], cc: [], bcc: ['c@x.test', 'b@x.test'] }), 'See you at noon'],
    ['letter case and white space', mail(), '  see YOU\n\tat\u00a0noon '],
    ['signs nobody sees', mail(), 'See\u200b you at no\u00adon'],
    ['another subject', mail({ subject: 'Dinner' }), 'See you at noon'],
  ];
  for (const [what, target, text] of same) assert.deepEqual(sendKeys(target, text), keys, what);
  assert.notEqual(sendKeys(mail({ account: 'acc_2' }), 'See you at noon').targetKey, keys.targetKey);
  assert.notEqual(sendKeys(mail({ cc: [] }), 'See you at noon').targetKey, keys.targetKey);
  assert.notEqual(sendKeys(mail(), 'See you at one').textDigest, keys.textDigest);
  assert.equal(sendKeys(mail(), 'x').targetKey, keys.targetKey);

  // The same message through the Messages app has the keys of the one that the connector sends.
  const commit = {
    ...{ app: 'com.apple.MobileSMS', nodeId: 'n', recipients: ['chat-1'], attachments: [] },
    deletes: [],
    control: 'Send',
  };
  const text = { channel: 'text', account: x.account, chat: 'chat-1' } as unknown as SendTarget;
  const there = await desktopDestination({ ...commit, account: x.account });
  assert.deepEqual(sendKeys(there, 'Hi'), sendKeys(text, 'hi'));
  const elsewhere = await desktopDestination(commit);
  assert.equal(elsewhere.channel, 'desktop');
  assert.notDeepEqual(sendKeys(elsewhere, 'Hi'), sendKeys(text, 'hi'));

  const w = await atWork(x);
  const message = x.store.readTx((r) => r.prepare('SELECT max(id) AS id FROM messages').get()?.['id']);
  assert.equal(intentOf(w.run.id), `msg:${String(message)}`);
  await w.end();
});

/** Worked out by other code than the engine's. A case is never changed: stored actions carry these keys. */
interface KeyVectors {
  key: string;
  cases: {
    name: string;
    target: SendTarget | SiteTarget;
    text: string;
    destination: string;
    /** Not called a key, as the secret scan takes a long value beside that word for one. */
    targetDigest: string;
    textDigest: string;
  }[];
}

test('send_keys.vectors', () => {
  const file = join(SRC, '..', '..', 'proto', 'vectors', 'send-keys-v1.json');
  const { key, cases } = JSON.parse(readFileSync(file, 'utf8')) as KeyVectors;
  assert.ok(cases.length >= 10);
  for (const { name, target, text, targetDigest, textDigest } of cases)
    assert.deepEqual(keysUnder(key, target, text), { targetKey: targetDigest, textDigest }, name);
});

test('binding.changed', async (t) => {
  /** What a connector does when its account is another one now. */
  const rise = (x: EngineTest): void =>
    x.tx((tx) => {
      tx.prepare('UPDATE accounts SET binding = binding + 1 WHERE id = ?').run([x.account]);
      x.e.signals.bindingChanged(tx, x.account);
    });
  await t.test('what waits is superseded', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    const a = await allowed(x, w);
    const b = await x.e.effects.propose(x.draft(w.ctx, { text: 'other', decision: decision('ask') }));
    const c = await allowed(x, w, { operation: 'write', to: '/notes' });
    const frozen = await x.e.effects.freeze(x.draft(w.ctx, { text: 'third' }));
    rise(x);
    assert.deepEqual([x.state(a.id), x.state(b.id), x.state(c.id)], ['superseded', 'superseded', 'approved']);
    assert.throws(() => x.tx((tx) => x.e.effects.insert(tx, frozen)), codeIs('superseded'));
    await w.end();
  });
  for (const [point, state, effects] of [
    ['before_dispatch_commit', 'superseded', 0],
    ['after_dispatch_commit', 'confirmed', 1],
  ] as const)
    await t.test(`it rises ${point}`, async (t) => {
      const x = await engineStart(t);
      const w = await atWork(x);
      const a = await allowed(x, w);
      await race(
        point,
        () => x.send(w.ctx, a.id),
        () => rise(x),
      );
      assert.deepEqual([x.state(a.id), x.service.done.length], [state, effects]);
      await w.end();
    });
});

test('epoch.changed', async (t) => {
  const x = await engineStart(t);
  x.service.canLook = false;
  x.limit('day', 10);
  x.limit('month', 100);
  const w = await atWork(x);
  const waiting = await atWork(x);
  await waiting.end({ state: 'needs_owner', needs: 'question', ref: 'c', until: x.clock.now() + 1e9 });
  const held = w.ctx.budget.reserve({
    runId: w.run.id,
    stepId: 's',
    attempt: 1,
    amountMicro: 9,
    priceVersion: 1,
  });
  assert.ok(held.ok);
  x.e.leases.acquire({ kind: 'tab', runId: w.run.id, resource: 'one', ttlMs: 1e6 });
  const rows = new Map<ActionState, string>();
  for (const s of STATES) rows.set(s, (await actionIn(x, s === 'dispatched' ? w : waiting, s)).id);
  const id = (s: ActionState): string => rows.get(s) ?? '';

  // L34 does this on a database that no engine works on yet.
  x.e.queue.close();
  const done = x.tx((tx) => epochChanged(tx));
  assert.deepEqual(done, { expired: 2, unconfirmed: [id('dispatched')] });
  for (const s of STATES) {
    const after = { proposed: 'expired', approved: 'expired', dispatched: 'unconfirmed' } as Record<
      string,
      string
    >;
    assert.equal(x.state(id(s)), after[s] ?? s, s);
  }
  assert.deepEqual(
    [x.run(w.run.id).state, x.run(waiting.run.id).state],
    ['outcome_unknown', 'outcome_unknown'],
  );
  const left = (sql: string): unknown => x.store.readTx((r) => r.prepare(sql).get()?.['n']);
  assert.equal(left("SELECT count(*) AS n FROM reservations WHERE state = 'held'"), 0);
  assert.equal(left('SELECT sum(cost_micro) AS n FROM usage WHERE estimated = 1'), 9);
  assert.equal(left('SELECT count(*) AS n FROM leases'), 0);
  assert.deepEqual(x.service.done, []);

  // An action of the earlier data that is still approved by some way does not go out.
  const y = await engineStart(t);
  const v = await atWork(y);
  const a = await allowed(y, v);
  y.store.bumpEpoch('restore', 0);
  // A restore leaves the daemon paused; here the owner has resumed already.
  y.tx((tx) => tx.prepare("UPDATE meta SET value = '0' WHERE key = 'paused'").run());
  await assert.rejects(y.send(v.ctx, a.id), codeIs('stale_epoch'));
  assert.deepEqual([y.state(a.id), y.service.done.length], ['superseded', 0]);
  await v.end();
});

test('purge.blank', async (t) => {
  const x = await engineStart(t);
  x.service.canLook = false;
  const w = await atWork(x);
  for (const s of STATES)
    await t.test(s, async () => {
      const a = await actionIn(x, w, s, { payload: new TextEncoder().encode(`secret words ${s}`) });
      if (s === 'confirmed')
        x.tx((tx) =>
          tx
            .prepare(
              `UPDATE actions SET receipt = '{"level":"submitted","ref":{"id":"m1"},"at":1}', receipt_level = 'submitted' WHERE id = ?`,
            )
            .run([a.id]),
        );
      const blank = (): unknown => x.tx((tx) => x.e.purge.blank(tx, a.id, 'tmb_1'));
      const unresolved = s === 'dispatched' || s === 'unconfirmed';
      assert.deepEqual(blank(), { unresolved });
      const after = x.action(a.id);
      assert.equal(after.state, s === 'proposed' || s === 'approved' ? 'superseded' : s);
      for (const v of [after.target, after.facts, ...(s === 'confirmed' ? [after.receipt] : [])])
        assert.deepEqual(v, { purged: 'tmb_1' });
      assert.equal(after.payloadBlob, 'purged:tmb_1');
      const kept = ({ digest, intentId, targetKey, textDigest }: Action): unknown[] => [
        digest,
        intentId,
        targetKey,
        textDigest,
      ];
      assert.deepEqual(kept(after), kept(a));
      assert.equal(after.receiptLevel, s === 'confirmed' ? 'submitted' : undefined);
      assert.equal(
        x.store.readTx(
          (r) => r.prepare('SELECT refs FROM blobs WHERE sha256 = ?').get([a.payloadBlob])?.['refs'],
        ),
        0,
      );
      // A repeat, also after a restart of the purge, changes nothing.
      assert.deepEqual(blank(), { unresolved });
      assert.deepEqual(x.action(a.id), after);
      const looks = x.service.looks;
      if (s === 'unconfirmed') {
        assert.equal((await x.e.effects.reconcile(a.id)).state, 'unconfirmed');
        assert.equal(x.service.looks, looks);
        x.tx((tx) => x.e.states.resolve(tx, a.id, 'confirmed', 'owner'));
        assert.deepEqual([x.action(a.id).receipt, x.action(a.id).receiptLevel], [undefined, 'read_back']);
      }
      if (s === 'approved') await assert.rejects(x.send(w.ctx, a.id), codeIs('conflict'));
    });
  await t.test('while it is out', async () => {
    const receipt = Promise.withResolvers<void>();
    x.service.gate = receipt.promise;
    const a = await allowed(x, w, { text: 'on its way', intentId: 'msg:way' });
    const sent = x.send(w.ctx, a.id);
    await rest();
    assert.deepEqual(
      x.tx((tx) => x.e.purge.blank(tx, a.id, 'tmb_2')),
      { unresolved: true },
    );
    receipt.resolve();
    await sent;
    const after = x.action(a.id);
    assert.deepEqual([after.state, after.receiptLevel, after.receipt], ['confirmed', 'submitted', undefined]);
  });
  await w.end();
});

test('hooks.isolated', async (t) => {
  let fails = true;
  const seen: string[] = [];
  const x = await engineStart(t, {
    wire: () => {
      onActionState('fix*', 'send', (tx, a) => {
        if (a.state !== 'confirmed' || !fails) return;
        tx.append({ type: 'system.paused', payload: { by: 'a hook that fails' } });
        throw new Error('on purpose');
      });
      onActionState('fixture', 'send', (_, a) => void seen.push(a.state));
    },
  });
  const w = await atWork(x);
  const a = await allowed(x, w);
  assert.equal((await x.send(w.ctx, a.id)).state, 'confirmed');
  assert.notEqual(x.action(a.id).receipt, undefined);
  assert.deepEqual(x.events('system.paused'), [], 'what it had written is taken back');
  assert.deepEqual(seen, ['proposed', 'approved', 'dispatched', 'confirmed'], 'the others still run');
  assert.deepEqual(
    x.events('health.changed').map((e) => [e['component'], e['state']]),
    [['engine.hook', 'degraded']],
  );
  // The next one that comes so far ends it, and its first steps do not.
  const reports = (): unknown[] => x.events('health.changed').map((e) => e['state']);
  fails = false;
  const b = await allowed(x, w, { text: 'the next', intentId: 'msg:next' });
  assert.deepEqual(reports(), ['degraded']);
  assert.equal((await x.send(w.ctx, b.id)).state, 'confirmed');
  assert.deepEqual(reports(), ['degraded', 'ok']);
  await w.end();
});

test('registry.closed', async (t: TestContext) => {
  const spec = { tool: 'late', operation: 'send', timeoutMs: 1, by: 'run' } as const;
  await engineStart(t, {
    wire: () => {
      registerEffect({ ...spec, tool: 'mcp:*', operation: '*' });
      registerEffect({ ...spec, tool: 'mcp:files*', operation: 'read' });
      assert.throws(() => registerEffect({ ...spec, by: 'engine' }), codeIs('invalid_argument'));
      assert.throws(
        () => registerSystemJob('bad', 'hourly', () => Promise.resolve()),
        codeIs('invalid_argument'),
      );
    },
  });
  assert.throws(() => registerEffect(spec), codeIs('conflict'));
  assert.throws(() => onActionState('late', 'send', () => undefined), codeIs('conflict'));
  assert.throws(() => registerSystemJob('late', 'every@5m', () => Promise.resolve()), codeIs('conflict'));
  assert.throws(() => onArchive(() => Promise.resolve()), codeIs('conflict'));
  assert.equal(findSpec('mcp:weather', 'ask')?.tool, 'mcp:*');
  assert.equal(findSpec('mcp:files.one', 'read')?.tool, 'mcp:files*');
  assert.equal(findSpec('mcp:files.one', 'write')?.tool, 'mcp:*');
  assert.equal(findSpec('nobody', 'send'), undefined);
});

test('propose.same_step', async (t) => {
  const x = await engineStart(t);
  const w = await atWork(x);
  const propose = (): Promise<Action> => w.ctx.effects.propose(x.draft(w.ctx, {}));
  const first = await propose();
  assert.equal((await propose()).id, first.id, 'the same run, step and content are one row');
  x.tx((tx) => x.e.states.approve(tx, first.id, 'policy', { run: w.run.generation }));
  x.service.mode = 'refuse';
  await x.send(w.ctx, first.id);
  assert.equal(x.state(first.id), 'failed');
  // It is proof that nothing went out. A draft keeps its step, so sending it once more must make a new row.
  const again = await propose();
  assert.notEqual(again.id, first.id);
  x.service.mode = 'ok';
  x.tx((tx) => x.e.states.approve(tx, again.id, 'policy', { run: w.run.generation }));
  await x.send(w.ctx, again.id);
  assert.equal((await propose()).id, again.id, 'one that went stays the only one');
  assert.deepEqual([x.state(again.id), x.service.done.length], ['confirmed', 1]);
});
