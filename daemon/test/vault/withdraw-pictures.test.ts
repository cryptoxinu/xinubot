import assert from 'node:assert/strict';
import { test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { idMaker } from '../../src/ids.ts';
import { openOf } from '../../src/store/index.ts';
import { answers, pictureDaemon } from '../pictures/support/whole.ts';
import { finds } from '../support/spellings.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { everywhere, items, says, textsOf } from './catch-lab.ts';

/*
 * R-545 for what a space knows beside its conversations: the words that were read in a picture, what a model said of it,
 * what the search has of both, and the pages about people and matters.
 */

const VALUE = 'Heron#Lamp';
const BOARD = `NORTH GATE\n${VALUE}\nask for Nora`;
const row = (d: WholeDaemon, sql: string, ...params: string[]): Record<string, unknown> => {
  const rows = d.rows(sql, ...params);
  assert.equal(rows.length, 1, `${sql}: ${rows.length} rows`);
  return rows[0] ?? {};
};
const NOTICE = "SELECT body, thread_id FROM cards WHERE kind = 'notice' AND body LIKE '%in your vault now%'";
const ENTRIES = "SELECT heading, text FROM chunks WHERE kind = 'document' AND space = ?";

test('a picture loses it in its words, in what was said of it and in the search, and no model sees it again (R-545)', async (t) => {
  const d = await pictureDaemon(t, [answers(`A board that says ${VALUE}.`), answers('Kept.')], {
    joined: true,
  });
  const { bytes, blob } = d.eyes.picture({ text: BOARD, coverage: 4 });
  const thread = await d.thread();
  await d.shows(thread, 'What is on it?', { bytes, name: `Sign of ${VALUE}.png` });
  assert.equal(items(d).length, 0, 'nobody takes it for a secret there');
  const before = row(d, 'SELECT * FROM blob_notes');
  assert.match(String(before['text']), /Heron#Lamp/);
  assert.equal(typeof before['copy'], 'string');
  assert.match(String(row(d, 'SELECT description FROM picture_refs')['description']), /Heron#Lamp/);
  assert.match(String(row(d, ENTRIES, 'personal')['text']), /Heron#Lamp/);

  assert.equal(await d.ask(await d.thread(), `my netflix password is ${VALUE}`), 'succeeded');
  assert.equal(items(d).length, 1, d.lines.slice(-5).join(''));
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);

  const note = row(d, 'SELECT * FROM blob_notes');
  assert.equal(note['text'], 'NORTH GATE\n[removed: password]\nask for Nora');
  assert.deepEqual([note['hides'], note['copy']], ['["password"]', null]);
  assert.equal(d.rows('SELECT 1 FROM blobs WHERE sha256 = ?', String(before['copy'])).length, 0);
  const ref = row(d, 'SELECT name, description FROM picture_refs');
  assert.match(String(ref['name']), /^Sign of \[vault: [^\]]+\]\.png$/);
  assert.match(String(ref['description']), /^A board that says \[vault: [^\]]+\]\.$/);
  const entry = row(d, ENTRIES, 'personal');
  assert.match(String(entry['heading']), /^Sign of \[vault: [^\]]+\]\.png$/);
  assert.match(
    String(entry['text']),
    /says \[vault: [^\]]+\]\.\n\nNORTH GATE\n\[vault: [^\]]+\]\nask for Nora$/,
  );

  assert.match(textsOf(d, thread, 'owner')[0] ?? '', /^What is on it\?$/);
  assert.match(
    String(row(d, "SELECT blocks FROM messages WHERE thread_id = ? AND role = 'owner'", thread)['blocks']),
    /"name":"Sign of \[vault: [^\]]+\]\.png"/,
  );

  // The picture itself is the owner's and stays, and they are told.
  assert.equal(d.rows('SELECT 1 FROM blobs WHERE sha256 = ?', blob).length, 1);
  const told = row(d, NOTICE);
  assert.equal(told['thread_id'], thread);
  assert.match(String(told['body']), /stays in the conversation until you delete it/);
});

