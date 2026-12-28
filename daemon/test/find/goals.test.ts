import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { FilesDraft, JsonObject } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import { draftOf } from '../../src/find/card.ts';
import type { FindAnswer } from '../../src/find/finder.ts';
import { Picks } from '../../src/find/picks.ts';
import type { Group, Ranked } from '../../src/find/types.ts';
import { idMaker } from '../../src/ids.ts';
import { textTokens } from '../../src/prompt/estimate.ts';
import { type FindToolParts, findFileTool } from '../../src/tools/find-file/index.ts';
import type { Recipient } from '../../src/voices/types.ts';
import { fakeModule } from '../support/fake-start.ts';
import { asked, found, labelsOf } from '../support/find-lab.ts';
import { type FindTest, type Shown, findStart, textAt } from '../support/find-start.ts';

const names = (files: readonly { name: string }[]): string[] => files.map((f) => f.name);
const person = (handle: string, kind: Recipient['kind'] = 'to', name?: string): Recipient => ({
  ...{ kind, handle },
  ...(name === undefined ? {} : { name }),
});

/** Drafts of the chat, each at its revision and to its own people. */
async function withDrafts(t: TestContext): Promise<{ f: FindTest; drafts: Map<string, Letter> }> {
  const drafts = new Map<string, Letter>([
    ['drf_dana', { rev: 1, subject: 'The lease', recipients: [person('dana@firm.example')] }],
    ['drf_eve', { rev: 1, subject: 'The garden', recipients: [person('eve@other.example')] }],
  ]);
  const of = (id: string): Letter => drafts.get(id) ?? assert.fail(id);
  const port = {
    boundTo(_: unknown, { draftId, rev }: { draftId: string; rev: number }) {
      const { recipients, rev: now } = of(draftId);
      if (rev !== now) throw new XinuError('conflict', 'the draft has another revision');
      return { audience: recipients.map((p) => p.handle).join() };
    },
    attach: () => ({ rev: 2 }),
    read: (_: unknown, id: string) => ({ channel: 'mail', context: of(id) }),
  };
  const voices = fakeModule('voices', { wire: (h) => void h.provide('drafts', port as never) });
  return { f: await findStart(t, { modules: [voices] }), drafts };
}
interface Letter {
  rev: number;
  subject: string;
  recipients: Recipient[];
}
const into = (draftId: string, rev = 1): JsonObject => ({ for: { kind: 'draft', draftId, rev } });
const peopleOf = (c: Shown | undefined): string[] | undefined =>
  c?.body.draft?.recipients.map((p) => p.handle);

test('find.goal.kept: files that were shown for one goal never go to another one, when a search for that finds nothing', async (t) => {
  const { f, drafts } = await withDrafts(t);
  f.place.put('a', 'Lease flat.pdf');
  // Shown for this chat alone. Then the bot looks for something for a letter, and there is none.
  const chat = await f.chat();
  await f.finds(chat, ['lease']);
  const none = await f.finds(chat, ['orchid'], into('drf_eve'));
  assert.equal(none.wait, undefined, 'there is nothing to choose for it');
  const [first, second, ...rest] = f.cards(chat);
  assert.ok(first && second);
  assert.equal(rest.length, 0);
  assert.deepEqual(
    [first.body.for, first.body.draft, names(first.body.candidates)],
    [...['chat', undefined, ['Lease flat.pdf']]],
  );
  assert.deepEqual([second.body.for, peopleOf(second)], ['draft', ['eve@other.example']]);
  assert.deepEqual([second.body.candidates, second.body.waits], [[], undefined]);
  // The tap means what stood on the card: the file comes into the chat, and no letter has it.
  f.answers(first.id, { action: 'pick', candidate: first.body.candidates[0]?.id ?? '' });
  await f.x.wait(1);
  assert.deepEqual(names(f.given(chat)), ['Lease flat.pdf']);
  const goals = f.x.store.readTx((r) =>
    r
      .prepare("SELECT goal ->> 'kind' AS kind, used_at IS NOT NULL AS used FROM find_picks ORDER BY id")
      .all()
      .map((p) => [p['kind'], p['used']]),
  );
  assert.deepEqual(goals, [
    ['chat', 1],
    ['draft', 0],
  ]);

  // From one letter to another, and from one revision of a letter to the next.
  for (const [then, rev] of [
    ['drf_eve', 1],
    ['drf_dana', 2],
  ] as const) {
    const talk = await f.chat();
    const dana = drafts.get('drf_dana') ?? assert.fail();
    dana.rev = 1;
    assert.equal((await f.finds(talk, ['lease'], into('drf_dana'))).wait?.needs, 'question');
    dana.rev = rev;
    await f.finds(talk, ['orchid'], into(then, rev));
    const [shown, empty] = f.cards(talk);
    assert.deepEqual(
      [peopleOf(shown), names(shown?.body.candidates ?? [])],
      [...[['dana@firm.example'], ['Lease flat.pdf']]],
    );
    assert.deepEqual([empty?.body.draft?.recipients.length, empty?.body.candidates], [1, []]);
    const goal = f.x.store.readTx((r) =>
      r
        .prepare("SELECT goal ->> 'draftId' AS id, goal ->> 'rev' AS rev FROM find_picks WHERE card_id = ?")
        .get([shown?.id ?? '']),
    );
    assert.deepEqual({ ...goal }, { id: 'drf_dana', rev: 1 });
  }
  // For the same goal one card is enough.
  const same = await f.chat();
  const dana = drafts.get('drf_dana') ?? assert.fail();
  dana.rev = 1;
  await f.finds(same, ['lease'], into('drf_dana'));
  await f.finds(same, ['orchid'], into('drf_dana'));
  assert.deepEqual(
    f.cards(same).map((c) => names(c.body.candidates)),
    [['Lease flat.pdf']],
  );
});

