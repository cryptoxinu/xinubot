import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { textTokens } from '../../src/prompt/estimate.ts';
import day from '../scripts/day-chat.json' with { type: 'json' };
import { findStart } from '../support/find-start.ts';

const names = (files: readonly { name: string }[]): string[] => files.map((f) => f.name);
const STRANGER = 'dev_01JZ0000000000000000000009';

test('find.card.one_ahead: one far ahead stands alone, the others are a tap away, and nothing was opened for it', async (t) => {
  const f = await findStart(t);
  f.place.put('a', 'Lease Harbour Street.pdf');
  f.place.put('b', 'Street lease of the harbour.pdf', { at: 1000 });
  f.place.put('c', 'Harbour photo.pdf');
  const chat = await f.chat();
  const query = { words: ['lease', 'harbour', 'street'], phrase: 'Lease Harbour Street', from: '2001-01-01' };
  const got = await f.finds(chat, [], { query });
  assert.equal(got.value['isClear'], true, JSON.stringify(got.value));
  const [card] = f.cards(chat);
  assert.ok(card);
  assert.deepEqual([card.state, card.body.for, card.body.waits], ['open', 'chat', undefined]);
  assert.deepEqual(names(card.body.candidates), ['Lease Harbour Street.pdf']);
  const [first] = card.body.candidates;
  assert.deepEqual([first?.place, first?.why], ['Your cloud files, Contracts', ['name', 'date']]);
  assert.equal(card.body.more, 1);
  assert.equal(got.wait, undefined, 'nobody waits for a file that only the owner wants');
  // find.no_read: names and facts are all that a search asks for.
  assert.deepEqual(f.place.calls, ['search']);
  assert.match(card.fallback, /1\. Lease Harbour Street\.pdf: Your cloud files, Contracts/);
  assert.match(card.fallback, /Where I looked: .*Your cloud files \(looked\)/);
});

test('find.card.three: three are shown, "more" shows the rest on the same card, and an answer of another form is none', async (t) => {
  const f = await findStart(t);
  for (const n of [1, 2, 3, 4, 5]) f.place.put(`l${n}`, `Lease flat ${n}00.pdf`, { at: n * 1000 });
  const chat = await f.chat();
  await f.finds(chat, ['lease']);
  const [card] = f.cards(chat);
  assert.ok(card);
  assert.deepEqual([card.body.candidates.length, card.body.more], [3, 2]);
  for (const answer of [
    ...[{ action: 'more', candidate: '1-1' }, { action: 'open' }, { action: 'pick' }, 'more'],
    { action: 'pick', candidate: '1-1', ref: 'l1' },
  ])
    assert.throws(() => f.answers(card.id, answer as JsonObject), { code: 'invalid_argument' });
  assert.equal(f.answers(card.id, { action: 'more' }), 'stays');
  const [now] = f.cards(chat);
  assert.deepEqual([now?.body.candidates.length, now?.body.more, now?.state], [5, 0, 'open']);
});

test('find.card.size: eight files with their places are no larger for the model than the priced day has it', async (t) => {
  const f = await findStart(t);
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9])
    f.place.put(`l${n}`, `Lease for the flat in Harbour Street ${n}00, by both sides.pdf`, { at: n * 1000 });
  const { value } = await f.finds(await f.chat(), ['lease']);
  assert.deepEqual([(value['candidates'] as unknown[]).length, value['more']], [8, 1], JSON.stringify(value));
  const size = textTokens(JSON.stringify(value));
  t.diagnostic(`tokens of eight files: ${size}`);
  assert.ok(size <= (day.searches.requests[2]?.adds ?? 0), String(size));
});

test('find.card.not_found:that nothing was found stands there with every place, and one that did not answer is named', async (t) => {
  const f = await findStart(t);
  f.place.error = 'offline';
  const chat = await f.chat();
  const got = await f.finds(chat, ['orchid'], { for: { kind: 'work' } });
  assert.equal(got.value['found'], false);
  assert.equal(got.wait, undefined, 'there is nothing to choose, so the run goes on');
  const [card] = f.cards(chat);
  assert.deepEqual([card?.body.candidates, card?.body.waits], [[], undefined]);
  assert.deepEqual(
    card?.body.looked.map((l) => [l.label, l.state]),
    [
      ['Your chats', 'searched'],
      ['Your cloud files', 'offline'],
      ['Your space Personal', 'other_space'],
    ],
  );
  assert.match(
    card?.fallback ?? '',
    /I did not find “orchid”[\s\S]*Your cloud files \(could not be reached\)/,
  );
});

