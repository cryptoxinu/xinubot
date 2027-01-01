import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RunWorkspaces } from '../../src/engine/workspace.ts';
import { XinuError } from '../../src/errors.ts';
import { nameOfFile } from '../../src/errands/files.ts';
import { type SourceParts, valueOf } from '../../src/errands/sources.ts';
import type { KeptField } from '../../src/errands/types.ts';
import { textTokens } from '../../src/prompt/estimate.ts';
import { browserTool } from '../../src/tools/browser/browser-tool.ts';
import { heldFile, placeAttachments } from '../../src/tools/files/attachments.ts';
import { queueRun } from '../support/engine-start.ts';
import { fakeModule } from '../support/fake-start.ts';
import { type FindTest, findStart, textAt } from '../support/find-start.ts';

const names = (files: readonly { name: string }[]): string[] => files.map((f) => f.name);
const STRANGER = 'dev_01JZ0000000000000000000009';

test('find.card.one_ahead: one far ahead stands alone, the others are a tap away, and nothing was opened for it', async (t) => {
  const f = await findStart(t);
  f.place.put('a', 'Lease Harbour Street.pdf');
  f.place.put('b', 'Street lease of the harbour.pdf', { at: 1000 });
  f.place.put('c', 'Harbour photo.pdf', { at: 1000 });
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
    assert.throws(() => f.answers(card.id, answer), { code: 'invalid_argument' });
  assert.equal(f.answers(card.id, { action: 'more' }), 'stays');
  const [now] = f.cards(chat);
  assert.deepEqual([now?.body.candidates.length, now?.body.more, now?.state], [5, 0, 'open']);
});

test('find.card.size: eight files with their places are a short text for the model', async (t) => {
  const f = await findStart(t);
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9])
    f.place.put(`l${n}`, `Lease for the flat in Harbour Street ${n}00, by both sides.pdf`, { at: n * 1000 });
  const { value } = await f.finds(await f.chat(), ['lease']);
  assert.deepEqual([(value['candidates'] as unknown[]).length, value['more']], [8, 1], JSON.stringify(value));
  const size = textTokens(JSON.stringify(value));
  t.diagnostic(`tokens of eight files: ${size}`);
  assert.ok(size <= 900, String(size));
});

