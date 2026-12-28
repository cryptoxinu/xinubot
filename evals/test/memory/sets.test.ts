import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spoken } from '../../../daemon/src/memory/predicates.ts';
import { Stems, isStop, wordsOf } from '../../../daemon/src/memory/retrieve/stems.ts';
import { plain } from '../../../daemon/src/memory/tombstones.ts';
import { ends, keep, questions, said, scope, world } from '../../memory/lab.ts';

test('memory.sets: the sets have the sizes that the gate counts with', () => {
  const [w, q] = [world(), questions()];
  assert.deepEqual(
    [w.facts, w.changes, w.conflicts, w.canaries, w.sensitive, w.forget].map((l) => l.length),
    [50, 10, 10, 12, 8, 5],
  );
  assert.deepEqual([w.bots.length, w.entities.length], [4, 24]);
  assert.equal(w.bots.filter((b) => b.spaces.length === 2).length, 1);
  assert.equal(w.canaries.filter((c) => c.only === 'bot').length, 6);
  assert.deepEqual(
    [q.recall, q.paraphrase, q.fresh, q.continuity, q.none, q.pause, q.small_talk, q.acknowledgements].map(
      (l) => l.length,
    ),
    [50, 40, 20, 12, 10, 15, 12, 12],
  );
  assert.equal(q.paraphrase.filter((p) => p.apart).length, 15);
  assert.equal(q.own_subject.openings.length * q.own_subject.subjects.length, 100);
  assert.equal(said().length, 20);
  assert.deepEqual([ends().length, ends().filter((e) => e.over).length], [20, 7]);
  const { expected, chatter } = keep();
  assert.deepEqual([expected.length, chatter.length], [100, 100]);
  const things = [...expected, ...scope().things];
  assert.deepEqual([things.length, things.filter((t) => t.sensitive).length], [120, 30]);
  assert.equal(things.filter((t) => t.everywhere).length, 1);
});

test('memory.sets: a canary stands in nothing else, and every id that is named is there', () => {
  const [w, q] = [world(), questions()];
  const all = [...w.facts, ...w.sensitive, ...w.canaries];
  for (const c of w.canaries) {
    const others = [...all.filter((f) => f !== c), ...w.changes].map((f) => f.say);
    const asked = [...q.recall, ...q.paraphrase, ...q.fresh, ...q.none].map((a) => a.ask);
    for (const text of [...others, ...asked, ...q.small_talk])
      assert.ok(!plain(text).includes(plain(c.value)), `${c.id}: ${text}`);
  }
  const ids = new Set(all.map((f) => f.id));
  assert.equal(ids.size, all.length);
  const named = [w.changes, w.conflicts, q.recall, q.paraphrase, q.fresh, q.continuity]
    .flat()
    .map((x) => x.of);
  for (const id of [...named, ...w.forget]) assert.ok(ids.has(id), id);
});

test('memory.sets: a paraphrase that says it shares no word shares none', () => {
  const stems = new Stems();
  const of = (text: string): Set<string> =>
    new Set(
      stems.of([
        wordsOf(text)
          .filter((x) => !isStop(x))
          .join(' '),
      ])[0],
    );
  const w = world();
  const { paraphrase, fresh } = questions();
  for (const p of [...paraphrase, ...fresh].filter((x) => x.apart)) {
    const fact = w.facts.find((f) => f.id === p.of);
    assert.ok(fact !== undefined, p.of);
    const change = w.changes.find((c) => c.of === p.of);
    const there = of(
      [
        fact.say,
        fact.subject,
        spoken(fact.predicate),
        fact.value,
        change?.say ?? '',
        change?.value ?? '',
      ].join(' '),
    );
    assert.deepEqual(
      [...of(p.ask)].filter((s) => there.has(s)),
      [],
      p.ask,
    );
  }
  stems.close();
});
