import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { calls, uses } from '../documents/support/talk.ts';
import { newMac } from '../support/new-mac.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { tempRoot } from '../support/temp-store.ts';
import { onNewMac, rested } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { type Row, trackerDay } from './support/day.ts';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const TOPIC = { topic: 'company.what_we_do', variant: 'short' };
const WORDS = 'We build tools for small teams.';
const learns: Turn[] = [
  uses('tool_search', { op: 'search', query: 'keep a list of answers in a table' }),
  calls('tracker', { op: 'list' }),
  calls('tracker', {
    ...{ op: 'upsert', collection: 'answers', key: TOPIC },
    values: { text: WORDS, kind: 'prose' },
  }),
  says('I keep it as a draft.'),
];
const PAGE = '/trackers/personal/answers';
const pageOf = async (d: WholeDaemon): Promise<JsonObject & { rows: Row[] }> =>
  (await d.phone.call('GET', PAGE)) as never;
interface History {
  revisions: { rev: number; by: string; change: string; undone: boolean; changes: { now: string }[] }[];
}

test('daemon.trackers: a bot keeps a row, the owner approves it on the phone, and page and history say so, over a new start', async (t) => {
  const d = await trackerDay(t, learns);
  assert.deepEqual((await d.phone.call('GET', '/trackers'))['trackers'], []);
  assert.equal(await d.ask(await d.thread(), `Remember what we do: ${WORDS}`), 'succeeded');
  d.script.check();
  // Nobody was asked: writing down is no act on the outside.
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'approval'"), []);
  assert.doesNotMatch(d.lines.join(''), /small teams|what_we_do/, 'the log holds no value');
  const { rows } = await pageOf(d);
  const [row] = rows;
  assert.ok(row);
  assert.deepEqual([row.rev, row.data], [1, { ...TOPIC, text: WORDS, kind: 'prose' }]);

  const edit = (rev: number, values: JsonObject): Promise<JsonObject> =>
    d.phone.change('POST', `${PAGE}/records`, { op: { type: 'upsert', recordId: row.id, rev, values } });
  assert.deepEqual(await edit(1, { status: 'approved', as_of: '2027-01-04' }), {
    ...{ id: row.id, rev: 2, change: 'changed' },
  });
  await assert.rejects(edit(1, { status: 'draft' }));
  await edit(2, { text: 'We build rockets.' });
  assert.deepEqual(await d.phone.change('POST', `/records/${row.id}/undo`, { rev: 3 }), {
    ...{ id: row.id, rev: 4, change: 'changed' },
  });
  const history = async (): Promise<History> =>
    (await d.phone.call('GET', `/records/${row.id}/history`)) as unknown as History;
  const shown = await history();
  assert.deepEqual(
    shown.revisions.map((r) => [r.rev, r.change, r.undone]),
    [
      [4, 'undone', false],
      [3, 'changed', true],
      [2, 'changed', false],
      [1, 'added', false],
    ],
  );
  assert.match(shown.revisions[1]?.by ?? '', /^You, on /);

  // The real program, on the same folder, and killed in the middle of the next edit.
  const before = await pageOf(d);
  const first = await d.asProcess({ XINU_FAULT: 'tracker_after_history:1' });
  assert.deepEqual(await pageOf(d), before);
  assert.deepEqual(await history(), shown);
  const op = { type: 'upsert', recordId: row.id, rev: 4, values: { period: '2027' } };
  const again = { clientOpId: randomUUID(), op };
  await d.phone.call('POST', `${PAGE}/records`, again).then(
    () => assert.fail('it was killed'),
    () => undefined,
  );
  assert.equal((await first.ended).signal, 'SIGKILL');
  const second = await d.asProcess();
  assert.deepEqual(await pageOf(d), before, 'neither the row nor its history has half of it');
  const done = await d.phone.call('POST', `${PAGE}/records`, again);
  assert.deepEqual(done, { id: row.id, rev: 5, change: 'changed' });
  assert.deepEqual(await d.phone.call('POST', `${PAGE}/records`, again), done, 'sent twice it is one edit');
  second.child.kill('SIGTERM');
  assert.equal((await second.ended).code, 0);
  assert.equal(d.rows('SELECT id FROM record_history').length, 5);
});

