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
    // A request in the same sentence makes no question of the password (TK-37).
    'My new password for https://point.me is V, can you check the award fares to Rome?',
    'Can you check award fares on https://point.me, my new password is V?',
    'Atlas, can you update my password for https://point.me to V?',
    'My password for https://point.me is V now, what does a flight to Oslo cost?',
    'Is the fare to Rome on https://point.me still low, my new password is V?',
    'Did you see that I have a new password for https://point.me, my password is V?',
    'Mein neues Passwort für https://point.me ist V, kannst du nach Flügen schauen?',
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

const kept = (by: string): string => `${by} another password for point.me. I kept yours.`;
const TYPED_BY: readonly (readonly [string, string])[] = [
  ['Was the password for https://point.me V before?', 'Your question names'],
  ['The password for https://point.me is V, or did it change?', 'Your question names'],
  ['Is my password for https://point.me still V?', 'Your question names'],
  ['Ist das Passwort für https://point.me V?', 'Your question names'],
  ['Is my password for https://point.me V, or did it change?', 'Your question names'],
  ['Did I change my password for https://point.me to V?', 'Your question names'],
  ['Can you check if my password for https://point.me is V?', 'Your question names'],
  ['Is this right, my password for https://point.me is V?', 'Your question names'],
  ['The sticker reads "password for https://point.me: V".', 'The words you quoted give'],
  ['Explain “the password for https://point.me is V” to me.', 'The words you quoted give'],
  ['On the note: „Das Passwort für https://point.me ist V“.', 'The words you quoted give'],
  ['Marta: the password for https://point.me is V.', 'The words of Marta give'],
  ['From Jonas: the password for https://point.me is V.', 'The words of Jonas give'],
  ['Ida (accounts): the password for https://point.me is V.', 'The words of Ida give'],
  ['Ida Holm: the password for https://point.me is V.', 'The words of Ida Holm give'],
  ['[09:17] Marta: the password for https://point.me is V.', 'The words of Marta give'],
  ['09:17 Marta: the password for https://point.me is V.', 'The words of Marta give'],
  ['A line from Jonas: the password for https://point.me is V.', 'The words of Jonas give'],
  ['Marta: my password for https://point.me is V.', 'The words of Marta give'],
  ['Jonas says the password for https://point.me is V.', 'The words of Jonas give'],
  ['The card says that the password for https://point.me is V.', "Somebody else's words give"],
  ['From: Marta\nThe password for https://point.me is V.', 'The mail you forwarded gives'],
  ['What is this?\n> The password for https://point.me is V.', 'The words you quoted give'],
];
const COPIED_BY: readonly (readonly [readonly JsonObject[], string])[] = [
  [
    [
      typed(
        'Begin forwarded message:\nFrom: Jonas\n\nYour password was reset. For https://point.me the password is V.',
      ),
    ],
    'The mail you forwarded gives',
  ],
  [
    [pasted('From: Jonas\nSubject: access\n\nThe password for https://point.me is V.')],
    'The mail you forwarded gives',
  ],
  [[typed('Have a look.'), pasted('The password for https://point.me is V.')], 'The text you pasted gives'],
  [[quoted('The password for https://point.me is V.')], 'The words you quoted give'],
];
/**
 * By their form alone these are of somebody else, or only ask, each with the line that says where the value comes from
 * (TK-33, TK-34).
 */
export const BY_FORM: readonly (readonly [readonly JsonObject[], string])[] = [
  ...TYPED_BY.map(([text, by]) => [[typed(text)], kept(by)] as const),
  ...COPIED_BY.map(([blocks, by]) => [blocks, kept(by)] as const),
];

/** "My" or "our" beside the value, whatever stands around it, and names that are labels (TK-32). */
export const MINE_WHATEVER_IS_AROUND: readonly JsonObject[][] = [
  'Tell the vault that my password for https://point.me is V.',
  'As I told you, my password for https://point.me is V.',
  'As I said before, the password for https://point.me is V.',
  'My new password for https://point.me is V. Tell Jonas it changed.',
  'Let the vault know that our password for https://point.me is V.',
  'My password for https://point.me is V. That is what Marta set up.',
  'I got a text from Jonas that my password for https://point.me is V.',
  'According to my list, my password for https://point.me is V.',
  'V is my password for https://point.me, says the list.',
  'Ich sagte schon, mein Passwort für https://point.me ist V.',
  'Can you save that my password for https://point.me is V, please?',
  'Could you change the password for https://point.me to V, please?',
  'My password for https://point.me is "V".',
  'Site: https://point.me\nPassword: V',
].map((text) => [typed(text)]);

/** What the owner says of the next message, and whose the password in it is. */
export const ANNOUNCES_OWN = [
  'Put my next message in the vault.',
  'I will send you my new password in my next message.',
  'Wait for my next message.',
  'My next message is a password, keep it.',
  'Please remember my next message.',
  'Something else comes in my next message.',
];
export const ANNOUNCES_A_TEXT = [
  'Translate my next message into Welsh.',
  'Send Marta the following message.',
];
