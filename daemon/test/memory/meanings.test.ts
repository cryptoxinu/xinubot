import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLogger } from '../../src/log.ts';
import { Meanings } from '../../src/memory/embed/meanings.ts';
import { OneQuestion } from '../../src/memory/embed/one-question.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { rest } from '../support/engine-start.ts';
import { FakeEmbedder } from '../support/memory-lab.ts';

const signal = new AbortController().signal;
const VET = 'Takes the dog to the vet.';
const HEAT = 'Keeps the boiler running.';

function lab() {
  const clock = new FakeClock();
  const embedder = new FakeEmbedder();
  const lines: string[] = [];
  const question = new OneQuestion({ clock, embedder: () => embedder });
  const log = createLogger({ write: (l) => lines.push(l), clock, redactor: new PatternRedactor() });
  const m = new Meanings({ clock, log: () => log, embedder: () => embedder, question });
  /** Whatever waits for a quiet moment has had it. */
  const quiet = async (): Promise<void> => {
    for (let i = 0; i < 4; i++) {
      await rest();
      await clock.advance(2_000);
    }
    await rest();
  };
  return { clock, embedder, question, m, quiet, lines };
}

test('meanings: what a skill says is made behind the question, and only the question is made at it', async () => {
  const { embedder, m, quiet } = lab();
  m.know([VET, HEAT], { soon: false, talk: [] });
  assert.equal(embedder.woken, 0, 'a start wakes nothing');
  assert.equal(await m.near('the animal is ill', [VET, HEAT], signal), null, 'asleep');
  m.woken();
  await quiet();
  assert.deepEqual([...embedder.asked].sort(), [HEAT, VET]);
  embedder.asked = [];
  const near = await m.near('biscuit is an animal', [VET, HEAT], signal);
  assert.deepEqual(embedder.asked, ['biscuit is an animal']);
  assert.ok((near?.[0] ?? 0) > (near?.[1] ?? 1), JSON.stringify(near));
  assert.ok(near?.every((n) => n !== null && n >= 0 && n <= 1));
});

test('meanings: what all talk has in common counts for nothing, and before all of it is known nothing is said', async () => {
  const { m, quiet } = lab();
  const talk = ['garden winter biscuit', 'garden winter weather'];
  const other = 'garden winter dog';
  const ask = async (): Promise<number[] | null> =>
    (await m.near('garden winter boiler', [other, HEAT], signal))?.map((n) => n ?? -1) ?? null;
  m.know([other, HEAT], { soon: false, talk: [] });
  m.woken();
  await quiet();
  const [before = 0, heatBefore = 1] = (await ask()) ?? [];
  assert.ok(before > heatBefore, 'they share most of their words');

  m.know([...talk, other, HEAT], { soon: false, talk });
  assert.equal(await ask(), null, 'the middle is not known yet');
  await quiet();
  const [now = 1, heat = 0] = (await ask()) ?? [];
  assert.ok(now >= 0 && now < before / 2, `${now} of ${before}`);
  assert.ok(heat > now, 'what is left tells them apart');
});

test('meanings: a text that is new to it is not made at the question, and is there for the next one', async () => {
  const { embedder, m, quiet } = lab();
  m.know([VET], { soon: false, talk: [] });
  m.woken();
  await quiet();
  embedder.asked = [];
  const first = await m.near('the boiler is cold', [VET, HEAT], signal);
  assert.equal(first?.[1], null);
  assert.deepEqual(embedder.asked, ['the boiler is cold']);
  await quiet();
  assert.ok(embedder.asked.includes(HEAT));
  assert.ok((await m.near('the boiler is cold', [VET, HEAT], signal))?.[1] !== null);
});

test('meanings: a saved skill wakes the model, once, and what no skill says any more is forgotten', async () => {
  const { embedder, m, quiet } = lab();
  m.know([VET], { soon: false, talk: [] });
  m.know([VET, HEAT], { soon: true, talk: [] });
  assert.equal(embedder.woken, 1);
  m.woken();
  await quiet();
  m.know([VET, HEAT], { soon: true, talk: [] });
  assert.equal(embedder.woken, 1, 'nothing is missing');
  m.know([VET], { soon: true, talk: [] });
  assert.equal(m.size, 1);
});

test('meanings: a question stops what is being made, and that goes on when it is quiet', async () => {
  const { clock, embedder, m, quiet } = lab();
  const stopped: string[][] = [];
  const answer = embedder.answer;
  embedder.answer = (texts, s) =>
    new Promise((_, no) => {
      s.addEventListener('abort', () => {
        stopped.push(texts);
        no(new Error('stopped'));
      });
    });
  m.know([VET], { soon: false, talk: [] });
  m.woken();
  await rest();
  await clock.advance(2_000);
  await rest();
  m.asked();
  await rest();
  assert.equal(stopped.length, 1);
  embedder.answer = answer;
  embedder.asked = [];
  await clock.advance(1_000);
  assert.equal(embedder.asked.length, 0, 'not yet');
  await quiet();
  assert.ok(embedder.asked.includes(VET));
});

test('meanings: one text that the model refuses keeps nothing else out, and a model that fails ends nothing', async () => {
  const { embedder, m, quiet, lines } = lab();
  const answer = embedder.answer;
  embedder.answer = (texts, s) =>
    texts.includes(HEAT) ? Promise.reject(new Error('refused')) : answer(texts, s);
  m.know([HEAT, VET], { soon: false, talk: [] });
  m.woken();
  await quiet();
  const near = await m.near('my dog', [HEAT, VET], signal);
  assert.equal(near?.[0], null);
  assert.ok(typeof near?.[1] === 'number');
  assert.doesNotMatch(lines.join(''), /boiler/, 'the log holds no words of a skill');
  embedder.answer = () => Promise.reject(new Error('gone'));
  assert.equal(await m.near('another dog', [HEAT, VET], signal), null);
  m.slept();
  assert.equal(await m.near('my dog', [HEAT, VET], signal), null, 'asleep again');
});

test('meanings: the question that memory asks too is made once', async () => {
  const { clock, embedder, question } = lab();
  await Promise.all([question.embed(['my dog'], signal), question.embed(['my dog'], signal)]);
  assert.deepEqual(embedder.asked, ['my dog']);
  await question.embed(['my cat'], signal);
  await question.embed(['my dog'], signal);
  assert.deepEqual(embedder.asked, ['my dog', 'my cat', 'my dog'], 'only the last one is held');
  embedder.answer = () => Promise.reject(new Error('gone'));
  await assert.rejects(question.embed(['a bird'], signal));
  embedder.answer = (texts) => Promise.resolve(texts.map((x) => embedder.of(x)));
  await question.embed(['a bird'], signal);
  await clock.advance(60_000);
  embedder.asked = [];
  await question.embed(['a bird'], signal);
  assert.deepEqual(embedder.asked, ['a bird'], 'held for the turn alone');
  let stopped = false;
  embedder.answer = (_, s) => new Promise(() => s.addEventListener('abort', () => void (stopped = true)));
  void question.embed(['a fish'], signal);
  await clock.advance(1_000);
  embedder.answer = (texts) => Promise.resolve(texts.map((x) => embedder.of(x)));
  assert.equal((await question.embed(['a fish'], signal)).length, 1, 'one that hangs is not handed on');
  assert.ok(stopped);
});
