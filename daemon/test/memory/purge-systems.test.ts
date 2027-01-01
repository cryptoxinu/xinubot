import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { markBook } from '../../src/systems/kept.ts';
import { dropRows } from '../../src/systems/rows.ts';
import { HEALTH } from '../../src/tools/labels.ts';
import { CANARY, columnsWith } from '../support/canary.ts';
import { says } from '../support/loop-lab.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';
import { NO_LABELS } from '../support/temp-store.ts';

// What the steps of a system have saved stands in `cursors`, each state with the labels of all that it was made from beside
// it. Without them a state passes for nobody's, and may be sent to a site.

const ACCOUNT = `acc_${'0'.repeat(25)}1`;
const OTHER = `acc_${'0'.repeat(25)}2`;

interface Lab {
  x: MemoryTest;
  /** As the step of a system saves it. `sources`: null for an automation that is none, which has no labels. */
  saves(slug: string, state: string, sources: string[] | null): void;
  order(slug: string): void;
  /** As a run that wrote in that book marks it. Without this it is a book from before books had labels of their own. */
  wrote(slug: string, sources: string[]): void;
  /** What is left: `<automation>:<stream>`. */
  left(): string[];
  orders(): string[];
  /** The systems whose book has labels of its own. */
  marked(): string[];
  purge(...refs: string[]): Promise<void>;
}
const keptOf = (sources: string[]) => ({
  labels: { ...NO_LABELS, private: sources.length > 0, privateSources: sources },
  isTheirs: sources.length > 0,
});
async function lab(t: TestContext): Promise<Lab> {
  const x = await memoryStart(t);
  const all = (sql: string): string[] =>
    x.store.readTx((r) =>
      r
        .prepare(sql)
        .all()
        .map((row) => String(row['name'])),
    );
  return {
    x,
    saves(slug, state, sources) {
      const put = (stream: string, position: unknown): void =>
        x.tx((tx) => {
          tx.prepare(
            'INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)',
          ).run([`aut:primary/${slug}`, stream, JSON.stringify(position), x.clock.now()]);
        });
      put('state', { last: state });
      if (sources !== null) put('state_labels', keptOf(sources));
    },
    order(slug) {
      x.tx((tx) => {
        tx.prepare(
          `INSERT INTO system_orders (bot, slug, book, intent, digest, occurrence_id, instrument, side, quantity,
             limit_micro, state, created_at)
           VALUES ('primary', ?, 'paper', 'one', 'd', 'occ_1', 'ACME', 'buy', 1, 1, 'open', 0)`,
        ).run([slug]);
      });
    },
    wrote: (slug, sources) =>
      x.tx((tx) => markBook(tx, { bot: 'primary', slug }, 'paper', keptOf(sources), x.clock.now())),
    left: () =>
      all(
        `SELECT substr(account_id, 13) || ':' || stream AS name FROM cursors
           WHERE account_id GLOB 'aut:*' AND stream IN ('state', 'state_labels') ORDER BY 1`,
      ),
    marked: () =>
      all(
        `SELECT substr(account_id, 17, length(account_id) - 17) AS name FROM cursors
           WHERE stream = 'book_labels:paper' ORDER BY 1`,
      ),
    orders: () => all('SELECT slug AS name FROM system_orders ORDER BY 1'),
    async purge(...refs) {
      const p = x.port('purger');
      const g = await p.gather(refs);
      await p.written(x.tx((tx) => p.begin(tx, g, false)));
      await p.idle();
    },
  };
}
const pair = (slug: string): string[] => [`${slug}:state`, `${slug}:state_labels`];

for (const source of [ACCOUNT, HEALTH])
  test(`purge.systems: what was saved of ${source === HEALTH ? 'the numbers of Health' : 'an account'} goes with its labels, and no other state`, async (t) => {
    const y = await lab(t);
    y.saves('sys-bills-read', CANARY, [OTHER, source]);
    // Saved before the other step had read anything there.
    y.saves('sys-bills-sum', 'nothing of it', []);
    y.saves('sys-trips-read', 'of another account', [OTHER]);
    y.saves('plain', 'no system at all', null);
    if (source === ACCOUNT) {
      // One conversation of it, and the way in which sources were written before.
      y.saves('sys-talk-read', CANARY, [`${source}/t7`]);
      y.saves('sys-old-read', CANARY, [`account:${source}`]);
    }
    // A book stands on the same labels. That of `bills-read` is another system, and so is no part of `bills`.
    for (const slug of ['bills', 'bills-read', 'trips']) y.order(slug);
    await y.purge(`from:${source}`);
    assert.deepEqual(y.left(), ['plain:state', ...pair('sys-bills-sum'), ...pair('sys-trips-read')]);
    assert.deepEqual(y.orders(), ['bills-read', 'trips']);
    assert.deepEqual(columnsWith(y.x), []);
  });

