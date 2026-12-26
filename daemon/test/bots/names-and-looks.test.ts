import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readBot } from '../../src/bots/bot-file.ts';
import { likeness } from '../../src/bots/like-names.ts';
import { COLOURS, SHAPES, lookOf } from '../../src/bots/look.ts';
import { starter, starters } from '../../src/bots/starters.ts';
import type { XinuError } from '../../src/errors.ts';
import { RECIPE, botsStart } from '../support/bots-start.ts';
import { codeIs } from '../support/temp-store.ts';

test('bot.look: a shape and a colour by name, whatever the file says', async (t) => {
  assert.deepEqual([SHAPES.length, COLOURS.length], [16, 12]);
  await t.test('a colour that is a number becomes the nearest of the twelve', () => {
    for (const [value, name] of [
      ...([
        ['#1A8CFF', 'sky'],
        ['#0000ff', 'sky'],
        ['#00aa00', 'leaf'],
        ['#ff1010', 'tomato'],
      ] as const),
      ...([
        ['#101010', 'ink'],
        ['#808080', 'slate'],
        ['#ffffff', 'slate'],
      ] as const),
    ])
      assert.equal(readBot(`name: A\nlook: { colour: "${value}" }\n`).file.look?.colour, name, value);
    for (const name of COLOURS)
      assert.equal(readBot(`name: A\nlook: { colour: ${name} }\n`).file.look?.colour, name);
  });
  await t.test('what is missing or no name comes from the short name, always the same', () => {
    const own = lookOf('ada');
    assert.ok(SHAPES.includes(own.shape) && COLOURS.includes(own.colour));
    assert.deepEqual(lookOf('ada', readBot('name: A\nlook: { shape: star, colour: red }\n').file.look), own);
    assert.deepEqual(lookOf('ada', { colour: 'teal' }), { ...own, colour: 'teal' });
    const seen = new Set(Array.from({ length: 400 }, (_, i) => JSON.stringify(lookOf(`bot-${i}`))));
    assert.ok(seen.size > 100);
  });
  await t.test('each starter has a look of its own', () => {
    const looks = starters().map((slug) => starter(slug).profile.look);
    for (const look of looks)
      assert.ok(SHAPES.includes(look?.shape ?? '') && COLOURS.includes(look?.colour ?? ''));
    assert.equal(new Set(looks.map((l) => l?.shape)).size, looks.length);
    assert.equal(new Set(looks.map((l) => l?.colour)).size, looks.length);
  });
  await t.test('a bot that was removed is told as it looked last', async (t) => {
    const b = await botsStart(t);
    const look = { shape: 'gem', colour: 'pink' };
    await b.made('ada', { recipe: { profile: { ...RECIPE.profile, look } } });
    const found = () => b.read((r) => b.port('roster').look(r, 'ada'));
    assert.deepEqual(found(), look);
    assert.deepEqual(b.read((r) => b.port('roster').list(r)).find((x) => x.slug === 'ada')?.look, look);
    await b.route('DELETE /bots/{slug}', { params: { slug: 'ada' }, body: { keepKnowledge: false } });
    assert.deepEqual(found(), { ...look, gone: true });
    assert.deepEqual(
      b.read((r) => b.port('roster').look(r, 'nobody')),
      { ...lookOf('nobody'), gone: true },
    );
  });
});

test('bot.names: one that could be taken for another bot is refused, with one that is free', async (t) => {
  assert.equal(likeness('Chief of staff'), likeness('ChiEf-0f\u200b sta\uFB00'));
  for (const other of ['АDA', 'ADA', 'A d.a', 'Аdа', 'Ádà'])
    assert.equal(likeness(other), likeness('Ada'), other);
  assert.equal(likeness('Bernie'), likeness('BemIe'));
  for (const [other, ours] of [
    ...([
      ['ᴀᴅᴀ', 'ada'],
      ['Øtto', 'otto'],
      ['Paweł', 'pawel'],
      ['Ðan', 'dan'],
    ] as const),
    ...([
      ['ꜱᴛᴇᴠᴇ', 'steve'],
      ['Ħana', 'hana'],
      ['Æsop', 'aesop'],
      ['ɴıɴᴀ', 'nina'],
    ] as const),
  ])
    assert.equal(likeness(other), likeness(ours), other);
  assert.notEqual(likeness('Ada'), likeness('Ida'));
  assert.notEqual(likeness('😀'), likeness('😎'));
  assert.notEqual(likeness('日本'), likeness('日木'));

  const b = await botsStart(t);
  await b.made('ada');
  const named = (name: string) => ({ ...RECIPE, profile: { ...RECIPE.profile, name } });
  for (const name of ['Ada', 'АDA', 'ａｄａ', 'Chief 0f Staff', 'primary']) {
    const { state, report } = await b.bring(named(name), 'eve');
    assert.deepEqual(
      [state, report.error, report.details?.['reason']],
      ['failed', 'conflict', 'name_in_use'],
    );
    assert.equal(report.details?.['proposed'], `${name} 2`);
  }
  const { report } = await b.bring(named('АDA'), 'eve', ['work'], 'Eve');
  const [p] = b.proposals('recipe');
  assert.equal(p?.id, report.proposalId);
  assert.match(p?.diff ?? '', /^A new bot: eve\nIts name: Eve\n/);
  // In the meantime another one has got the name.
  await b.made('eva', { name: 'Eve.' });
  await assert.rejects(b.accept(report.proposalId), codeIs('conflict'));

  const w = await b.atWork({ thread: b.thread('work', 'eva') });
  const yaml = b.text('bots/eva/BOT.yaml') ?? '';
  const rename = (name: string) =>
    b.admin(w, 'propose_edit', {
      ...{ bot: 'eva', path: 'BOT.yaml', newText: yaml.replace('Eve.', name), reason: 'A name' },
      baseCommit: b.commitOf('bots/eva/BOT.yaml'),
    });
  await assert.rejects(rename('АDA'), codeIs('conflict'));
  assert.equal((await rename('Evelyn')).status, 'queued');
});

