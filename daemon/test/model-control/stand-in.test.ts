import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Eyes } from '../pictures/support/eyes.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import {
  BEHIND,
  SECOND,
  SEES,
  cards,
  fails,
  fixed,
  lines,
  main,
  says,
  second,
  twoModels,
} from '../support/two-models.ts';

const HOUR_MS = 60 * 60_000;

async function picture(d: WholeDaemon, id: string, eyes: Eyes): Promise<string> {
  const file = new Uint8Array(eyes.picture({ text: 'PLAN', coverage: 3 }).bytes);
  const { sha256 } = await d.phone.call('POST', '/blobs', file);
  const about = { name: 'board.png', mediaType: 'image/png', size: file.length, inputKind: 'attached' };
  const { runId } = await d.phone.send(id, 'What is this?', {
    blocks: [
      { type: 'text', text: 'What is this?', inputKind: 'typed' },
      { type: 'attachment', blob: sha256 ?? '', ...about },
    ],
  });
  return d.settled(runId as string);
}

test('stand_in: a picture that the model of the talk cannot see is answered by one that can, with a line', async (t) => {
  const eyes = new Eyes();
  const turns = [says('other', 'A plan.'), says('fake')];
  const d = await twoModels(t, turns, [{ ...BEHIND, capabilities: SEES }], eyes);
  const id = await d.thread();
  assert.equal(await picture(d, id, eyes), 'succeeded', d.lines.slice(-4).join(''));
  assert.deepEqual(lines(d, id), ['second answers here, because main cannot see pictures.']);
  await d.ask(id, 'And now?');
  assert.equal(lines(d, id).length, 1);
  d.script.check();
});

test('stand_in: the model that was chosen for pictures answers to them, and was meant to', async (t) => {
  const eyes = new Eyes();
  const d = await twoModels(t, [says('other', 'A plan.')], [{ ...SECOND, capabilities: SEES }], eyes);
  const id = await d.thread();
  const vision = { role: 'vision', choice: fixed(second), keepPerBot: false };
  const { id: change = '', digest = '' } = await d.phone.change('POST', '/models/everyone/preview', vision);
  await d.phone.change('POST', '/models/everyone/apply', { id: change, digest });
  assert.equal(await picture(d, id, eyes), 'succeeded', d.lines.slice(-4).join(''));
  assert.deepEqual(lines(d, id), []);
  d.script.check();
});

test('stand_in: when the chosen one is back it answers again without a word, and the next time is told', async (t) => {
  const turns = [fails(), says('other'), says('fake'), says('fake'), fails(), says('other')];
  const d = await twoModels(t, turns, [BEHIND]);
  const id = await d.thread();
  await d.ask(id, 'One');
  assert.equal(lines(d, id).length, 1);
  d.later(HOUR_MS + 1);
  await d.ask(id, 'Two');
  await d.ask(id, 'Three');
  assert.equal(lines(d, id).length, 1, 'its return is no news');
  await d.ask(id, 'Four');
  assert.equal(lines(d, id).length, 2);
  d.script.check();
});

test('stand_in: of those that take turns either was meant, so nothing is said', async (t) => {
  const d = await twoModels(t, [fails(), says('other')]);
  const id = await d.thread();
  const choice = { refs: [main, second], mode: 'balanced', headroomPct: 20 };
  await d.phone.change('POST', '/models/choice', { role: 'talk', scope: 'thread', id, choice });
  assert.equal(await d.ask(id, 'Hello'), 'succeeded');
  assert.deepEqual(lines(d, id), []);
  d.script.check();
});

test('stand_in: a model chosen while it is out is told at once with who answers until it is back', async (t) => {
  const d = await twoModels(t, [fails(), says('other'), says('other')], [BEHIND]);
  const id = await d.thread();
  await d.ask(id, 'Hello');
  await d.ask(id, 'Use main for this talk');
  assert.match(
    lines(d, id).at(-1) ?? '',
    /^This talk uses main from now on\. For now it is second, because main cannot take more now\. main is back /,
  );
  await d.ask(id, 'Go on');
  d.script.check();
});

test('stand_in: for writing to other people nobody stands in, and the owner is asked who may', async (t) => {
  const d = await twoModels(t, [fails(), says('other')], [BEHIND]);
  const id = await d.thread();
  await d.ask(id, 'Hello');
  const choice = d.host.port('modelChoice');
  const where = { bot: 'primary', space: 'personal', threadId: id };
  const before = choice.resolve('write_out', where);
  assert.deepEqual([before.outcome, before.chain.map((r) => r.model)], ['exhausted', ['main']]);

  const [run] = d.rows('SELECT id FROM runs WHERE thread_id = ?', id);
  const cardId = d.store.tx((tx) =>
    choice.askForWriting(tx, { threadId: id, runId: String(run?.['id']), bot: 'primary', space: 'personal' }),
  );
  const [card] = cards(d, 'model_picker', id);
  assert.match(card?.body['title'] as string, /Which model may write this instead\?$/);
  assert.deepEqual(
    (card?.body['options'] as { label: string }[]).map((o) => o.label),
    ['second'],
  );
  await d.phone.answer(cardId, { action: 'set', ref: second });
  const after = choice.resolve('write_out', where);
  assert.deepEqual([after.outcome, after.now?.model], ['ok', 'second']);
  const talk = choice.resolve('talk', where);
  assert.equal(talk.chosen[0]?.model, 'main', 'it was for writing only');
});

test('stand_in: nobody may see a talk that no entry of its space allows', async (t) => {
  const d = await twoModels(t, []);
  const id = await d.thread();
  await assert.rejects(
    d.phone.change('POST', '/models/choice', {
      ...{ role: 'talk', scope: 'space', id: 'work', choice: fixed(second) },
    }),
    /provider_not_allowed/,
  );
  assert.equal(d.rows('SELECT 1 FROM model_choices WHERE scope_id = ?', id).length, 0);
});