/** The owner has said it, and wants it gone, with every other place that was found. */
async function ticksAll(y: Lab): Promise<string[]> {
  await y.x.tell(y.x.chat(), `It says ${CANARY}.`, says('Noted.'));
  const id = y.x.store.readTx((r) =>
    String(r.prepare("SELECT id FROM messages WHERE role = 'owner'").get()?.['id']),
  );
  const places = (await y.x.port('purger').gather([id])).elsewhere.map((i) => i.ref);
  await y.purge(id, ...places);
  return places.filter((ref) => ref.startsWith('cur:'));
}

test('purge.systems: a word that stands in the name of a source finds no labels, so none goes from beside its state', async (t) => {
  const y = await lab(t);
  y.saves('sys-firms-read', 'nothing of it', [`tracker:personal/it says ${CANARY}`]);
  y.saves('sys-notes-read', `It says ${CANARY}.`, [OTHER]);
  // The state has the words and goes. The labels stay for the book that was made with it.
  y.saves('sys-paper-read', `It says ${CANARY}.`, [OTHER]);
  y.order('paper');
  assert.deepEqual((await ticksAll(y)).sort(), [
    'cur:aut:primary/sys-notes-read:state',
    'cur:aut:primary/sys-paper-read:state',
  ]);
  assert.deepEqual(y.left(), [...pair('sys-firms-read'), 'sys-paper-read:state_labels']);
  assert.deepEqual(y.orders(), ['paper']);
});

test('purge.systems: whoever names the labels alone takes the state with them', async (t) => {
  const y = await lab(t);
  y.saves('sys-firms-read', 'something', [OTHER]);
  y.saves('sys-notes-read', 'something else', [OTHER]);
  await y.purge('cur:aut:primary/sys-firms-read:state_labels');
  assert.deepEqual(y.left(), pair('sys-notes-read'));
});

test('purge.systems: what a step saves after one purge goes with the next, though it stands where the other stood', async (t) => {
  const y = await lab(t);
  for (const source of [ACCOUNT, OTHER, ACCOUNT]) {
    y.saves('sys-bills-read', CANARY, [source]);
    y.order('bills');
    y.wrote('bills', [source]);
    await y.purge(`from:${source}`);
    assert.deepEqual([y.left(), y.orders(), y.marked()], [[], [], []], source);
    assert.deepEqual(columnsWith(y.x), []);
  }
});

test('purge.systems: a book stays that was made before its system read there, and one that was made of it goes', async (t) => {
  const y = await lab(t);
  for (const [slug, sources] of [
    ['clean', []],
    ['mixed', [OTHER, ACCOUNT]],
  ] as const) {
    y.order(slug);
    y.wrote(slug, [...sources]);
    y.saves(`sys-${slug}-read`, CANARY, [ACCOUNT]);
  }
  await y.purge(`from:${ACCOUNT}`);
  assert.deepEqual(y.left(), []);
  assert.deepEqual([y.orders(), y.marked()], [['clean'], ['clean']]);
});

test('purge.systems: whoever names the labels alone takes the book that has no others, and none is left without', async (t) => {
  const y = await lab(t);
  for (const slug of ['old', 'own', 'named']) {
    y.saves(`sys-${slug}-read`, 'something', [OTHER]);
    y.order(slug);
    if (slug !== 'old') y.wrote(slug, [OTHER]);
  }
  await y.purge(
    ...['cur:aut:primary/sys-old-read:state_labels', 'cur:aut:primary/sys-own-read:state_labels'],
    'cur:aut:primary/sys-named-:book_labels:paper',
  );
  assert.deepEqual(y.left(), pair('sys-named-read'));
  assert.deepEqual([y.orders(), y.marked()], [['own'], ['own']]);
  // What stays can still be found by its source.
  await y.purge(`from:${OTHER}`);
  assert.deepEqual([y.left(), y.orders(), y.marked()], [[], [], []]);
});

test('purge.systems: a system that is let go takes the labels of its own books along, and of no other', async (t) => {
  const y = await lab(t);
  for (const slug of ['paper', 'paper-two']) {
    y.order(slug);
    y.wrote(slug, [OTHER]);
  }
  y.x.tx((tx) => dropRows(tx, { bot: 'primary', slug: 'paper' }));
  assert.deepEqual([y.orders(), y.marked()], [['paper-two'], ['paper-two']]);
});
