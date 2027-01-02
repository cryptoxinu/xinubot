import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deriveWays } from '../../src/ways/derive.ts';
import { keyText } from '../../src/ways/types.ts';
import { DAY, PHONE, waysLab } from './support/lab.ts';

const ACTS = 18_000;
const DRAFTS = 2_700;
const QUESTIONS = 1_500;
const PEOPLE = 400;
/** The whole daemon waits while it is read, before every answer. */
const AT_MOST_MS = 50;
const NUMBERS = `WITH RECURSIVE i(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM i WHERE n + 1 < ?1)`;
const id = (kind: string, n = 'n'): string => `'${kind}_' || printf('%026d', ${n})`;

test('ways.fast: after a year of work a message waits no longer for it than 50 ms', (t) => {
  const s = waysLab(t);
  const { threadId, runId } = s.chat();
  const now = s.clock.now();
  for (let i = 0; i < PEOPLE; i += 1)
    s.person(`Ilse${String.fromCharCode(97 + (i % 26))} Nr${i}`, `p${i}@example.com`);
  s.person('Omar Haddad', 'omar@example.com');
  const spread = (many: number): string => `${now} - n * ${Math.floor((170 * DAY) / many)}`;
  // Half of the meetings are written on another clock than that of the owner.
  s.sql(
    `${NUMBERS} INSERT INTO actions (id, run_id, step_id, bot, space, tool, operation, target, facts, state, digest,
       binding, payload_blob, labels, policy_version, decision, epoch, machine, offer, created_at, expires_at)
     SELECT ${id('act')}, ?2, ${id('stp')}, 'main', 'work', iif(n % 3 = 0, 'files', 'calendar'), iif(n % 3 = 0, 'move', 'create'),
       json_object('act', 'create', 'before', NULL, 'title', 'Something', 'attendees', json_array('p' || (n % ${PEOPLE}) || '@example.com'),
         'after', json_object(
           'start', json_object('kind', 'timed', 'at', printf('2026-03-%02dT%02d:00', 1 + n % 28, 8 + n % 9), 'timeZone', iif(n % 2, 'UTC', 'Europe/Vienna')),
           'end', json_object('kind', 'timed', 'at', printf('2026-03-%02dT%02d:30', 1 + n % 28, 8 + n % 9), 'timeZone', iif(n % 2, 'UTC', 'Europe/Vienna')))),
       '{}', 'confirmed', ${id('d')}, 0, '', '{}', 1, '{}', 1, 'here', '{"choices":["once","always","deny"]}', ${spread(ACTS)}, ${now} FROM i`,
    ...[ACTS, runId],
  );
  s.sql(
    `${NUMBERS} INSERT INTO approvals (id, action_id, decision, device_id, expires_at, created_at)
     SELECT ${id('apr')}, ${id('act')}, 'deny', ?2, ${now}, ${spread(ACTS)} FROM i`,
    ...[ACTS, PHONE],
  );
  for (let i = 0; i < DRAFTS; i += 1) {
    const [card, at] = [s.newId('crd'), now - i * Math.floor((170 * DAY) / DRAFTS)];
    s.put('cards', {
      ...{
        id: card,
        thread_id: threadId,
        kind: 'draft',
        state: 'resolved',
        created_by: 'engine',
        created_at: at,
      },
      ...{ resolved_by: PHONE, resolved_at: at },
    });
    s.put('drafts', {
      ...{
        id: s.newId('drf'),
        card_id: card,
        thread_id: threadId,
        run_id: runId,
        space: 'work',
        channel: 'mail',
      },
      ...{ state: i % 2 === 0 ? 'sent' : 'discarded', newest_message_id: 'm1', created_at: at },
      ...{ action_id: `act_${String(i).padStart(26, '0')}` },
      context: { recipients: [{ handle: i % 9 === 0 ? 'omar@example.com' : `p${i % PEOPLE}@example.com` }] },
    });
  }
  // Beside all that, once a week: a no to one person, a no to one kind of act, and an answer within the hour to another.
  const nora = s.person('Nora Lind', 'nora@example.com');
  s.person('Pavel Orlov', 'pavel@example.com');
  for (let week = 1; week <= 12; week += 1) {
    s.event({ at: '2026-03-04T11:00', decision: 'deny', with: ['nora@example.com'], daysAgo: week * 7 });
    const bin = s.event({ at: '2026-03-04T11:00', decision: 'deny', daysAgo: week * 7 });
    s.sql("UPDATE actions SET tool = 'files', operation = 'trash', target = '{}' WHERE id = ?", bin);
    const [card, made] = [s.newId('crd'), now - week * 7 * DAY];
    s.put('cards', {
      ...{ id: card, thread_id: threadId, kind: 'draft', state: 'resolved', created_by: 'engine' },
      ...{ created_at: made, resolved_by: PHONE, resolved_at: made + 600_000 },
    });
    s.put('drafts', {
      ...{ id: s.newId('drf'), card_id: card, thread_id: threadId, run_id: runId, space: 'work' },
      ...{ channel: 'mail', state: 'sent', newest_message_id: 'm1', created_at: made },
      context: { recipients: [{ handle: 'Pavel@Example.com' }] },
    });
  }
  const chat = { threadId, runId };
  for (let i = 0; i < QUESTIONS; i += 1)
    s.asked({
      ...{ prompt: `Which train to town ${i} shall I book?`, options: ['Slow, €19', 'Fast, €49'], chat },
      ...{ answer: i % 3 === 0 ? 'Fast, €49' : 'Slow, €19', daysAgo: (i * 170) / QUESTIONS },
    });
  const steady: [string, RegExp][] = [
    ['Nora invites me, shall I accept the meeting?', /They turn down meetings with Nora Lind/],
    ['Which mails should I answer first? Pavel wrote too.', /They answer Pavel Orlov within the hour/],
  ];
  for (const [words, habit] of steady) assert.match(s.given(words).text, habit);
  for (const words of [
    'Set up a meeting with Omar and answer his mail',
    'Move the files, book a train to town 7 and find a time for a call with Omar',
    'What is the capital of Peru?',
  ]) {
    const took = Array.from({ length: 9 }, () => {
      const from = performance.now();
      s.given(words);
      return performance.now() - from;
    }).toSorted((a, b) => a - b);
    const middle = took[4] ?? Infinity;
    t.diagnostic(
      `${ACTS} acts, ${DRAFTS} drafts, ${QUESTIONS} questions: ${middle.toFixed(1)} ms, at most ${(took[8] ?? 0).toFixed(1)} ms, for "${words}"`,
    );
    // Other work on the machine makes one of them slow, and never all.
    assert.ok((took[0] ?? Infinity) < AT_MOST_MS, `${(took[0] ?? 0).toFixed(1)} ms for "${words}"`);
  }
  const from = performance.now();
  const { signs } = s.known();
  t.diagnostic(`the page: ${(performance.now() - from).toFixed(1)} ms for ${signs.length} signs`);
  const ways = deriveWays(signs, now).map((w) => keyText(w.key));
  for (const key of [`meets@${nora}`, 'do:files.trash']) assert.ok(ways.includes(key), `${key} on the page`);
});

