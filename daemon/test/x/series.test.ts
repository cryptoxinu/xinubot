import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PrepareAnswer, SeriesMember } from '@xinu/proto';
import { until } from '../support/model-lab.ts';
import {
  UNDO_MS,
  type XDesk,
  isPosting,
  postings,
  refused,
  sign,
  standing,
  xDesk,
} from '../support/x-desk.ts';

const PARTS = ['One: the soil.', 'Two: the seeds.', 'Three: the water.', 'Four: the sun.', 'Five: cake.'];
const TEXT = PARTS.join('\n\n---\n\n');
const states = (x: XDesk, p: PrepareAnswer): string[] =>
  (p.series?.members ?? []).map((m) => x.stateOf(m.actionId));
const membersOf = (p: PrepareAnswer): SeriesMember[] =>
  (p.series?.members ?? []).map(({ actionId, digest }) => ({ actionId, digest }));
const looks = (x: XDesk): (string[] | undefined)[] => x.cards().map((c) => c.x?.posts.map((p) => p.state));

test('x.series: one yes, and five posts stand in their order, each under the one before it and each paid for', async (t) => {
  const x = await xDesk(t);
  const s = await x.draft(TEXT);
  const p = await x.tap(s, TEXT);
  assert.equal(p.series?.members.length, 5);
  assert.deepEqual(
    p.series.members.map((m) => m.text),
    PARTS,
  );
  assert.deepEqual(states(x, p), ['approved', 'proposed', 'proposed', 'proposed', 'proposed']);
  await x.d.waited(UNDO_MS);
  await until('the last stands', () => states(x, p).every((one) => one === 'confirmed'), 30_000);
  const posts = x.x.standing(x.me);
  assert.deepEqual(standing(x), PARTS);
  assert.deepEqual(
    posts.map((one) => one.answers),
    [undefined, ...posts.slice(0, 4).map((one) => one.id)],
  );
  assert.equal(postings(x.x), 5);
  assert.equal(x.d.rows('SELECT id FROM approvals').length, 1);
  assert.equal(x.booked().filter((b) => b.units['x_post_create'] === 1).length, 5);
  assert.deepEqual([x.card(s).state, x.cards().length], ['sent', 1]);
  assert.deepEqual(looks(x), [PARTS.map(() => 'stands')]);
});

test('x.series: the third of five is refused: two stand, and the other three wait on a card that says so', async (t) => {
  const x = await xDesk(t);
  let n = 0;
  x.x.troubles.push({ on: (r) => isPosting(r) && ++n === 3, does: { status: 403 } });
  const s = await x.draft(TEXT);
  const p = await x.tap(s, TEXT);
  await x.d.waited(UNDO_MS);
  await until('it has stopped', () => x.stateOf(p.series?.members[2]?.actionId ?? '') === 'failed', 30_000);
  assert.deepEqual(states(x, p), ['confirmed', 'confirmed', 'failed', 'superseded', 'superseded']);
  assert.deepEqual([standing(x), postings(x.x)], [PARTS.slice(0, 2), 3]);
  const [first, rest] = x.cards();
  assert.deepEqual([first?.state, first?.x?.posts.map((one) => one.text)], ['sent', PARTS.slice(0, 2)]);
  assert.deepEqual([rest?.state, rest?.x?.posts.map((one) => one.text)], ['open', PARTS.slice(2)]);
  assert.match(rest?.notSent ?? '', /X refused this with 403/);
  // What is left goes on under the last that stands, after a yes of its own.
  const left = rest ?? assert.fail('there is no card for what is left');
  const q = await x.tap(left);
  assert.equal(q.series?.members.length, 3);
  await x.d.waited(UNDO_MS);
  await until('the last stands', () => states(x, q).every((one) => one === 'confirmed'), 30_000);
  const posts = x.x.standing(x.me);
  assert.deepEqual([standing(x), posts[2]?.answers], [PARTS, posts[1]?.id]);
});

test('x.series: the answer to the second is lost: nothing follows it until the owner has said what became of it', async (t) => {
  for (const outcome of ['confirmed', 'failed'] as const)
    await t.test(outcome, async (t) => {
      const x = await xDesk(t);
      let n = 0;
      x.x.troubles.push({
        on: (r) => isPosting(r) && ++n === 2,
        does: outcome === 'confirmed' ? 'lost' : 'before',
      });
      const s = await x.draft(TEXT);
      const p = await x.tap(s, TEXT);
      const second = p.series?.members[1]?.actionId ?? '';
      await x.d.waited(UNDO_MS);
      await until('it is in doubt', () => x.stateOf(second) === 'unconfirmed', 30_000);
      assert.deepEqual(states(x, p).slice(2), ['superseded', 'superseded', 'superseded']);
      assert.equal(postings(x.x), 2);
      // Neither a part of it nor the whole goes anew meanwhile.
      const again = await x.draft(PARTS[1] ?? '');
      await refused(x.prepare(again, PARTS[1]), 'duplicate_unresolved');
      await x.settle(second, outcome);
      const isThere = outcome === 'confirmed';
      const [, rest] = x.cards().filter((c) => c.cardId !== again.cardId);
      assert.deepEqual(
        rest?.x?.posts.map((one) => one.text),
        PARTS.slice(isThere ? 2 : 1),
      );
      assert.equal(postings(x.x), 2, 'the word of the owner has sent something');
      assert.deepEqual(standing(x), PARTS.slice(0, isThere ? 2 : 1));
    });
});

