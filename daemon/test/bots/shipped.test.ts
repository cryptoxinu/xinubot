import assert from 'node:assert/strict';
import { test } from 'node:test';
import { starter } from '../../src/bots/starters.ts';
import { type BotsTest, botsStart } from '../support/bots-start.ts';

const given = (b: BotsTest): Record<string, unknown>[] =>
  b.read((r) => r.prepare('SELECT * FROM shipped_parts ORDER BY bot, part').all([]));

test('shipped.given: a bot from a starter keeps each text as it came, and the first bot too', async (t) => {
  const b = await botsStart(t);
  const seeded = given(b);
  assert.ok(seeded.length > 1);
  for (const row of seeded) {
    assert.deepEqual([row['bot'], row['recipe'], row['version']], ['primary', 'chief-of-staff', '1.0.0']);
    assert.equal(b.text(`bots/primary/${String(row['part'])}`), row['given']);
  }

  const w = await b.atWork({ thread: b.thread('work') });
  const { said } = await b.create(
    w,
    { slug: 'finder', spaces: ['work'], starter: 'research', reason: 'Asked' },
    'once',
  );
  assert.equal(said?.status, 'created');
  const rows = given(b).filter((x) => x['bot'] === 'finder');
  assert.deepEqual([...new Set(rows.map((x) => x['recipe']))], ['research']);
  const soul = rows.find((x) => x['part'] === 'SOUL.md')?.['given'];
  assert.equal(soul, starter('research').profile.soul);

  // What the owner changes afterwards changes the file and not what is known of the start.
  await b.edit('bots/finder/SOUL.md', 'Short answers only.\n');
  assert.equal(given(b).find((x) => x['bot'] === 'finder' && x['part'] === 'SOUL.md')?.['given'], soul);
  await w.end();
});

test('shipped.given: a bot of the owner has no starter, however it was made', async (t) => {
  const b = await botsStart(t);
  await b.made('ada');
  // The text of a starter that came in as a file is the text of a stranger.
  await b.made('looks-alike', { recipe: starter('research') });
  const w = await b.atWork({ thread: b.thread('work') });
  await b.create(
    w,
    { slug: 'by-hand', spaces: ['work'], name: 'By hand', soul: 'I help.\n', reason: 'Asked' },
    'once',
  );
  await w.end();
  assert.deepEqual([...new Set(given(b).map((x) => x['bot']))], ['primary']);
});
