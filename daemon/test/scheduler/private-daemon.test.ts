import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { PageCards } from '../../src/web/link-cards.ts';
import { automationApp } from '../support/automation-app.ts';
import { WHY } from '../support/automations.ts';
import { page, startFixtureWeb } from '../support/fixture-web.ts';
import { calls, says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { LONG } from '../support/pages.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const [SHOP, SECOND] = ['https://example.org/shop', 'https://example.org/second'];
const schedule = (operation: string, args: JsonObject = {}): Turn =>
  calls({ name: 'tool_call', args: { op: 'call', name: 'schedule', operation, args } });
const QUIET: JsonObject = { language: 'sh', source: 'echo \'{"result":"nothing"}\'' };

/** The whole daemon with the phone that has a private talk, and another phone that does not see it. */
async function start(t: TestContext, turns: Turn[]) {
  const web = await startFixtureWeb(t);
  for (const name of ['shop', 'second']) web.set(`example.org/${name}`, { body: page(`The ${name}`, LONG) });
  const d = await wholeDaemon(t, turns, { web });
  for (const part of ['scheduler', 'triggers'] as const)
    assert.equal(await d.host.need(part), 'ready', d.lines.slice(-8).join(''));
  const other = await d.clients.device('phone').pair(d.host.port('pairing').begin().qr);
  const [open, own] = [await d.thread(), await d.thread()];
  d.store.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([d.phone.id, own]));
  const slugs = async (app: ReturnType<typeof automationApp>): Promise<string[]> =>
    (await app.all()).map((a) => a.slug);
  return {
    ...{ d, web, other, open, own },
    says: async (thread: string, text: string): Promise<string> => d.ask(thread, text),
    row: (slug: string) => d.rows('SELECT * FROM automations WHERE slug = ?', slug)[0],
    /** Which of the two phones has it on its list. */
    listed: async (slug: string): Promise<boolean[]> =>
      Promise.all([d.phone, other].map(async (x) => (await slugs(automationApp(x))).includes(slug))),
    /** What the last call gave back to the model. */
    back: (): string => d.script.seen.at(-1)?.blocks.at(-1)?.body ?? '',
    log: (): string => d.lines.slice(-8).join(''),
  };
}

test('daemon.private_change: a watch that a private talk turns to another page is of that talk, with the page and its card', async (t) => {
  const watch = (url: string): JsonObject => ({
    ...{ name: 'The shop', slug: 'watch', script: QUIET },
    trigger: {
      ...{ kind: 'event_source', source: { type: 'web', url, everyMinutes: 60 } },
      ...{ extract: { type: 'text' }, state: 'changed', cooldown: 0 },
    },
  });
  const x = await start(t, [
    ...[schedule('create', { automation: watch(SHOP) }), says('I look at it each hour.')],
    ...[schedule('update', { slug: 'watch', automation: watch(SECOND) }), says('I look there now.')],
    says(`It is at ${SECOND}`),
  ]);
  const { d, web } = x;
  assert.equal(await x.says(x.open, `Watch ${SHOP} for me.`), 'succeeded', x.log());
  assert.deepEqual([x.row('watch')?.['origin_thread'], await x.listed('watch')], [x.open, [true, true]]);
  const pages = (): { key: unknown; for: unknown }[] =>
    d
      .rows("SELECT key, private_to FROM cache WHERE kind = 'fetch'")
      .map((c) => ({ key: c['key'], for: c['private_to'] }));
  await until('the first page is kept', () => pages().some((c) => c.for === ''));
  const before = pages().map((c) => c.key);
  assert.equal(await x.says(x.own, `Watch ${SECOND} instead.`), 'succeeded', x.log());
  assert.deepEqual([x.row('watch')?.['origin_thread'], await x.listed('watch')], [x.own, [true, false]]);

  await until('the second page is kept', () => pages().some((c) => c.for === d.phone.id));
  assert.equal(web.hits('example.org/second'), 1);
  assert.ok(
    pages().every((c) => before.includes(c.key) || c.for !== ''),
    'none of it is for the whole space',
  );
  await (d.host.port('linkCards') as PageCards).done();
  assert.equal(await x.says(x.open, `Where is it, ${SECOND} or elsewhere?`), 'succeeded', x.log());
  const said = d
    .rows("SELECT id FROM messages WHERE role = 'bot' AND thread_id = ? ORDER BY n", x.open)
    .at(-1);
  const cards = async (by: typeof d.phone): Promise<unknown> =>
    (await by.call('GET', `/messages/${String(said?.['id'])}/links`))['cards'];
  assert.equal(((await cards(d.phone)) as unknown[]).length, 1);
  assert.deepEqual(await cards(x.other), []);
  d.script.check();
});

