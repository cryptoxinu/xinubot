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