test('bot.names: a name that another bot has got meanwhile is refused by every way that writes it', async (t) => {
  const b = await botsStart(t);
  await b.made('ada');
  await b.made('ivy');
  const called = (slug: string, name: string) =>
    (b.text(`bots/${slug}/BOT.yaml`) ?? '').replace(/^name: .*$/m, `name: ${name}`);
  const w = await b.atWork({ thread: b.thread('work', 'ada') });
  const asked = await b.admin(w, 'propose_edit', {
    ...{ bot: 'ada', path: 'BOT.yaml', newText: called('ada', 'Eve'), reason: 'A name' },
    baseCommit: b.commitOf('bots/ada/BOT.yaml'),
  });
  assert.equal(asked.status, 'queued');
  await b.made('eva', { name: 'Eve' });
  const before = [b.text('bots/ada/BOT.yaml'), b.text('bots/eva/BOT.yaml')];
  const isTaken = (e: unknown): boolean => {
    const { code, details } = e as XinuError;
    assert.deepEqual(
      [code, details?.['reason'], details?.['proposed']],
      ['conflict', 'name_in_use', 'Eve 2'],
    );
    return true;
  };
  await assert.rejects(b.accept(String(asked.proposalId)), isTaken);
  await assert.rejects(b.edit('bots/ada/BOT.yaml', called('ada', 'Eve')), isTaken);
  assert.deepEqual([b.text('bots/ada/BOT.yaml'), b.text('bots/eva/BOT.yaml')], before);
  // A bot that comes back does not take its name from the one that has it now.
  const { changeId } = await b.route<{ changeId: string }>('DELETE /bots/{slug}', {
    ...{ params: { slug: 'eva' }, body: { keepKnowledge: false, clientOpId: 'op' } },
  });
  await b.edit('bots/ada/BOT.yaml', called('ada', 'Eve'));
  const back = () => b.route('POST /home/revert', { body: { commit: changeId, clientOpId: 'op' } });
  await assert.rejects(back(), isTaken);
  await b.edit('bots/ada/BOT.yaml', called('ada', 'Ada'));
  await back();
  assert.match(b.text('bots/eva/BOT.yaml') ?? '', /^name: "?Eve"?$/m);
});

test('bot.names: a short name that passes for another one is refused too', async (t) => {
  const b = await botsStart(t);
  await b.made('travel', { name: 'Trips' });
  for (const [slug, proposed] of [
    ['trave1', 'trave1-2'],
    ['tr-avel', 'tr-avel-2'],
    ['trips', 'trips-2'],
  ] as const) {
    const { state, report } = await b.bring(RECIPE, slug, ['work'], 'Someone else');
    assert.deepEqual(
      [state, report.details?.['reason'], report.details?.['field'], report.details?.['proposed']],
      ['failed', 'name_in_use', 'slug', proposed],
    );
  }
  await b.made('travel-notes');
});

test('recipe.twins: names that one disk takes for the same are left out and listed', async (t) => {
  const b = await botsStart(t);
  const note = (name: string) => ({ name, text: `${name}\n` });
  const { state } = await b.bring(
    { ...RECIPE, memory: { core: '', notes: [note('Book'), note('book'), note('BOOK'), note('other')] } },
    'ada',
  );
  assert.equal(state, 'ready');
  const [p] = b.proposals('recipe');
  assert.deepEqual(
    (p?.source as { leftOut: { what: string }[] }).leftOut.map((x) => x.what),
    ['note 2', 'note 3'],
  );
  await b.accept(p?.id ?? '');
  assert.equal(b.text('bots/ada/notes/Book.md'), '---\nspace: work\n---\nBook\n');
  assert.equal(b.text('bots/ada/notes/book.md'), null);
});