test('another space that has the same picture keeps what was said there, and reads no name of an item (R-545)', async (t) => {
  const d = await pictureDaemon(t, [answers('A board.'), answers(`It says ${VALUE}.`), answers('Kept.')], {
    joined: true,
    spaces: ['personal', 'work'],
  });
  const { bytes } = d.eyes.picture({ text: BOARD, coverage: 4 });
  const file = { bytes, name: 'IMG_0001.png' };
  await d.shows(await d.thread(), 'What is on it?', file);
  const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  const there = (thread as { id: string }).id;
  await d.shows(there, 'What does it say?', file);

  assert.equal(await d.ask(await d.thread(), `my netflix password is ${VALUE}`), 'succeeded');
  assert.equal(items(d).length, 1, d.lines.slice(-5).join(''));
  assert.equal(row(d, 'SELECT text FROM blob_notes')['text'], BOARD.replace(VALUE, '[removed: password]'));
  const ofWork = row(d, "SELECT description FROM picture_refs WHERE space = 'work'");
  assert.equal(ofWork['description'], `It says ${VALUE}.`);
  assert.doesNotMatch(JSON.stringify(d.rows(ENTRIES, 'work')), /vault:/);
  assert.match(JSON.stringify(d.rows(ENTRIES, 'personal')), /vault:/);
  // Both are told, and there without a word about where it is known from.
  assert.equal(d.rows(NOTICE).length, 1);
  const told = row(d, "SELECT body FROM cards WHERE kind = 'notice' AND thread_id = ?", there);
  assert.match(String(told['body']), /shows a password or key; bots no longer look at it\./);
  assert.doesNotMatch(String(told['body']), /vault|netflix/i);
});

/** Pages as their part will write them: one about a matter, with what the owner said of it and a line. */
function wiki(d: WholeDaemon, word: string): void {
  const newId = idMaker(systemClock);
  const [page, source, now] = [newId('wkp'), newId('wks'), Date.now()];
  d.store.tx((t) => {
    const { db } = openOf(t);
    const put = (table: string, values: Record<string, string | number | null>): void =>
      void db
        .prepare(
          `INSERT INTO ${table} (${Object.keys(values).join(', ')}) VALUES (${Object.keys(values)
            .map(() => '?')
            .join(', ')})`,
        )
        .run(Object.values(values));
    const labels = '{}';
    put('wiki_pages', {
      ...{ id: page, space: 'personal', kind: 'project', title_key: `garden ${word}`.toLowerCase() },
      ...{
        title: `Garden ${word}`,
        aliases: JSON.stringify([`${word} garden`]),
        rev: 1,
        state: 'live',
        labels,
      },
      created_at: now,
    });
    put('wiki_sources', {
      ...{ id: source, space: 'personal', kind: 'said', item_digest: 'one', title: `On ${word}`, labels },
      ...{ ref: JSON.stringify({ about: word }), text: `the garden has ${word}`, text_digest: 'of it' },
      ...{ at: now, by_owner: 1, state: 'present', created_at: now },
    });
    // Its place on the page is not its number in the table.
    for (const [n, text] of [
      [7, 'It is green.'],
      [3, `It smells of ${word}.`],
    ] as const)
      put('wiki_lines', {
        ...{ id: newId('wkl'), page_id: page, section: 'facts', n, text, sources: '[]', written_rev: 1 },
        ...{ by_owner: 0, created_at: now },
      });
  });
}
const pagesOf = (d: WholeDaemon): Record<string, unknown>[] =>
  ['wiki_pages', 'wiki_sources', 'wiki_lines'].flatMap((name) =>
    d.rows(`SELECT * FROM ${name} ORDER BY rowid`),
  );

