import type { RedactKind } from '../ports.ts';

export interface Pattern {
  kind: RedactKind;
  /** The secret is the group `s`, or the whole match when there is none. */
  find: RegExp;
  accept?: (secret: string, match: RegExpExecArray) => boolean;
}

export const placeholder = (kind: RedactKind): string => `[removed: ${kind}]`;

/** What a value in an assignment looks like: up to a quote, a blank or the end. A placeholder is no value. */
const VALUE = String.raw`(?!["']?\[removed: )(?:"(?<q>[^"\n]{4,})"|'(?<a>[^'\n]{4,})'|(?<s>[^\s"'<>,;)\]}]{4,}))`;
const PASSWORD_WORD = String.raw`(?:pass(?:word|wd|phrase|code)|pwd|passwort|kennwort|contrase(?:ñ|n)a|mot de passe|wachtwoord|senha)`;
const SECRET_WORD = String.raw`(?:api[_ -]?key|access[_ -]?key(?:[_ -]?id)?|secret(?:[_ -]?(?:access[_ -]?)?key)?|client[_ -]?secret|private[_ -]?key|signing[_ -]?key|encryption[_ -]?key)`;
const TOKEN_WORD = String.raw`(?:(?:access|refresh|auth|bearer|session|id|bot|api|user)[_ -]?token|token)`;
const ASSIGN = String.raw`["']?\s{0,3}(?:=>|:=|=|:)\s{0,3}`;

