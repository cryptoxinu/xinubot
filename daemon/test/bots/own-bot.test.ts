import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, NewBotAnswer, StartersAnswer } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { starter, starters } from '../../src/bots/starters.ts';
import { type BotsTest, botsStart } from '../support/bots-start.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { codeIs } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const JOB = 'Plan dinners for the week.\nKeep the shopping list.';
const WISH = {
  ...{ name: 'Pantry', job: JOB, spaces: ['personal'] },
  look: { shape: 'bloom', colour: 'honey' },
};
let wishes = 0;
const ask = (b: BotsTest, more: JsonObject = {}): Promise<NewBotAnswer> =>
  b.route('POST /bots', { body: { ...WISH, clientOpId: `wish-${++wishes}`, ...more } });
const find = (b: BotsTest, slug: string) => b.read((r) => b.port('roster').find(r, slug));
const details = (more: JsonObject) => (e: unknown) => {
  assert.partialDeepStrictEqual((e as { details?: JsonObject }).details, more);
  return true;
};

test('starters.list: each bot that ships, with what somebody who picks one has to know', async (t) => {
  const b = await botsStart(t);
  const { starters: all } = await b.route<StartersAnswer>('GET /starters');
  assert.deepEqual(
    all.map((s) => s.slug),
    starters(),
  );
  const life = all.find((s) => s.slug === 'life-admin');
  assert.deepEqual(life, {
    ...{ slug: 'life-admin', name: 'Life admin', spaces: ['personal'] },
    role: 'Handles personal mail, renewals, appointments and errands',
    look: { shape: 'clover', colour: 'honey' },
  });
  assert.deepEqual(all.find((s) => s.slug === 'research')?.spaces, []);
});

test('own_bot.make: nothing is there before the signature, and after it all that was signed', async (t) => {
  const b = await botsStart(t);
  const { slug, proposal } = await ask(b);
  assert.deepEqual(
    [slug, proposal.kind, proposal.origin, proposal.state],
    ['pantry', 'bot', 'owner', 'open'],
  );
  assert.match(proposal.diff, /^A new bot: pantry\nIts name: Pantry\n/);
  assert.match(proposal.diff, /bot_permission pantry\.tools\.allow: not set -> \[.*"mail".*\] \(loosens\)/);
  assert.match(proposal.diff, /tools\.allow: not set -> \[.*"system".*\]/, 'it may ask to put code to work');
  assert.ok(proposal.diff.includes('+Keep the shopping list.'));
  assert.equal(b.commits(), 1);
  await assert.rejects(b.accept(proposal.id, { plain: true }), codeIs('needs_approval'));
  assert.equal(find(b, 'pantry'), null);

  await b.accept(proposal.id);
  const made = find(b, 'pantry');
  assert.deepEqual(
    [made?.state, made?.rights.mode, made?.rights.spaces, made?.file?.name, made?.file?.look],
    ['active', 'ask', ['personal'], 'Pantry', WISH.look],
  );
  assert.equal(made?.file?.role, 'Plan dinners for the week. Keep the shopping list.');
  assert.equal(b.text('bots/pantry/SOUL.md'), `${JOB}\n`);
  assert.equal(b.commits(), 2);
});

test('own_bot.starter: it keeps its character and its tools, and has the name and the words of the owner', async (t) => {
  const b = await botsStart(t);
  const plain = await ask(b, { name: 'Holidays', job: '', starter: 'travel' });
  await b.accept(plain.proposal.id);
  assert.equal(b.text('bots/holidays/SOUL.md'), starter('travel').profile.soul);
  const { slug, proposal } = await ask(b, { name: 'Trips', starter: 'travel', spaces: ['personal', 'work'] });
  await b.accept(proposal.id);
  const made = find(b, slug);
  assert.deepEqual(
    [made?.file?.name, made?.file?.role, made?.rights.allow, made?.rights.spaces],
    ['Trips', starter('travel').profile.role, starter('travel').tools, ['personal', 'work']],
  );
  const soul = b.text(`bots/${slug}/SOUL.md`) ?? '';
  assert.ok(soul.startsWith(starter('travel').profile.soul.trimEnd()) && soul.endsWith(`${JOB}\n`));
  // The longest wish fits below the longest character.
  for (const from of starters()) await ask(b, { name: `Own ${from}`, starter: from, job: 'x'.repeat(900) });
});

