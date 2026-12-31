import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActionFacts, Tool } from '../../src/tools/types.ts';
import '../support/open-app.ts';
import { AT_LAKE, HERE, twoDoors, unlock } from './support/doors.ts';
import { LAKE, prt } from './support/fake-house.ts';

// With the lock of the app on (R-703) and two houses (R-683): a door opens only in the house that proved words name.

const SAID = 'unlock the front door';
const PROVED = 'session:of-the-open-app';

test('house.elsewhere.proof: the choice of a house is part of the order, so it needs the same proof', async (t) => {
  const h = await twoDoors(t);
  h.always();
  const asked = (): string => {
    assert.equal(h.says(SAID, { at: h.wrote(SAID, undefined, h.fresh(), PROVED) }), true);
    assert.equal(h.last().body.ask?.kind, 'house');
    return h.last().id;
  };
  h.taps(asked(), { action: 'house', home: LAKE });
  await h.clock.advance(1_000);
  const { ask } = h.last().body;
  assert.deepEqual([ask?.kind, ask?.parts, ask?.ordered], ['sign', [prt(AT_LAKE)], undefined]);
  assert.deepEqual(h.opened(), [[], []]);

  // Proved, and too late: the proof is of the tap, and the order is still an old one.
  const late = asked();
  await h.clock.advance(3 * 60_000);
  h.taps(late, { action: 'house', home: LAKE }, { provedAnswer: true });
  await h.clock.advance(1_000);
  assert.equal(h.last().body.ask?.kind, 'sign');
  assert.deepEqual(h.opened(), [[], []]);

  h.taps(asked(), { action: 'house', home: LAKE }, { provedAnswer: true });
  await h.clock.advance(1_000);
  assert.deepEqual(h.opened(), [[], ['act lock "unlocked" signed']]);
});

test('house.elsewhere.proof: a bot opens the door of the house that was named, and no other of that name', async (t) => {
  const h = await twoDoors(t);
  h.always();
  const run = (words: string): string => h.wrote(words, undefined, h.thread, PROVED).runId;

  const there = run(`${SAID} at the lake house`);
  await assert.rejects(h.calls('act', unlock(HERE), { runId: there }), /in another house/);
  assert.deepEqual(h.opened(), [[], []]);
  const { facts } = await h.calls('act', unlock(AT_LAKE), { runId: there });
  // Whoever reads the owner's words is told in which house that door is.
  const [aim] = facts.target['parts'] as { home?: string; house?: string }[];
  assert.deepEqual([aim?.home, aim?.house, facts.risks], [LAKE, 'Lake house', ['house_guarded']]);
  assert.deepEqual(h.opened(), [[], ['act lock "unlocked" signed']]);

  // Nobody can say which of the two: their signature on the card that names it settles it.
  const { json } = await h.calls('act', unlock(HERE), { runId: run(SAID) });
  assert.equal(json['asked'], true);
  const { ask } = h.last().body;
  assert.deepEqual([ask?.kind, ask?.parts], ['sign', [prt(HERE)]]);
  assert.equal(h.opened()[0]?.length, 0);
});

test('house.elsewhere.proof: what was allowed for one house or name opens nothing in another', async (t) => {
  const h = await twoDoors(t);
  h.always();
  const { runId } = h.wrote(`${SAID} at the lake house`, undefined, h.thread, PROVED);
  const ctx = h.ctxOf(runId);
  const facts: ActionFacts = await (h.tool.facts as NonNullable<Tool['facts']>)('act', unlock(AT_LAKE), ctx);
  const [part] = facts.target['parts'] as Record<string, string>[];
  const others: Record<string, string>[] = [
    { home: 'own', house: 'Home' },
    { house: 'Boat house' },
    { name: 'Back door' },
  ];
  for (const other of others) {
    const target = { ...facts.target, parts: [{ ...part, ...other }] };
    const approved = { ...facts, target };
    const work = Promise.try(() => h.tool.run('act', unlock(AT_LAKE), { ...ctx, approved }));
    work.catch(() => undefined);
    await h.clock.advance(5_000);
    await assert.rejects(work, /ask for it once more/, JSON.stringify(other));
  }
  assert.deepEqual(h.opened(), [[], []]);
});
