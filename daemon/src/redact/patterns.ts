import type { RedactKind } from '../ports.ts';
import { CODE_PATTERNS } from './codes.ts';

export interface Pattern {
  kind: RedactKind;
  /** The secret is the group `s`, or the whole match when there is none. */
  find: RegExp;
  accept?: (secret: string, match: RegExpExecArray) => boolean;
}

export const placeholder = (kind: RedactKind): string => `[removed: ${kind}]`;
/** Every placeholder in a text. */
export const PLACEHOLDERS = /\[removed: (?:api_key|token|password|private_key|one_time_code|card_number)\]/g;

/** The two ends of a stand-in of the vault: `[vault: Visa ending 1111]`. What stands between them is read like any text. */
export const STAND_IN = /\[vault: (?=[^\][\n]{0,400}\])/g;

/** What stands where a link was that lets somebody in (`connectors/shared/mask.ts`). */
const NO_LINK = String.raw`(?:reset|sign-in) link hidden\]`;
/** What a value in an assignment looks like: up to a quote, a blank or the end. A placeholder is no value. */
const VALUE = String.raw`(?!\\{0,3}["']?\[(?:removed: |${NO_LINK}))(?:"(?<q>[^"\n]{4,})"|'(?<a>[^'\n]{4,})'|\\{1,3}"(?<e>[^"\\\n]{4,})\\{1,3}"|(?<s>[^\s"'<>,;)\]}\\]{4,}))`;
export const PASSWORD_WORD = String.raw`(?:pass(?:word|wd|phrase|code)|pwd|passwort|kennwort|contrase(?:ñ|n)a|mot de passe|wachtwoord|senha)`;
export const SECRET_WORD = String.raw`(?:api[_ -]?key|access[_ -]?key(?:[_ -]?id)?|secret(?:[_ -]?(?:access[_ -]?)?key)?|client[_ -]?secret|private[_ -]?key|signing[_ -]?key|encryption[_ -]?key)`;
export const TOKEN_WORD = String.raw`(?:(?:access|refresh|auth|bearer|session|id|bot|api|user)[_ -]?token|token)`;
/** "Email the password to pat@example.org": who gets it. */
const TO_ADDRESS = /\sto\s+[\w.+-]+@[\w-]+(?:\.[\w-]+)+[.,;:!?)]*$/i;
const QUOTE = String.raw`\\{0,3}["']?`;
const ASSIGN = String.raw`${QUOTE}\s{0,3}(?:=>|:=|=(?!=)|:)\s{0,3}`;

/**
 * A text that stops in a quoted value behind a name for a secret. Every other value has no blank in it and is found with
 * its first letters, but this one is seen only once its quote is closed, and whole sentences can stand in it.
 */
export const IN_A_QUOTED_VALUE = new RegExp(
  String.raw`(?:${PASSWORD_WORD}|${SECRET_WORD}|${TOKEN_WORD}|pass|key|secret|signature|authorization)${QUOTE}(?:\s{0,3}(?:=>|:=|=|:)\s{0,3}|\s+(?:(?:is|ist|es|est|was|to)\s+)?)\\{0,3}(?:"[^"\n]*|'[^'\n]*)$`,
  'iu',
);