test('find.card.again: a second search draws the same card anew, an old tap means nothing on it, and the fourth is refused', async (t) => {
  const f = await findStart(t);
  f.place.put('a', 'Lease flat.pdf');
  f.place.put('b', 'Tenancy flat.pdf');
  const chat = await f.chat();
  await f.finds(chat, ['lease']);
  await f.finds(chat, ['tenancy']);
  const cards = f.cards(chat);
  assert.equal(cards.length, 1);
  const [card] = cards;
  assert.ok(card);
  assert.deepEqual(names(card.body.candidates), ['Tenancy flat.pdf']);
  assert.throws(() => f.answers(card.id, { action: 'pick', candidate: '1-1' }), { code: 'conflict' });
  // One that finds nothing takes nothing away.
  const third = await f.finds(chat, ['orchid']);
  assert.equal(third.value['found'], false);
  assert.deepEqual(names(f.cards(chat)[0]?.body.candidates ?? []), ['Tenancy flat.pdf']);
  await assert.rejects(f.finds(chat, ['rent']), { code: 'conflict' });
  assert.equal(f.place.calls.filter((c) => c === 'search').length, 3);
});

test('find.pick.bound: a tap means one file of this card, for this run, once, for ten minutes', async (t) => {
  const f = await findStart(t);
  f.place.put('a', 'Lease flat.pdf');
  f.place.put('b', 'Lease garage.pdf');
  const [chat, other] = [await f.chat(), await f.chat()];
  const got = await f.finds(chat, ['lease'], { for: { kind: 'work' } });
  assert.equal(got.wait?.needs, 'question');
  const [card] = f.cards(chat);
  assert.ok(card);
  assert.deepEqual([card.body.for, card.body.waits], ['work', true]);
  await assert.rejects(f.use(chat, 'hand_over', { pickId: card.body.findId }), { code: 'invalid_argument' });
  assert.throws(() => f.answers(card.id, { action: 'pick', candidate: '9-9' }), { code: 'conflict' });
  const garage = card.body.candidates.find((c) => c.name === 'Lease garage.pdf')?.id ?? '';
  assert.equal(f.answers(card.id, { action: 'pick', candidate: garage }), 'final');
  assert.deepEqual(f.place.calls, ['search'], 'the tap itself opens nothing');

  const chosen = await f.resumes(chat, 'answer');
  assert.equal(chosen.value['status'], 'chosen');
  const pickId = String(chosen.value['pickId']);
  await assert.rejects(f.use(other, 'hand_over', { pickId }), { code: 'not_found' });
  const handed = await f.use(chat, 'hand_over', { pickId });
  assert.match(String(handed.value['path']), /^in\/Lease garage-[0-9a-f]{6}\.pdf$/);
  assert.deepEqual([handed.origin, handed.labels?.untrusted], ['untrusted', true]);
  assert.deepEqual(handed.labels?.privateSources, [f.place.labels.privateSources[0]]);
  assert.deepEqual(names(f.given(chat)), ['Lease garage.pdf']);
  assert.deepEqual(f.place.calls, ['search', 'check b', 'fetch b']);
  await assert.rejects(f.use(chat, 'hand_over', { pickId }), { code: 'conflict' });
  assert.equal(f.given(chat).length, 1);
});