test('daemon.trackers: a backup carries rows, history and the tracker, and what was purged since does not come back', async (t) => {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const was = await wholeDaemon(t, learns, { backup: { root: disk, key: JSON.stringify(key) } });
  assert.equal(await was.ask(await was.thread(), `Remember what we do: ${WORDS}`), 'succeeded');
  const add = (topic: string): Promise<JsonObject> =>
    was.phone.change('POST', `${PAGE}/records`, {
      op: { type: 'upsert', values: { topic, variant: 'short', text: `About ${topic}`, status: 'approved' } },
    });
  const [kept, gone] = [(await add('team'))['id'] as string, (await add('zanzibar'))['id'] as string];
  const tables = (d: WholeDaemon) =>
    ['collections', 'records', 'record_history'].map((table) =>
      d
        .rows(`SELECT * FROM ${table} ORDER BY 1, 2`)
        .filter((r) => r['id'] !== gone && r['record_id'] !== gone)
        .map((r) => ({ ...r })),
    );
  await was.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  const [set = ''] = (await rested(was)).sets.map((s) => s.name);
  await was.mac.call('daemon.backup_keep', { set, keep: true });
  await was.host.port('backupService').idle();
  const before = tables(was);
  assert.ok(before.every((rows) => rows.length > 0));

  const purger = was.host.port('purger');
  const all = await purger.gather([gone]);
  was.store.tx((tx) => purger.begin(tx, all, false));
  await purger.resume();
  await was.host.port('backupService').idle();
  assert.doesNotMatch(JSON.stringify(was.rows('SELECT data FROM records')), /zanzibar/);
  await was.phone.change('POST', '/backup/run', {});
  await rested(was);
  await was.host.port('backupService').idle();
  await was.stop();

  const d = await onNewMac(t, newMac(t, { disk, key, set }), []);
  // It is paused until the owner has looked at it, and everything is there.
  assert.deepEqual(tables(d), before);
  const held = JSON.stringify([
    d.rows('SELECT data FROM records'),
    d.rows('SELECT before, after, evidence FROM record_history'),
  ]);
  assert.doesNotMatch(held, /zanzibar/);
  assert.match(held, /About team/);
  assert.equal(d.rows('SELECT 1 FROM records WHERE id = ? AND deleted_at IS NULL', kept).length, 1);
});

test('daemon.trackers: a table card names the rows behind it, and only rows of that tracker', async (t) => {
  const table = (records: string[], tracker = 'pipeline'): Turn =>
    calls('send_card', {
      ...{ op: 'table', columns: ['Firm'], rows: [['Alder'], ['Birch']] },
      ...{ tracker, records },
    });
  let ids: string[] = [];
  const later = [
    (): Turn => table(ids),
    (): Turn => table(ids.slice(1)),
    (): Turn => table([ids[0] ?? '', `rec_${'0'.repeat(26)}`]),
    (): Turn => table(ids, 'answers'),
    (): Turn => says('There they are.'),
  ];
  const d = await trackerDay(t, () => later.shift()?.());
  d.tracker('pipeline');
  const added = [];
  for (const firm of ['Alder', 'Birch'])
    added.push(
      await d.phone.change('POST', '/trackers/personal/pipeline/records', {
        op: { type: 'upsert', values: { firm } },
      }),
    );
  ids = added.map((a) => a['id'] as string);
  assert.equal(await d.ask(await d.thread(), 'Show me the pipeline'), 'succeeded');
  const cards = d.rows("SELECT body FROM cards WHERE kind = 'table'").map((c) => String(c['body']));
  assert.equal(cards.length, 1);
  assert.partialDeepStrictEqual(JSON.parse(cards[0] ?? ''), {
    ...{ tracker: 'pipeline', space: 'personal', records: ids },
  });
});