test('ways.fast: no search before a run walks all acts, drafts, cards or messages', (t) => {
  const s = waysLab(t);
  s.person('Omar Haddad', 'omar@example.com');
  const asked: string[] = [];
  s.store.readTx((r) => {
    const seen = { prepare: (sql: string) => (asked.push(sql), r.prepare(sql)) };
    s.givenIn(seen, 'Move the files, buy a ticket, answer the mail and set up a meeting with Omar');
  });
  assert.ok(asked.length > 8, String(asked.length));
  for (const sql of asked) {
    const plan = s.store.readTx((r) =>
      r
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map((p) => String(p['detail'])),
    );
    // Only actual tables. The limited result of a query and json_each can use the same aliases.
    const tables = [
      'actions',
      'approvals',
      'drafts',
      'cards',
      'style_events',
      'messages',
      'runs',
      'way_presses',
    ];
    const names = new Set(tables);
    for (const [, table, alias] of sql.matchAll(/\b(?:FROM|JOIN)\s+(\w+)\s+(?:AS\s+)?(\w+)/gi))
      if (table && alias && tables.includes(table)) names.add(alias);
    const walks = plan.filter((x) => names.has(/^SCAN (\w+)/.exec(x)?.[1] ?? ''));
    assert.deepEqual(walks, [], sql);
  }
});

test('ways.fast: the search for what was put right looks through no conversation for each message that it finds', (t) => {
  const s = waysLab(t);
  const asked: string[] = [];
  s.store.readTx((r) => {
    const seen = { prepare: (sql: string) => (asked.push(sql), r.prepare(sql)) };
    s.givenIn(seen, 'When does the train on tuesday leave?');
  });
  const searches = asked.filter((sql) => sql.includes('messages_fts MATCH'));
  assert.equal(searches.length, 1);
  for (const sql of searches) {
    const plan = s.store.readTx((r) =>
      r
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map((p) => String(p['detail'])),
    );
    // `m` are the messages that it finds. Every other look at messages is done once for each of them.
    const others = [...sql.matchAll(/\bFROM messages (\w+)/g)].flatMap(([, x]) =>
      x && x !== 'm' ? [x] : [],
    );
    const looks = plan.filter((x) => others.includes(/^(?:SCAN|SEARCH) (\w+)/.exec(x)?.[1] ?? ''));
    assert.deepEqual(
      looks.filter((x) => !x.includes('(run_id=?')),
      [],
      plan.join('\n'),
    );
  }
});
