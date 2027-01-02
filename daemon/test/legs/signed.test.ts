import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { NoticeCard } from '@xinu/proto';
import { runsWhere } from '../../src/engine/rows.ts';
import { ceilingOf, limitNow } from '../../src/policy/signed-items.ts';
import { Planner } from '../../src/runtime/planner.ts';
import { type AtWork, atWork, type EngineTest, rest } from '../support/engine-start.ts';
import { hostBeside } from '../support/host-beside.ts';
import { DOLLAR, legIn } from '../support/legs-lab.ts';
import { changesStart } from '../support/policy-changes.ts';
import { codeIs } from '../support/temp-store.ts';

// The limit of long work as the owner signs it at the route and says it in the talk, with the real policy and a Xinu Host
// beside it (L87, rules 5 and 15).

async function lab(t: TestContext) {
  const { mac, wire, meets } = hostBeside();
  const { p } = await changesStart(t, (h) => {
    wire(h);
    const planner = new Planner({ store: () => h.store });
    h.provide('planner', {
      plan: (run) => ({ ...planner.plan(run), stepLimit: 3 }),
      words: (r, id) => planner.words(r, id),
    });
  });
  const { ask, restart } = await meets(p);
  /** Signed and stored as the app does it. No two have the same time. `card`: whose button it was. */
  const signs = async (limit: string, dollars: number, o: { run?: string; card?: string } = {}) => {
    await p.clock.advance(1000);
    const ceilingMicro = Math.round(dollars * DOLLAR);
    return p.signedRoute(
      'POST /limits/raise',
      { kind: 'limit', limit, ...(o.run === undefined ? {} : { runId: o.run }), ceilingMicro },
      { beside: { ...(o.card === undefined ? {} : { card: o.card }) } },
    );
  };
  await signs('day', 100);
  await signs('month', 1000);
  const limitOf = (id: string): number => (p.read((r) => limitNow(r, `run:${id}`)) ?? NaN) / DOLLAR;
  const loosens = (id: string): unknown[] =>
    p
      .read((r) => r.prepare('SELECT loosens FROM rule_changes WHERE key = ? ORDER BY n').all([`run:${id}`]))
      .map((c) => c['loosens']);
  const cardOf = (id: string): { id: string; body: NoticeCard } => {
    const [card, ...more] = p
      .cards('notice')
      .filter((c) => c.state === 'open' && c.body['code'] === 'long_work_waits');
    assert.ok(card !== undefined && more.length === 0, `one card waits for ${id}`);
    return { id: card.id, body: card.body as unknown as NoticeCard };
  };
  const says = (w: AtWork, text: string): void => {
    p.say(w.run.threadId, text);
    w.ctx.commit((t) => void w.ctx.takeInputs(t));
  };
  /** Its first leg has cost so much, and it waits. */
  const atRest = async (dollars: number): Promise<AtWork> => {
    const w = await p.atWork();
    const outcome = legIn(w.ctx, { micro: dollars * DOLLAR });
    assert.ok(outcome !== null);
    await w.end(outcome);
    return w;
  };
  return { p, mac, ask, restart, signs, limitOf, loosens, cardOf, says, atRest };
}
/** The worker that takes a run up after this. */
const next = (x: Awaited<ReturnType<typeof lab>>, start: () => unknown): Promise<AtWork> =>
  atWork(x.p as unknown as EngineTest, start);

test('signed_limit.after_words: what is signed is compared with what counts, and that may be what was said', async (t) => {
  await t.test('a word from before the signature is older than it', async (t) => {
    const x = await lab(t);
    const w = await x.p.atWork();
    x.says(w, 'Take up to 4 dollars.');
    assert.equal(x.limitOf(w.run.id), 4);
    await x.signs('run', 9, { run: w.run.id });
    assert.equal(x.limitOf(w.run.id), 9);
    x.says(w, 'Take up to 2 dollars.');
    assert.equal(x.limitOf(w.run.id), 2);
  });
  await t.test('while Xinu Host is known to be silent nothing gives more', async (t) => {
    const x = await lab(t);
    const w = await x.p.atWork();
    const run = w.run.id;
    await x.signs('run', 9, { run });
    x.says(w, 'Take up to 2 dollars.');
    x.mac.down = true;
    // The first request finds that out.
    await x.signs('run', 1.5, { run }).catch(() => undefined);
    assert.equal(x.limitOf(run), 1.5, 'what gives less counts at once');
    x.says(w, 'Take up to 2 dollars.');
    for (const more of [8, 9.5])
      await assert.rejects(x.signs('run', more, { run }), codeIs('policy_blocked'));
    assert.equal(x.limitOf(run), 2);
    x.mac.down = false;
    await x.ask();
    assert.equal(x.limitOf(run), 2);
    await x.signs('run', 8, { run });
    assert.deepEqual([x.limitOf(run), x.loosens(run)], [8, [1, 0, 1]]);
  });
  await t.test('one that Xinu Host has not heard of lets no more happen than the word did', async (t) => {
    const x = await lab(t);
    const w = await x.p.atWork();
    const run = w.run.id;
    await x.signs('run', 9, { run });
    x.says(w, 'Take up to 2 dollars.');
    x.mac.down = true;
    await assert.rejects(x.signs('run', 8, { run }), codeIs('timeout'));
    assert.equal(x.limitOf(run), 2);
    x.mac.down = false;
    await x.ask();
    assert.deepEqual([x.limitOf(run), x.loosens(run)], [8, [1, 1]]);
  });
  await t.test('less than what was said counts at once, whatever was signed before that', async (t) => {
    const x = await lab(t);
    const w = await x.p.atWork();
    const run = w.run.id;
    x.mac.down = true;
    await x.signs('run', 2, { run }).catch(() => undefined);
    x.says(w, 'Take up to 8 dollars.');
    await x.signs('run', 7, { run }).catch(() => undefined);
    assert.equal(x.limitOf(run), 7);
  });
});