test('find.pick.changed: a file that changed, went or waited too long is not taken, and the card asks again', async (t) => {
  const f = await findStart(t);
  const cases: [string, () => void | Promise<void>, RegExp, string[]][] = [
    ['changed', () => f.place.put('a', 'Lease flat.pdf', { bytes: 'others' }), /has changed/, ['a', 'b']],
    ['gone', () => void f.place.files.delete('a'), /no longer there/, ['b']],
    ['late', () => f.x.wait(11 * 60_000), /ten minutes/, ['a', 'b']],
  ];
  for (const [name, happens, says, left] of cases) {
    f.place.files.clear();
    f.place.put('a', 'Lease flat.pdf');
    f.place.put('b', 'Lease garage.pdf');
    const chat = await f.chat();
    await f.finds(chat, ['lease'], { for: { kind: 'work' } });
    const [card] = f.cards(chat);
    const flat = card?.body.candidates.find((c) => c.name === 'Lease flat.pdf')?.id ?? '';
    f.answers(card?.id ?? '', { action: 'pick', candidate: flat });
    const { value } = await f.resumes(chat, 'answer');
    await happens();
    const got = await f.use(chat, 'hand_over', { pickId: String(value['pickId']) });
    assert.equal(got.value['handedOver'], false, name);
    assert.equal(got.wait?.needs, 'question', name);
    assert.deepEqual(f.given(chat), [], name);
    const [, again] = f.cards(chat);
    assert.match(again?.body.problem ?? '', says, name);
    assert.deepEqual([again?.state, again?.body.candidates.length], ['open', left.length], name);
    // The same tap again takes the file as it is now, since the owner has read that it changed.
    if (name !== 'changed') continue;
    f.answers(again?.id ?? '', { action: 'pick', candidate: flat });
    const next = await f.resumes(chat, 'answer');
    const taken = await f.use(chat, 'hand_over', { pickId: String(next.value['pickId']) });
    assert.equal(taken.value['handedOver'], true);
  }
});

test('find.pick.device: a tap of a device that was removed, or was never the owner’s, hands nothing over', async (t) => {
  const f = await findStart(t);
  f.place.put('a', 'Lease flat.pdf');
  for (const [device, happens] of [
    [STRANGER, () => undefined],
    [undefined, () => f.x.tx((tx) => void tx.prepare("UPDATE devices SET state = 'revoked'").run())],
  ] as const) {
    const chat = await f.chat();
    await f.finds(chat, ['lease'], { for: { kind: 'work' } });
    const [card] = f.cards(chat);
    const id = card?.body.candidates[0]?.id ?? '';
    f.answers(card?.id ?? '', { action: 'pick', candidate: id }, device);
    const { value } = await f.resumes(chat, 'answer');
    happens();
    const got = await f.use(chat, 'hand_over', { pickId: String(value['pickId']) });
    assert.equal(got.value['handedOver'], false);
    assert.deepEqual(f.given(chat), []);
  }
  assert.equal(
    f.place.calls.some((c) => c.startsWith('fetch')),
    false,
  );
});

test('find.pick.size: one above 50 MB stays where it is, and the run is told where that is', async (t) => {
  const f = await findStart(t);
  f.place.put('a', 'Lease scan.pdf', { size: 60 * 1024 * 1024 });
  const chat = await f.chat();
  await f.finds(chat, ['lease'], { for: { kind: 'work' } });
  f.answers(f.cards(chat)[0]?.id ?? '', { action: 'pick', candidate: '1-1' });
  const { value } = await f.resumes(chat, 'answer');
  const got = await f.use(chat, 'hand_over', { pickId: String(value['pickId']) });
  assert.match(String(got.value['why']), /too large to be brought here/);
  assert.equal(got.wait, undefined);
  assert.equal(f.place.calls.includes('fetch a'), false);
});

test('find.pick.chat: without a run that waits, code brings the file into the chat, and says so when it cannot', async (t) => {
  const f = await findStart(t);
  f.place.put('a', 'Lease flat.pdf');
  const chat = await f.chat();
  await f.finds(chat, ['lease']);
  const [card] = f.cards(chat);
  assert.ok(card);
  f.place.meanwhile = () => Promise.reject(new Error('the line is down'));
  assert.equal(f.answers(card.id, { action: 'pick', candidate: '1-1' }), 'stays');
  assert.throws(() => f.answers(card.id, { action: 'none' }), { code: 'conflict' });
  await f.x.wait(1);
  const [failed] = f.cards(chat);
  assert.match(failed?.body.problem ?? '', /did not answer/);
  assert.deepEqual([failed?.state, failed?.body.chosen], ['open', undefined]);

  f.place.meanwhile = () => Promise.resolve();
  f.answers(card.id, { action: 'pick', candidate: '1-1' });
  await f.x.wait(1);
  assert.deepEqual(names(f.given(chat)), ['Lease flat.pdf']);
  const [done] = f.cards(chat);
  assert.deepEqual([done?.state, done?.body.chosen], ['resolved', '1-1']);
});

