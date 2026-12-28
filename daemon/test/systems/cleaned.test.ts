import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { until } from '../support/model-lab.ts';
import { says } from '../support/loop-lab.ts';
import { finds } from '../support/spellings.ts';
import { tempStore } from '../support/temp-store.ts';
import { everywhere, items } from '../vault/catch-lab.ts';
import { counter, logOf, purgeTalk, reads, refused, system, tries } from './day.ts';
import { COUNTS, PRICES, byHand } from './samples.ts';

/* What the systems and the automations keep loses a value of the vault as well (R-545), and nothing ends without a word. */

const VALUE = 'Heron#Lamp';
const GONE = /\[vault: [^\]]+\]/;
const file = (root: string): string => join(root, 'home/bots/primary/systems/counter/src/count.mjs');

test('system.saved: what a step and an automation have saved loses a value, and goes on', async (t) => {
  const keeps = byHand(
    `const n = (input.state?.n ?? 0) + 1;
gives({ result: 'report', text: 'Started ' + n + ' times', state: { n, club: ['Heron', 'Lamp'].join('#') } });`,
  );
  const y = await counter(t, [says('Kept.')], keeps);
  const { d } = y;
  await y.start('counter', 'count');
  await y.kept(1);
  const saved = (): JsonObject =>
    JSON.parse(
      String(
        d.rows("SELECT position FROM cursors WHERE account_id GLOB 'aut:*' AND stream = 'state'")[0]?.[
          'position'
        ],
      ),
    ) as JsonObject;
  assert.deepEqual(saved(), { n: 1, club: VALUE });

  assert.equal(await d.ask(await d.thread(), `my netflix password is ${VALUE}`), 'succeeded', logOf(d));
  await until('it is out of what was saved', () => GONE.test(JSON.stringify(saved())), 60_000);
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
  await y.start('counter', 'count');
  await y.kept(2);
  assert.match(y.cards().at(-1) ?? '', /Started 2 times/, 'it goes on from what it had saved');
});

test('system.cleaned: a value in its code goes out of it, and with one tap of the owner it goes on', async (t) => {
  const code = `// the club calls the boat ${VALUE}\n${COUNTS}`;
  const y = await counter(t, [says('Kept.')], byHand(code));
  const { d } = y;
  await y.start('counter', 'count');
  await y.kept(1);
  const before = y.stored('counter');
  assert.match(readFileSync(file(d.root), 'utf8'), /Heron#Lamp/);

  assert.equal(await d.ask(await d.thread(), `my netflix password is ${VALUE}`), 'succeeded', logOf(d));
  assert.equal(items(d).length, 1);
  await until('the owner is told', () => y.notices('system_cleaned').length > 0, 60_000);
  const [told] = y.notices('system_cleaned');
  assert.match(told?.text ?? '', /“Counter” waits for you: something in its code is in your vault now/);
  assert.match(readFileSync(file(d.root), 'utf8'), /calls the boat \[vault: [^\]]+\]/);
  const held = await y.one('counter');
  assert.deepEqual([held.system.state, held.runs.length], ['held', 1], 'what it had kept is still its own');
  assert.match(held.system.healthWords ?? '', /in your vault now and was taken out/);
  assert.match(await refused(y.start('counter', 'count')), /it is held/);
  await until(
    'its history is clean',
    () => d.rows("SELECT 1 FROM meta WHERE key = 'systems_history'").length === 0,
    60_000,
  );
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);

  await d.phone.answer(told?.id ?? '', { action: 'other' });
  const after = y.stored('counter');
  assert.deepEqual([after?.['state'], after?.['version']], ['on', before?.['version']]);
  assert.notEqual(after?.['digest'], before?.['digest']);
  await y.start('counter', 'count');
  await y.kept(2);
  assert.match(y.cards().at(-1) ?? '', /Started 2 times/, logOf(d));
  assert.equal(y.notices('system_cleaned').length, 1, 'it is told once');
});

