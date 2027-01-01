import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { LinkedRuns } from '../../src/engine/linked-runs.ts';
import {
  type RunCause,
  type RunOrigin,
  causeOfJob,
  firedBy,
  originOf,
  writeOrigin,
} from '../../src/engine/origin.ts';
import type { TriggerKind } from '../../src/scheduler/automation.ts';
import { causeOf } from '../../src/scheduler/registries.ts';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { atWork, engineStart } from '../support/engine-start.ts';
import { tempStore } from '../support/temp-store.ts';

const CAUSES: Readonly<Record<RunCause, RunOrigin>> = {
  ...{ owner_message: 'owner', schedule: 'owner', owner_event: 'owner', system_step: 'owner' },
  ...{ proactive: 'owner', others_event: 'job_fired', inbound: 'other', guest: 'other' },
};
const ORIGINS: readonly RunOrigin[] = ['owner', 'job_fired', 'other'];

test('origin.table: each cause gives its origin, a child has that of its parent, and no cause is nobody', () => {
  for (const [cause, origin] of Object.entries(CAUSES) as [RunCause, RunOrigin][]) {
    assert.equal(originOf(cause), origin, cause);
    for (const above of ORIGINS)
      assert.equal(originOf(cause, { origin: above }), above, `${cause} below ${above}`);
  }
  assert.equal(originOf(undefined), 'other');
  for (const above of ORIGINS) assert.equal(originOf(undefined, { origin: above }), above);
  for (const word of ['owner', 'toString', '']) assert.equal(originOf(word as RunCause), 'other', word);
});

/** What each kind may say of itself, and who fires it then. A new kind has to be put here. */
const KINDS: Readonly<Record<TriggerKind, { owner: string; silent: string }>> = {
  ...{ cron: { owner: 'time', silent: 'time' }, once: { owner: 'time', silent: 'time' } },
  ...{ webhook: { owner: 'others', silent: 'others' }, message: { owner: 'others', silent: 'others' } },
  ...{ file: { owner: 'owner', silent: 'others' }, tracker: { owner: 'owner', silent: 'others' } },
  ...{ calendar: { owner: 'owner', silent: 'others' }, bot: { owner: 'owner', silent: 'others' } },
  ...{ event_source: { owner: 'owner', silent: 'others' }, group: { owner: 'owner', silent: 'others' } },
  house: { owner: 'owner', silent: 'others' },
};
test('origin.triggers: a kind that does not say who fires it is fired by others, and so is every one from outside', () => {
  for (const [kind, by] of Object.entries(KINDS)) {
    assert.equal(firedBy(kind, 'owner'), by.owner, kind);
    for (const said of [undefined, 'event', kind]) assert.equal(firedBy(kind, said), by.silent, kind);
  }
  for (const kind of ['mail', 'call', 'message', 'webhook'])
    for (const said of ['owner', 'time', undefined]) assert.equal(firedBy(kind, said), 'others', kind);

  assert.equal(causeOfJob(['time']), 'schedule');
  assert.equal(causeOfJob(['time', 'owner']), 'owner_event');
  assert.equal(causeOfJob(['time', 'owner', 'others']), 'others_event');
  assert.equal(causeOfJob([]), 'others_event');
  const [nine, mail] = [
    { kind: 'cron', expr: '0 9 * * *', tz: 'owner' },
    { kind: 'message', account: 'acc_1', filter: [] },
  ] as const;
  assert.equal(causeOf(nine), 'schedule');
  assert.equal(causeOf({ kind: 'group', any: [nine, nine] }), 'schedule');
  assert.equal(causeOf({ kind: 'group', any: [nine, { ...mail, filter: [] }] }), 'others_event');
});

const SRC = join(import.meta.dirname, '../../src');
/**
 * Runs that are over as they are made, and so nobody's: what a device that is nobody's wrote, an edit by code, and
 * the ones that carry what noticing or a phone call costs.
 */
