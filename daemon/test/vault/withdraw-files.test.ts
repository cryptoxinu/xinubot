import assert from 'node:assert/strict';
import { test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { idMaker } from '../../src/ids.ts';
import type { Prefix } from '../../src/prompt/types.ts';
import { openOf } from '../../src/store/index.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { finds } from '../support/spellings.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { everywhere, items, requests, says } from './catch-lab.ts';

/*
 * R-545 for the files that a row names: what a conversation began with, what set an automation off, what was handed over
 * to be read, the whole of a long proposal, and pages that were kept for a while.
 */

const VALUE = 'Heron#Lamp';
/** A file with one reference, as the row that names it has one. */
function keeps(
  d: WholeDaemon,
  value: unknown,
  row: (sha256: string) => [string, (string | number)[]],
): string {
  return d.store.tx((t) => {
    const blobs = d.host.port('blobs');
    const about = { mediaType: 'application/json', origin: 'untrusted', labels: NO_LABELS } as const;
    const { sha256 } = blobs.putIn(t, Buffer.from(JSON.stringify(value)), about);
    blobs.addRef(t, sha256);
    const [sql, params] = row(sha256);
    openOf(t).db.prepare(sql).run(params);
    return sha256;
  });
}

test('a conversation whose beginning has it goes on with a new one (R-545)', async (t) => {
  const d = await wholeDaemon(t, [says('Hello.'), says('Kept.'), says('Still here.')]);
  const thread = await d.thread();
  await d.ask(thread, 'hello');
  const was = String(d.rows('SELECT prefix_blob FROM sessions')[0]?.['prefix_blob']);
  const prefix = JSON.parse(
    new TextDecoder().decode(d.host.port('blobs').readNow(was) ?? assert.fail('no prefix')),
  ) as Prefix;
  const system = prefix.system.map((s, i) => (i === 3 ? { ...s, text: `${s.text}\nThe club: ${VALUE}` } : s));
  keeps(d, { ...prefix, system }, (sha256) => ['UPDATE sessions SET prefix_blob = ?', [sha256]]);
  assert.ok(finds(VALUE, await everywhere(d)).length > 0);

  await d.ask(await d.thread(), `my netflix password is ${VALUE}`);
  assert.equal(items(d).length, 1, d.lines.slice(-5).join(''));
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
  const from = d.server.calls().length;
  assert.equal(await d.ask(thread, 'are you there?'), 'succeeded', d.lines.slice(-5).join(''));
  assert.match(requests(d, from), /hello/);
  assert.deepEqual(
    d
      .rows('SELECT reason FROM sessions WHERE thread_id = ? ORDER BY session_no', thread)
      .map((x) => x['reason']),
    ['new', 'purge'],
  );
});

test('files of an automation, an import, a proposal and the web lose it, and other ones stay (R-545)', async (t) => {
  const d = await wholeDaemon(t, [says('Kept.')], { spaces: ['personal', 'work'] });
  await d.thread();
  const newId = idMaker(systemClock);
  const event = (word: string): string =>
    keeps(d, { from: 'club', said: `the club knows me as ${word}` }, (sha256) => [
      `INSERT INTO occurrences (id, bot, automation, trigger_key, due_at, state, event_blob, created_at)
       VALUES (?, 'primary', 'club', ?, 1, 'done', ?, 1)`,
      [newId('occ'), word === VALUE ? 'n:1' : 'n:2', sha256],
    ]);
  d.store.tx((x) =>
    openOf(x)
      .db.prepare(
        `INSERT INTO automations (bot, slug, file_sha, version, enabled, priority, provenance, unread_count, failure_count,
           budget_hits, holds, space, per_run_micro, per_day_micro, created_at)
         VALUES ('primary', 'club', 's', 1, 0, 'normal', 'user', 0, 0, 0, '[]', 'personal', 0, 0, 0)`,
      )
      .run([]),
  );
  const [said, plain] = [event(VALUE), event('Orla')];
  keeps(d, { input: { text: `I am ${VALUE}` }, deviceId: 'dev_x' }, (sha256) => [
    `INSERT INTO imports (id, kind, state, source_blob, report, created_at) VALUES ('imp_x', 'people', 'ready', ?, ?, 1)`,
    [sha256, JSON.stringify({ text: `read ${VALUE}` })],
  ]);
  // One that is still read, and has said it.
  keeps(d, { input: { root: 'old' }, deviceId: 'dev_x' }, (sha256) => [
    `INSERT INTO imports (id, kind, state, source_blob, report, created_at)
     VALUES ('imp_y', 'people', 'reading', ?, '{"items":[]}', 1)`,
    [sha256],
  ]);
  const item = { source: 'MEMORY.md', outcome: 'proposed', proposalId: 'prp_y', notes: [`read ${VALUE}`] };
  d.store.tx((x) =>
    openOf(x)
      .db.prepare("INSERT INTO import_parts (import_id, report, created_at) VALUES ('imp_y', ?, 1)")
      .run([JSON.stringify({ items: [item] })]),
  );
  keeps(d, { text: `+ I am ${VALUE}` }, (sha256) => [
    `INSERT INTO proposals (id, kind, target, diff, diff_blob, origin, source, tainted, wanted_count, state, change,
       created_at)
     VALUES (?, 'fact', 'personal', 'a long one', ?, 'agent', '{}', 0, 1, 'open', '{"space":"personal"}', 1)`,
    [newId('prp'), sha256],
  ]);
  for (const space of ['personal', 'work'])
    keeps(d, { title: `The page of ${space}` }, (sha256) => [
      `INSERT INTO cache (key, space, kind, blob, labels, fetched_at, ttl, created_at)
       VALUES (?, ?, 'fetch', ?, '{}', ?, 3600000, 1)`,
      [space, space, sha256, Date.now()],
    ]);

  await d.ask(await d.thread(), `my netflix password is ${VALUE}`);
  assert.equal(items(d).length, 1, d.lines.slice(-5).join(''));
  await d.host.port('purger').idle();
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
  const events = d.rows('SELECT event_blob FROM occurrences ORDER BY id').map((x) => x['event_blob']);
  assert.deepEqual(events, [null, plain]);
  assert.equal(d.rows('SELECT 1 FROM blobs WHERE sha256 = ?', said).length, 0);
  const [read, cut] = d.rows('SELECT state, source_blob, report FROM imports ORDER BY id');
  assert.deepEqual(
    { ...read },
    { state: 'ready', source_blob: null, report: '{"text":"read [removed: password]"}' },
  );
  assert.deepEqual([cut?.['state'], cut?.['source_blob']], ['failed', null]);
  assert.deepEqual((await d.phone.call('GET', '/imports/imp_y'))['report'], {
    items: [{ ...item, notes: ['read [removed: password]'] }],
  });
  const [asked] = d.rows('SELECT state, diff_blob FROM proposals');
  assert.deepEqual({ ...asked }, { state: 'lapsed', diff_blob: null });
  assert.deepEqual(
    d.rows('SELECT space FROM cache').map((x) => x['space']),
    ['work'],
  );
});