const hasDigitOrSign = (s: string): boolean => /[\d!@#$%^&*_+=?~-]/.test(s);
/** Tells a key in a link from words joined by hyphens, as in `?code=welcome-everyone`. */
const isNoPhrase = (s: string): boolean => /[\d!@$%^*+~]|[a-z][A-Z]|[A-Z]{2}[a-z]/.test(s);
/** Long, mixed text, as opposed to a word or a name that happens to follow `token:`. */
const looksRandom = (s: string): boolean => s.length >= 12 && /\d/.test(s) && /[A-Za-z]/.test(s);

/** Words joined by signs, as in the end of a link: `welcome-everyone`. */
const isPhrase = (s: string): boolean => /^[A-Za-z]+(?:[-_./][A-Za-z]+)+$/.test(s);
/** Text that no language has: mixed with digits, of changing case, or one very long word. */
const isOpaque = (s: string): boolean => !isReference(s) && isMixed(s);
const isMixed = (s: string): boolean =>
  looksRandom(s) ||
  (s.length >= 12 && (s.match(/[a-z][A-Z]/g)?.length ?? 0) >= 2 && !/^\w*(?:token|key|secret)$/i.test(s)) ||
  (s.length > 20 && /^[\w+/=~.-]+$/.test(s) && !isPhrase(s));
/** What code and manuals put in the place of a value. */
const NO_VALUE =
  /^(?:required|optional|undefined|disabled|enabled|redacted|missing|unknown|string|example|placeholder)$|(?:token|key|secret|password)$/i;
/**
 * For a place that already says that a secret stands there, such as `API_KEY=` or `--token`: anything but a short word,
 * the name of a variable or an expression of a program.
 */
const isValue = (s: string): boolean =>
  isOpaque(s) || (s.length >= 8 && /^[\w+/=~-]+$/.test(s) && !isPhrase(s) && !NO_VALUE.test(s));

/** Words that say something about a password and are not it: "password: required", "password is wrong". */
export const ABOUT_A_VALUE: ReadonlySet<string> = new Set(
  [
    'a an and again at but by changed closed correct done empty every expired field fine for forgotten from full gone',
    'heavy here how if in incorrect invalid it late later like lost manager missing my needed never new not of ok okay',
    'old on open optional or please ready required reset safe same slow so still strong stuck that the there this to too',
    'undefined unknown valid weak what when where why with working wrong your broken none null true false',
    'vergessen verloren abgelaufen olvidada olvidado perdida caducada oublié perdu expiré dimenticata scaduta persa',
  ].flatMap((line) => line.split(' ')),
);
/**
 * The start of a call, as code writes it: `input(` in `password = input("...")`. The search ends at a quote or at the
 * closing sign, so what follows it tells a call from a password with a bracket in it.
 */
function isCall(s: string, m: RegExpExecArray): boolean {
  const name = /^([A-Za-z_$][\w$.]*)\(/.exec(s)?.[1];
  if (name === undefined || /[A-Za-z]\d+[A-Za-z]/.test(name)) return false;
  return /^(?:["'`\\]|\)(?![\p{L}\d]))/u.test(m.input.slice(m.index + m[0].length));
}
/** "${DB_PASSWORD}", "store.currentToken", "Hash::make(": what a program reads the value from. */
const isReference = (s: string): boolean =>
  /^\$(?:\{|\(|[A-Z_]{3,}\W?$)/.test(s) ||
  (/^[A-Za-z_$]+(?:(?:\.|::)[A-Za-z_$]+)+(?:\(.*)?$/.test(s) && /[a-z][A-Z]|::|\(|[A-Z]_[A-Z]/.test(s));
const isPassword = (s: string, m: RegExpExecArray): boolean =>
  !isReference(s) && !ABOUT_A_VALUE.has(s.toLowerCase().replace(/[.!?:]+$/, '')) && !isCall(s, m);

/** `Authorization` up to its value, as a header, a field of an object or a pair in a list. */
const HEADER = String.raw`(?<![\w-])(?:Proxy-)?Authorization${QUOTE}\s{0,3}(?:=>|=|:|,)\s{0,3}${QUOTE}`;
const CREDENTIAL = String.raw`[\w.~+/:-]{4,}={0,2}`;
const COOKIE = String.raw`[\w!#$%&*+.^|~-]{1,100}=`;

/** A blank between digits, a hard one too, or a hyphen. */
const GAP = String.raw`[ \u00a0\u202f\u2007-]`;
/** A random id begins with sixteen digits now and then, and one in ten of those would pass as a card. */
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}(?![\w-])/i;

/** Thirteen digits are far more often a barcode than one of the cards of old, so a word has to say it. */
const CARD_WORD = /card|karte|visa|kredit|credit|debit|carte|carta|cart[aã]o|tarjeta|kort|kaart/i;

function isCard(text: string, { input, index }: RegExpExecArray): boolean {
  if (UUID.test(input.slice(index, index + 37))) return false;
  const digits = text.replace(/\D/g, '');
  const beside = [
    input.slice(Math.max(0, index - 40), index),
    input.slice(index).slice(text.length, text.length + 20),
  ];
  if (digits.length === 13 && !beside.some((words) => CARD_WORD.test(words))) return false;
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

/** Tokens that mark a place in a list or a piece of text. They open nothing. */
const OTHER = String.raw`(?:page|sync|next|cursor|continuation|delta|change|watch|start|end|stop|pad|eos|bos|unk|max|min|cancel|cancellation|design|input|output)`;
const OTHER_TOKEN = new RegExp(`${OTHER}[_ -]?token`, 'i');
/** How the name of a field or variable ends that holds a secret. */
const ENDINGS: readonly [RedactKind, string][] = [
  ['password', 'password|passwd|passphrase'],
  [
    'api_key',
    'api[_-]?key|(?:client|app|consumer|webhook|signing|shared)[_-]?secret|(?:access|signing|encryption)[_-]?key|secret(?:[_-]?access)?[_-]?key|[_-]secret',
  ],
  ['private_key', 'private[_-]?key'],
  ['token', `(?<!${OTHER}[_-]?)token|authorization`],
];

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
  { kind: 'token', find: /(?<!\d)\d{8,10}:[A-Za-z0-9_-]{35}(?![\w-])/g },
  { kind: 'token', find: /\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]*/g },
  { kind: 'token', find: /\b(?:Bearer|Basic|Token)\s{1,3}(?<s>[\w.~+/-]{12,}={0,2})/gi, accept: isOpaque },

  // Headers, as they are sent, and as code, JSON and a command line write them.
  {
    kind: 'token',
    find: new RegExp(
      `${HEADER}(?:Bearer|Basic|Token|Api-?Key|Bot|SSWS|Negotiate|NTLM)\\s{1,3}(?<s>${CREDENTIAL})`,
      'gi',
    ),
    accept: (s) => s.length >= 8 || /\d/.test(s),
  },
  // These schemes send a list of fields, so all of it goes, to the end of the line.
  {
    kind: 'token',
    find: new RegExp(
      `${HEADER}(?:Digest|OAuth|Hawk|Signature|AWS4-HMAC-SHA256|HMAC[\\w-]{0,20})\\s{1,3}(?<s>(?!\\[removed: )[^\\r\\n]{4,})`,
      'gi',
    ),
  },
  { kind: 'token', find: new RegExp(`${HEADER}(?<s>${CREDENTIAL})`, 'gi'), accept: isOpaque },
  {
    kind: 'api_key',
    find: new RegExp(`(?<![\\w-])X-(?:[a-z]{1,20}-){0,3}Api-?Key${ASSIGN}${VALUE}`, 'gi'),
    accept: isValue,
  },
  {
    kind: 'token',
    find: new RegExp(`(?<![\\w-])X-(?:[a-z]{1,20}-){0,3}(?:Token|Secret|Signature)${ASSIGN}${VALUE}`, 'gi'),
    accept: isValue,
  },
  // A cookie has the form name=value; one in quotes ends with them.
  {
    kind: 'token',
    find: new RegExp(
      `(?<![\\w-])(?:Set-)?Cookie${ASSIGN}(?:["'](?<q>${COOKIE}[^"'\\r\\n]{4,})|\\\\{1,3}"(?<e>${COOKIE}[^"\\\\\\r\\n]{4,})|(?<s>${COOKIE}[^\\r\\n]{4,}))`,
      'gi',
    ),
  },

  // Addresses: the part between the name and the host, and what a link carries.
  {
    kind: 'password',
    find: /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@]{0,200}:(?<s>(?!\[removed: )[^\s/@]{1,200})@/gi,
  },
  {
    kind: 'token',
    find: /[?&#](?:(?:access|refresh|id|auth|session|private|bot)_?token|api_?key|client_?secret|password|sig|signature|x-(?:amz|goog)-(?:signature|security-token))=(?<s>[^\s&#"'<>[\]\\]{8,})/gi,
  },
  // Names that a link also uses for other things.
  {
    kind: 'token',
    find: /[?&#](?:token|auth|key|secret|code)=(?<s>[^\s&#"'<>[\]\\]{8,})/gi,
    accept: (s) => isNoPhrase(s) || isOpaque(s),
  },
  { kind: 'token', find: /:\/\/(?<s>[^\s/:@[\]]{16,200})@/g, accept: isOpaque },
  {
    kind: 'token',
    find: /\b(?:hooks\.slack\.com\/(?:services|workflows|triggers)|discord(?:app)?\.com\/api\/(?:v\d{1,2}\/)?webhooks)\/(?<s>[\w/-]{10,})/gi,
  },

  // Command lines.
  {
    kind: 'password',
    find: new RegExp(`(?<![\\w-])--(?:password|passwd|passphrase|pass)(?:=|\\s{1,3})${VALUE}`, 'gi'),
    accept: (s) => isValue(s) || (hasDigitOrSign(s) && !/^[-$]/.test(s)),
  },
  {
    kind: 'api_key',
    find: new RegExp(`(?<![\\w-])--(?:[a-z]{1,20}-){0,2}(?:key|secret)(?:=|\\s{1,3})${VALUE}`, 'gi'),
    accept: isValue,
  },
  {
    kind: 'token',
    find: new RegExp(`(?<![\\w-])--(?:[a-z]{1,20}-){0,2}token(?:=|\\s{1,3})${VALUE}`, 'gi'),
    accept: isValue,
  },
  {
    kind: 'password',
    find: /\bcurl\b[^\n]{0,300}?\s(?:-u|--user)[\s=]{0,2}["']?[^\s:"']{1,100}:(?<s>(?!\[removed: )[^\s"']{1,200})/g,
    accept: (s) => !/^\d{1,6}$/.test(s) && !/^\$/.test(s),
  },
  { kind: 'password', find: /\bsshpass\s{1,3}-p\s{0,3}["']?(?<s>(?!\[removed: )[^\s"'$][^\s"']{0,200})/g },

  // Elements of XML.
  {
    kind: 'password',
    find: /<(?:\w{1,20}:)?(?:password|passwd|pwd)(?:\s[^<>]{0,100})?>\s{0,3}(?<s>[^<>\s]{4,200})(?=\s{0,3}<\/)/gi,
  },
  {
    kind: 'token',
    find: /<(?:\w{1,20}:)?(?:(?:access|auth|refresh|session)[_-]?token|token|api[_-]?key|(?:client[_-]?)?secret)(?:\s[^<>]{0,100})?>\s{0,3}(?<s>[^<>\s]{4,200})(?=\s{0,3}<\/)/gi,
    accept: isValue,
  },

  // Assignments.
  {
    kind: 'password',
    find: new RegExp(`(?<![\\p{L}\\d])${PASSWORD_WORD}${ASSIGN}${VALUE}`, 'giu'),
    accept: isPassword,
  },
  {
    kind: 'password',
    find: new RegExp(`(?<![\\p{L}\\d])${PASSWORD_WORD}(?:\\s+(?:is|ist|es|est|was|to))\\s+${VALUE}`, 'giu'),
    accept: (s, m) => hasDigitOrSign(s) && !TO_ADDRESS.test(m[0]),
  },
  {
    kind: 'api_key',
    find: new RegExp(`(?<![A-Za-z\\d])(?:\\w{1,40}_)?${SECRET_WORD}${ASSIGN}${VALUE}`, 'gi'),
    accept: isOpaque,
  },
  {
    kind: 'token',
    find: new RegExp(`(?<![A-Za-z\\d])(?:\\w{1,40}_)?${TOKEN_WORD}${ASSIGN}${VALUE}`, 'gi'),
    accept: (s, m) => isOpaque(s) && !OTHER_TOKEN.test(m[0]),
  },
  // In code and settings any name can end so. A colon counts there only when a quote stands on one of its sides.
  ...ENDINGS.map(([kind, ending]): Pattern => ({
    kind,
    find: new RegExp(
      `(?<![\\w-])(?:[A-Za-z][\\w.-]{0,60}?)?(?:${ending})(?:\\s{0,3}(?::=|=>?(?!=))\\s{0,3}|\\\\{0,3}["']\\s{0,3}(?::|=>)\\s{0,3}|:\\s{0,3}(?=\\\\{0,3}["']))${VALUE}`,
      'gi',
    ),
    accept: isValue,
  })),

  // In groups or in one piece, with the date and the code of the card behind it. A dot stands only between groups.
  {
    kind: 'card_number',
    find: new RegExp(
      String.raw`(?<![\w.,-])(?:\d{4}(${GAP}|\.)\d{4}\1\d{4}\1\d{4}|\d{4}(${GAP}|\.)\d{6}\2\d{5}|\d{13,19}(?=${GAP}\d))(?!\w)`,
      'g',
    ),
    accept: isCard,
  },
  {
    kind: 'card_number',
    find: new RegExp(String.raw`(?<![\w.,-])\d(?:${GAP}?\d){12,18}(?![\w]|[.,-]\d)`, 'g'),
    accept: isCard,
  },

  ...CODE_PATTERNS,
];

/** All that an `accept` calls and reads, so that a verdict can say by which rules it was reached (`pictures/secrets.ts`). */
export const PATTERN_PARTS = {
  ...{
    hasDigitOrSign,
    isNoPhrase,
    looksRandom,
    isPhrase,
    isOpaque,
    isMixed,
    NO_VALUE,
    isValue,
    ABOUT_A_VALUE,
  },
  ...{ isCall, isReference, isPassword, UUID, CARD_WORD, isCard, OTHER_TOKEN, TO_ADDRESS },
};

interface SecretName {
  name: RegExp;
  kind: RedactKind;
  /** Which values are secrets; every text when it is missing. */
  accept?: (value: string) => boolean;
  /** A number under this name is a secret too. */
  numbers?: boolean;
}
/** The names in JSON whose value is a secret. */
export const SECRET_NAMES: readonly SecretName[] = [
  { name: /^(?:password|passwd|passphrase|passcode)$/i, kind: 'password', numbers: true },
  { name: /^(?:pass|pwd)$/i, kind: 'password' },
  {
    name: /^(?:x[_-])?(?:api[_-]?key|client[_-]?secret|secret|secret[_-]?key|secret[_-]?access[_-]?key)$/i,
    kind: 'api_key',
  },
  { name: /^private[_-]?key$/i, kind: 'private_key' },
  {
    name: /^(?:(?:access|refresh|id|bearer|session|auth|bot)[_-]?token|(?:proxy-)?authorization|(?:set-)?cookie)$/i,
    kind: 'token',
  },
  {
    name: /^(?:otp|one[_-]?time[_-]?(?:code|password)|verification[_-]?code)$/i,
    kind: 'one_time_code',
    numbers: true,
  },
  ...ENDINGS.map(([kind, ending]) => ({
    name: new RegExp(`(?:${ending})$`, 'i'),
    kind,
    accept: isValue,
  })),
];
