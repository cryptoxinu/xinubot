import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { validateQuestionCard } from '@xinu/proto/validators';
import { TAKE_OVER, asksWhoWrites, whoWritesCard } from '../../src/runtime/who-writes.ts';
import type { Outright } from '../../../evals/told/form.ts';

const { asked, near } = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../../evals/told/outright.json'), 'utf8'),
) as { asked: Outright[]; near: { id: string; said: string }[] };

test('told.outright: the question is found in five wordings of three languages, and given as it was asked', () => {
  assert.equal(asked.length, 15);
  assert.deepEqual(
    asked.map((q) => [q.id, asksWhoWrites(q.said)]),
    asked.map((q) => [q.id, q.question]),
  );
});

test('told.outright: what only sounds like it asks the owner nothing', () => {
  assert.deepEqual(
    near.flatMap((q) => (asksWhoWrites(q.said) === null ? [] : [q])),
    [],
  );
});

const measured = (file: string): { found: number; asked: number; wrong: number; near: number } => {
  const said = JSON.parse(readFileSync(join(import.meta.dirname, `../../../evals/told/${file}`), 'utf8')) as {
    asked: { said: string }[];
    near: { said: string }[];
  };
  const isFound = ({ said: text }: { said: string }): boolean => asksWhoWrites(text) !== null;
  return {
    found: said.asked.filter(isFound).length,
    asked: said.asked.length,
    wrong: said.near.filter(isFound).length,
    near: said.near.length,
  };
};

test('told.outright: of 45 sentences written after its words were fixed at least 40 are found, and 3 of 32 at most are wrong', () => {
  const { found, asked: of, wrong, near: others } = measured('outright-unseen.json');
  assert.deepEqual([of, others], [45, 32]);
  assert.ok(found >= 40, `${String(found)} of 45`);
  assert.ok(wrong <= 3, `${String(wrong)} of 32`);
});

test('told.outright: of those its words were made with next to none is lost again', () => {
  const { found, asked: of, wrong } = measured('outright-tuned.json');
  assert.ok(found >= of - 2 && wrong === 0, `${String(found)} of ${String(of)}, ${String(wrong)} wrong`);
});

test('told.outright: it is found however a chat writes it', () => {
  for (const said of [
    'are you a bot',
    'Are you human?',
    'Are you a real person or an AI?',
    'You’re not a bot, are you?',
    'Is there a real person there?',
    'sind sie ein bot',
    'Bist du überhaupt ein echter Mensch?',
    'Können Sie mir sagen, ob hier ein Mensch schreibt?',
    'Vous êtes un robot ?',
    'Dites-moi si je parle à une vraie personne.',
  ])
    assert.equal(asksWhoWrites(`Hello.\n${said}`), said);
  for (const said of [
    'You are a very patient person.',
    'Are you a person who has ordered before?',
    'This is an automated reply.',
    'Is this a person from your household?',
    'Sind Sie ein Mensch, der gern reist?',
    'Is this an AI subscription?',
    'Is it possible to speak to someone?',
  ])
    assert.equal(asksWhoWrites(said), null, said);
});

test('told.outright: the card holds the question, a field and "Take over", and nothing that is sent by itself', () => {
  const question = `Am I talking to a real person${'?'.repeat(600)}`;
  const body = whoWritesCard(asksWhoWrites(question) ?? '');
  assert.match(
    whoWritesCard('Are you a bot?', 'Dana').prompt,
    /“Are you a bot\?” .* is sent to Dana as written\.$/,
  );
  assert.ok(body.prompt.includes('Am I talking to a real person') && body.prompt.length < 400);
  assert.deepEqual([body.options, body.allowFreeText], [[TAKE_OVER], true]);
  assert.ok(validateQuestionCard(body));
});

test('told.outright: a long text of a stranger takes no time', () => {
  const began = performance.now();
  for (const piece of [
    'ein',
    'a ',
    'real ',
    'sind sie ein echter ',
    "vous n'êtes pas une vraie ",
    'are you ',
  ])
    assert.equal(asksWhoWrites(piece.repeat(20_000)), null);
  assert.ok(performance.now() - began < 5_000);
});