test('daemon.private_report: what a private talk had planned reports there, and no other device hears that it is', async (t) => {
  const ring: JsonObject = {
    ...{ name: 'The ring', slug: 'ring', prompt: 'Look for the ring.', why: WHY },
    trigger: { kind: 'cron', expr: '0 21 * * *', tz: 'owner' },
  };
  const x = await start(t, [
    ...[schedule('create', { automation: ring }), says('I look each evening.')],
    calls({ name: 'send_card', args: { op: 'text', markdown: 'The ring is there again.' } }),
    says('Done.'),
  ]);
  const { d } = x;
  assert.equal(await x.says(x.own, 'Look for the ring each evening.'), 'needs_owner', x.log());
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', x.log());
  await automationApp(d.phone).run('ring');
  await until('it is done', () => d.rows("SELECT id FROM occurrences WHERE state = 'done'").length === 1);
  const told = d.rows(
    `SELECT h.private_to, h.id FROM cards c JOIN threads h ON h.id = c.thread_id
     WHERE c.kind = 'text' AND c.body LIKE '%there again%'`,
  );
  assert.deepEqual(
    told.map((c) => c['private_to']),
    [d.phone.id],
  );
  assert.deepEqual(await x.listed('ring'), [true, false]);
  const HEARD = /[Tt]he ring|"ring"/;
  for (const [device, hears] of [
    [d.phone, true],
    [x.other, false],
  ] as const) {
    await device.sync();
    const all = JSON.stringify([device.applied(), await device.snapshot()]);
    assert.equal(HEARD.test(all), hears, hears ? 'its own phone hears of it' : HEARD.exec(all)?.[0]);
  }
  d.script.check();
});

test('daemon.private_left: the private work of a removed phone pauses, and another device ends it without having seen it', async (t) => {
  const gifts: JsonObject = {
    ...{ name: 'Gift list', slug: 'gifts', script: QUIET },
    trigger: { kind: 'cron', expr: '0 8 * * *', tz: 'owner' },
  };
  const x = await start(t, [schedule('create', { automation: gifts }), says('It is planned.')]);
  const { d, other } = x;
  assert.equal(await x.says(x.own, 'Look at the presents each morning.'), 'succeeded', x.log());
  assert.deepEqual(await x.listed('gifts'), [true, false]);

  await other.change('POST', `/devices/${d.phone.id}/revoke`);
  assert.match(String(x.row('gifts')?.['holds']), /device_removed/);
  const told = d.rows("SELECT id, body FROM cards WHERE body LIKE '%private_work_paused%'");
  assert.equal(told.length, 1);
  await other.sync();
  const seen = JSON.stringify([other.applied(), await other.snapshot()]);
  assert.match(seen, /Private work of a removed device is paused/);
  assert.doesNotMatch(seen, /[Gg]ift/);
  assert.deepEqual(
    await automationApp(other)
      .all()
      .then((all) => all.filter((a) => a.slug === 'gifts')),
    [],
  );

  await other.change('POST', `/cards/${String(told[0]?.['id'])}/answer`, { answer: { action: 'other' } });
  assert.equal(x.row('gifts'), undefined);
  const [card] = d.rows('SELECT state FROM cards WHERE id = ?', String(told[0]?.['id']));
  assert.equal(card?.['state'], 'resolved');
  await other.sync();
  assert.doesNotMatch(JSON.stringify([other.applied(), await other.snapshot()]), /[Gg]ift/);
  d.script.check();
});

