import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WikiAnswer, WikiPageView } from '@xinu/proto';
import { handleFrom } from '../../src/memory/people.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { signWiki, wikiDesk, wikiLab } from '../support/wiki-desk.ts';

const DAY = 24 * 60 * 60_000;
const KIM = 'kim@yard.example';

test('joined.own_lines: of two people who are one now the owner’s lines go along, and once parted each has their own page again', async (t) => {
  const x = await wikiLab(t);
  const { store } = x.d;
  const box = x.mails.box(sam);
  for (const [n, text] of ['Do you make sails?', 'Then two of them.'].entries())
    box.sent({
      ...{ id: `k-${n}`, thread: 'k', at: Date.now() - (6 - n) * DAY, to: [`Kim Ash <${KIM}>`] },
      ...{ subject: 'Sails', text },
    });
  await wikiDesk(x);
  await signWiki(x.d, ['mail', 'added', 'said', 'found']);
  await x.night();
  const texts = (p: WikiPageView): string[] => p.lines.map((l) => l.text).toSorted();
  const titles = async (): Promise<string[]> =>
    (await x.get<WikiAnswer>('/wiki/personal')).pages.map((p) => p.title);
  const correct = async (title: string, was: string, text: string): Promise<void> => {
    const page = await x.page(title);
    const line = page.lines.find((l) => l.text === was) ?? assert.fail(`no line ${was}`);
    await x.d.phone.change('PUT', `/wiki/personal/pages/${page.id}/lines/${line.id}`, {
      rev: page.rev,
      text,
    });
  };
  await correct('Kim Ash', 'Do you make sails?', 'Kim makes the sails.');
  await correct('Dana Reed', 'Can you build it?', 'Dana builds the boat.');
  const [dana, kim] = [await x.page('Dana Reed'), await x.page('Kim Ash')];

  const people = x.d.host.port('people');
  const ctx = { space: 'personal' };
  const idOf = (name: string): string =>
    store.readTx((r) => people.find(r, ctx, name)[0]?.entityId ?? assert.fail(`nobody is called ${name}`));
  const [into, from] = [idOf('Dana Reed'), idOf('Kim Ash')];
  store.tx((tx) => people.merge(tx, into, from, 'owner'));
  assert.deepEqual(await titles(), ['Dana Reed']);
  const both = await x.page('Dana Reed');
  assert.ok(texts(both).includes('Kim makes the sails.') && texts(both).includes('Dana builds the boat.'));
  await x.night();
  assert.ok(texts(await x.page('Dana Reed')).includes('Then two of them.'));

  // The way back: what was written of Kim since is not left with Dana.
  store.tx((tx) => people.split(tx, into, [handleFrom(KIM)]));
  assert.deepEqual((await titles()).toSorted(), ['Dana Reed', 'Kim Ash']);
  assert.deepEqual(texts(await x.page('Kim Ash')), texts(kim));
  assert.deepEqual(texts(await x.page('Dana Reed')), texts(dana));
});
