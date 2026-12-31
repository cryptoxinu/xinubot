import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { cardRecord } from '../../src/store/index.ts';
import type { Tx } from '../../src/store/index.ts';
import { matchOf, putTombstone } from '../../src/memory/tombstones.ts';
import { type Keeps, STEPS, askOne, nextStep, onSplit, onTalk, say } from '../../src/ways/asking.ts';
import { type Known, knownIn, mark, marksOf, removedAll, rowsOf, unmark } from '../../src/ways/known.ts';
import { keyIn } from '../../src/ways/types.ts';
import { fake } from '../support/temp-store.ts';
import { DAY, PHONE, type WaysLab, waysLab } from './support/lab.ts';

const C = { deviceId: PHONE, kind: 'phone', epoch: 1 } as const;
const known =
  (s: WaysLab) =>
  (t: Tx, space: string): Known =>
    s.look((_, look) => knownIn(look), space, t);
/** Memory without its files: what is forgotten leaves every search. */
const write = (s: WaysLab): Keeps => ({
  write: (t, f) => s.ledger.write(t, f),
  forget(t, space, key) {
    const ids = s.look((_, look) => rowsOf(t, look, key), space, t);
    putTombstone(t, {
      ...{ id: s.newId('tmb'), kind: 'fact', match: matchOf(t, ids), reason: 'taken away' },
      ...{ mode: 'suppress', at: s.clock.now() },
    });
  },
});
const open = (s: WaysLab): { id: string; prompt: string; options: string[]; threadId: string }[] =>
  s.store.readTx((r) =>
    r
      .prepare(
        "SELECT id, thread_id, body FROM cards WHERE state = 'open' AND created_by = 'engine' ORDER BY rowid",
      )
      .all()
      .map((c) => ({
        ...{ id: String(c['id']), threadId: String(c['thread_id']) },
        ...(JSON.parse(String(c['body'])) as { prompt: string; options: string[] }),
      })),
  );
const ask = (s: WaysLab): string | null =>
  s.store.tx((t) =>
    s.look(
      (_, look, nameOf) => askOne(t, { space: 'work', known: knownIn(look), nameOf, now: look.now }),
      'work',
      t,
    ),
  );
/** The answer as the gateway carries it out: the act first, then the card. */
const answer = (s: WaysLab, act: 'split' | 'talk', said: string): void => {
  const [card] = open(s);
  assert.ok(card);
  s.store.tx((t) => {
    const kept = JSON.parse(
      String(
        t.prepare('SELECT position FROM cursors WHERE stream = ?').get([`card:${card.id}`])?.['position'],
      ),
    ) as JsonObject;
    const now = s.clock.now();
    const a = { answer: said, kept, cardId: card.id, threadId: card.threadId };
    if (act === 'talk') onTalk(t, write(s), known(s), a, C, now);
    else onSplit(t, write(s), (x, space) => known(s)(x, space).said, a, C, now);
    const { body } = cardRecord(t.prepare('SELECT * FROM cards WHERE id = ?').get([card.id]) ?? {});
    t.updateCard(card.id, {
      body: { ...(body as object), answer: said } as never,
      state: 'resolved',
      resolvedBy: PHONE,
    });
  });
};
const said = (s: WaysLab): string[] => s.known().said.map((x) => x.text);

const twoWays = (s: WaysLab, n = 8): void => {
  for (let i = 0; i < n; i += 1)
    s.asked({
      ...{ prompt: 'Which train shall I take?', options: ['Slow, €19', 'Fast, €49'], daysAgo: i },
      answer: i % 2 === 0 ? 'Slow, €19' : 'Fast, €49',
    });
};

