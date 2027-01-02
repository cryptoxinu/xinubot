import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TaskList, TaskNote } from '../../../proto/gen/ts/index.ts';
import { FIRST, SECOND, SKIPS, WHOLE, filesOf, neededNothing, tell, tripDay } from './trip-search.ts';

/*
 * The journey draws one receipt for both messages. The first message is answered too, as nobody knows that another one
 * comes; the answer to the second then says the whole of it, in the words of the drawing.
 */
test('journey-s26-taught: taught by two spoken messages, changed by a third and put back as it was first said', async (t) => {
  const d = await tripDay(t);
  const thread = await d.thread();

  // Step 1.
  const learnt = await tell(d, thread, FIRST);
  assert.equal(
    learnt.text,
    'Learnt as **Trip search**: award seats at Larkwing and cars at Rondo, Kestrel and Wayline with your codes, then a short answer. Give me a place and dates.',
  );
  assert.deepEqual(
    learnt.receipts.map((r) => [r.change, r.title]),
    [['learnt', 'Trip search']],
  );
  const asFirstSaid = filesOf(d);
  assert.ok(asFirstSaid.has('bots/primary/skills/trip-search/task.json'), [...asFirstSaid.keys()].join());

  const more = await tell(d, thread, SECOND);
  assert.equal(more.text, WHOLE);
  assert.deepEqual(
    more.receipts.map((r) => [r.change, r.title, typeof r.version]),
    [['learnt', 'Trip search', 'string']],
  );
  assert.equal(d.rows("SELECT DISTINCT path FROM home_paths WHERE path LIKE '%/task.json'").length, 1);

  // Step 4.
  const changed = await tell(d, thread, SKIPS);
  assert.equal(changed.text, 'Done. No basic economy from now on.');
  assert.deepEqual(
    changed.receipts.map((r) => [r.change, r.title, typeof r.version]),
    [['changed', 'Trip search', 'string']],
  );
  assert.deepEqual(
    d.task('trip-search')?.rules.map((r) => r.words),
    [SKIPS],
  );

  // Step 8.
  const { tasks } = (await d.phone.call('GET', '/tasks/primary')) as unknown as TaskList;
  assert.deepEqual(
    tasks.map((x) => [x.title, x.madeBy]),
    [['Trip search', 'owner']],
  );
  const id = d.task('trip-search')?.id ?? '';
  const note = async (): Promise<TaskNote> =>
    (await d.phone.call('GET', `/tasks/primary/${id}`)) as unknown as TaskNote;
  const now = await note();
  const line = now.lines.find((l) => l.part === 'rule');
  assert.equal(line?.text, 'I skip basic economy');
  assert.equal(typeof line.addedAt, 'number', 'it says that this came later');
  const oldest = now.earlier.at(-1);
  assert.deepEqual([oldest?.what, oldest?.by], ['As you first said it', 'owner']);
  assert.notDeepEqual(filesOf(d), asFirstSaid);
  await d.phone.change('POST', `/tasks/primary/${id}/bring-back`, { version: oldest?.version ?? '' });
  assert.deepEqual(filesOf(d), asFirstSaid, 'byte for byte');

  neededNothing(d);
});