test('find.pick.news: the card in a chat shows a file that has changed as it is now, and an old tap means nothing on it', async (t) => {
  const f = await findStart(t);
  f.place.put('a', 'Lease flat.pdf', { bytes: 'version A' });
  const chat = await f.chat();
  await f.finds(chat, ['lease']);
  const [card] = f.cards(chat);
  assert.ok(card);
  const old = card.body.candidates[0]?.id ?? '';
  f.place.put('a', 'Lease garage.pdf', { bytes: 'version B, longer', at: 5000 });
  f.answers(card.id, { action: 'pick', candidate: old });
  await f.x.wait(1);
  const [now] = f.cards(chat);
  const [shown] = now?.body.candidates ?? [];
  assert.match(now?.body.problem ?? '', /has changed/);
  assert.deepEqual([shown?.name, shown?.changedAt, shown?.size], ['Lease garage.pdf', 5000, 17]);
  assert.throws(() => f.answers(card.id, { action: 'pick', candidate: old }), { code: 'conflict' });
  assert.deepEqual(f.given(chat), []);
  f.answers(card.id, { action: 'pick', candidate: shown?.id ?? '' });
  await f.x.wait(1);
  assert.deepEqual(names(f.given(chat)), ['Lease garage.pdf']);
});

test('find.card.people: everybody whom the draft goes to stands on the card with how they get it', () => {
  const all = [
    ...Array.from({ length: 12 }, (_, n) => person(`to${n}@firm.example`)),
    ...[person('lee@firm.example', 'bcc', 'Lee Moss')],
    ...Array.from({ length: 7 }, (_, n) => person(`cc${n}@firm.example`, 'cc')),
  ];
  const draft = (recipients: Recipient[]): FilesDraft =>
    draftOf({ channel: 'mail', context: { subject: 'The lease', recipients } } as never);
  const shown = draft(all);
  assert.equal(shown.more, 0);
  assert.deepEqual(
    shown.recipients.map((p) => `${p.kind ?? ''} ${p.handle}`).toSorted(),
    all.map((p) => `${p.kind} ${p.handle}`).toSorted(),
  );
  // Of more than a card holds the others are counted, and nobody is hidden without a word.
  const many = Array.from({ length: 140 }, (_, n) => person(`to${n}@firm.example`));
  const cut = draft([...many, person('lee@firm.example', 'bcc')]);
  assert.deepEqual([cut.recipients.length, cut.more], [100, 41]);
  assert.equal(cut.recipients.at(-1)?.kind, 'bcc');
});

test('find.card.people_in_words: an app that does not know the card reads all of them too', async (t) => {
  const { f, drafts } = await withDrafts(t);
  f.place.put('a', 'Lease flat.pdf');
  const dana = drafts.get('drf_dana') ?? assert.fail();
  dana.recipients = [
    ...[person('dana@firm.example', 'to', 'Dana'), person('lee@firm.example', 'bcc')],
    ...Array.from({ length: 11 }, (_, n) => person(`cc${n}@firm.example`, 'cc')),
  ];
  const chat = await f.chat();
  await f.finds(chat, ['lease'], into('drf_dana'));
  const [card] = f.cards(chat);
  const copies = dana.recipients.filter((p) => p.kind === 'cc').map((p) => p.handle);
  assert.ok(
    card?.fallback.includes(
      `“The lease” to Dana <dana@firm.example>; Cc: ${copies.join(', ')}; Bcc: lee@firm.example`,
    ),
    card?.fallback,
  );
});