test('ways.question: acts that go two ways are asked about once, and the answer is what the owner says', async (t) => {
  const s = waysLab(t);
  twoWays(s);
  assert.notEqual(ask(s), null);
  assert.equal(ask(s), null, 'not a second one while it waits');
  const [q] = open(s);
  assert.deepEqual(q?.options, [
    'I take the cheapest when there are several prices.',
    'I take the dearest when there are several prices.',
    'It depends, keep asking me',
  ]);
  const cursor = s.store.readTx((r) =>
    r
      .prepare(
        `SELECT x.created_at AS asked, c.created_at AS shown, x.position ->> '$.key' AS key,
        x.position ->> '$.asks' AS digest FROM cursors x JOIN cards c ON x.stream = 'card:' || c.id WHERE c.id = ?`,
      )
      .get([q.id]),
  );
  assert.ok(cursor);
  assert.equal(cursor['asked'], cursor['shown']);
  assert.equal(cursor['key'], 'price');
  assert.equal(typeof cursor['digest'], 'string');
  answer(s, 'split', q.options[1] ?? '');
  assert.deepEqual(said(s), ['I take the dearest when there are several prices.']);
  assert.ok(!s.known().ways.some((w) => w.key.name === 'price'), 'their word stands in its place');
  await s.clock.advance(30 * DAY);
  assert.equal(ask(s), null, 'never twice for one key');
});

test('ways.question: "it depends" keeps nothing, and no chat that is private or put away gets the question', (t) => {
  const s = waysLab(t);
  twoWays(s);
  s.sql('UPDATE threads SET archived_at = 1');
  assert.equal(ask(s), null);
  s.chat({ privateTo: PHONE });
  assert.equal(ask(s), null);
  assert.equal(
    s.store.readTx((r) => marksOf(r, 'work', 'asked').size),
    0,
    'it is asked when there is a place',
  );
  s.chat();
  assert.notEqual(ask(s), null);
  answer(s, 'split', 'It depends, keep asking me');
  assert.deepEqual(said(s), []);
});

test('ways.question: acts against what they said end it when they say so', (t) => {
  const s = waysLab(t);
  s.store.tx((tx) =>
    say(tx, write(s), [], {
      ...{ space: 'work', key: { name: 'start' }, text: 'I take no meetings before 10:00' },
      ...{ source: 'op:x:1', now: s.clock.now() - 20 * DAY },
    }),
  );
  for (let i = 0; i < 6; i += 1)
    s.event({ at: `2026-01-0${5 + (i % 4)}T09:00`, decision: 'once', daysAgo: i });
  assert.notEqual(ask(s), null);
  const [q] = open(s);
  assert.match(q?.prompt ?? '', /You told me: “I take no meetings before 10:00”/);
  answer(s, 'split', 'It no longer holds');
  assert.deepEqual(said(s), []);
  assert.deepEqual(
    s.look((r, look) => rowsOf(r, look, { name: 'start' })),
    [],
    'no search shows it either, as what gave way to nothing',
  );
});

test('ways.talk: ten questions one by one, each answer a fact of theirs, and it can end at any time', (t) => {
  const s = waysLab(t);
  const { threadId } = s.chat();
  const begin = (): string | null =>
    s.store.tx((tx) =>
      nextStep(tx, { space: 'work', threadId, from: 0, known: known(s)(tx, 'work'), now: s.clock.now() }),
    );
  assert.equal(STEPS.length, 10);
  begin();
  answer(s, 'talk', 'I take no meetings before 09:00');
  answer(s, 'talk', 'Skip');
  answer(s, 'talk', 'As short as it can be');
  assert.deepEqual(said(s), [
    'I take no meetings before 09:00',
    'How long a meeting is: As short as it can be',
  ]);
  answer(s, 'talk', "That's enough");
  assert.deepEqual(open(s), []);
  assert.deepEqual(
    s.store.readTx((r) => [marksOf(r, 'work', 'talking').size, marksOf(r, 'work', 'talked').size]),
    [0, 1],
  );
  // Another time it goes on with what has no answer yet.
  begin();
  assert.equal(open(s)[0]?.prompt, STEPS[1]?.prompt);
});

