import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asksForSecret, isAnotherAnswer, isBareAnswer } from '../../src/vault/question.ts';

const bot = (text: string) => ({ isBot: true as const, text });

test('intake.question: only a question that asks for the value of a secret asks for one', () => {
  for (const q of [
    'What is the door code?',
    'What is the password for the library?',
    'It asks for a passphrase. Which one is it?',
    'I need the passphrase to go on. What is it?',
    'Which PIN do you use there?',
    'What are the digits?',
    'Can you give me the code?',
    'What should the new password be?',
    'Please send me the login. I will wait.',
    'The PIN?',
    'Got it. And the code for the back door?',
    'What is the last four digits of the card number?',
    'Wie lautet das Passwort?',
    'Und der Türcode?',
    '¿Cuál es la clave?',
    'Quel est le mot de passe ?',
    'The club wants your password. What is it?',
    'Was ist das Passwort für den Drucker?',
    'Which password should I save for the guest network?',
    'What do you say when the alarm company calls?',
  ])
    assert.equal(asksForSecret([bot(q)]), true, q);
  for (const q of [
    'Which size?',
    'For what time?',
    'How many people?',
    'Should I save the password?',
    'Do you want me to change the door code?',
    'When did you last change the password?',
    'What should I call the new login?',
    'Which door code do you mean, front or back?',
    'What is the postal code?',
    'Where is the code printed?',
    'How many digits does the PIN have?',
    'I saved the door code. What time is dinner?',
    'What is the password for?',
    'Which room?',
    'What is the tracking number?',
    'Was the login page slow?',
    'Wie viele Gäste?',
    '¿A qué hora?',
    'Soll ich das Passwort speichern?',
    'What do you say to pizza?',
  ])
    assert.equal(asksForSecret([bot(q)]), false, q);
  // Two words that point back mean what was said before them.
  assert.equal(asksForSecret([{ text: 'the code for the shed changed' }, bot('To what?')]), true);
  assert.equal(
    asksForSecret([{ text: 'whats the wifi at the cabin' }, bot('I do not know. What is it?')]),
    true,
  );
  assert.equal(asksForSecret([{ text: 'move dinner' }, bot('To what?')]), false);
  for (const none of [[], [{ text: 'the shed code changed' }], [bot('Saved.')]])
    assert.equal(asksForSecret(none), null);
});

test('intake.question: a short number or a plain word is a bare answer, and what was made to be a secret is none', () => {
  for (const text of [
    '44',
    '19 30',
    '7:30',
    '1204',
    'marigold',
    'Kim',
    'the blue one',
    'four people',
    '12.5.',
  ])
    assert.equal(isBareAnswer(text), true, text);
  for (const text of [
    'Trout77!x',
    'the pin is 4471',
    'front, the code is 4471',
    '4111 1111 1111 1111',
    'marmaladejar7',
    'one two three four five',
  ])
    assert.equal(isBareAnswer(text), false, text);
  assert.equal(isAnotherAnswer('1204', [bot('Which room?')]), true);
  assert.equal(isAnotherAnswer('1204', [bot('What is the room code?')]), false);
  assert.equal(isAnotherAnswer('1204', [{ text: 'the door code' }]), false);
});
