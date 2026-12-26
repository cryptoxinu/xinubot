import type { Pattern } from './patterns.ts';

/**
 * Sign-in codes. "Code" is also a word for programs, areas, prices and parts, and a number is mostly just a number, so
 * one goes only when words of signing in stand near it, or when the text has the form of a message that brings a code.
 */

/** The words before "code" that make it another kind: an area code, an error code, a promo code. */
const OTHER = String.raw`(?<!(?<!\p{L})(?:area|zip|post|postal|error|exit|status|country|dial(?:ling|ing)?|source|promo|discount|coupon|voucher|order|product|item|sort|bar|qr|dress|response|reason|color|colour|tax|bank|branch|booking|flight|airport|currency|language|hs|naics|sic|project|reference)[ -])`;
/** The words after "code" that make it part of another thing: a code review, a code base. */
const COMPOUND = String.raw`(?![ -]?(?:review|base|freeze|owner|quality|change|coverage|path|line|file|snippet|size|length|block|section|editor|style|smell|estimate|page|point|number of)(?:e?s|e?d|ing|er)?(?![\p{L}\d]))`;
/** Words that mean a sign-in code by themselves. */
const SIGN_IN_CODE = String.raw`(?:(?:verification|security|confirmation|authentication|authenticator|authori[sz]ation|auth|login|log-?in|sign-?in|access|activation|recovery|backup|sms|2fa|mfa|two[ -](?:factor|step)|one[- ]time)[ -](?:pass)?codes?|one[- ]time (?:password|pin)|otps?|passcodes?|verification (?:number|pin)|(?:best(?:ä|ae)tigungs|sicherheits|verifizierungs|anmelde|einmal|zugangs|verificatie|inlog)codes?|(?:c[óo]digos?|codes?|codice) (?:de |d['’]|di )(?:un solo uso|verificaci[óo]n|v[ée]rification|verifica[çc][ãa]o|verifica|s[ée]curit[ée]|seguridad|seguran[çc]a|sicurezza|acceso|acesso|accesso|acc[èe]s|connexion|confirmaci[óo]n|confirmation))`;
const PLAIN_CODE = String.raw`${OTHER}(?:codes?|c[óo]digos?|codice)`;
const WORD = String.raw`(?<![\p{L}\d])(?:(?<own>${SIGN_IN_CODE})|(?<plain>${PLAIN_CODE}))(?![\p{L}\d])${COMPOUND}`;

/** A mail that shows each digit in a box of its own has a blank between any two. */
const NUMBER = String.raw`(?:[A-Z]-)?(?:\d(?: \d){3,7}(?! ?\d)|\d{3}[ -]\d{3}|\d{4,8})(?![\w%€]|[.,:/-]\d)`;
/** Several codes in a row count as one secret. */
const NUMBERS = String.raw`(?<s>${NUMBER}(?:(?:\s{0,2}[,;/]\s{0,2}|\s{1,3}(?:(?:and|or|und|oder|et|ou|y|o|e)\s{1,2})?)${NUMBER})*)`;
/** The codes in one find, each as it is typed: without blanks, and without the letter that its maker puts before it. */
export const codesOf = (found: string): string[] =>
  [...found.matchAll(new RegExp(NUMBER, 'g'))].map(([one]) =>
    one.replace(/^[A-Z]-/, '').replaceAll(/[ -]/g, ''),
  );
/** What makes the number a price or a count. */
const COUNTED = String.raw`(?!\s{0,2}(?:[$€£¥]|(?:usd|eur|gbp|chf|jpy|ils|dollars?|euros?|pounds?|francs?|cents?|lines?|rows?|files?|users?|people|requests?|days?|hours?|minutes?|seconds?|years?|words?|characters?|tests?|commits?|items?|bytes?|kb|mb|ms|km|zeilen|dateien|l[íi]neas|lignes)(?![\p{L}\d])))`;
const IS = String.raw`(?:is|are|ist|sind|lautet|lauten|es|son|est|sont|é|è)`;
/** What the code is for may have a number of its own, which stays: "for order 738291 is", "for your order no. 7: ". */
const ORDER = String.raw`(?<order> for (?:your |the )?order(?: number| no\.?)? ?#?\d{1,20}(?=\s{0,3}(?:${IS}(?!\p{L})|:)))?`;
/** Between the word and the number: nothing but signs, or a few words that end in "is" or a colon. */
const GAP = String.raw`(?<gap>(?:[^\d\n$€£¥]{0,40}?(?:(?<!\p{L})${IS}(?!\p{L})|[:=]))?[\s"'“”„*_<>()–—-]{0,6}(?:to be )?)`;

