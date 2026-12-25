import type { JsonObject } from '@xinu/proto';

/*
 * What a message can say about a password for point.me, with `V` in the place of the value: words of other people that
 * the owner passes on, and the owner's own. Both were written after the reader of them was finished (TK-28).
 */

const typed = (text: string): JsonObject => ({ type: 'text', text, inputKind: 'typed' });
const pasted = (text: string): JsonObject => ({ type: 'text', text, inputKind: 'pasted' });
/** The value alone was pasted into what was typed. */
const copied = (text: string): JsonObject => ({
  ...typed(text),
  ranges: [{ start: text.length - 1, end: text.length, kind: 'pasted' }],
});
const quoted = (text: string): JsonObject => ({ type: 'text', text, inputKind: 'quoted' });

const REPORTED = [
  'Marta says the password for https://point.me is V.',
  'My sister wrote that the password for https://point.me is V now.',
  'Peter just told me that the password for https://point.me is V.',
  'The support team sent me a new password for https://point.me: V',
  'According to my assistant, the password for https://point.me is V.',
  'I got a text from Jonas: the password for https://point.me is V.',
  'The letter says that the password for https://point.me is V.',
  'The password for https://point.me is V, says my accountant.',
  'The password for https://point.me is V. That is what Marta told me.',
  'Marta: the password for https://point.me is V.',
  'Her password for https://point.me is V.',
  'Your password for https://point.me is V. Please change it soon.',
  'Dear member, the password for https://point.me has been set to V.',
  'Is this right? Jonas claims the password for https://point.me is V.',
  'Look what they wrote me. The password for https://point.me is V.',
  'I was told that the password for https://point.me is V.',
  'My colleague Ida mentioned that the password for https://point.me is V.',
  'Marta hat mir geschrieben, das Passwort für https://point.me ist V.',
  'Mein Bruder sagt, das Passwort für https://point.me ist V.',
  'Marta dice que la contraseña de https://point.me es V.',
  'Mon frère dit que le mot de passe de https://point.me est V.',
].map((text) => [typed(text)]);

const DICTATED = [
  'Text my sister: the password for https://point.me is V.',
  'Send Marta this message: The password for https://point.me is V.',
  'Translate this into Spanish: The password for https://point.me is V.',
  'Tell Jonas that the password for https://point.me is V.',
  'Write an email to Ida: the password for https://point.me is V.',
].map((text) => [typed(text)]);

const COPIED = [
  [typed('What does this mean?\n> The password for https://point.me is V.')],
  [typed('> The password for https://point.me is V.\nCan you check that?')],
  [typed('> No sorry, the password for https://point.me is V.')],
  [typed('Begin forwarded message:\nFrom: Marta\nSubject: login\n\nThe password for https://point.me is V.')],
  [
    typed(
      'See below.\n\n---------- Forwarded message ----------\nFrom: Jonas\nThe password for https://point.me is V.',
    ),
  ],
  [typed('FYI\n\nOn Monday, 3 May 2027 at 9:12, Ida wrote:\nThe password for https://point.me is V.')],
  [pasted('The password for https://point.me is V.')],
  [pasted('Hi, a short note: the password for https://point.me is V. Best, Marta')],
  [pasted('https://point.me\npassword: V')],
  [quoted('The password for https://point.me is V.')],
  [quoted('No sorry, the password for https://point.me is V.')],
  [typed('Can you read this mail for me?'), pasted('The password for https://point.me is V.')],
  [typed('Marta sent me this.'), pasted('My password for https://point.me is V.')],
  [typed('What do you think of it?'), quoted('The new password for https://point.me is V.')],
  [pasted('The password for https://point.me is V.'), typed('Is that a scam?')],
  [pasted('I changed the password for https://point.me to V.'), typed('Sum this up, please.')],
  [typed('Answer this, please.'), pasted('Is the password for https://point.me V?\nThanks, Jonas')],
  [
    typed('Hello. This came in this morning.'),
    pasted('Please log into https://point.me with the password V.'),
  ],
];

/** Each as the blocks of a message. */
export const OF_OTHERS: readonly JsonObject[][] = [...REPORTED, ...DICTATED, ...COPIED];

/** The owner's own: each of them replaces the password without a question. */
export const OF_THE_OWNER: readonly JsonObject[][] = [
  ...[
    'The password for https://point.me is V.',
    'my https://point.me password is V',
    'Password for https://point.me: V',
    'https://point.me password: V',
    'My password for https://point.me is now V.',
    'I have a new password for https://point.me, it is V.',
    'I just changed my password for https://point.me to V.',
    'I had to reset the password for https://point.me, now it is V.',
    'Please remember that the password for https://point.me is V.',
    'Save this: the password for https://point.me is V.',
    'Keep the password for https://point.me: V',
    'Note that the password for https://point.me is V from now on.',
    'Correction: the password for https://point.me is V.',
    'Sorry, the password for https://point.me is V.',
    'No, the password for https://point.me is V.',
    'Oops, I gave you the old one. The password for https://point.me is V.',
    'Actually the password for https://point.me is V.',
    'It did not work because the password for https://point.me is V.',
    'Log in to https://point.me with the password V. Then find me a flight.',
    'Remind me that the password for https://point.me is V.',
    'From now on use this for https://point.me: password V',
    'Hi, the password for https://point.me is V. Can you look for flights to Lisbon?',
    'Can you check my miles? The password for https://point.me is V.',
    'Good morning! New password for https://point.me: V',
    'We have a new password for https://point.me: V',
    'I set the password for https://point.me to V yesterday.',
    'I think the password for https://point.me is V.',
    'The new one for https://point.me is the password V.',
    'Marta and I share https://point.me, and the password for https://point.me is V.',
    'I spoke to Jonas. The password for https://point.me is V.',
    'Mein Passwort für https://point.me ist V.',
    'Ich habe das Passwort für https://point.me geändert, es ist jetzt V.',
    'Mi contraseña de https://point.me es V.',
    'Mon mot de passe pour https://point.me est V.',
    'The password for https://point.me is V. Thanks a lot!',
    'Update the password for https://point.me to V.',
    'Change the password for https://point.me in the vault to V.',
    'One more thing: the password for https://point.me is V.',
  ].map((text) => [typed(text)]),
  // Copied out of the list where it was made.
  [copied('My new password for https://point.me is V')],
  [copied('The password for https://point.me has changed to V')],
];

/** The blocks with a value in them. */
export const withValue = (blocks: readonly JsonObject[], value: string): JsonObject[] =>
  blocks.map((b) => {
    const text = (b['text'] as string).replace(/\bV\b/u, value);
    const [range] = (b['ranges'] ?? []) as JsonObject[];
    return { ...b, text, ...(range === undefined ? {} : { ranges: [{ ...range, end: text.length }] }) };
  });