test('x.series: a yes to another list than the one that is there sends nothing', async (t) => {
  const x = await xDesk(t);
  const s = await x.draft(TEXT);
  const p = await x.prepare(s, TEXT);
  const all = membersOf(p);
  const [one, two] = [all[0], all[1]];
  assert.ok(one !== undefined && two !== undefined);
  const lists: Record<string, SeriesMember[]> = {
    changed: [one, { ...two, digest: 'a'.repeat(64) }, ...all.slice(2)],
    moved: [one, ...all.slice(1).reverse()],
    added: [...all, { ...two }],
    'taken out': all.slice(0, 4),
    none: [],
  };
  for (const [what, members] of Object.entries(lists))
    await assert.rejects(sign(x.d, p, members), /approval_mismatch|invalid/, what);
  // An ordinary yes to its first is none either.
  await assert.rejects(sign(x.d, { ...p, series: undefined } as unknown as PrepareAnswer), /mismatch/);
  assert.deepEqual([states(x, p).every((state) => state === 'proposed'), postings(x.x)], [true, 0]);
  await sign(x.d, p);
  await x.d.waited(UNDO_MS);
  await until('the last stands', () => states(x, p).every((state) => state === 'confirmed'), 30_000);
  assert.equal(postings(x.x), 5);
});

test('x.series: a member that is changed in the data after the yes voids what has not gone', async (t) => {
  for (const [when, at] of [
    ['before the first', 0],
    ['between two', 2],
  ] as const)
    await t.test(when, async (t) => {
      const x = await xDesk(t);
      const s = await x.draft(TEXT);
      const p = await x.prepare(s, TEXT);
      const fourth = p.series?.members[3]?.actionId ?? '';
      const change = (): void => {
        x.d.store.tx((tx) =>
          tx.prepare('UPDATE send_series SET n = n + 10 WHERE action_id = ?').run([fourth]),
        );
      };
      let n = 0;
      x.x.before = (r) => {
        if (isPosting(r) && ++n === at) change();
        return Promise.resolve();
      };
      await sign(x.d, p);
      if (at === 0) change();
      await x.d.waited(UNDO_MS);
      await until(
        'nothing is under way',
        () => !states(x, p).some((state) => ['approved', 'dispatched', 'proposed'].includes(state)),
        30_000,
      );
      assert.deepEqual(standing(x), PARTS.slice(0, at));
      assert.equal(postings(x.x), at);
    });
});

test('x.series: two parts that say the same, more than 25, and one that is too long are told before anybody is asked', async (t) => {
  const x = await xDesk(t);
  const series = (...parts: string[]): string => parts.join('\n---\n');
  const many = Array.from({ length: 26 }, (_, n) => `Post number ${n}.`);
  for (const [text, code, words] of [
    [series('The same.', 'Another.', 'The same.'), 'invalid_argument', /exactly the same/],
    [series(...many), 'too_large', /at most 25 posts/],
    [series('Short.', 'x'.repeat(281)), 'too_large', /X takes 280 signs/],
  ] as const) {
    const s = await x.draft('A series.');
    assert.match((await refused(x.prepare(s, text), code)).message, words);
  }
  assert.equal(postings(x.x), 0);
});

test('x.review: only the first member answers the person who called', async (t) => {
  const x = await xDesk(t);
  const question = x.x.add({ by: x.other, text: 'How?', names: [x.me.id] });
  const text = [...PARTS, 'Six: tea.', 'Seven: rest.'].join('\n---\n');
  const s = await x.draft(text, { answers: question.id });
  assert.equal(s.x?.priceMicro, 100_000);
  const p = await x.tap(s);
  await x.d.waited(UNDO_MS);
  await until('all seven stand', () => states(x, p).every((one) => one === 'confirmed'), 30_000);
  assert.equal(x.booked().filter((b) => b.units['x_post_create'] === 1).length, 6);
  assert.equal(x.booked().filter((b) => b.units['x_reply_called'] === 1).length, 1);
});

test('x.review: a resumed series reviews the last standing post, including an edit', async (t) => {
  const x = await xDesk(t);
  const question = x.x.add({ by: x.other, text: 'What comes first?', names: [x.me.id] });
  let n = 0;
  x.x.troubles.push({ on: (r) => isPosting(r) && ++n === 2, does: { status: 403 } });
  const s = await x.draft(TEXT, { answers: question.id });
  const p = await x.tap(s);
  await x.d.waited(UNDO_MS);
  await until('the series stops', () => states(x, p)[1] === 'failed', 30_000);
  const rest = x.cards()[1] ?? assert.fail('no card for the rest');
  const first = x.x.standing(x.me)[0] ?? assert.fail('nothing stood');
  assert.equal(rest.x?.answers?.postId, first.id);
  assert.equal(rest.x.answers.text, first.text);
  const changed = x.x.edit(first.id, 'One: the soil and the pot.');
  await refused(x.prepare(rest), 'conflict');
  const next = x.card(rest);
  assert.ok(next.rev > rest.rev);
  assert.equal(next.x?.answers?.text, changed.text);
  assert.equal(next.target.channel === 'x' && next.target.replyTo?.postId, changed.id);
  assert.equal(postings(x.x), 2);
});
