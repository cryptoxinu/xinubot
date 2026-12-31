import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, Today, WikiAnswer, WikiPageAnswer, WikiPageView } from '@xinu/proto';
import { sam } from '../support/fake-auth/profiles.ts';
import { Refused } from '../support/scripted-client.ts';
import { signWiki, wikiDesk, wikiLab } from '../support/wiki-desk.ts';

const DAY = 24 * 60 * 60_000;

test('offer.once: it stands on Today from the third day on, and a no ends it for good', async (t) => {
  const x = await wikiLab(t);
  await wikiDesk(x);
  const offer = async () => (await x.get<WikiAnswer>('/wiki/personal')).offer;
  const isOnToday = async () => JSON.stringify(await x.get<Today>('/today')).includes('wiki_offer');
  assert.equal(await offer(), undefined);
  assert.equal(await isOnToday(), false);

  await x.d.waited(3 * DAY + 60_000);
  const { adds = [] } = (await offer()) ?? {};
  assert.deepEqual(adds, ['mail', 'added', 'said', 'found']);
  assert.equal(await isOnToday(), true);
  // It is a row and no notice, and nothing is read because of it.
  assert.deepEqual(x.told('wiki_offer'), []);
  assert.equal(x.asks.length, 0);

  await x.d.phone.change('POST', '/wiki/personal/offer', { kinds: adds });
  assert.equal(await offer(), undefined);
  await x.d.waited(3 * DAY);
  assert.equal(await isOnToday(), false);
});

test('page.begins: a person after two dates, a company after two of its people, and nobody after one date', async (t) => {
  const x = await wikiLab(t);
  const box = x.mails.box(sam);
  const ago = (days: number): number => Date.now() - days * DAY;
  const [kim, lee] = ['Kim Ash <kim@yard.example>', 'Lee Oak <lee@yard.example>'];
  box.sent({ id: 'k-1', thread: 'k', at: ago(6), to: [kim], subject: 'Sails', text: 'Do you make sails?' });
  box.sent({ id: 'l-1', thread: 'l', at: ago(4), to: [lee], subject: 'Ropes', text: 'And ropes?' });
  await wikiDesk(x);
  await signWiki(x.d, ['mail', 'added', 'said', 'found']);
  await x.night();
  const { pages } = await x.get<WikiAnswer>('/wiki/personal');
  // Dana was written to on two dates. Kim and Lee on one each, which together make the firm and neither of them.
  assert.deepEqual(pages.map((p) => [p.kind, p.title]).sort(), [
    ['company', 'Yard'],
    ['person', 'Dana Reed'],
  ]);
});

test('page.by_hand: one starts by its name, keeps that name for itself, and comes back whole after a forget', async (t) => {
  const x = await wikiLab(t);
  const { phone } = x.d;
  const start = async (name: string): Promise<WikiPageAnswer> =>
    (await phone.change('POST', '/wiki/personal/pages', { name })) as unknown as WikiPageAnswer;
  const { pageId, kind } = await start('Harbor');
  assert.equal(kind, 'project');
  const page = await x.get<WikiPageView>(`/wiki/personal/pages/${pageId}`);
  assert.deepEqual([page.title, page.lines], ['Harbor', []]);
  assert.ok(page.waits);
  await phone.change('POST', '/wiki/personal/pages', { pageId, alias: 'H2' });
  await assert.rejects(start('h2'), (e) => e instanceof Refused && e.code === 'conflict');
  // The other space has its own names.
  await phone.change('POST', '/wiki/work/pages', { name: 'Harbor' });

  await phone.change('POST', '/memory/forget', { refs: [pageId], reason: '' });
  assert.deepEqual((await x.get<WikiAnswer>('/wiki/personal')).pages, []);
  // Whoever starts it again is told what takes the forget back.
  const said: Refused[] = [];
  await assert.rejects(start('Harbor'), (e) => e instanceof Refused && said.push(e) > 0);
  const undo = (said[0]?.answer.body['details'] as JsonObject | undefined)?.['undo'] ?? '';
  await phone.change('POST', '/memory/forget', { undo });
  const back = await x.get<WikiPageView>(`/wiki/personal/pages/${pageId}`);
  assert.deepEqual(back.aliases, ['H2']);
});
