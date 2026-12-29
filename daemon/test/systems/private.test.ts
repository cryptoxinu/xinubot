import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { inMorningCard } from '../../src/systems/health.ts';
import { digestOf, readDraft } from '../../src/systems/manifest.ts';
import { says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { answers, counter, logOf, privateThread, purgeTalk, refused, system, tries } from './day.ts';
import { COUNTS, type Sample, byHand } from './samples.ts';

const another = (d: WholeDaemon): Promise<ScriptedDevice> =>
  d.clients.device('phone').pair(d.host.port('pairing').begin().qr);
const digestFor = ({ manifest, files }: Sample): string =>
  digestOf(readDraft({ space: 'personal', runtime: { language: 'js' }, inputs: [], ...manifest }, files));
/** What a bot is told of a call that was refused. */
const wordsIn = (answer = ''): string => /(?:not_found|conflict): [^"\\\n]+/.exec(answer)?.[0] ?? answer;
const slugsFor = async (x: ScriptedDevice): Promise<unknown[]> =>
  ((await x.call('GET', '/systems'))['systems'] as JsonObject[]).map((s) => s['slug']);
const inCard = ({ host, store }: WholeDaemon): string[] =>
  store
    .readTx((r) => inMorningCard({ clock: host.clock, jobs: () => host.port('ownJobs') }, r, 'personal'))
    .map((x) => x.title);
const spoil = (d: WholeDaemon): void =>
  writeFileSync(join(d.root, 'home/bots/primary/systems/counter/src/count.mjs'), 'other();');

test('system.private: for another talk and another device a system of a private talk does not exist', async (t) => {
  const digest = digestFor(byHand(COUNTS));
  const ops: [string, JsonObject][] = [
    ...['status', 'logs', 'checkout', 'pause', 'rollback', 'remove', 'propose'].map(
      (op): [string, JsonObject] => [op, {}],
    ),
    ...[['run_step', { step: 'count' }] as [string, JsonObject], ['propose', { digest }]],
    ['checkout', { digest }],
  ] as [string, JsonObject][];
  const parts = [ops.slice(0, 5), ops.slice(5)];
  // One that nobody has made stands beside it: both have to sound the same.
  const turns = parts.flatMap((part) => [
    ...part.flatMap(([op, args]) => [
      ...['counter', 'nothing'].map((slug) => system(op, { slug, ...args })),
      system('list'),
    ]),
    says('There is none.'),
  ]);
  const y = await counter(t, [...turns, tries(byHand(COUNTS)), says('Another name, then.')], undefined, {
    isPrivate: true,
  });
  const { d } = y;
  assert.equal(y.stored('counter')?.['digest'], digest);
  const other = await another(d);
  const shared = await d.thread();
  for (const part of parts) {
    const from = d.script.seen.length + 1;
    assert.equal(await d.ask(shared, 'What about the counter?'), 'succeeded', logOf(d));
    const back = answers(y, from);
    for (const [i, [op]] of part.entries()) {
      const [ours, nobodys, list] = back.slice(i * 3, i * 3 + 3);
      assert.match(wordsIn(ours), /^not_found: /, `${op}: ${ours}`);
      assert.equal(wordsIn(ours), wordsIn(nobodys), op);
      assert.doesNotMatch(list ?? '', /counter/, op);
    }
  }
  assert.equal(await d.ask(shared, 'Count for me too.'), 'succeeded', logOf(d));
  assert.match(y.back(), /conflict: this short name cannot be used\. Use another/);
  assert.equal(y.stored('counter')?.['state'], 'on');

  assert.deepEqual([await slugsFor(d.phone), await slugsFor(other)], [['counter'], []]);
  const at = '/systems/primary/counter';
  // Each answer has a signature of its own.
  const said = async (path: string) => (await refused(other.call('GET', path))).split('{"answer"')[0];
  assert.match((await said(at)) ?? '', /no such system/);
  assert.equal(await said(at), await said('/systems/primary/nothing'));
  assert.match(await refused(other.change('POST', `${at}/state`, { state: 'remove' })), /not_found/);
  assert.match(await refused(other.change('POST', `${at}/steps/count/run`)), /not_found/);

  // Neither do the files of the home, what they have been, and the change that made them.
  const folder = 'bots/primary';
  const history = async (x: ScriptedDevice): Promise<string> =>
    JSON.stringify(await x.call('GET', `/home/history?path=${encodeURIComponent(folder)}`));
  assert.match(await history(d.phone), /systems\/counter/);
  assert.doesNotMatch(await history(other), /counter/i);
  const [change] = d.rows(
    `SELECT c.commit_id FROM home_changes c JOIN home_paths p ON p.n = c.n
     WHERE p.path LIKE '%/systems/counter/%' LIMIT 1`,
  );
  const commit = String(change?.['commit_id']);
  assert.match(await refused(other.change('POST', '/home/revert', { commit })), /no such change/);

  await y.state('counter', 'pause');
  await y.state('counter', 'resume');
  await Promise.all([d.phone.sync(), other.sync()]);
  // In the shared talk the owner themself has asked about it by its name.
  const heard = (x: ScriptedDevice): string[] =>
    x
      .applied()
      .filter((e) => e.threadId !== shared && JSON.stringify(e).toLowerCase().includes('counter'))
      .map((e) => e.type);
  assert.ok(heard(d.phone).includes('system.changed'));
  assert.deepEqual(heard(other), [], 'no event names it on another device');

  spoil(d);
  await y.start('counter', 'count');
  await until('it stands still', () => y.stored('counter')?.['state'] === 'held', 60_000);
  assert.deepEqual(inCard(d), [], 'every device sees the morning card');
  const [told] = d.rows(
    "SELECT thread_id FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = 'system_changed'",
  );
  assert.equal(told?.['thread_id'], y.thread, 'and the notice is in its own talk');
  d.script.check();
});

test('system.private: a shared one that a private talk changes is of that talk from then on', async (t) => {
  const later = byHand(`${COUNTS} // for me alone`);
  const y = await counter(t, [
    ...[tries(later), system('propose', { slug: 'counter' }), says('It is as you want it.')],
    ...[system('status', { slug: 'counter' }), says('There is none.')],
  ]);
  const { d } = y;
  const other = await another(d);
  assert.deepEqual(await slugsFor(other), ['counter']);
  const mine = await privateThread(d);
  assert.equal(await d.ask(mine, 'Change the counter for me.'), 'succeeded', logOf(d));
  assert.match(y.back(), /version\W+2\W/, y.back());
  assert.deepEqual([await slugsFor(d.phone), await slugsFor(other)], [['counter'], []]);
  assert.equal(await d.ask(y.thread, 'How is the counter?'), 'succeeded', logOf(d));
  assert.match(y.back(), /not_found: you have no such system in this space/);
  await y.start('counter', 'count');
  await y.kept(1);
  const [card] = d.rows("SELECT thread_id FROM cards WHERE kind = 'text' ORDER BY rowid DESC LIMIT 1");
  const [talk] = d.rows('SELECT private_to FROM threads WHERE id = ?', String(card?.['thread_id']));
  assert.equal(talk?.['private_to'], d.phone.id, 'what it reports is told there');
  // The search for what is to be removed goes by the same rule as its list, for it and for each of its versions.
  const [last] = d.rows('SELECT digest FROM system_versions ORDER BY version DESC LIMIT 1');
  for (const ref of ['sys:primary/counter', `svs:primary/counter/${String(last?.['digest'])}`]) {
    const found = async (x: ScriptedDevice): Promise<string> =>
      JSON.stringify(await x.call('GET', `/memory/search?places=1&refs=${encodeURIComponent(ref)}`));
    assert.match(await found(d.phone), /primary\/counter/, ref);
    assert.doesNotMatch(await found(other), /primary\/counter/, ref);
  }
  // The way back gives nobody else what this talk has kept in it.
  await y.state('counter', 'rollback');
  assert.deepEqual(await slugsFor(other), []);
  const history = async (x: ScriptedDevice): Promise<string> =>
    JSON.stringify(await x.call('GET', '/home/history?path=bots%2Fprimary%2Fsystems'));
  assert.match(await history(d.phone), /for me alone/);
  assert.doesNotMatch(await history(other), /counter|for me alone/i);
  d.script.check();
});

test('system.private: with the phone that it was for it stands still, and another one ends it unseen', async (t) => {
  const y = await counter(t, [], undefined, { isPrivate: true });
  const { d } = y;
  const other = await another(d);
  await other.change('POST', `/devices/${d.phone.id}/revoke`);
  const [told] = d.rows("SELECT id FROM cards WHERE body LIKE '%private_work_paused%'");
  await other.change('POST', `/cards/${String(told?.['id'])}/answer`, { answer: { action: 'other' } });
  await until('it is over', () => y.stored('counter')?.['state'] === 'removed', 60_000);
  assert.deepEqual(d.rows("SELECT slug FROM automations WHERE slug GLOB 'sys-*'"), []);
  await other.sync();
  assert.doesNotMatch(JSON.stringify([other.applied(), await other.snapshot()]), /counter/i);
  const history = await other.call('GET', '/home/history?path=bots%2Fprimary');
  assert.doesNotMatch(JSON.stringify(history), /counter/i);
});

test('system.shared: in the morning card a shared one that stands still is named', async (t) => {
  const y = await counter(t);
  assert.deepEqual(
    y.d
      .rows("SELECT json_extract(payload, '$.health') AS health FROM events WHERE type = 'system.changed'")
      .map((e) => e['health']),
    ['ok'],
    'the event that says that it runs says what the page says',
  );
  assert.equal((await y.one('counter')).system.health, 'ok');
  spoil(y.d);
  await y.start('counter', 'count');
  await until('it stands still', () => y.stored('counter')?.['state'] === 'held', 60_000);
  assert.deepEqual(inCard(y.d), ['Counter']);
});

test('system.origin: another talk that tries the same draft changes nothing of it, and its purge takes nothing', async (t) => {
  const y = await counter(t, [tries(byHand(COUNTS)), says('It runs already.')]);
  const { d } = y;
  const version = () => d.rows('SELECT * FROM system_versions').map((x) => ({ ...x }));
  const before = version();
  const second = await d.thread();
  assert.equal(await d.ask(second, 'Count for me here.'), 'succeeded', logOf(d));
  assert.match(y.back(), /this version runs already/);
  assert.deepEqual(version(), before, 'it stays that of the talk that made it');
  await purgeTalk(d, second);
  assert.equal(y.stored('counter')?.['state'], 'on');
  await y.start('counter', 'count');
  await y.kept(1);
  await purgeTalk(d, y.thread);
  assert.deepEqual([y.stored('counter'), version()], [undefined, []]);
});

test('system.origin: with the talk that changed it goes that version, and the one before can be brought back', async (t) => {
  const later = byHand(`${COUNTS} // better`);
  const y = await counter(t, [
    ...[tries(later), system('propose', { slug: 'counter' }), says('It is better.')],
  ]);
  const { d } = y;
  await y.start('counter', 'count');
  await y.kept(1);
  const first = y.stored('counter')?.['digest'];
  const second = await d.thread();
  assert.equal(await d.ask(second, 'Make the counter better.'), 'succeeded', logOf(d));
  assert.notEqual(y.stored('counter')?.['digest'], first);
  await y.start('counter', 'count');
  await y.kept(2);
  await purgeTalk(d, second);
  await until('it was taken out of force', () => y.stored('counter')?.['state'] === 'removed', 60_000);
  assert.deepEqual(
    [y.stored('counter')?.['digest'], d.rows('SELECT digest FROM system_versions').map((x) => x['digest'])],
    [first, [first]],
  );
  assert.deepEqual(
    y.runs().map((r) => r['digest']),
    [first],
    'what the first version kept is still there',
  );
  assert.equal((await y.state('counter', 'restore')).state, 'on');
  await y.start('counter', 'count');
  await y.kept(2);
});
