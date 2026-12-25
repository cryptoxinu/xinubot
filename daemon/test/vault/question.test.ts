import assert from 'node:assert/strict';
import { test } from 'node:test';
import { anotherAnswer, asksForSecret, isBareAnswer, mayBeTheSecret } from '../../src/vault/question.ts';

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
    "What is your mother's maiden name?",
    'What was the name of your first pet?',
    'Netflix wants you to log in again. What should I enter?',
    'Das Portal fragt nach dem Passwort. Was soll ich eingeben?',
    'What are the last four of the card?',
    'What is the key to the safe?',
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
    'Do you have the PIN?',
    'I saved the wifi password. What should I put in the calendar for Monday?',
    // R-551
    'What is your customer number?',
    'Wie ist die Kundennummer?',
    '¿Cuál es tu número de cliente?',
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
  assert.deepEqual(anotherAnswer('1204', [bot('Which room?')]), { isNone: true });
  assert.equal(anotherAnswer('1204', [bot('What is the room code?')]), null);
  assert.equal(anotherAnswer('1204', [{ text: 'the door code' }]), null);
});

test('intake.question: to a yes or no about a secret anything but a yes or no may be the secret (LC-32)', () => {
  for (const [q, ...answers] of [
    ['Do you have the PIN?', 'tangerine', '4471', 'yes, 4471', 'yes its tangerine', 'marmaladejar7'],
    ['Do you know the alarm code?', '4471', 'yeah 44 71'],
    ['Is the password still the same?', 'tangerine'],
    ['Did you set a new password?', 'yes, marmalade jar'],
    ['Hast du die PIN?', 'ja, 4471', 'Mandarine'],
    ['¿Tienes la contraseña?', 'sí, mandarina'],
    ['Est-ce que tu as le mot de passe ?', 'mandarine'],
  ] as const)
    for (const text of answers) {
      assert.equal(mayBeTheSecret(text, [bot(q)]), true, `${q} ${text}`);
      assert.equal(anotherAnswer(text, [bot(q)]), null, `${q} ${text}`);
    }
  for (const [q, ...answers] of [
    ['Do you have the PIN?', 'yes', 'No.', 'yes please', 'no, sorry', 'not yet', 'I will look it up later'],
    [
      'Do you want me to change the door code?',
      'yes, change it',
      'go ahead',
      'yes and tell Orla about it as well',
    ],
    ['Do you mean the front or the back door code?', 'front', 'the back one'],
    ['Hast du die PIN?', 'ja', 'nein, noch nicht'],
  ] as const)
    for (const text of answers) assert.equal(mayBeTheSecret(text, [bot(q)]), false, `${q} ${text}`);
  // Nobody has to read a plain yes or no, whatever the question names.
  for (const text of ['yes', 'No.', 'ja', 'sí', 'ok'])
    assert.deepEqual(anotherAnswer(text, [bot('Do you have the PIN?')]), { isNone: true }, text);
});

test('intake.question: when a secret is named and something else is asked, the reader looks at the answer (LC-32)', () => {
  for (const q of [
    'Where is the code printed?',
    'How many digits does the PIN have?',
    'When did you last change the password?',
    'What do you use for Netflix?',
  ]) {
    assert.deepEqual(anotherAnswer('4471', [bot(q)]), { isNone: false }, q);
    assert.equal(mayBeTheSecret('4471', [bot(q)]), false, q);
  }
  for (const q of [
    'Which size?',
    'Should I cancel Netflix?',
    'Which door do you mean?',
    'What is the postal code?',
    'What is your customer number?',
  ])
    assert.deepEqual(anotherAnswer('4471', [bot(q)]), { isNone: true }, q);
});