test('ways.talk: an area that is off is not asked about', (t) => {
  const s = waysLab(t);
  const { threadId } = s.chat();
  s.store.tx((tx) => {
    for (const key of ['scheduling', 'spending', 'priorities', 'tone'])
      mark(tx, { space: 'work', key, state: 'off' }, 1);
    nextStep(tx, { space: 'work', threadId, from: 0, known: known(s)(tx, 'work'), now: 1 });
  });
  assert.equal(open(s)[0]?.prompt, STEPS.find((x) => x.key.name === 'always')?.prompt);
});

test('ways.question: a correction takes the place of the one before, and stays in its space and with its bots', async (t) => {
  const s = waysLab(t);
  const put = (text: string, space = 'work'): boolean =>
    s.store.tx((tx) =>
      say(tx, write(s), known(s)(tx, space).said, {
        ...{ space, key: keyIn('start') ?? { name: 'end' }, text, source: 'op:x:1', now: s.clock.now() },
      }),
    );
  assert.ok(put('I take no meetings before 10:00'));
  await s.clock.advance(1000);
  assert.ok(put('I take no meetings before 11:00'));
  assert.deepEqual(said(s), ['I take no meetings before 11:00']);
  assert.deepEqual(s.known('personal').said, []);
  assert.equal(s.facts("predicate LIKE 'way/%' AND valid_to IS NULL").length, 1, 'one row of memory');
  assert.equal(put(fake('sk-ant-api03-', 90)), false, 'a secret is no way to decide');
  assert.deepEqual(said(s), ['I take no meetings before 11:00']);
  const late = 'I take no meetings that begin at 18:00 or later';
  s.keep({ kind: 'preference', subject: 'owner', predicate: 'way/end', value: late, knownTo: ['other'] });
  assert.equal(s.known('work', 'main').said.length, 1, 'a bot that may not know it');
  assert.equal(s.known('work', 'other').said.length, 2);
  const nothing: Json[] = s.facts("predicate LIKE 'way/%'").map((f) => f.space);
  assert.ok(nothing.every((x) => x === 'work'));
});

test('ways.question: a late answer changes nothing once the area is off, the way removed, their word given or the talk over', async (t) => {
  const s = waysLab(t);
  twoWays(s);
  assert.notEqual(ask(s), null);
  const [card] = open(s);
  const late = (answered: string, threadId = ''): void =>
    s.store.tx((tx) => {
      const a = { answer: answered, cardId: card?.id ?? '', threadId };
      if (threadId === '')
        onSplit(
          tx,
          write(s),
          (x, space) => known(s)(x, space).said,
          { ...a, kept: { space: 'work', key: 'price' } },
          C,
          s.clock.now(),
        );
      else onTalk(tx, write(s), known(s), { ...a, kept: { space: 'work', step: 0 } }, C, s.clock.now());
    });
  const taken = (state: 'off' | 'removed', key: string): void => {
    s.store.tx((tx) => mark(tx, { space: 'work', key, state }, 1));
    late('I take the dearest when there are several prices.');
    assert.deepEqual(said(s), [], state);
    s.store.tx((tx) => unmark(tx, { space: 'work', key, state }));
  };
  taken('off', 'spending');
  taken('removed', 'price');
  s.store.tx((tx) => {
    removedAll(tx, 'work', s.clock.now());
  });
  late('I take the dearest when there are several prices.');
  assert.deepEqual(said(s), [], 'all of it was removed');
  s.store.tx((tx) => {
    unmark(tx, { space: 'work', key: '*', state: 'removed' });
  });
  late('I take no meetings before 09:00', s.chat().threadId);
  assert.deepEqual(said(s), [], 'a talk that is over');
  await s.clock.advance(1000);
  s.store.tx((tx) => {
    const words = { text: 'I take the cheapest', source: 'op:x:1', now: s.clock.now() };
    say(tx, write(s), [], { space: 'work', key: { name: 'price' }, ...words });
  });
  late('I take the dearest when there are several prices.');
  assert.deepEqual(said(s), ['I take the cheapest']);
});