test('a page about a matter loses it in its title, its other names, its sources and its lines (R-545)', async (t) => {
  const d = await wholeDaemon(t, [says('Kept.')]);
  wiki(d, VALUE);
  await d.ask(await d.thread(), `my netflix password is ${VALUE}`);
  assert.equal(items(d).length, 1, d.lines.slice(-5).join(''));
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
  const [page, source, other, line] = pagesOf(d);
  assert.match(String(page?.['title']), /^Garden \[vault: [^\]]+\]$/);
  assert.equal(page?.['title_key'], page?.['id']);
  assert.match(String(source?.['text']), /^the garden has \[vault: [^\]]+\]$/);
  assert.equal(source?.['text_digest'], null);
  assert.equal(other?.['text'], 'It is green.');
  assert.match(String(line?.['text']), /^It smells of \[vault: [^\]]+\]\.$/);
});

test('a page keeps an ordinary word that is a secret as well (R-545)', async (t) => {
  const d = await wholeDaemon(t, [says('Kept.')]);
  wiki(d, 'marigold');
  const before = pagesOf(d).map((x) => ({ ...x }));
  await d.ask(await d.thread(), 'my netflix password is marigold');
  assert.equal(items(d).length, 1, d.lines.slice(-5).join(''));
  assert.deepEqual(
    pagesOf(d).map((x) => ({ ...x })),
    before,
  );
});

test('what an automation saw at the place that it watches goes as a whole, in this space alone (R-545)', async (t) => {
  const d = await wholeDaemon(t, [says('Kept.')], { spaces: ['personal', 'work'] });
  d.store.tx((tx) => {
    const { db } = openOf(tx);
    for (const [slug, space, text] of [
      ['door', 'personal', `opens with ${VALUE}`],
      ['gate', 'personal', 'is green'],
      ['shop', 'work', `sells ${VALUE}`],
    ] as const) {
      // Switched off, so that nobody looks there meanwhile.
      db.prepare(
        `INSERT INTO automations (bot, slug, file_sha, version, enabled, priority, provenance, unread_count,
           failure_count, budget_hits, holds, space, per_run_micro, per_day_micro, created_at)
         VALUES ('primary', ?, 'x', 1, 0, 'normal', 'user', 0, 0, 0, '[]', ?, 0, 0, 0)`,
      ).run([slug, space]);
      db.prepare(
        `INSERT INTO watches (bot, automation, member, source, arming, state, created_at)
         VALUES ('primary', ?, 0, 'event', 'one', ?, 0)`,
      ).run([slug, JSON.stringify({ n: 1, digest: 'of it', text })]);
    }
  });
  await d.ask(await d.thread(), `my netflix password is ${VALUE}`);
  assert.equal(items(d).length, 1, d.lines.slice(-5).join(''));
  const texts = d
    .rows('SELECT state FROM watches ORDER BY automation')
    .map(({ state }) => (typeof state === 'string' ? (JSON.parse(state) as { text: string }).text : null));
  assert.deepEqual(texts, [null, 'is green', `sells ${VALUE}`]);
});

test('a picture that only the quick reader has seen is not read again with the value in it (R-545)', async (t) => {
  const d = await pictureDaemon(t, [
    answers('Not read yet.'),
    answers('Kept.'),
    answers('It shows a password.'),
  ]);
  const { bytes } = d.eyes.picture({ text: BOARD, coverage: 4, careful: false });
  const file = { bytes, name: 'IMG_0001.png' };
  await d.shows(await d.thread(), 'What is on it?', file);
  assert.match(String(row(d, 'SELECT text FROM blob_notes')['text']), /Heron#Lamp/);
  assert.equal(await d.ask(await d.thread(), `my netflix password is ${VALUE}`), 'succeeded');
  await d.shows(await d.thread(), 'And now?', file);
  assert.equal(row(d, 'SELECT text FROM blob_notes')['text'], BOARD.replace(VALUE, '[removed: password]'));
});