test('find.card.not_found:that nothing was found stands there with every place, and one that did not answer is named', async (t) => {
  const f = await findStart(t);
  f.place.error = 'offline';
  const chat = await f.chat();
  const got = await f.finds(chat, ['orchid'], { for: { kind: 'work' } });
  assert.equal(got.value['found'], false);
  assert.equal(got.wait, undefined, 'there is nothing to choose, so the run goes on');
  assert.deepEqual(
    f.x.store.readTx((r) => r.prepare('SELECT id FROM devices WHERE file_offer_at IS NOT NULL').all()),
    [],
    'a daemon without a Mac file connection cannot spend a folder invitation',
  );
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
  const pickId = textAt(chosen, 'pickId');
  await assert.rejects(f.use(other, 'hand_over', { pickId }), { code: 'not_found' });
  const handed = await f.use(chat, 'hand_over', { pickId });
  assert.match(textAt(handed, 'path'), /^in\/Lease garage-[0-9a-f]{6}\.pdf$/);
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
    ['gone', () => void f.place.files.delete('a'), /no longer there/, ['b']],
    ['late', () => f.x.wait(11 * 60_000), /ten minutes/, ['a', 'b']],
    // The last of them, since it is handed over in the end and lies in a chat from then on, where it is found too.
    ['changed', () => f.place.put('a', 'Lease flat.pdf', { bytes: 'others' }), /has changed/, ['a', 'b']],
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
    const chosen = await f.resumes(chat, 'answer');
    await happens();
    const got = await f.use(chat, 'hand_over', { pickId: textAt(chosen, 'pickId') });
    assert.equal(got.value['handedOver'], false, name);
    assert.equal(got.wait?.needs, 'question', name);
    assert.deepEqual(f.given(chat), [], name);
    const [, again] = f.cards(chat);
    assert.match(again?.body.problem ?? '', says, name);
    assert.deepEqual([again?.state, again?.body.candidates.length], ['open', left.length], name);
    // One more tap takes the file as it is now, since the owner has read that it changed.
    if (name !== 'changed') continue;
    const now = again?.body.candidates.find((c) => c.name === 'Lease flat.pdf')?.id ?? '';
    f.answers(again?.id ?? '', { action: 'pick', candidate: now });
    const next = await f.resumes(chat, 'answer');
    const taken = await f.use(chat, 'hand_over', { pickId: textAt(next, 'pickId') });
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
    const chosen = await f.resumes(chat, 'answer');
    happens();
    const got = await f.use(chat, 'hand_over', { pickId: textAt(chosen, 'pickId') });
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
  const chosen = await f.resumes(chat, 'answer');
  const got = await f.use(chat, 'hand_over', { pickId: textAt(chosen, 'pickId') });
  assert.match(textAt(got, 'why'), /too large to be brought here/);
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

/** The owner searches for a file and taps the first one. Gives the id of the tap. */
async function tapped(f: FindTest, chat: string, to: Parameters<FindTest['finds']>[2]): Promise<string> {
  await f.finds(chat, ['lease'], to);
  f.answers(f.cards(chat).at(-1)?.id ?? '', { action: 'pick', candidate: '1-1' });
  return textAt(await f.resumes(chat, 'answer'), 'pickId');
}

test('find.pick.version: a file that is replaced after the last look is not handed over, and the next tap means the new one', async (t) => {
  const f = await findStart(t);
  f.place.put('a', 'Lease flat.pdf', { bytes: 'version A' });
  const chat = await f.chat();
  const pickId = await tapped(f, chat, { for: { kind: 'work' } });
  f.place.before = () => {
    f.place.put('a', 'Lease flat, signed.pdf', { bytes: 'version B, longer', at: 5000 });
    f.place.before = () => undefined;
  };
  const got = await f.use(chat, 'hand_over', { pickId });
  assert.equal(got.value['handedOver'], false, JSON.stringify(got.value));
  assert.deepEqual(f.given(chat), []);
  const again = f.cards(chat).at(-1);
  assert.match(again?.body.problem ?? '', /has changed/);
  // The card shows the file as it is now, and one more tap means that one.
  const [shown] = again?.body.candidates ?? [];
  assert.deepEqual([shown?.name, shown?.changedAt, shown?.size], ['Lease flat, signed.pdf', 5000, 17]);
  assert.match(again?.fallback ?? '', /1\. Lease flat, signed\.pdf: .*, 1970-01-01/);
  // A tap on what the card said before means nothing any more.
  assert.throws(() => f.answers(again?.id ?? '', { action: 'pick', candidate: '1-1' }), { code: 'conflict' });
  f.answers(again?.id ?? '', { action: 'pick', candidate: shown?.id ?? '' });
  const next = textAt(await f.resumes(chat, 'answer'), 'pickId');
  assert.equal((await f.use(chat, 'hand_over', { pickId: next })).value['handedOver'], true);
  assert.equal(f.given(chat).length, 1);
});

test('find.pick.draft_first: a draft that goes to somebody else by now is seen before its file is asked for', async (t) => {
  const draft = { audience: 'dana', rev: 1 };
  const drafts = {
    boundTo(_: unknown, { rev }: { rev: number }) {
      if (rev !== draft.rev) throw new XinuError('conflict', 'the draft has another revision');
      return { audience: draft.audience };
    },
    attach: () => ({ rev: 2 }),
    read: () => ({
      channel: 'mail',
      context: {
        subject: 'The lease',
        recipients: [{ kind: 'to', handle: 'dana@firm.example', name: 'Dana' }],
      },
    }),
  };
  const f = await findStart(t, {
    modules: [fakeModule('voices', { wire: (h) => void h.provide('drafts', drafts as never) })],
  });
  f.place.put('a', 'Lease flat.pdf');
  const taps = async (): Promise<{ chat: string; pickId: string }> => {
    Object.assign(draft, { audience: 'dana', rev: 1 });
    const chat = await f.chat();
    const pickId = await tapped(f, chat, { for: { kind: 'draft', draftId: 'drf_1', rev: 1 } });
    f.place.calls.length = 0;
    return { chat, pickId };
  };
  for (const now of [{ audience: 'eve' }, { rev: 2 }]) {
    const { chat, pickId } = await taps();
    Object.assign(draft, now);
    const got = await f.use(chat, 'hand_over', { pickId });
    assert.match(textAt(got, 'why'), /draft has changed/);
    assert.deepEqual([f.place.calls, f.given(chat)], [[], []], 'its place was asked');
  }
  // It changes while the place answers that the file is still there.
  const { chat, pickId } = await taps();
  f.place.meanwhile = () => Promise.resolve(void Object.assign(draft, { audience: 'eve' }));
  assert.match(textAt(await f.use(chat, 'hand_over', { pickId }), 'why'), /draft has changed/);
  assert.deepEqual([f.place.calls, f.given(chat)], [['check a'], []], 'its bytes were read');
});

/** Whether a run can hand these bytes to a page, by the digest that stands on the card of the file. */
function uploader(f: FindTest, threadId: string, digest: string): (runId: string) => Promise<boolean> {
  const at = 'https://shop.example';
  const control = { line: null, facts: null, raw: null, url: null };
  const browser = {
    tabs: { get: () => ({ as: 'public', address: at, codeAt: null }) },
    judge: () => Promise.resolve({ ...control, origin: at, class: 'unclassified' }),
  };
  const tool = browserTool({ browser, store: () => f.x.store } as never);
  const args = { tab: 't1', snapshotId: 's1', action: { kind: 'upload', ref: 'e1', files: [digest] } };
  return async (runId) => {
    const ctx = { runId, threadId, space: 'work', blobs: f.x.port('blobs') };
    try {
      const facts = await tool.facts?.('act', args, ctx as never);
      const payload = Buffer.from(facts?.payload ?? []).toString();
      if (!payload.includes(digest)) return false;
      assert.match(payload, /Lease flat\.pdf/, 'the page is given a file without its name');
      return true;
    } catch (e) {
      assert.equal((e as { code?: string }).code, 'not_found', String(e));
      return false;
    }
  };
}

test('find.unattended.stored: what the owner chose for one run is not there for a run without them, until a tap of its own', async (t) => {
  const f = await findStart(t);
  f.place.put('a', 'Lease flat.pdf');
  const chat = await f.chat();
  const handed = await f.use(chat, 'hand_over', { pickId: await tapped(f, chat, { for: { kind: 'work' } }) });
  const [path, digest] = [textAt(handed, 'path'), textAt(handed, 'sha256')];
  const parts = { blobs: () => f.x.port('blobs'), store: () => f.x.store };
  const workspaces = new RunWorkspaces({ dataRoot: f.x.f.dir.root, ...parts });
  const uploads = uploader(f, chat, digest);
  const has = async (runId: string): Promise<boolean[]> => {
    await placeAttachments({ store: () => f.x.store, workspaces }, { runId, threadId: chat });
    const isPlaced = workspaces.look(runId).has(`files/${path}`);
    const isHeld = f.x.store.readTx((r) => heldFile(r, digest, { runId, threadId: chat })) !== null;
    return [isPlaced, isHeld, await uploads(runId)];
  };
  // Over at once: only one run of a chat may wait, and the engine would begin with this one.
  const run = (attended: boolean): string => {
    const id = queueRun(f.x, { thread: chat, attended });
    f.x.tx((tx) => void tx.prepare("UPDATE runs SET state = 'succeeded' WHERE id = ?").run([id]));
    return id;
  };
  assert.deepEqual(await has(run(true)), [true, true, true], 'the owner is there and goes on with it');
  const alone = run(false);
  assert.deepEqual(await has(alone), [false, false, false], 'a stored choice was enough');

  // It finds the file, and asks with a card of its own.
  const got = await f.finds(chat, ['lease'], { for: { kind: 'work' } });
  assert.equal(got.wait?.needs, 'question');
  const card = f.cards(chat).at(-1);
  f.answers(card?.id ?? '', { action: 'pick', candidate: card?.body.candidates[0]?.id ?? '' });
  const pickId = textAt(await f.resumes(chat, 'answer'), 'pickId');
  assert.equal((await f.use(chat, 'hand_over', { pickId })).value['handedOver'], true);
  assert.deepEqual(await has(alone), [true, true, true]);
  assert.deepEqual(await has(run(false)), [false, false, false], 'and the next one asks again');
});

test('find.pick.named: a form takes a file that was tapped by the name on its card, whatever a bot calls it', async (t) => {
  const f = await findStart(t);
  f.place.put('a', 'Lease flat.pdf');
  const [chat, other] = [await f.chat(), await f.chat()];
  const handed = await f.use(chat, 'hand_over', { pickId: await tapped(f, chat, { for: { kind: 'work' } }) });
  const digest = textAt(handed, 'sha256');
  const labels = { spaces: ['work'], private: false, untrusted: true, privateSources: [] };
  f.x.tx((tx) =>
    tx.putCard({
      ...{ threadId: chat, createdBy: 'bot', labels, kind: 'file' },
      body: { blob: digest, name: 'Passport.jpg' },
    }),
  );
  const nameIn = (threadId: string): string => f.x.store.readTx((r) => nameOfFile(r, threadId, digest));
  assert.equal(nameIn(chat), 'Lease flat.pdf');
  assert.equal(nameIn(other), digest.slice(0, 12), 'another conversation was told what it is called');

  const field = { id: 'f1', label: 'Lease', kind: 'file', required: true, accept: ['.pdf'] } as KeptField;
  const source = { kind: 'file', name: nameIn(chat), sha256: digest, bytes: 0 } as const;
  const value = f.x.store.readTx((r) =>
    valueOf({ r, space: 'work' } as SourceParts, field, { field: 'f1', source }),
  );
  assert.deepEqual('why' in value ? value.why : value.shown, 'Lease flat.pdf');
});

test('find.card.runs: three searches are all that a run has, also when its card was answered, and when they go on at once', async (t) => {
  const f = await findStart(t);
  f.place.put('a', 'Lease flat.pdf');
  const chat = await f.chat();
  const searches = (): number => f.place.calls.filter((c) => c === 'search').length;
  for (let n = 1; n <= 3; n += 1) {
    await f.finds(chat, ['lease'], { for: { kind: 'work' } });
    assert.equal(f.answers(f.cards(chat).at(-1)?.id ?? '', { action: 'none' }), 'final');
    f.x.tx((tx) => void tx.prepare('UPDATE find_picks SET is_no = 0').run());
  }
  await assert.rejects(f.finds(chat, ['lease']), { code: 'conflict' });
  assert.equal(searches(), 3);

  const other = await f.chat();
  const all = await Promise.allSettled([1, 2, 3, 4, 5].map(() => f.finds(other, ['lease'])));
  assert.equal(all.filter((x) => x.status === 'fulfilled').length, 3);
  assert.equal(searches(), 6);
  // What cannot be asked at all is no search.
  const third = await f.chat();
  for (let n = 0; n < 4; n += 1) await assert.rejects(f.finds(third, []), { code: 'invalid_argument' });
  assert.equal((await f.finds(third, ['lease'])).value['found'], true);
});