/** Words that say that somebody is signing in. */
const SIGNING_IN =
  /(?<!\p{L})(?:sign(?:ing)?[- ]?in|logg?(?:ing)?[- ]?in|verif(?:y|ying|ication)|authenticat\w{0,5}|confirm(?:ing)? (?:your|the|it)|one[- ]time|two[- ](?:factor|step)|2fa|mfa|password|passwort|anmeld\w{0,4}|einloggen|best[äa]tig\w{0,4}|connexion|connecter|v[ée]rifi\w{0,6}|iniciar sesi[óo]n|contrase[ñn]a|mot de passe)(?!\p{L})/iu;
const NEAR = 60;
/** The words around the find, on its own line. */
function signsIn(m: RegExpExecArray): boolean {
  const end = m.index + m[0].length;
  const before =
    m.input
      .slice(Math.max(0, m.index - NEAR), m.index)
      .split('\n')
      .at(-1) ?? '';
  const after = m.input.slice(end, end + NEAR).split('\n')[0] ?? '';
  return SIGNING_IN.test(`${before}${m[0]}${after}`);
}

/** "The confirmation code for the hotel is 77120934": the number of a booking, which one shows at a desk. */
const BOOKED =
  /^confirmation[ -]codes?\W+(?:for|of|from|at) (?:[\p{L}'’-]+ ){0,3}(?:hotel|hostel|flight|airline|booking|reservation|restaurant|trip|car|table|room|train|cruise)(?!\p{L})/iu;

/** So far above and below a number on a line of its own the words are looked for that say what it is. */
const AROUND = 200;
const SAYS_CODE = new RegExp(WORD, 'iu');
const IS_BOOKED =
  /(?<!\p{L})(?:hotel|hostel|flight|airline|booking|booked|reservation|restaurant|check-in|itinerary|rental|train|cruise|boarding)(?!\p{L})/iu;
/** What one does with a code that comes for a sign-in, and with no number of a booking. In doubt it is a secret. */
const IS_USED =
  /(?<!\p{L})(?:enter|expires?|valid (?:for|until)|minutes|(?:do not|don['’]t|never) (?:share|give)|code below|to (?:continue|finish|complete))(?!\p{L})/iu;
/** Words that only a message about a sign-in has, wherever in it they stand. "Sign in to see your booking" is none. */
const IS_SIGN_IN =
  /(?<!\p{L})(?:one[- ]time|otp|2fa|mfa|two[- ](?:factor|step)|verif(?:y|ying|ication)|authenticat\w{0,5}|new device|(?:sign|log)[- ]?in (?:attempt|request|code)|(?:do not|don['’]t|never) share|expires? in)(?!\p{L})/iu;
const FAR = 1000;
/** So many digits a code of a sign-in has at the most, as a rule. A booking whose number is as short is taken for one. */
const MOST_OF_CODE = 6;
/** `Hotel booking confirmed. Confirmation code: 77120934`: its paragraph speaks of a stay, a flight or a table alone. */
function isOfBooking(m: RegExpExecArray): boolean {
  if (!/^confirmation[ -]codes?(?!\p{L})/iu.test(m[0])) return false;
  if ((m.groups?.['s'] ?? '').replaceAll(/\D/g, '').length <= MOST_OF_CODE) return false;
  if (IS_SIGN_IN.test(m.input.slice(Math.max(0, m.index - FAR), m.index + m[0].length + FAR))) return false;
  const end = m.index + m[0].length;
  const before = m.input.slice(Math.max(0, m.index - AROUND), m.index).split(/\n\s*\n/);
  const after = m.input.slice(end, end + AROUND).split(/\n\s*\n/);
  const paragraph = `${before.at(-1) ?? ''}${m[0]}${after[0] ?? ''}`;
  const isBooked = BOOKED.test(m[0]) || IS_BOOKED.test(paragraph);
  return isBooked && !SIGNING_IN.test(paragraph) && !IS_USED.test(paragraph);
}
/** `Use the code below to sign in.`, and the number stands alone two lines further down. */
function saidAround(m: RegExpExecArray): boolean {
  const end = m.index + m[0].length;
  const around = `${m.input.slice(Math.max(0, m.index - AROUND), m.index)}\n${m.input.slice(end, end + AROUND)}`;
  const word = SAYS_CODE.exec(around);
  if (word === null) return false;
  const isSigningIn = SIGNING_IN.test(around);
  return isSigningIn || (word.groups?.['own'] !== undefined && !IS_BOOKED.test(around));
}

/** `Your code`, `Your Acme code`, `Code` at the start of a sentence: what stands before the word in such a message. */
const OPENS =
  /(?:^|[\n.!?:;,()[\]"'“”*>–—-])\s{0,3}$|(?<!\p{L})(?:[Yy]our|[Mm]y|[Tt]h(?:e|is)|[Nn]ew|[Dd]ein|[Ii]hr|[Tt]u|[Ss]u|[Vv]otre|[Tt]on) (?:\p{Lu}[\p{L}\d.&-]{0,20} ){0,2}$/u;
const BRAND = /^(?:\p{Lu}[\p{L}\d.&-]{0,20} ){0,2}$/u;
const YEAR = /^(?:19|20)\d\d$/;

/** All that an `accept` here calls and reads, as in `patterns.ts`. */
export const CODE_PARTS = {
  ...{ IS, SIGNING_IN, NEAR, signsIn, BOOKED, OPENS, BRAND, YEAR },
  ...{ isOfBooking, saidAround, AROUND, SAYS_CODE, IS_BOOKED, IS_USED, IS_SIGN_IN, FAR, MOST_OF_CODE },
};

export const CODE_PATTERNS: readonly Pattern[] = [
  {
    kind: 'one_time_code',
    find: new RegExp(`${WORD}${ORDER}${GAP}(?<![\\d$€£¥+#/.,-])${NUMBERS}${COUNTED}`, 'giu'),
    accept: (s, m) => {
      const gap = m.groups?.['gap'] ?? '';
      // The number comes right after the word and "is" or a colon.
      const said = new RegExp(`^\\s{0,3}(?:${IS}(?!\\p{L})|[:=])[^\\p{L}]*$`, 'iu').test(gap);
      if (YEAR.test(s) && !said) return false;
      if (isOfBooking(m)) return false;
      if (m.groups?.['order'] !== undefined) return said && m.groups['own'] !== undefined;
      if (m.groups?.['own'] !== undefined || signsIn(m)) return true;
      return said && OPENS.test(m.input.slice(Math.max(0, m.index - NEAR), m.index));
    },
  },
  {
    kind: 'one_time_code',
    find: new RegExp(
      `(?<![\\w$€£¥+#/.,-])(?<s>${NUMBER}) (?:is|ist|es|est|as) (?:your|the|my|dein|ihr|tu|su|votre) (?<gap>[^\\d\\n]{0,40}?)${WORD}`,
      'giu',
    ),
    accept: (_, m) => m.groups?.['own'] !== undefined || BRAND.test(m.groups?.['gap'] ?? '') || signsIn(m),
  },
  {
    kind: 'one_time_code',
    find: new RegExp(`(?<![^\\n])[^\\S\\n]{0,20}(?<s>${NUMBER})[^\\S\\n]{0,20}(?![^\\n])`, 'giu'),
    accept: (s, m) => !YEAR.test(s) && saidAround(m),
  },
];