test('signed_limit.card: the button of a card only raises, whatever the figure on it was', async (t) => {
  const x = await lab(t);
  await x.signs('day', 3);
  const w = await x.atRest(2);
  const { id, body } = x.cardOf(w.run.id);
  assert.deepEqual(body.raise, { limit: 'day', ceilingMicro: 6 * DOLLAR });
  // All places are taken, and the owner gives more in the settings. Their other device still shows the button of before.
  const first = await x.p.atWork();
  for (let i = 1; i < 4; i++) await x.p.atWork();
  await x.signs('day', 10);
  const rows = (): number =>
    Number(x.p.read((r) => r.prepare('SELECT count(*) AS n FROM rule_changes').get())?.['n']);
  const before = rows();
  const answer = await x.signs('day', 6, { card: id });
  assert.deepEqual([answer['ceilingMicro'], answer['stands'], rows()], [10 * DOLLAR, true, before]);
  assert.equal(
    x.p.read((r) => ceilingOf(r, 'day')),
    10 * DOLLAR,
  );
  // In the settings the same figure is a new limit, and counts.
  await x.signs('day', 7);
  assert.equal(
    x.p.read((r) => ceilingOf(r, 'day')),
    7 * DOLLAR,
  );
  await assert.rejects(x.signs('day', 9, { card: 'crd_01JZ0000000000000000000000' }), codeIs('not_found'));
  // The next worker can start before the first one's end() has read its final state from the store.
  let ended: ReturnType<AtWork['end']> | undefined;
  const again = await next(x, () => (ended = first.end()));
  assert.equal((await ended)?.state, 'succeeded');
  assert.equal(again.run.id, w.run.id);
});

test('signed_limit.goes_on: one tap gives the money and the word that work without progress waits for', async (t) => {
  const x = await lab(t);
  const w = await x.p.atWork();
  const run = w.run.id;
  await x.signs('run', 1.5, { run });
  // The same checkpoint twice is no progress, and there is no money for a third stretch.
  legIn(w.ctx, { micro: 0.5 * DOLLAR, digest: 'same' });
  const outcome = legIn(w.ctx, { micro: 0.5 * DOLLAR, digest: 'same' });
  assert.ok(outcome !== null);
  await x.signs('run', 1.2, { run });
  await w.end(outcome);
  const { id, body } = x.cardOf(run);
  assert.match(body.text, /brought nothing new.* “Raise” gives it the money and lets it try again\.$/);
  const { raise } = body;
  assert.ok(raise !== undefined);
  const again = await next(x, () => x.signs('run', raise.ceilingMicro / DOLLAR, { run, card: id }));
  assert.deepEqual([again.run.id, x.limitOf(run)], [run, raise.ceilingMicro / DOLLAR]);
});

test('signed_limit.first_answer: a limit that was cut before 0139 is taken anew when Xinu Host answers', async (t) => {
  const x = await lab(t);
  await x.signs('run', 4);
  const w = await x.p.atWork({ words: 'Sort the archive.' });
  const run = w.run.id;
  x.mac.down = true;
  await next(x, () =>
    x.p.crash((db) =>
      db.prepare('UPDATE runs SET budget_micro = ?, limit_seq = NULL WHERE id = ?').run(DOLLAR, run),
    ),
  );
  const cut = () => x.p.read((r) => runsWhere(r, 'id = ?', [run])[0]);
  // The daemon asks at its start, and gets no answer.
  await x.ask();
  await rest();
  assert.deepEqual(
    [cut()?.budgetMicro, cut()?.limitSeq],
    [DOLLAR, undefined],
    'nobody can say yet that it was signed',
  );
  x.mac.down = false;
  await x.ask();
  await rest();
  assert.deepEqual([cut()?.budgetMicro, cut()?.limitSeq], [4 * DOLLAR, 0]);
});
