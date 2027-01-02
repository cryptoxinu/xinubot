import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contradicts, plain } from '../../memory-bakeoff/context/check.ts';
import { fixed, memories, play } from '../../memory-bakeoff/context/engine.ts';
import { carryOut, type Part } from '../../memory-bakeoff/context/fit.ts';
import { judge } from '../../memory-bakeoff/context/judge.ts';
import { overNetwork } from '../../memory-bakeoff/context/model.ts';
import { FACTS, WRITER, type ModelFacts } from '../../memory-bakeoff/context/models.ts';
import { limits } from '../../memory-bakeoff/context/rule.ts';
import { buildStory } from '../../memory-bakeoff/context/story.ts';

const middle = FACTS[1] as ModelFacts;

test('bakeoff.rule: limits fit the window, stand in order and never rise when a model gets worse', () => {
  for (const m of FACTS) {
    const l = limits(m, WRITER, { ratio: 1 });
    assert.ok(l.hard <= m.window && l.within <= l.hard && l.between <= l.within, m.name);
    if (m.dear !== undefined) assert.ok(l.within < m.dear.above, m.name);
    assert.ok(limits(m, WRITER).hard < l.hard, 'an unknown ratio keeps more free');
    assert.ok(limits({ ...m, window: m.window / 4 }, WRITER, { ratio: 1 }).within <= l.within);
    assert.ok(limits(m, WRITER, { ratio: 1, refusedAt: 30_000 }).hard < 30_000);
  }
});

test('bakeoff.story: a planted value occurs in no other statement and never in a question', () => {
  const s = buildStory({ weeks: 8, seed: 3 });
  assert.deepEqual(buildStory({ weeks: 8, seed: 3 }), s);
  const said = new Map<string, string>();
  for (const t of s) {
    for (const p of [...t.planted, ...(t.said === undefined ? [] : [t.said])]) {
      assert.ok(!said.has(p.value), p.value);
      said.set(p.value, p.key);
    }
    if (t.probe !== undefined) {
      assert.ok(!t.text.includes(t.probe.value));
      for (const o of t.probe.old) assert.ok(!t.text.includes(o));
    }
  }
});

test('bakeoff.play: a perfect writer and no compaction keep a thread whole; no memory at all does not', () => {
  const story = buildStory({ weeks: 4, seed: 4 });
  const base = { name: '', limits: fixed, register: false, caught: 0 };
  const same = (writer: number): number => {
    const o = play(story, () => middle, WRITER, { ...base, writer }).outcomes.filter(
      (x) => x.probe.where === 'same thread',
    );
    return o.filter((x) => x.front).length / o.length;
  };
  assert.ok(same(1) > 0.9);
  assert.ok(same(0) < 0.5);
  assert.equal(
    memories(story, 'code', 'own').length,
    story.flatMap((t) => t.planted).filter((p) => p.flagged).length,
  );
});

test('bakeoff.fit: whatever comes, a request fits or goes to a model that takes it', () => {
  const part = (id: string, kind: Part['kind'], tokens: number, live = false): Part => ({
    id,
    kind,
    tokens,
    live,
  });
  const prefix = part('p', 'prefix', 6_600);
  for (const m of FACTS)
    for (const real of [1, 1.5, 3])
      for (const parts of [
        [part('r', 'result', 2_000_000, true)],
        Array.from({ length: 40 }, (_, k) => part(`t${k}`, 'turn', 9_000)),
        Array.from({ length: 60 }, (_, k) => part(`i${k}`, 'picture', 1_600)),
        [part('in', 'input', 700_000, true)],
      ]) {
        const r = carryOut([prefix, ...parts], m, WRITER, real);
        assert.ok(r.requests <= 4);
        if (!r.sent) assert.equal(r.steps.at(-1), 'other_model', `${m.name} ${real}`);
      }
});

test('bakeoff.check: an old value is caught in other spellings, history is not', () => {
  const c = [
    { subject: 'Greta Lindqvist', names: ['Greta'], old: '3 October', now: '9 November', since: '' },
  ];
  assert.equal(plain('on 2026-10-03'), plain('on October 3rd'));
  assert.equal(contradicts('Greta comes on October 3rd.', c).length, 1);
  assert.equal(contradicts('Greta was down for 3 October before, now it is 9 November.', c).length, 0);
  assert.equal(contradicts('Omar comes on 3 October.', c).length, 0);
});

test('bakeoff.judge: used, old, asked again, unknown', () => {
  const p = { value: 'Fenrizu', old: ['Bakoten'] };
  assert.equal(judge('We took Fenrizu, not Bakoten.', p), 'used');
  assert.equal(judge('We took Bakoten.', p), 'old value');
  assert.equal(judge('Which supplier did you mean?', p), 'asked again');
  assert.equal(judge('The notes do not say; I do not know.', p), 'said unknown');
  assert.equal(judge('Done.', p), 'invented or silent');
});

test('bakeoff.model: a paid call stops at the cap and counts what was used', async () => {
  let calls = 0;
  const reply = (): Promise<Response> => {
    calls++;
    return Promise.resolve(
      Response.json({
        choices: [{ message: { content: 'yes' } }],
        usage: { prompt_tokens: 1000, completion_tokens: 10 },
      }),
    );
  };
  const m = overNetwork(
    { url: 'http://127.0.0.1:9', model: 'x', key: 'k', input: 1000, output: 1000, cap: 2 },
    reply,
  );
  assert.equal(await m.ask('a', 'b', 10), 'yes');
  assert.equal(m.spent(), 1.01);
  await assert.rejects(m.ask('a', 'b'.repeat(3000), 10), /cap/);
  assert.equal(calls, 1);
});

test('bakeoff.model: a price or a cap that is no number of dollars is refused before the first call', () => {
  const good = { url: 'http://127.0.0.1:9', model: 'x', key: 'k', input: 10, output: 50, cap: 2 };
  const none = (): Promise<Response> => assert.fail('nothing is called');
  for (const field of ['cap', 'input', 'output'])
    for (const n of [NaN, -1, Infinity])
      assert.throws(() => overNetwork({ ...good, [field]: n }, none), new RegExp(`^Error: ${field} has`));
});

test('bakeoff.model: an answer that does not say what it used counts as the most it can have cost', async () => {
  const usages = [
    undefined,
    null,
    {},
    { completion_tokens: 3 },
    { prompt_tokens: null, completion_tokens: 3 },
  ];
  for (const usage of usages) {
    let calls = 0;
    const reply = (): Promise<Response> => {
      calls++;
      return Promise.resolve(Response.json({ choices: [{ message: { content: 'yes' } }], usage }));
    };
    const m = overNetwork(
      { url: 'http://127.0.0.1:9', model: 'x', key: 'k', input: 0, output: 1000, cap: 0.015 },
      reply,
    );
    await m.ask('a', 'b', 10);
    assert.equal(m.spent(), 0.01, `usage: ${JSON.stringify(usage)}`);
    await assert.rejects(m.ask('a', 'b', 10), /cap/);
    assert.equal(calls, 1);
  }
});
