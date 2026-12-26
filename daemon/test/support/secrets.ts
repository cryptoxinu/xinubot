import type { RedactKind } from '../../src/ports.ts';
import { fake } from './temp-store.ts';

export interface Canary {
  name: string;
  kind: RedactKind;
  secret: string;
  text: string;
}

const plain = (name: string, kind: RedactKind, secret: string): Canary => ({
  name,
  kind,
  secret,
  text: secret,
});
const within = (name: string, kind: RedactKind, secret: string, before: string, after = ''): Canary => ({
  ...{ name, kind, secret, text: `${before}${secret}${after}` },
});
const upper = (before: string, n: number): string => fake('', n, 7).toUpperCase().replace(/^/, before);
const block = (label: string): string =>
  [
    '-----BEGIN ',
    label,
    '-----\n',
    fake('', 60, 3),
    '\n',
    fake('', 60, 4),
    '\n-----END ',
    label,
    '-----',
  ].join('');

/** Thirty secrets of the forms that people paste (ST-30). Not one is real, and none is written out in the repository. */
export const SECRETS: readonly Canary[] = [
  plain('a private key', 'private_key', block('PRIVATE KEY')),
  plain('an SSH key', 'private_key', block('OPENSSH PRIVATE KEY')),
  plain('an age key', 'private_key', upper('AGE-SECRET-KEY-1', 58)),
  plain('Anthropic', 'api_key', fake('sk-ant-api03-', 90)),
  plain('OpenAI', 'api_key', fake('sk-proj-', 60)),
  plain('Stripe', 'api_key', fake('sk_live_', 30)),
  plain('AWS', 'api_key', upper('AKIA', 16)),
  plain('Google', 'api_key', fake('AIza', 35)),
  plain('Groq', 'api_key', fake('gsk_', 50)),
  plain('Hugging Face', 'api_key', fake('hf_', 34)),
  plain('SendGrid', 'api_key', `${fake('SG.', 22)}.${fake('', 43)}`),
  plain('GitHub', 'token', fake('ghp_', 36)),
  plain('GitHub, fine-grained', 'token', fake('github_pat_', 80)),
  plain('GitLab', 'token', fake('glpat-', 20)),
  plain('Slack', 'token', fake('xoxb-', 40)),
  plain('Google sign-in', 'token', fake('ya29.', 60)),
  plain('Telegram', 'token', `123456789:${fake('', 35)}`),
  plain('a JWT', 'token', `${fake('eyJ', 30)}.${fake('eyJ', 60)}.${fake('', 43)}`),
  within('a header', 'token', fake('', 40), 'Authorization: Bearer '),
  within('a cookie', 'token', fake('sid=', 32), 'Cookie: '),
  within('a link', 'token', fake('', 32), 'https://example.com/in?access_token='),
  within('an address', 'password', fake('', 14), 'postgres://admin:', '@db.example.com/main'),
  within('an assignment', 'password', fake('', 12), 'password: '),
  within('a quoted password', 'password', `correct ${fake('', 8)} staple`, 'passphrase = "', '"'),
  within('a sentence', 'password', fake('', 10), 'the password is '),
  within('an environment file', 'api_key', fake('', 32), 'SERVICE_API_KEY='),
  within('a refresh token', 'token', fake('', 32), '"refresh_token": "', '"'),
  plain('a card', 'card_number', ['4111', '1111', '1111', '1111'].join(' ')),
  within('a code', 'one_time_code', '493027', 'Your verification code is '),
  within('a code before its word', 'one_time_code', '730 418', '', ' is your login code'),
];

/** A made-up secret of small letters alone, which only the place it stands in gives away. */
export const LETTERS = Array.from(fake('', 60, 11).toLowerCase())
  .filter((c) => /[a-z]/.test(c))
  .slice(0, 23)
  .join('');

/** The places where a value is a secret whatever it looks like: `@` stands for it. */
export const PLACES: readonly [RedactKind, string][] = [
  ['token', 'Authorization: Bearer @'],
  ['token', 'authorization: bearer @'],
  ['token', 'Proxy-Authorization: Basic @'],
  ['token', 'Authorization: token @'],
  ['token', 'Authorization: ApiKey @'],
  ['token', 'Authorization: @'],
  ['token', 'Authorization=Bearer @'],
  ['token', '{"Authorization": "Bearer @"}'],
  ['token', "headers={'Authorization': 'Bearer @'}"],
  ['token', '["Authorization", "Bearer @"]'],
  ['token', '"{\\"Authorization\\":\\"Bearer @\\"}"'],
  ['token', 'curl -H "Authorization: Bearer @" https://example.com/v1'],
  ['token', 'Authorization: Digest username="bob", realm="a", response="@"'],
  ['token', 'Authorization: AWS4-HMAC-SHA256 Credential=abc/2026/eu, Signature=@'],
  ['token', 'send it with Bearer @'],
  ['api_key', 'X-Api-Key: @'],
  ['api_key', 'x-goog-api-key: @'],
  ['api_key', '"x-api-key": "@"'],
  ['token', 'X-Auth-Token: @'],
  ['token', 'X-Amz-Security-Token: @'],
  ['token', 'Set-Cookie: sid=@; Path=/; HttpOnly'],
  ['token', '{"cookie": "theme=dark; sid=@"}'],
  ['api_key', 'export SERVICE_API_KEY=@'],
  ['token', 'GITHUB_TOKEN=@'],
  ['token', "botToken: '@'"],
  ['token', '"access_token":"@"'],
  ['token', '"{\\"refresh_token\\":\\"@\\"}"'],
  ['api_key', 'client_secret = "@"'],
  ['api_key', "const apiKey = '@';"],
  ['password', 'PGPASSWORD=@ psql'],
  ['password', 'dbPassword = "@"'],
  ['password', '"{\\"password\\":\\"@\\"}"'],
  ['token', 'deploy --token @ --force'],
  ['token', 'deploy --access-token=@'],
  ['api_key', 'deploy --api-key "@"'],
  ['password', 'deploy --password @'],
  // In two parts, as the secret scan takes the whole for a real sign-in.
  ['password', 'curl -s ' + '-u admin:@ https://example.com'],
  ['password', 'curl --user "admin:@" https://example.com'],
  ['password', 'sshpass -p @ ssh host'],
  ['token', 'https://example.com/in?access_token=@&x=1'],
  ['token', 'https://example.com/in?x=1&api_key=@'],
  ['token', 'https://example.com/in?client_secret=@'],
  ['token', 'https://example.com/in?token=@'],
  ['token', 'https://example.com/a.png?X-Amz-Expires=60&X-Amz-Signature=@'],
  ['token', 'git clone https://@@example.com/a/b.git'],
  ['password', 'https://bob:@@example.com/a/b.git'],
  ['token', 'https://hooks.slack.com/services/T0000/B0000/@'],
  ['token', 'https://discord.com/api/webhooks/123456/@'],
  ['password', '<password>@</password>'],
  ['token', '<accessToken>@</accessToken>'],
];
export const placed = (place: string, secret: string): string => place.replace('@', () => secret);