test('daemon.private_files: the file of private work, its history and its change are for its own phone', async (t) => {
  const plan = (slug: string): JsonObject => ({
    ...{ name: `The ${slug}`, slug, script: QUIET },
    trigger: { kind: 'cron', expr: '0 8 * * *', tz: 'owner' },
  });
  const x = await start(t, [
    ...[schedule('create', { automation: plan('gifts') }), says('It is planned.')],
    ...[schedule('create', { automation: plan('tide') }), says('That one too.')],
  ]);
  const { d, other } = x;
  assert.equal(await x.says(x.own, 'Look at the presents each morning.'), 'succeeded', x.log());
  assert.equal(await x.says(x.open, 'Look at the tide each morning.'), 'succeeded', x.log());
  const folder = 'bots/primary/automations';
  const get = async (by: typeof d.phone, route: string, path: string): Promise<string> =>
    JSON.stringify(await by.call('GET', `/home/${route}?path=${encodeURIComponent(path)}`));
  for (const route of ['file', 'history']) {
    const [mine, theirs] = [await get(d.phone, route, folder), await get(other, route, folder)];
    assert.match(mine, /gifts/, route);
    assert.match(mine, /tide/, route);
    assert.doesNotMatch(theirs, /gifts/, route);
    assert.match(theirs, /tide/, route);
  }
  const [file] = d.rows("SELECT path, n FROM home_paths WHERE path LIKE '%/gifts/%'");
  const path = String(file?.['path']);
  assert.match(await get(d.phone, 'file', path), /The gifts/);
  await assert.rejects(get(other, 'file', path), /no such file/);
  const edit = { path, text: 'name: Mine', baseCommit: '' };
  await assert.rejects(other.change('POST', '/home/file', edit), /no such file/);
  const [change] = d.rows('SELECT commit_id FROM home_changes WHERE n = ?', Number(file?.['n']));
  const commit = String(change?.['commit_id']);
  await assert.rejects(other.change('POST', '/home/revert', { commit }), /no such change/);
  for (const [device, hears] of [
    [d.phone, true],
    [other, false],
  ] as const) {
    await device.sync();
    assert.equal(/gifts/.test(JSON.stringify(device.applied())), hears);
  }
  d.script.check();
});

test('daemon.private_opened: a shared talk does not know it, until its owner names it there and signs that all may see it', async (t) => {
  const gifts = (source: string, name = 'Gift list'): JsonObject => ({
    ...{ name, slug: 'gifts', script: { ...QUIET, source } },
    trigger: { kind: 'cron', expr: '0 8 * * *', tz: 'owner' },
  });
  const [first, second] = ['echo \'{"result":"nothing"}\'', 'echo \'{"result":"nothing"}\' # again'];
  const x = await start(t, [
    ...[schedule('create', { automation: gifts(first) }), says('It is planned.')],
    ...[schedule('list'), says('Nothing is planned.')],
    ...[schedule('update', { slug: 'gifts', automation: gifts(second) }), says('There is none.')],
    ...[schedule('create', { automation: gifts(second, 'Other') }), says('It is planned too.')],
    ...[schedule('update', { slug: 'gifts', automation: gifts(second) }), says('All of them see it.')],
  ]);
  const { d } = x;
  assert.equal(await x.says(x.own, 'Look at the presents each morning.'), 'succeeded', x.log());
  assert.equal(await x.says(x.open, 'What is planned?'), 'succeeded', x.log());
  assert.match(x.back(), /automations/);
  assert.doesNotMatch(x.back(), /[Gg]ift/);
  assert.equal(await x.says(x.open, 'Change it, please.'), 'succeeded', x.log());
  assert.match(x.back(), /no such automation/);
  assert.equal(await x.says(x.open, 'Then plan another.'), 'succeeded', x.log());
  assert.match(x.back(), /\\"status\\":\\"on\\"/);
  assert.equal(x.row('gifts')?.['origin_thread'], x.own, 'nothing is written over');
  const [beside] = d.rows("SELECT slug, origin_thread FROM automations WHERE slug LIKE 'gifts-%'");
  assert.equal(beside?.['origin_thread'], x.open);
  const another = String(beside?.['slug']);
  assert.deepEqual(await x.listed(another), [true, true]);

  assert.equal(await x.says(x.open, 'Show my gift list on all my devices.'), 'needs_owner', x.log());
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'approval' AND state = 'open'");
  assert.match(String(card?.['body']), /every device of yours sees it/);
  assert.deepEqual(await x.listed('gifts'), [true, false]);
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', x.log());
  assert.deepEqual([x.row('gifts')?.['origin_thread'], await x.listed('gifts')], [x.open, [true, true]]);
  d.script.check();
});
