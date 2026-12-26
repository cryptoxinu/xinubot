import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RESET_HIDDEN, SIGN_IN_HIDDEN, masker } from '../../src/connectors/shared/mask.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';

const mask = masker(new PatternRedactor());
const LONG = 'Zk39dQpL72vXw8RtYb5N';

/** Text as it stands in a mail, and what of it must not be read by anybody. */
const CODES: [text: string, secret: string][] = [
  ['Your verification code is 482913.', '482913'],
  ['482913 is your Acme code', '482913'],
  ['Your sign-in code:\n\n482913\n\nIt ends in ten minutes.', '482913'],
  ['Use the code below to verify your account.\n\n482913\n\nIt ends in ten minutes.', '482913'],
  ['482913\n\nEnter this code to sign in.', '482913'],
  ['Your login code is\n4 8 2 9 1 3', '4 8 2 9 1 3'],
  ['Use this code to sign in:\n4 8 2 9 1 3\nDo not share it.', '4 8 2 9 1 3'],
  ['Security code: 482 913', '482 913'],
  ['Security code: 482-913', '482-913'],
  ['G-482913 is your Google verification code.', '482913'],
  ['One-time password: 48291377', '48291377'],
  ['Your OTP is 4829', '4829'],
  ['Ihr Bestätigungscode lautet 482913', '482913'],
  ['Ihr Sicherheitscode:\n\n482913', '482913'],
  ['Votre code de vérification est 482913', '482913'],
  ['Su código de verificación es 482913', '482913'],
  ['Il codice di verifica è 482913', '482913'],
  ['Here is the code you asked for to log in: 482913', '482913'],
  ['Backup codes: 48291377, 51920384 and 77120934', '51920384'],
  ['Flight BA2490 is booked. To see it, sign in with the code 482913.', '482913'],
  ['Your hotel booking waits. Verify it is you with this code:\n\n482913', '482913'],
  ['password: hunter2-and-more', 'hunter2-and-more'],
  [`api_key=${LONG}`, LONG],
  [`Authorization: Bearer ${LONG}${LONG}`, LONG],
];
const RESETS = [
  `Reset your password: https://acme.example/reset?token=${LONG}`,
  `Reset your password here (https://acme.example/account/password/reset/${LONG})`,
  `Somebody asked to change your password. https://acme.example/u/${LONG}`,
  `Forgot your password? No problem.\nhttps://click.mail.example/ls/${LONG}${LONG}`,
  'https://acme.example/reset-password?user=sam',
  `Passwort zurücksetzen: https://acme.example/p/${LONG}`,
  `Réinitialiser votre mot de passe : https://acme.example/m/${LONG}`,
  `Restablecer tu contraseña: https://acme.example/c?k=${LONG}`,
];
const SIGN_INS = [
  `Sign in to Acme: https://acme.example/magic?token=${LONG}`,
  `Your magic link: https://acme.example/l/${LONG}`,
  `Confirm your email address https://acme.example/confirm?code=${LONG}`,
  `Log in with one click: https://acme.example/login/${LONG}?next=/home`,
  `Verify your account by opening https://acme.example/v?h=${LONG}.`,
  `Activate your account (https://acme.example/activate/${LONG})`,
  `Was it you? Verify that it is you: https://acme.example/x?sig=${LONG}`,
  `Hier ist dein Anmelde-Link: https://acme.example/a?t=${LONG}`,
];
const KEPT = [
  'Your booking reference is XK4P2Q. Flight BA2490 leaves at 08:15.',
  'Booking number 77120934, two nights at the Harbour Hotel.',
  'The confirmation code for the hotel is 77120934',
  'Hotel booking confirmed.\nConfirmation code:\n77120934\nCheck-in from 15:00.',
  'Reservation 482913 for the rental car, pick-up at the airport.',
  'Seat 14A, gate 42, boarding at 0815.',
  'Order 738291 has shipped.',
  'Invoice 2049 over $4,199.00 is due on Friday.',
  'We grew from 120000 to 450000 users.',
  'Call +44 20 7946 0958 or (415) 555-0132.',
  'The meeting is on 2026-12-23 at 14:30 in room 4155.',
  'Error code 50001 came up again.',
  'Use promo code 2024 for 20% off.',
  'The code review of the parser is at 1400.',
  'Our offices are in 94107 San Francisco and 80331 Munich.',
  'Read it here: https://news.example/2026/12/the-long-road-to-the-harbour',
  'The paper: https://docs.example/document/d/7f3a?tab=2',
  'Track it: https://parcels.example/track?n=738291',
  'https://firm.example/offer.pdf',
  'Join the call: https://meet.example/abc-defg-hij',
  'The password for the guest Wi-Fi is on the wall.',
  'IBAN DE89 3704 0044 0532 0130 00',
];

test('mask.mail_cases', () => {
  assert.ok(CODES.length + RESETS.length + SIGN_INS.length + KEPT.length >= 60);
  for (const [text, secret] of CODES) {
    const m = mask(text);
    assert.ok(!m.text.includes(secret), `${text} -> ${m.text}`);
    assert.ok(m.all >= 1 && /\[removed: /.test(m.text), text);
  }
  for (const text of RESETS) {
    const m = mask(text);
    assert.ok(!m.text.includes('https:') && m.text.includes(RESET_HIDDEN), `${text} -> ${m.text}`);
    assert.equal(m.links, 1);
    // The store cleans it once more, and the mark stays whole.
    assert.equal(mask(m.text).text, m.text);
  }
  for (const text of SIGN_INS) {
    const m = mask(text);
    assert.ok(!m.text.includes('https:') && m.text.includes(SIGN_IN_HIDDEN), `${text} -> ${m.text}`);
  }
  for (const text of KEPT) assert.deepEqual(mask(text), { text, codes: 0, links: 0, all: 0 }, text);
});

test('mask.mail_cases: what is taken out is counted, and the rest of a line stays as it was', () => {
  const text = `Hi Sam,\nyour sign-in code is 482913.\nOr open https://acme.example/login?token=${LONG}.\nLunch on Friday?`;
  const m = mask(text);
  assert.deepEqual([m.codes, m.links, m.all], [1, 1, 2]);
  assert.equal(
    m.text,
    `Hi Sam,\nyour sign-in code is [removed: one_time_code].\nOr open ${SIGN_IN_HIDDEN}.\nLunch on Friday?`,
  );
  // Done once more nothing changes.
  assert.equal(mask(m.text).text, m.text);
  // A link beside a secret one is judged by its own words.
  const two = mask(
    `Read https://news.example/today-and-tomorrow or reset your password: https://a.example/r?token=${LONG}`,
  );
  assert.match(two.text, /^Read https:\/\/news\.example\/today-and-tomorrow or reset/);
});

test('mask.mail_cases: text that is made to be slow takes no time', () => {
  for (const text of [
    `https://a.example/${'a'.repeat(100_000)}`,
    'https://a.example/x?token=1 '.repeat(3000),
    'reset the password '.repeat(5000),
    'https://'.repeat(12_000),
    'verify '.repeat(14_000),
    '482913\n'.repeat(14_000),
    'code\n482913\n'.repeat(8000),
  ]) {
    const start = performance.now();
    mask(text);
    const ms = performance.now() - start;
    assert.ok(ms < 3000, `${text.slice(0, 30)}: ${ms} ms`);
  }
});
