import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, WishesAnswer } from '@xinu/proto';
import { registerFacts } from '../../src/policy/registries.ts';
import type { Tool } from '../../src/tools/types.ts';
import { decision } from '../support/fake-gate.ts';
import { atWork } from '../support/engine-start.ts';
import { memoryStart } from '../support/memory-start.ts';
import { calls, says } from '../support/loop-lab.ts';
import { fakeTool, toolStart, words } from '../support/tool-start.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const SECRET = 'a present for Ines';
const notYet = {
  fold: { kind: 'not_built', what: 'It cannot fold paper yet.', nearest: 'It can print.', lane: 'L99' },
  lend: { kind: 'not_allowed', what: 'Nothing is lent out.', nearest: 'You can do it.' },
  door: { kind: 'needs_you', what: 'The door is shut.', nearest: 'You can open it.' },
  road: { kind: 'no_route', what: 'Every road was tried.', nearest: 'You can walk.' },
} as const satisfies Tool['notYet'];
const desk = () =>
  fakeTool(
    'desk',
    {
      fold: { notYet: 'fold' },
      go: { does: (args) => words('', { notYet: args['text'] as string }) },
      print: { does: () => words('printed') },
    },
    { notYet },
  );

test('wishes.rows: only what is not built, one row for each day, and no word of a call', async (t) => {
  const x = await toolStart(t, [desk()]);
  x.policy.usual = decision('allow');
  const rows = () =>
    x.store
      .readTx((r) => r.prepare('SELECT * FROM wishes ORDER BY id').all([]))
      .map(({ kind, tool, operation, lane, count, day }) => [kind, tool, operation, lane, count, day]);
  const w = await atWork(x);
  for (const text of ['lend', 'door', 'road']) await x.call(w.ctx, 'desk', { op: 'go', text });
  assert.deepEqual(rows(), []);
  // Five calls in a row that fail would end the run.
  await x.call(w.ctx, 'desk', { op: 'print' });
  for (let i = 0; i < 2; i++) await x.call(w.ctx, 'desk', { op: 'fold', text: SECRET });
  const [first] = rows();
  assert.deepEqual(first?.slice(0, 5), ['not_built', 'desk', 'fold', 'L99', 2]);
  // Names that a model makes up are no names of tools, and none gets into a row.
  await x.call(w.ctx, SECRET, { op: SECRET });
  await x.call(w.ctx, 'desk', { op: SECRET, text: SECRET });
  assert.equal(rows().length, 1);
  await w.end();

  await x.clock.advance(24 * 60 * 60_000);
  const next = await atWork(x);
  await x.call(next.ctx, 'desk', { op: 'fold' });
  assert.deepEqual(
    rows().map((r) => r[4]),
    [2, 1],
  );
  await next.end();
  const all = JSON.stringify(x.store.readTx((r) => r.prepare('SELECT * FROM wishes').all([])));
  assert.ok(!all.includes('Ines') && !all.includes('present'), all);
});

test('wishes.list: the owner reads them on the phone, and none of it left the Mac', async (t) => {
  let asks = 0;
  const d = await wholeDaemon(
    t,
    () =>
      ++asks % 2 === 1
        ? calls({ name: 'desk', args: { op: 'fold', text: SECRET } })
        : says('I cannot do that yet. I can print it.'),
    { tools: [desk()] },
  );
  const thread = await d.thread();
  assert.equal(await d.ask(thread, `Fold ${SECRET}`), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(await d.ask(await d.thread(), 'Fold it'), 'succeeded', d.lines.slice(-8).join(''));
  const read = async (): Promise<WishesAnswer> =>
    (await d.phone.call('GET', '/wishes')) as unknown as WishesAnswer;
  const { wishes } = await read();
  const [wish] = wishes;
  assert.equal(wishes.length, 1);
  assert.deepEqual({ ...wish, day: '' }, {
    ...{ kind: 'not_built', tool: 'desk', operation: 'fold', lane: 'L99', count: 2, day: '' },
    what: 'It cannot fold paper yet.',
  } satisfies JsonObject);
  assert.ok(!JSON.stringify(wishes).includes('Ines'));
  // Nothing but the model was asked for any of it.
  assert.ok(d.script.seen.length === 4, `${d.script.seen.length} requests`);
});

test('wishes.purge: what the owner has purged of a talk takes its wishes along', async (t) => {
  const x = await memoryStart(t, { tools: [desk()], extend: () => registerFacts('desk', '*', []) });
  const count = (): number => x.store.readTx((r) => r.prepare('SELECT id FROM wishes').all([])).length;
  const fold = calls({ name: 'desk', args: { op: 'fold' } });
  const [first, second] = [x.chat(), x.chat()];
  await x.tell(first, `Fold ${SECRET}.`, fold, says('I cannot do that yet.'));
  await x.tell(second, 'Fold it.', fold, says('I cannot do that yet.'));
  assert.equal(count(), 2);
  const said = x.store.readTx((r) =>
    r.prepare("SELECT id FROM messages WHERE role = 'owner' AND thread_id = ?").get([first]),
  );
  const purger = x.port('purger');
  const g = await purger.gather([String(said?.['id'])]);
  await purger.written(x.tx((tx) => purger.begin(tx, g, false)));
  await purger.idle();
  assert.equal(count(), 1);
});