test('find.pick.past: what was chosen once comes first for such words, "none of these" sinks, and a private chat tells nobody', async (t) => {
  const f = await findStart(t);
  const at = f.x.clock.now();
  f.place.put('a', 'Flat papers A.pdf', { at });
  f.place.put('b', 'Flat papers B.pdf', { at: at - 1000 });
  const first = async (chat: string): Promise<string | undefined> => {
    await f.finds(chat, ['flat', 'papers']);
    return f.cards(chat).at(-1)?.body.candidates[0]?.name;
  };
  const picks = async (chat: string, name: string): Promise<void> => {
    await first(chat);
    const card = f.cards(chat).at(-1);
    const id = card?.body.candidates.find((c) => c.name === name)?.id ?? '';
    f.answers(card?.id ?? '', { action: 'pick', candidate: id });
    await f.x.wait(1);
  };
  const secret = await f.chat({ privateTo: 'dev_01JZ0000000000000000000000' });
  await picks(secret, 'Flat papers B.pdf');
  assert.equal(await first(await f.chat()), 'Flat papers A.pdf', 'the private chat has told nothing');
  await picks(await f.chat(), 'Flat papers B.pdf');
  const chat = await f.chat();
  assert.equal(await first(chat), 'Flat papers B.pdf');
  const card = f.cards(chat).at(-1);
  assert.ok(card?.body.candidates[0]?.why.includes('picked_before'));
  assert.ok((card?.body.candidates[0]?.chosenAt ?? 0) > 0);
  // It ranks and does nothing else.
  assert.deepEqual([card?.state, f.given(chat)], ['open', []]);
});

test('find.pick.none: "None of these" ends the wait, and the files that were shown come later next time', async (t) => {
  const f = await findStart(t);
  f.place.put('a', 'Lease flat.pdf');
  const chat = await f.chat();
  await f.finds(chat, ['lease'], { for: { kind: 'work' } });
  assert.equal(f.answers(f.cards(chat)[0]?.id ?? '', { action: 'none' }), 'final');
  assert.equal((await f.resumes(chat, 'answer')).value['status'], 'none_of_these');
  const again = await f.finds(await f.chat(), ['lease']);
  assert.equal(again.value['found'], false, 'it is below the bar now');
});

test('find.unattended: a wait that ends without a tap hands nothing over, and its card takes no answer', async (t) => {
  const f = await findStart(t);
  f.place.put('a', 'Lease flat.pdf');
  for (const [by, status, state] of [
    ['expired', 'expired', 'expired'],
    ['owner_message', 'cancelled', 'superseded'],
  ] as const) {
    const chat = await f.chat();
    await f.finds(chat, ['lease'], { for: { kind: 'work' } });
    const { value } = await f.resumes(chat, by);
    assert.equal(value['status'], status);
    const [card] = f.cards(chat);
    assert.equal(card?.state, state);
    await assert.rejects(f.use(chat, 'hand_over', { pickId: card?.body.findId ?? '' }));
  }
  assert.equal(
    f.place.calls.some((c) => c !== 'search'),
    false,
  );
});

test('find.purge: the words, the names and the choice go with their chat', async (t) => {
  const f = await findStart(t);
  f.place.put('a', 'Lease flat.pdf');
  const chat = await f.chat();
  await f.finds(chat, ['lease'], { query: { words: ['lease'], about: 'the lease from last spring' } });
  assert.equal(f.x.count('SELECT count(*) AS n FROM find_picks'), 1);
  const [message] = f.x.store.readTx((r) =>
    r.prepare('SELECT id FROM messages WHERE thread_id = ? ORDER BY id LIMIT 1').all([chat]),
  );
  const purger = f.x.port('purger');
  const gone = await purger.gather([String(message?.['id'])]);
  await purger.written(f.x.tx((tx) => purger.begin(tx, gone, false)));
  await purger.idle();
  assert.equal(f.x.count('SELECT count(*) AS n FROM find_picks'), 0);
});