const OVER: Readonly<Record<string, RegExp>> = {
  'calls/talk/lines.ts': /INSERT INTO runs[^`]*'succeeded'/,
  'engine/disowned.ts': /INSERT INTO runs[^`]*'cancelled'/,
  'finders/judge.ts': /INSERT INTO runs[^`]*'succeeded'/,
  'sheet-links/writer.ts': /INSERT INTO runs[^`]*'succeeded'/,
};
test('origin.one_writer: one file writes the column, and whatever makes a run asks it to', () => {
  const files = globSync('**/*.ts', { cwd: SRC }).map(
    (name) => [name, readFileSync(join(SRC, name), 'utf8')] as const,
  );
  const writes = /UPDATE runs SET[^`"']*\borigin\s*=/;
  assert.deepEqual(
    files.filter(([, text]) => writes.test(text)).map(([name]) => name),
    ['engine/origin.ts'],
  );
  const makers = files.filter(([, text]) => text.includes('INSERT INTO runs'));
  assert.ok(makers.length >= 5, String(makers.length));
  for (const [name, text] of makers) {
    for (const [, columns = ''] of text.matchAll(/INSERT INTO runs \(([^)]*)\)/g))
      assert.doesNotMatch(columns, /\borigin\b/, name);
    const ended = OVER[name];
    if (ended !== undefined) {
      assert.match(text, ended, name);
      assert.doesNotMatch(text, /writeOrigin\(/, name);
      continue;
    }
    const made = text.split('INSERT INTO runs').length - 1;
    assert.equal(text.split('writeOrigin(').length - 1, made, name);
  }
});

test('origin.migrated: of the runs from before, those that a message of the owner began are theirs', (t) => {
  const shipped = shippedMigrations();
  const mine = shipped.findIndex((m) => m.name.endsWith('_run_origin.sql'));
  assert.ok(mine > 0);
  const old = tempStore(t, { migrations: shipped.slice(0, mine) });
  const thread = old.thread();
  const id = (n: number): string => `run_${String(n).padStart(26, '0')}`;
  old.raw((db) => {
    const put = db.prepare(
      `INSERT INTO runs (id, root_id, parent_id, thread_id, bot, space, source, automation, mode, attended, state, model,
         lane, budget_micro, spent_micro, generation, created_at)
       VALUES (?, ?, ?, ?, 'primary', 'work', ?, ?, 'ask', 1, ?, '', 'native', 0, 0, 0, 1)`,
    );
    put.run(id(1), id(1), null, thread, 'owner', null, 'succeeded');
    put.run(id(2), id(2), null, thread, 'owner', null, 'running');
    put.run(id(3), id(1), id(1), thread, 'bot', null, 'succeeded');
    put.run(id(4), id(4), null, thread, 'automation', 'shop', 'succeeded');
    put.run(id(5), id(1), id(1), thread, 'owner', null, 'queued');
  });
  const made = tempStore(t, { dir: old.dir, migrations: shipped.slice(0, mine + 1) });
  made.raw((db) => {
    const origins = db
      .prepare('SELECT origin FROM runs ORDER BY id')
      .all()
      .map((r) => r['origin']);
    assert.deepEqual(origins, ['owner', 'owner', 'other', 'other', 'other']);
  });
});

test('origin.kept: a message of the owner begins a run of theirs, and so does all below it, over a crash too', async (t) => {
  const x = await engineStart(t);
  const w = await atWork(x);
  assert.equal(w.run.origin, 'owner');
  const stepId = w.ctx.beginStep({ kind: 'tool', tool: 'x', operation: 'y', argsDigest: 'd' }).id;
  let child = '';
  w.ctx.commit((tx) => {
    child = new LinkedRuns(x.e).begin(tx, {
      ...{
        from: w.run.id,
        link: 'handoff',
        stepId,
        threadId: x.childThread(tx, w.run.threadId),
        bot: 'primary',
      },
      ...{ space: 'work', mode: 'ask', attended: false, budgetMicro: 0 },
    });
  });
  await x.crash();
  assert.deepEqual([x.run(w.run.id).origin, x.run(child).origin], ['owner', 'owner']);
});

test('origin.fixed: it is written once, before the run begins, and never wider than what stands above', (t) => {
  const s = tempStore(t);
  // A talk has one run at a time.
  const put = (o: { parent?: string; root?: string; state?: string } = {}): string => {
    const [id, thread] = [s.newId('run'), s.thread()];
    s.store.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO runs (id, root_id, parent_id, thread_id, bot, space, source, mode, attended, state, model, lane,
             budget_micro, spent_micro, generation, created_at)
           VALUES (?, ?, ?, ?, 'primary', 'work', 'owner', 'ask', 1, ?, '', 'native', 0, 0, 0, 1)`,
        )
        .run([id, o.root ?? o.parent ?? id, o.parent ?? null, thread, o.state ?? 'queued']),
    );
    return id;
  };
  const write = (id: string, cause?: RunCause): void => s.store.tx((tx) => writeOrigin(tx, id, cause));
  const set = (id: string, origin: string): unknown =>
    s.store.tx((tx) =>
      tx.prepare('UPDATE runs SET origin = ?, is_origin_said = 1 WHERE id = ?').run([origin, id]),
    );
  const origin = (id: string): unknown =>
    s.store.readTx((r) => r.prepare('SELECT origin FROM runs WHERE id = ?').get([id])?.['origin']);

  const nobodys = put();
  const [below, again] = [put({ parent: nobodys }), put({ root: nobodys })];
  for (const id of [below, again]) write(id, 'owner_message');
  assert.deepEqual([nobodys, below, again].map(origin), ['other', 'other', 'other']);
  // Nobody's is a last word too.
  for (const id of [below, again]) assert.throws(() => set(id, 'owner'), /is fixed|comes from where/);
  const guests = put();
  write(guests, 'guest');
  assert.throws(() => set(guests, 'owner'), /is fixed/);
  assert.throws(() => write(guests, 'owner_message'), /is fixed/);
  // What asks nobody about the one above is refused by the table.
  for (const above of [{ parent: nobodys }, { root: nobodys }])
    assert.throws(() => set(put(above), 'owner'), /comes from where that one does/);

  const fired = put();
  write(fired, 'others_event');
  const child = put({ parent: fired });
  write(child, 'owner_message');
  assert.deepEqual([origin(fired), origin(child)], ['job_fired', 'job_fired']);
  assert.throws(() => set(fired, 'owner'), /is fixed/);
  assert.throws(() => set(put(), 'mine'), /CHECK/);

  const orphan = put({ parent: 'run_gone0000000000000000000000' });
  write(orphan, 'owner_message');
  assert.equal(origin(orphan), 'other', 'nobody vouches for it');
  assert.throws(() => set(put({ state: 'running' }), 'owner'), /is fixed/);
});