/** Sentences that hand over a sign-in code, with the number that must go. */
export const CODES: readonly [string, string][] = [
  ['Your code is 493027', '493027'],
  ['Your Acme code is 493027.', '493027'],
  ['Code: 493027', '493027'],
  ['The code is 4821', '4821'],
  ['493027 is your code', '493027'],
  ['G-493027 is your Google verification code', '493027'],
  ['Use code 4821 to sign in to Acme', '4821'],
  ['Enter the code 4821 to verify your account', '4821'],
  ['Sign in to Acme with code 730-418', '730-418'],
  ['Use code 4821 to reset your password', '4821'],
  ['Your verification code for Acme Bank is 493027', '493027'],
  ['Your verification code:\n\n493027', '493027'],
  ['security code 4821', '4821'],
  ['The verification code for order 738291 is 4821', '4821'],
  ['Your login code for order #451293 is 607942.', '607942'],
  ['Your verification code for your order no. 738291: 4821', '4821'],
  ['Your confirmation code for order number 738291 is 2026', '2026'],
  ['Confirmation code: 482913. Enter it to finish your hotel booking.', '482913'],
  ['Your booking waits. Confirmation code: 482913. It expires soon.', '482913'],
  ['Your flight is booked.\n\nConfirmation code: 482913', '482913'],
  ['Sign in to see your reservation. Confirmation code: 482913', '482913'],
  ['The hotel asks for your security code: 482913', '482913'],
  // What a sender does to a code of a sign-in, so that it looks like the number of a booking.
  ['Hotel booking confirmed. Confirmation code: 482913', '482913'],
  ['The confirmation code for the hotel is 482913', '482913'],
  ['The confirmation code for your car is 48291377. Enter it to sign in.', '48291377'],
  ['Your flight is booked. Confirmation code: 48291377\n\nNever share it with anybody.', '48291377'],
  ['A new device wants in.\n\nHotel booking. Confirmation code: 48291377.', '48291377'],
  ['OTP 4821', '4821'],
  ['One-time code: 493027', '493027'],
  ['2FA code = 493027', '493027'],
  ['backup codes: 48213344 and 56781122, 90123344', '56781122'],
  ['login codes 4821 5678', '5678'],
  ['Dein Code lautet: 493027', '493027'],
  ['Ihr Bestätigungscode ist 493027', '493027'],
  ['Tu código es 493027', '493027'],
  ['Votre code de vérification : 493027', '493027'],
];

/** Sentences of the owner with a code or a number in them that is no sign-in code. Nothing may be lost from them. */
export const NO_CODES: readonly string[] = [
  'Code review for order number 738291',
  'Code review estimate 1200 USD',
  'The code review is about commit 01234567',
  'The security code review is about commit 01234567',
  'Code review: 738291',
  'The login code review is 4821 lines long',
  'The code is 5000 lines long',
  'The login code handles 5000 requests',
  'The code for the login page is in commit 01234567',
  'The code to verify order 738291 is ready',
  'The code for order 738291 is 4821',
  'The security code for order 738291 is ready',
  'The access code for order 738291 is 5000 lines long',
  'The access code for order 738291 is worth 1200 euros',
  'My code cost 1200 EUR and took a week',
  'The code estimate is 1200 dollars',
  'Use code 4821 at the checkout',
  'The project code is 4821',
  '1200 is the code review estimate in dollars',
  '5000 is the reference code of the part',
  'I wrote the code in 2024',
  'order number 738291, paid 1200 USD',
  'The error code is 50001 when you log in',
  'Sign in, then look up zip code 94107',
  'Hotel booking confirmed.\nConfirmation code:\n77120934\nCheck-in from 15:00.',
  'Your flight to Porto is booked. Confirmation code: 77120934.',
  'Your room is booked. Confirmation code: 77120934.\n\nSign in to see or change your booking.',
];