/** The tool on the store of a test, as a new start of the daemon makes it. */
const toolOf = (f: FindTest, find: FindToolParts['finder'] extends () => infer F ? F : never) =>
  findFileTool({
    ...{ store: () => f.x.store, finder: () => find, drafts: () => null },
    contextOf: (runId) => f.x.port('spaceContext').of(runId),
    picks: () => new Picks({ clock: f.x.clock, newId: idMaker(f.x.clock) }),
    hands: () => assert.fail('nothing was tapped'),
  });

test('find.runs.restart: searches that broke off count for their run, also after a new start of the daemon', async (t) => {
  const f = await findStart(t);
  const [chat, other] = [await f.chat(), await f.chat()];
  let begun = 0;
  const breaks = {
    find: () => {
      begun += 1;
      return Promise.reject(new Error('the daemon ended'));
    },
  };
  const search = (threadId: string) =>
    toolOf(f, breaks).run('search', { query: { words: ['lease'] } }, f.ctxOf(threadId));
  for (let n = 0; n < 3; n += 1) await assert.rejects(search(chat), /the daemon ended/);
  assert.deepEqual(f.cards(chat), [], 'none of them has written a card');
  await assert.rejects(search(chat), { code: 'conflict' });
  assert.equal(begun, 3, 'the places were asked a fourth time');
  await assert.rejects(search(other), /the daemon ended/, 'each run has its own three');
});

test('find.told.bounded: of many files with many versions and long names the model reads a bounded answer', async (t) => {
  const f = await findStart(t);
  const long =
    'Lease of the flat in Harbour Street with all that belongs to it, signed by both sides '.repeat(2);
  const ranked = (n: string): Ranked => ({
    hit: found(`${n} ${long}.pdf`, { ref: n, folder: long.repeat(2), sharedBy: long }),
    ...{ score: 1, fit: 1, isNamed: true, why: ['name'] },
  });
  const groups = Array.from({ length: 12 }, (_, g): Group => ({
    ...ranked(`${g}`),
    others: Array.from({ length: 9 }, (_v, n) => ranked(`${g}.${n}`)),
  }));
  const answer: FindAnswer = {
    ...{ asked: asked(['lease']), groups, isClear: false, labels: [labelsOf('drive:1')] },
    looked: Array.from({ length: 60 }, (_, n) => ({
      ...{ source: `host:${n}`, label: `Your folder ${n} ${long}`, state: 'searched' as const, found: 1 },
    })),
  };
  const chat = await f.chat();
  const finder = { find: () => Promise.resolve(answer) };
  const got = await toolOf(f, finder).run('search', { query: { words: ['lease'] } }, f.ctxOf(chat));
  const [first] = got.content;
  const text = first?.type === 'text' ? first.text : '';
  const value = JSON.parse(text) as {
    candidates: { name: string; versions?: unknown[]; moreVersions?: number }[];
    [k: string]: unknown;
  };
  const sum = (all: (number | undefined)[]): number => all.reduce<number>((a, b) => a + (b ?? 0), 0);
  assert.equal(value.candidates.length, 8);
  assert.equal(sum(value.candidates.map((c) => c.versions?.length)), 6);
  assert.equal(sum(value.candidates.map((c) => c.moreVersions)), 8 * 9 - 6, 'and it knows of the others');
  assert.deepEqual([value['more'], value['morePlaces']], [4, 20]);
  assert.ok(value.candidates.every((c) => c.name.length <= 120));
  t.diagnostic(`tokens at the most: ${textTokens(text)}`);
  assert.ok(textTokens(text) <= 5000, String(textTokens(text)));
  // The owner sees what the model does not.
  assert.equal(f.cards(chat)[0]?.body.candidates[0]?.versions.length, 5);
});

test('find.told.path: what is handed over is told of by its place in the workspace', async (t) => {
  const f = await findStart(t);
  const lies = '/Volumes/Papers/flat/Lease flat.pdf';
  f.place.put('a', 'Lease flat.pdf');
  Object.assign(f.place, { pathOf: () => lies });
  const chat = await f.chat();
  await f.finds(chat, ['lease'], { for: { kind: 'work' } });
  const [card] = f.cards(chat);
  f.answers(card?.id ?? '', { action: 'pick', candidate: card?.body.candidates[0]?.id ?? '' });
  const pickId = textAt(await f.resumes(chat, 'answer'), 'pickId');
  const handed = await f.use(chat, 'hand_over', { pickId });
  assert.match(textAt(handed, 'path'), /^in\/Lease flat-[0-9a-f]{6}\.pdf$/);
  assert.equal(JSON.stringify(handed.value).includes('/Volumes'), false, JSON.stringify(handed.value));
});
