import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, PurgeApplied, View } from '@xinu/proto';
import { finds } from '../support/spellings.ts';
import { fakeTool } from '../support/tool-start.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { calls, catches, everywhere, items, says } from './catch-lab.ts';

/*
 * R-545 for what a bot composed for the screen. A device keeps a view under its revision, which stays the same, so it is
 * told by name which of them it has to read again.
 */

const VALUE = '4471829';
const shows = (view: JsonObject) => calls('send_card', { op: 'view', view });
const viewOf = async (d: WholeDaemon, id: string): Promise<View> =>
  (await d.phone.call('GET', `/views/${id}`))['view'] as unknown as View;

test('a view loses the value in its words and as a number, and the devices are told which ones to read again', async (t) => {
  const notes = fakeTool('club_list', { read: {} });
  const d = await wholeDaemon(
    t,
    [
      shows({ title: 'The train', blocks: [{ type: 'text', id: 'when', text: 'At noon.' }] }),
      calls('club_list', { op: 'read', n: Number(VALUE) }),
      shows({
        title: 'The shed',
        blocks: [
          { type: 'text', id: 'words', text: `They say ${VALUE} there.` },
          { type: 'stat', id: 'fact', label: 'Said', value: Number(VALUE) },
          { type: 'stepper', id: 'n', label: 'How', value: Number(VALUE), min: 1, max: 9_999_999 },
          { type: 'stepper', id: 'people', label: 'People', value: 3, min: 1, max: 1000 },
        ],
      }),
      says('There it is.'),
      catches(VALUE),
      says('I put it into the vault.'),
    ],
    { tools: [notes] },
  );
  const threadId = await d.thread();
  assert.equal(
    await d.ask(threadId, `i always say ${VALUE} when they call me back`),
    'succeeded',
    d.lines.slice(-5).join(''),
  );
  assert.equal(items(d).length, 0, 'nobody takes it for a secret there');
  const views = d.rows('SELECT id, card_id FROM views ORDER BY id');
  const [train, shed] = views.map((v) => String(v['id']));
  assert.ok(train !== undefined && shed !== undefined && views.length === 2, d.lines.slice(-5).join(''));
  const before = await viewOf(d, shed);
  assert.ok(JSON.stringify(before).includes(VALUE));

  assert.equal(await d.ask(threadId, 'and now play some music'), 'succeeded', d.lines.slice(-5).join(''));
  assert.equal(items(d).length, 1, d.lines.slice(-5).join(''));
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
  const after = await viewOf(d, shed);
  assert.equal(after.rev, before.rev);
  const [words, fact, n, people] = after.blocks as unknown as Record<string, string | number>[];
  assert.match(`${words?.['text'] ?? ''}`, /^They say \[vault: [^\]]+\] there\.$/);
  assert.match(`${fact?.['value'] ?? ''}`, /^\[vault: [^\]]+\]$/);
  assert.deepEqual([n?.['type'], n?.['id'], n?.['was']], ['left_out', 'n', 'stepper']);
  assert.equal(people?.['value'], 3);

  const purges = d
    .rows("SELECT payload FROM events WHERE type = 'purge.applied'")
    .map((e) => JSON.parse(String(e['payload'])) as PurgeApplied);
  const [purge] = purges;
  assert.deepEqual([purges.length, purge?.refs], [1, []]);
  const reworded = purge?.reworded ?? [];
  assert.ok(reworded.includes(shed), JSON.stringify(purge));
  assert.ok(!reworded.includes(train), 'nothing went out of that one');
  // A phone that was away gets the same by its first page.
  const { missed } = await d.phone.snapshot(0);
  assert.deepEqual(
    missed.map((m) => m.reworded),
    [reworded],
  );
});