const hasDigitOrSign = (s: string): boolean => /[\d!@#$%^&*_+=?~-]/.test(s);
/** Tells a key in a link from words joined by hyphens, as in `?code=welcome-everyone`. */
const isNoPhrase = (s: string): boolean => /[\d!@$%^*+~]|[a-z][A-Z]|[A-Z]{2}[a-z]/.test(s);
/** Long, mixed text, as opposed to a word or a name that happens to follow `token:`. */
const looksRandom = (s: string): boolean => s.length >= 12 && /\d/.test(s) && /[A-Za-z]/.test(s);

/** The words after which a short number is no sign-in code: an area code, an error code, a zip code. */
const OTHER_CODES = String.raw`(?<!\b(?:area|zip|post|postal|error|exit|status|country|dial(?:ling|ing)?|source|promo|discount|coupon|voucher|order|product|item|sort|bar|qr|dress|response|reason|color|colour|tax|bank|branch|booking|flight|airport|currency|language|hs|naics|sic)[ -])`;
const CODE_WORD = String.raw`(?:${OTHER_CODES}codes?|otp|one[- ]time (?:pass(?:word|code)|pin)|passcode|verification (?:number|pin)|c[óo]digo|code de v[ée]rification|best[äa]tigungscode)`;

function isCard(text: string): boolean {
  const digits = text.replace(/\D/g, '');
  const known =
    /^(4(\d{12}|\d{15}|\d{18})|(5[1-5]\d{2}|222[1-9]|22[3-9]\d|2[3-6]\d{2}|27[01]\d|2720)\d{12}|3[47]\d{13}|3(0[0-5]|[689]\d)\d{11}|(6011|65\d{2}|64[4-9]\d)\d{12}|35(2[89]|[3-8]\d)\d{12}|62\d{14,17})$/;
  if (!known.test(digits)) return false;
  let sum = 0;
  for (const [i, c] of [...digits].reverse().entries()) {
    const d = Number(c) * (i % 2 === 1 ? 2 : 1);
    sum += d > 9 ? d - 9 : d;
  }
  return sum % 10 === 0;
}

export const PATTERNS: readonly Pattern[] = [
  {
    kind: 'private_key',
    find: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
  },
  { kind: 'private_key', find: /\bAGE-SECRET-KEY-1[0-9A-Z]{50,}/g },

  // Keys that say themselves what they are.
  { kind: 'api_key', find: /\bsk-(?:ant-|proj-|or-|svcacct-|admin-)?[\w-]{20,}/g },
  { kind: 'api_key', find: /\b(?:sk|rk|pk|whsec)_(?:(?:live|test)_)?[A-Za-z0-9]{20,}/g },
  { kind: 'api_key', find: /\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/g },
  { kind: 'api_key', find: /\bAIza[\w-]{35}/g },
  {
    kind: 'api_key',
    find: /\b(?:gsk|pplx|xai|hf|npm|tvly|fc|r8|dop_v1|lin_api|ntn|secret)[_-][A-Za-z0-9]{24,}/g,
  },
  { kind: 'api_key', find: /\bSG\.[\w-]{16,}\.[\w-]{16,}/g },
  { kind: 'token', find: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{40,}|gl(?:pat|dt|rt)-[\w-]{20,})/g },
  { kind: 'token', find: /\bx(?:ox[abeoprs]|app)-[\w-]{10,}/g },
  { kind: 'token', find: /\bya29\.[\w-]{20,}|\b1\/\/0[\w-]{30,}/g },
  { kind: 'token', find: /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g },
  { kind: 'token', find: /\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]*/g },
  { kind: 'token', find: /\b(?:Bearer|Basic|Token)\s{1,3}(?<s>[\w.~+/-]{12,}={0,2})/gi, accept: looksRandom },
  {
    kind: 'token',
    find: /\b(?:Set-)?Cookie:\s*(?<s>[^\r\n]{8,})/gi,
    accept: (s) => !s.startsWith('[removed: '),
  },

  // Addresses: the part between the name and the host, and what a link carries.
  {
    kind: 'password',
    find: /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@]{0,200}:(?<s>(?!\[removed: )[^\s/@]{1,200})@/gi,
  },
  {
    kind: 'token',
    find: /[?&#](?:access_token|refresh_token|id_token|token|auth|sig|signature|key|api_key|apikey|secret|password|code)=(?<s>[^\s&#"'<>[\]]{8,})/gi,
    accept: isNoPhrase,
  },

  // Assignments.
  { kind: 'password', find: new RegExp(`(?<![\\p{L}\\d])${PASSWORD_WORD}${ASSIGN}${VALUE}`, 'giu') },
  {
    kind: 'password',
    find: new RegExp(`(?<![\\p{L}\\d])${PASSWORD_WORD}(?:\\s+(?:is|ist|es|est|was|to))\\s+${VALUE}`, 'giu'),
    accept: hasDigitOrSign,
  },
  {
    kind: 'api_key',
    find: new RegExp(`(?<![A-Za-z\\d])(?:\\w{1,40}_)?${SECRET_WORD}${ASSIGN}${VALUE}`, 'gi'),
    accept: looksRandom,
  },
  {
    kind: 'token',
    find: new RegExp(`(?<![A-Za-z\\d])(?:\\w{1,40}_)?${TOKEN_WORD}${ASSIGN}${VALUE}`, 'gi'),
    accept: looksRandom,
  },

  { kind: 'card_number', find: /(?<![\w.,-])\d(?:[ -]?\d){12,18}(?![\w]|[.,-]\d)/g, accept: isCard },

  // A code of 4 to 8 digits near a word such as "code", before or after it.
  {
    kind: 'one_time_code',
    find: new RegExp(
      `(?<![\\p{L}\\d])${CODE_WORD}(?![\\p{L}\\d])[^\\d\\n$€£¥]{0,40}?(?<![\\d$€£¥+#/.,-])(?<s>(?:[A-Z]-)?(?:\\d{3}[ -]\\d{3}|\\d{4,8}))(?![\\w%€]|[.,:/-]\\d)`,
      'giu',
    ),
    accept: (s, m) => !/^(19|20)\d\d$/.test(s) || /(?:is|:|=)\s*$/i.test(m[0].slice(0, -s.length)),
  },
  {
    kind: 'one_time_code',
    find: new RegExp(
      `(?<![\\w$€£¥+#/.,-])(?<s>(?:[A-Z]-)?(?:\\d{3}[ -]\\d{3}|\\d{4,8})) (?:is|ist|es|est) (?:your|the|dein|ihr|tu|su|votre)\\b[^\\d\\n]{0,40}?${CODE_WORD}(?![\\p{L}\\d])`,
      'giu',
    ),
  },
];

/** A name in JSON whose text value is a secret whatever it looks like. */
export const SECRET_NAMES: readonly [RegExp, RedactKind][] = [
  [/^(?:password|passwd|passphrase|pass|pwd)$/i, 'password'],
  [/^(?:api_?key|client_?secret|secret|secret_?key|secret_?access_?key)$/i, 'api_key'],
  [/^private_?key$/i, 'private_key'],
  [/^(?:access|refresh|id|bearer|session|auth)_?token$|^(?:authorization|cookie|set-cookie)$/i, 'token'],
  [/^(?:otp|one_?time_?code|verification_?code)$/i, 'one_time_code'],
];