test('system.cleaned: where nothing is left to go on with, the owner is told, and the version before is one tap away', async (t) => {
  // Its purpose is as long as one may be, so with the longer words in the place of the value it is none any more.
  const later = byHand(COUNTS, { purpose: `Counts for ${VALUE} ${'x'.repeat(200)}`.slice(0, 200) });
  const y = await counter(t, [
    ...[tries(later), system('propose', { slug: 'counter' }), says('It is better.'), says('Kept.')],
  ]);
  const { d } = y;
  const first = y.stored('counter')?.['digest'];
  assert.equal(await d.ask(y.thread, 'Make the counter better.'), 'succeeded', logOf(d));
  assert.notEqual(y.stored('counter')?.['digest'], first, y.back());

  assert.equal(await d.ask(await d.thread(), `my netflix password is ${VALUE}`), 'succeeded', logOf(d));
  await until('the owner is told', () => y.notices('system_cleaned').length > 0, 60_000);
  const [told] = y.notices('system_cleaned');
  assert.match(told?.text ?? '', /has ended: something that is in your vault now[^]*The version before/);
  assert.equal(y.stored('counter')?.['state'], 'removed');
  await d.phone.answer(told?.id ?? '', { action: 'other' });
  assert.deepEqual([y.stored('counter')?.['state'], y.stored('counter')?.['digest']], ['on', first]);
  await y.start('counter', 'count');
  await y.kept(1);
});

test('system.restore: one whose addresses nobody has signed any more comes back with a signature alone', async (t) => {
  const s = byHand(COUNTS, { inputs: [PRICES] });
  const y = await counter(t, [system('propose', { slug: 'counter' }), says('Sign it.')], s, {
    first: [reads(PRICES)],
    sites: (web) => web.set('example.com/prices.json', { type: 'application/json', body: '{"rows":[]}' }),
  });
  const { d } = y;
  await y.state('counter', 'remove');
  // As it stands when the sheet that covered it has gone, and its address was given by nobody.
  d.store.tx((tx) => {
    tx.prepare(`UPDATE systems SET authority = '{"by":"signed","inputs":[]}'`).run();
    tx.prepare("UPDATE system_versions SET given = '[]'").run();
  });
  assert.match(await refused(y.state('counter', 'restore')), /need your signature again/);
  assert.equal(y.stored('counter')?.['state'], 'removed');

  // The way that it names leads there.
  assert.equal(await d.ask(y.thread, 'Put it to work again.'), 'needs_owner', y.back());
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', logOf(d));
  assert.equal(y.stored('counter')?.['state'], 'on');
  assert.deepEqual((JSON.parse(String(y.stored('counter')?.['authority'])) as { inputs: string[] }).inputs, [
    PRICES,
  ]);
  await y.start('counter', 'count');
  await y.kept(1);
});

test('system.purged: a purge of its talk is no such end, and nobody is told of one', async (t) => {
  const y = await counter(t);
  await purgeTalk(y.d, y.thread);
  await until('it has ended', () => y.stored('counter') === undefined, 60_000);
  assert.equal(existsSync(file(y.d.root)), false);
  assert.deepEqual(y.notices('system_cleaned'), []);
});

test('migration 0150: a system is also for whom its own talk is, and not by its versions alone', (t) => {
  const shipped = shippedMigrations();
  const old = tempStore(t, { migrations: shipped.filter((m) => m.version < 150) });
  const labels = '{"spaces":[],"private":false,"untrusted":false,"privateSources":[]}';
  const [shared, mine, gone] = [old.thread(), old.thread(), `thr_${'0'.repeat(26)}`];
  old.raw((db) => {
    db.prepare("UPDATE threads SET private_to = 'dev_phone' WHERE id = ?").run(mine);
    const s = db.prepare(
      `INSERT INTO systems (bot, slug, space, version, digest, state, authority, labels, thread_id, since, created_at)
       VALUES ('primary', ?, 'personal', 1, 'd', 'on', '{"by":"free"}', '${labels}', ?, 1, 1)`,
    );
    const v = db.prepare(
      `INSERT INTO system_versions (bot, slug, space, digest, version, manifest, files, given, labels, thread_id, run_id,
         created_at) VALUES ('primary', ?, 'personal', 'd', 1, '{}', '{}', '[]', '${labels}', ?, 'run_1', 1)`,
    );
    for (const [slug, thread] of [
      ['lost', gone],
      ['mine', mine],
      ['ours', shared],
    ] as const) {
      s.run(slug, thread);
      v.run(slug, shared);
    }
  });
  tempStore(t, { dir: old.dir, migrations: shipped.filter((m) => m.version <= 150) }).raw((db) => {
    const kept = db
      .prepare("SELECT key, value FROM meta WHERE key GLOB 'system_audience:*' ORDER BY key")
      .all()
      .map((x) => [
        String(x['key']).split('/')[1],
        (JSON.parse(String(x['value'])) as unknown[]).map(String).sort(),
      ]);
    assert.deepEqual(kept, [
      ['lost', ['0', 'null']],
      ['mine', ['dev_phone', 'null']],
      ['ours', ['null']],
    ]);
  });
});