test('own_bot.short_name: it is made from the name, and is never one that is or was there', async (t) => {
  const b = await botsStart(t);
  const slugOf = async (name: string): Promise<string> => (await ask(b, { name })).slug;
  assert.equal(await slugOf('Café Olé!'), 'cafe-ole');
  assert.equal(await slugOf('مطبخ'), 'bot');
  assert.equal(await slugOf('House'), 'house-2');
  await b.accept((await ask(b)).proposal.id);
  await b.route('DELETE /bots/{slug}', { params: { slug: 'pantry' }, body: { keepKnowledge: false } });
  assert.equal(await slugOf('Pantry'), 'pantry-2');
});

test('own_bot.refused: a name in use says a free one, and what cannot be made is said before anything waits', async (t) => {
  const b = await botsStart(t);
  await b.accept((await ask(b)).proposal.id);
  await assert.rejects(ask(b), details({ reason: 'name_in_use', field: 'name', proposed: 'Pantry 2' }));
  for (const [more, field] of [
    [{ name: ' ' }, 'name'],
    [{ name: 'x'.repeat(41) }, 'name'],
    [{ name: 'Other', job: ' ' }, 'job'],
    [{ name: 'Other', spaces: [] }, 'spaces'],
    [{ name: 'Other', spaces: ['garden'] }, 'spaces'],
    [{ name: 'Other', look: { shape: 'star', colour: 'honey' } }, 'look'],
  ] as const)
    await assert.rejects(ask(b, more as unknown as JsonObject), details({ field }), field);
  await assert.rejects(ask(b, { name: 'Other', starter: 'nobody' }), codeIs('not_found'));
  assert.deepEqual(b.proposals('bot'), []);
});

test('own_bot.waits: one wish of a device waits, and what was turned down can be wished for again', async (t) => {
  const b = await botsStart(t);
  const first = await ask(b);
  const second = await ask(b, { name: 'Larder' });
  assert.deepEqual(
    b.proposals('bot').map((p) => p.id),
    [second.proposal.id],
  );
  await assert.rejects(b.accept(first.proposal.id), codeIs('conflict'));
  await b.reject(second.proposal.id);
  const again = await ask(b, { name: 'Larder' });
  assert.notEqual(again.proposal.id, second.proposal.id);
  await b.accept(again.proposal.id);
  assert.equal(find(b, 'larder')?.state, 'active');
});

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

test('own_bot.journey: the owner wishes for a bot, signs it, and it answers as what they made', async (t) => {
  const d = await wholeDaemon(t, [says('Soup on Monday.')]);
  assert.equal(await d.host.need('bots'), 'ready', d.lines.slice(-8).join(''));
  await d.thread();
  const { proposal, slug } = (await d.phone.change('POST', '/bots', WISH)) as unknown as NewBotAnswer;
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'proposal' AND state = 'open'");
  assert.match(String(card?.['body']), /A new bot: Pantry/);
  const start = () => d.phone.change('POST', '/threads', { bot: slug, space: 'personal' });
  await assert.rejects(start(), /invalid_argument/);

  const signed = { kind: 'proposal', proposalId: proposal.id, diffDigest: sha256Hex(proposal.diff) } as const;
  await d.phone.change('POST', `/proposals/${proposal.id}/resolve`, {
    decision: 'accept',
    authority: d.phone.own({ ...signed, confirmReplace: false }) as unknown as JsonObject,
  });
  const { thread } = await start();
  assert.equal(await d.ask((thread as { id: string }).id, 'What is for dinner?'), 'succeeded');
  assert.ok(JSON.stringify(d.server.calls().at(-1)).includes('Plan dinners for the week.'));
  d.script.check();
});
