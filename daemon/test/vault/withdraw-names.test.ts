import assert from 'node:assert/strict';
import { test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { putNotice } from '../../src/engine/health.ts';
import { idMaker } from '../../src/ids.ts';
import { openOf } from '../../src/store/index.ts';
import { finds } from '../support/spellings.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { everywhere, items, says } from './catch-lab.ts';

/*
 * R-545 for what things are called: accounts, the house, chats of Telegram and tabs lose a value that is noticed late, and
 * the owner is told when a connection is made with it.
 */

const VALUE = 'Heron#Lamp';
type Values = Record<string, string | number | null>;
const puts = (d: WholeDaemon, all: readonly (readonly [string, Values])[]): void =>
  d.store.tx((t) => {
    // Most of these have doors of their own, which ask for a device, a service or a house that is there.
    const { db } = openOf(t);
    for (const [table, values] of all)
      db.prepare(
        `INSERT INTO ${table} (${Object.keys(values).join(', ')}) VALUES (${Object.keys(values)
          .map(() => '?')
          .join(', ')})`,
      ).run(Object.values(values));
  });
const taken = async (d: WholeDaemon): Promise<void> => {
  await d.ask(await d.thread(), `my netflix password is ${VALUE}`);
  assert.equal(items(d).length, 1, d.lines.slice(-5).join(''));
};
const account = (id: string, space: string, label: string, config: object): [string, Values] => [
  'accounts',
  {
    ...{ id, space, kind: 'telegram', label, state: 'needs_sign_in', paused: 0, binding: 1, generation: 1 },
    ...{ rev: 1, config: JSON.stringify(config), created_at: 1 },
  },
];
const chat = (seq: number, account_id: string, text: string): [string, Values] => [
  'telegram_messages',
  {
    ...{ seq, account_id, chat_id: 'c', message_id: String(seq), at: 1, sender: `Orla ${VALUE}` },
    ...{ chat_title: `Club ${VALUE}`, text, attachment: JSON.stringify({ name: `${VALUE}.pdf` }) },
    ...{ labels: '{}', withheld: 0, created_at: 1 },
  },
];

test('the house is called by nothing that is in the vault, and no name of an item stands there (R-545)', async (t) => {
  const d = await wholeDaemon(t, [says('Kept.')], { spaces: ['personal', 'work'] });
  await d.thread();
  const at = { created_at: 1 };
  const newId = idMaker(systemClock);
  const [room, study, group] = [newId('rm'), newId('rm'), newId('grp')];
  d.store.tx((x) => openOf(x).db.prepare('DELETE FROM house').run([]));
  puts(d, [
    ['house', { id: 1, name: `Home ${VALUE}`, place_label: `By ${VALUE}`, marks: '{}', ...at }],
    ['house_rooms', { id: room, name: `Room ${VALUE}`, ord: 1, ...at }],
    ['house_rooms', { id: study, name: 'Study', ord: 2, ...at }],
    ['house_groups', { id: group, name: `Evening ${VALUE}`, kind: 'group', members: '[]', ...at }],
    ['house_names', { alias: 'heron lamp', group_id: group, uses: 1, ...at }],
    ['house_names', { alias: 'tall one', group_id: group, uses: 1, ...at }],
  ]);
  await taken(d);
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
  const [house] = d.rows('SELECT name, place_label FROM house');
  assert.deepEqual({ ...house }, { name: 'Home [removed: password]', place_label: 'By [removed: password]' });
  assert.deepEqual(
    d.rows('SELECT name FROM house_rooms ORDER BY ord').map((x) => x['name']),
    ['Room [removed: password]', 'Study'],
  );
  assert.deepEqual(
    d.rows('SELECT alias FROM house_names').map((x) => x['alias']),
    ['tall one'],
  );
});

test('vault.shared_notices: the page of tries follows the vault across spaces, unlike other notices', async (t) => {
  const d = await wholeDaemon(t, [says('Kept.')], { spaces: ['personal', 'work'] });
  const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  const threadId = (thread as { id: string }).id;
  const text = `Orla wrote: ${VALUE}`;
  d.store.tx((tx) => {
    const id = putNotice(tx, { threadId, code: 'who_tried', text });
    assert.ok(id);
    tx.updateCard(id, { state: 'resolved', resolvedBy: null });
    putNotice(tx, { threadId, code: 'who_tried', text });
    putNotice(tx, { threadId, code: 'long_work_waits', text });
  });
  const notices = () =>
    d.rows("SELECT body FROM cards WHERE thread_id = ? AND body ->> '$.code' = 'who_tried'", threadId);
  assert.equal(notices().length, 2);
  assert.match(JSON.stringify(notices()), /Heron#Lamp/);
  await taken(d);
  for (const row of notices()) assert.match(String(row['body']), /Orla wrote: \[removed: password\]/);
  const events = d.rows(
    "SELECT payload FROM events WHERE thread_id = ? AND payload ->> '$.card.body.code' = 'who_tried'",
    threadId,
  );
  assert.ok(events.length >= 3);
  assert.doesNotMatch(JSON.stringify(events), /Heron#Lamp|\[vault:/);
  const other = d.rows(
    "SELECT body FROM cards WHERE thread_id = ? AND body ->> '$.code' = 'long_work_waits'",
    threadId,
  );
  assert.match(JSON.stringify(other), /Heron#Lamp/);
});

test('“Who tried” and what a routine may do without a question say nothing of it, and the right stays (R-545, R-704)', async (t) => {
  const d = await wholeDaemon(t, [says('Kept.')]);
  await d.thread();
  const at = { created_at: 1 };
  const tried = { way: 'slack', kind: 'imitator', done: 'Nothing was done.', count: 1, at: 1, ...at };
  const [bad, plain] = ['try_1', 'try_2'];
  const only = { site: 'shop.example', pays: { names: [`Club ${VALUE}`], minor: 500, currency: 'EUR' } };
  puts(d, [
    [
      'owner_attempts',
      {
        id: bad,
        who: `Orla ${VALUE}`,
        address: `${VALUE}@club.example`,
        asked: `Send ${VALUE} to me`,
        ...tried,
      },
    ],
    ['owner_attempts', { id: plain, who: 'Sam', address: 'sam@club.example', asked: 'Send it', ...tried }],
    [
      'automations',
      {
        ...{
          bot: 'primary',
          slug: 'friday',
          file_sha: 'x',
          version: 1,
          priority: 'normal',
          provenance: 'user',
        },
        // Switched off, so that nobody looks at it meanwhile.
        ...{ enabled: 0, unread_count: 0, failure_count: 0, budget_hits: 0, holds: '[]', space: 'personal' },
        ...{ per_run_micro: 0, per_day_micro: 0, ...at },
      },
    ],
    [
      'standing_orders',
      {
        ...{ bot: 'primary', automation: 'friday', own_id: 'own', digest: 'plan' },
        ...{ tool: 'mail', operation: 'send', account: null, key_id: 'key', message_id: '' },
        ...{ people: JSON.stringify([VALUE.toLowerCase(), 'mira@example.com']) },
        ...{ only_this: JSON.stringify(only), ...at },
      },
    ],
  ]);
  await taken(d);
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
  const rows = d.rows(
    'SELECT who, address, asked FROM owner_attempts WHERE id IN (?, ?) ORDER BY who',
    bad,
    plain,
  );
  assert.deepEqual(
    rows.map((x) => ({ ...x })),
    [
      { who: 'Orla [removed: password]', address: null, asked: 'Send [removed: password] to me' },
      { who: 'Sam', address: 'sam@club.example', asked: 'Send it' },
    ],
  );
  const [right, ...more] = d.rows('SELECT people, only_this, revoked_at FROM standing_orders');
  assert.equal(more.length, 0);
  assert.equal(right?.['revoked_at'], null);
  assert.match(String(right?.['people']), /^\["digest:[0-9a-f]{64}","mira@example\.com"\]$/);
  assert.match(
    String(right?.['only_this']),
    /^\{"site":"shop\.example","pays":\{"names":\["digest:[0-9a-f]{64}"\],"minor":500,"currency":"EUR"\}\}$/,
  );
});

test('an account and the chats that were read with it lose it, and the search finds them by the rest (R-545)', async (t) => {
  const d = await wholeDaemon(t, [says('Kept.')], { spaces: ['personal', 'work'] });
  await d.thread();
  const newId = idMaker(systemClock);
  const [mine, theirs] = [newId('acc'), newId('acc')];
  const shown = { connection: { shown: `orla ${VALUE}`, service: 'telegram' } };
  puts(d, [
    account(mine, 'personal', `Chats ${VALUE}`, shown),
    account(theirs, 'work', `Chats ${VALUE}`, shown),
    chat(1, mine, `the club knows me as ${VALUE}`),
    chat(2, theirs, `the club knows me as ${VALUE}`),
    ...[1, 2].map((rowid): [string, Values] => [
      'telegram_messages_fts',
      { rowid, sender: 'Orla', chat_title: 'Club', text: `the club knows me as ${VALUE}` },
    ]),
  ]);
  await taken(d);
  const [a, b] = [mine, theirs].map((id) => d.rows('SELECT * FROM accounts WHERE id = ?', id)[0] ?? {});
  assert.match(String(a?.['label']), /^Chats \[vault: /);
  assert.match(String(a?.['config']), /"shown":"orla \[vault: /);
  assert.equal(a?.['rev'], 2);
  assert.match(String(b?.['label']), /Heron#Lamp/);
  const [first, second] = d.rows('SELECT * FROM telegram_messages ORDER BY seq');
  assert.doesNotMatch(JSON.stringify(first), /Heron/);
  assert.match(String(first?.['text']), /^the club knows me as \[vault: /);
  assert.match(String(second?.['text']), /Heron#Lamp/);
  const found = (word: string): unknown[] =>
    d
      .rows(
        'SELECT rowid AS n FROM telegram_messages_fts WHERE telegram_messages_fts MATCH ? ORDER BY 1',
        word,
      )
      .map((x) => x['n']);
  assert.deepEqual([found('heron'), found('knows')], [[2], [1, 2]]);
  assert.deepEqual(
    d.rows("SELECT id FROM cards WHERE kind = 'notice' AND body LIKE '%connection needs it%'"),
    [],
  );
});

test('what a connection is made with stays, and the owner is told (R-545)', async (t) => {
  const d = await wholeDaemon(t, [says('Kept.')]);
  const id = idMaker(systemClock)('acc');
  const config = {
    connection: { service: 'telegram', entries: { server: `https://club.example/${VALUE}` } },
  };
  puts(d, [account(id, 'personal', 'Chats', config)]);
  await taken(d);
  const [row] = d.rows('SELECT label, config, rev FROM accounts WHERE id = ?', id);
  assert.deepEqual({ ...row }, { label: 'Chats', config: JSON.stringify(config), rev: 1 });
  const told = d.rows("SELECT body FROM cards WHERE kind = 'notice' AND body LIKE '%connection needs it%'");
  assert.equal(told.length, 1);
  assert.match(String(told[0]?.['body']), /under Connections, on the page You/);
  assert.doesNotMatch(JSON.stringify(told), /Heron/);
});
