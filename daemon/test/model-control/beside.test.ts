import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { standInsOf } from '../../src/model-control/stand-in.ts';
import { filler } from '../support/loop-lab.ts';
import { goesOnAfter, sends, waitsForModel } from '../support/model-away.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { BEHIND, SECOND, fails, lines, main, says, second, twoModels } from '../support/two-models.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const NOTES = '## Goal\n- 2027-01-15 08:00: buy the blue lamp';
const kept = (d: WholeDaemon): JsonObject[] =>
  d
    .rows('SELECT stand_ins FROM runs WHERE stand_ins IS NOT NULL ORDER BY id')
    .flatMap((r) => JSON.parse(String(r['stand_ins'])) as JsonObject[]);
/** Four long messages, so that the next one makes the talk shorter first. */
async function longTalk(d: WholeDaemon): Promise<string> {
  const id = await d.thread();
  for (let n = 1; n <= 4; n++) await d.ask(id, `word ${n}: ${filler(9_500, `q${n}`)}`);
  return id;
}
/** Before a talk is made shorter, its bot is asked for notes of its own. */
const noNotes = (provider: 'fake' | 'other'): Turn => says(provider, 'Nothing.');
const four = Array.from({ length: 4 }, () => says('fake'));

test('beside: a page that names who stood in leaves out the other notes of the run', () => {
  const [ref, wanted] = [
    { provider: 'other', model: 'second' },
    { provider: 'fake', model: 'main' },
  ];
  const one = { role: 'primary', ref, wanted, at: 1 };
  const row = [{ declined: 'provider', ref, at: 1 }, one, { harm: true, step: 'stp_1', at: 2 }];
  assert.deepEqual(standInsOf({ stand_ins: JSON.stringify(row) }), [one]);
  assert.deepEqual(standInsOf({ stand_ins: null }), []);
});

test('beside: who worked in the background in the place of another is told once, with the next answer', async (t) => {
  const d = await twoModels(
    t,
    [
      ...[...four, fails({ code: 'provider_quota' }, 'other'), noNotes('fake'), says('fake', NOTES)],
      ...[says('fake'), says('fake')],
    ],
    [BEHIND],
  );
  const id = await longTalk(d);
  assert.deepEqual(lines(d, id), []);
  assert.equal(await d.ask(id, filler(4_000, 'last')), 'succeeded', d.lines.slice(-4).join(''));
  assert.equal(lines(d, id).length, 1);
  assert.match(
    lines(d, id)[0] ?? '',
    /^main did the background work here, because second has reached its limit\. It is back .+\.$/,
  );
  await d.ask(id, 'And now?');
  assert.equal(lines(d, id).length, 1);
  const [one, ...more] = kept(d);
  assert.deepEqual(more, []);
  assert.deepEqual([one?.['role'], one?.['told']], ['background', true]);
  d.script.check();
});

test('beside: when the same model is out for the talk and for the work beside it, one line tells both', async (t) => {
  const d = await twoModels(
    t,
    [...four, fails({ code: 'provider_quota' }), noNotes('other'), says('other', NOTES), says('other')],
    [{ ...SECOND, role: 'primary' }],
  );
  const id = await longTalk(d);
  assert.equal(await d.ask(id, filler(4_000, 'last')), 'succeeded', d.lines.slice(-4).join(''));
  assert.equal(lines(d, id).length, 1);
  assert.match(lines(d, id)[0] ?? '', /^second answers here, because main has reached its limit\./);
  assert.equal(kept(d)[0]?.['told'], true);
  d.script.check();
});

test('beside: when the answer has to wait after it, the one that comes later tells it', async (t) => {
  const d = await twoModels(
    t,
    [
      ...four,
      ...[fails({ code: 'provider_quota' }, 'other'), noNotes('fake'), says('fake', NOTES)],
      ...[fails({ code: 'provider_capacity', retryAfterMs: HOUR_MS }), says('fake')],
    ],
    [BEHIND],
  );
  const id = await longTalk(d);
  const run = await sends(d, id, filler(4_000, 'last'));
  // The notice names the one that is back first: `second` rests for a quarter of an hour, and `main` for an hour.
  await waitsForModel(d, run, /The credit at the provider is used up\. This goes on by itself/);
  assert.deepEqual(lines(d, id), []);
  assert.equal(kept(d)[0]?.['told'], false);
  await goesOnAfter(d, run, HOUR_MS + MINUTE_MS);
  assert.equal(lines(d, id).length, 1);
  assert.match(lines(d, id)[0] ?? '', /^main did the background work here, because second /);
  assert.equal(kept(d)[0]?.['told'], true);
  d.script.check();
});

test('beside: a run that nobody watches keeps in its row who stood in, and no card is made', async (t) => {
  const d = await twoModels(t, [fails({ code: 'provider_quota' }), says('other')], [BEHIND]);
  const id = await d.thread();
  const runId = `run_${'9'.padStart(26, '0')}`;
  d.store.tx((tx) => {
    tx.prepare(
      `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
         spent_micro, generation, created_at)
       VALUES (?1, ?1, ?2, 'primary', 'personal', 'automation', 'ask', 0, 'queued', '', 'native', 1000000, 0, 0, ?3)`,
    ).run([runId, id, d.host.clock.now()]);
    tx.append({ type: 'run.state', threadId: id, payload: { runId, state: 'queued' } });
  });
  assert.match(await d.settled(runId), /^(?:succeeded|nothing_to_do)$/, d.lines.slice(-6).join(''));
  assert.deepEqual(lines(d, id), []);
  const [one, ...more] = kept(d);
  assert.deepEqual(more, []);
  const { role, ref, wanted, why, told } = one ?? {};
  assert.deepEqual(
    [role, (ref as JsonObject)['model'], (wanted as JsonObject)['model']],
    ['talk', second.model, main.model],
  );
  assert.equal((why as JsonObject)['why'], 'quota');
  assert.equal(typeof (why as JsonObject)['until'], 'number');
  assert.equal(told, undefined, 'the scheduler shows it');
  d.script.check();
});
