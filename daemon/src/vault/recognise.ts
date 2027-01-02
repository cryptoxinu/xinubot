import type { RedactKind } from '../ports.ts';
import { secretsIn } from '../redact/pattern-redactor.ts';
import { PLACEHOLDERS } from '../redact/patterns.ts';
import { reading } from '../redact/remembered.ts';
import { withoutMark } from './asked.ts';
import { clauses, isOtherTalk, isRemark, isToWhom, undescribed } from './clauses.ts';
import { cueOf } from './cues.ts';
import { endOfWords } from './doubt.ts';
import { alsoRead, atEdges } from './edges.ts';
import { figures, withSigns } from './figures.ts';
import { type Before, contextOf, follows } from './followup.ts';
import { cardParts, forms } from './forms.ts';
import { given } from './given.ts';
import { type Found, type FoundBy, isSecretField } from './kinds.ts';
import { isListed } from './listed.ts';
export type { Before, Found };
export { contextOf };
import { isDay, isInDate, isMoment, isSeason } from './moment.ts';
import { nextSentence } from './next-sentence.ts';
import { isPhone } from './phone.ts';
import { MOST_FINDS, limited } from './limit.ts';
import { cells, isDocument, isTold, unmarked } from './markup.ts';
import { phrases } from './phrases.ts';
import { opensNothing } from './opens-nothing.ts';
import { isNumberOfAParcel } from './reference.ts';
import { NUMBER_WORDS, bare, isAddress, isNumber, isOdd, isStrong, tokens } from './text.ts';
import { inList } from './several.ts';
import { company, names, pairs, words } from './words.ts';

interface Place {
  start: number;
  end: number;
}

const FENCED = /^([ \t]{0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\1\2[^\n]*$|(?![\s\S]))/gm;
const STANDS_FOR_ANOTHER = /\[vault: [^\][\n]{0,400}\]/g;
/**
 * The text as its words are read: a block of code, a placeholder and a stand-in hold no words of the owner's, and
 * nothing is read across them. Every place stays the same.
 */
const spoken = (text: string): string =>
  [FENCED, PLACEHOLDERS, STANDS_FOR_ANOTHER].reduce(
    (t, part) => t.replace(part, (m) => ` ${'.'.repeat(Math.max(0, m.length - 2))} `.slice(0, m.length)),
    text,
  );

const NET: Readonly<Record<RedactKind, Pick<Found, 'kind' | 'field'>>> = {
  api_key: { kind: 'key', field: 'key' },
  token: { kind: 'key', field: 'key' },
  private_key: { kind: 'key', field: 'key' },
  password: { kind: 'login', field: 'password' },
  card_number: { kind: 'card', field: 'number' },
  one_time_code: { kind: 'code', field: 'code' },
};
/** What the redactor would take out, as something to keep. */
const net = (text: string, from = 0): Found[] =>
  secretsIn(text).map((s) => {
    const { start, end } = unset(text, s);
    return { start: from + start, end: from + end, ...NET[s.kind], by: 'net' };
  });
/** "**x**." and "`x`": the marks around a value are the type it is set in. */
function unset(text: string, { start, end }: Place): Place {
  const [, mark = '', value = ''] = /^(\*\*|`)([^*`\s]{4,})\1[.,;:!?)]*$/.exec(text.slice(start, end)) ?? [];
  const from = start + mark.length;
  return value === '' ? { start, end } : { start: from, end: from + value.length };
}

const RANK: Readonly<Record<FoundBy, number>> = {
  owner: 5,
  form: 4,
  word: 3,
  reader: 2,
  model: 2,
  net: 1,
  pair: 0,
};
const PLAIN = new Set(['user', 'network', 'expiry', 'routing']);
const isPlainField = (f: Found): boolean => PLAIN.has(f.field);
/**
 * Finds that share a character become one, so that no rest of a longer secret stays behind. It is what the surest of
 * them says, and a secret whenever one of them is.
 */
function merge(found: readonly Found[]): Found[] {
  const out: Found[] = [];
  for (const f of [...found].sort((a, b) => a.start - b.start || b.end - a.end)) {
    const last = out.at(-1);
    if (last === undefined || f.start >= last.end) {
      out.push({ ...f });
      continue;
    }
    const plain = Number(isPlainField(last)) - Number(isPlainField(f));
    const surer = plain !== 0 ? plain > 0 : RANK[f.by] > RANK[last.by];
    if (surer) Object.assign(last, { kind: f.kind, field: f.field, by: f.by });
    // A form is a proof, and more words are another reading. A guess at a part of them ends no doubt.
    if ((surer && f.by !== 'word') || f.end > last.end) delete last.doubt;
    last.end = Math.max(last.end, f.end);
  }
  return out;
}

/**
 * The words of a code that is good for a minute and for nothing after it. "Login" and "sign in" alone are no such words:
 * the code of a copier or a kiosk is there to stay, and what is dropped cannot be brought back.
 */
const SIGN_IN =
  /(?<!\p{L})(?:verification|authentication|one[- ]time|otps?|2fa|mfa|sms|two[- ](?:factor|step)|expires?|expiring|best(?:ä|ae)tigungs\w{0,6}|verifizierungs\w{0,6}|einmal\w{0,6}|l(?:ä|ae)uft ab|verificatie\w{0,5}|caduca|expira|expire|scade|verloopt|verificaci[óo]n|v[ée]rification|verifica[çc][ãa]o|verifica)(?!\p{L})|(?:just |they |it )?(?:texted|sent|emailed) me|(?:verify|confirm) your/iu;
/** The words of a code that is there to stay. In doubt it is kept (R-311, point 4). */
const LASTING =
  /(?<!\p{L})(?:doors?|alarm|gate|garage|locks?|lock ?box|locker|mailbox|safe|entry|building|keypad|combo|combination|backup|recovery|licen[cs]e|activation|membership|company|discount|voicemail|pins?|pincode|access|bike|shed|pass(?:word|wort)|kennwort)(?!\p{L})/iu;
const AROUND = 60;
/**
 * The codes of a sign-in: taken out of a message and not kept (R-313). One is found only with words of signing in on
 * its own line, and never beside a word for a lock.
 */
export function signInCodes(text: string): Place[] {
  const lettered = [...text.matchAll(LETTERED)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
  const found = secretsIn(text).filter((s) => s.kind === 'one_time_code');
  return [
    ...lettered.filter(
      (s) =>
        /cod(?:e|igo|ice)|código/i.test(text) &&
        !BOUGHT.test(text) &&
        (isInContext(text, s) || isSent(text, s)),
    ),
    ...found.filter(
      (s) => !lettered.some((l) => l.start <= s.start && s.end <= l.end) && isInContext(text, s),
    ),
  ].map(({ start, end }) => ({ start, end }));
}
/** "G-448213": some senders put a letter before the figures. */
const LETTERED = /(?<![\w-])[A-Z]{1,3}-\d{4,8}(?![\w-])/g;
const BOUGHT =
  /(?<!\p{L})(?:promo\p{L}*|voucher|coupon|gift|order|booking|parcel|ticket|flight|gutschein\p{L}*|rabatt\p{L}*|descuento|remise|sconto)(?!\p{L})/iu;
/** "FB-55821 is your confirmation code": the form in which a sender writes it. */
const isSent = (text: string, s: Place): boolean =>
  /^ (?:is|ist|es|est|è|é) (?:your|dein|ihr|tu|su|votre|ton|il tuo|o seu) [^\n.]{0,40}?c[oó]d(?:e|igo|ice)(?!\p{L})/iu.test(
    text.slice(s.end, s.end + 80),
  ) && !LASTING.test(text.slice(s.end, s.end + AROUND).split('\n')[0] ?? '');
function isInContext(text: string, s: Place): boolean {
  const before =
    text
      .slice(Math.max(0, s.start - AROUND), s.start)
      .split('\n')
      .at(-1) ?? '';
  const after = text.slice(s.end, s.end + AROUND).split('\n')[0] ?? '';
  const around = `${before} ${after}`;
  return SIGN_IN.test(around) && !LASTING.test(around);
}

/** What code found, with what the reader adds, each with its edges decided. Where the reader names less, both are kept. */
export const withReader = (text: string, found: readonly Found[], more: readonly Found[]): Found[] =>
  atEdges(text, more.length === 0 ? found : merge([...found.map((f) => alsoRead(text, f, more)), ...more]));

/** What the redactor still finds in the parts that stay once `taken` is out. */
export function leftIn(text: string, taken: readonly Place[]): Found[] {
  const more: Found[] = [];
  let at = 0;
  for (const p of [...taken].sort((a, b) => a.start - b.start)) {
    if (p.start > at) more.push(...net(text.slice(at, p.start), at));
    at = Math.max(at, p.end);
  }
  return [...more, ...net(text.slice(at), at)];
}

/**
 * Everything code takes out of the owner's words, in the order of the text (R-312, steps 1 to 3). `before` is what the
 * owner's message before this one leaves open.
 */
export function recognise(text: string, before?: Before): Found[] {
  return reading(() => {
    const isMarked = isDocument(text);
    const said = isMarked ? unmarked(spoken(text)) : spoken(text);
    return text.length <= PIECE ? read(text, said, isMarked, before) : inPieces(text, said, isMarked);
  });
}

/** What a manual writes in the place of a value, and what a program reads the value from. */
const EXAMPLE =
  /^(?:postgres|root|admin|minioadmin|test|user|guest|string|required|optional|hashed|anything|your|my|changeme|hunter2)\w{0,12}$|^:|\$\{?[A-Za-z_]|\.\.\.|\($|\(.*\w$|(?:example|sample|dummy|placeholder|pass(?:word)?|secret|abc|xyz|token|test)[-_]?\d{0,6}\W{0,3}$|x{4}|honeypot|canary|^[\W_]*$|^0+$/i;
/** "hashedPassword", "TokenString" */
const IS_VARIABLE = /^[A-Za-z]*[a-z][A-Z][A-Za-z]*$/;
/** The digits of a card as people group them. A drawing is a long run of small numbers. */
const IS_GROUPED = /^\d{13,19}$|^\d{4}(?:[ -]\d{4}){3}$|^\d{4}[ -]\d{6}[ -]\d{5}$/;
/** The values in a program, or in a manual for one: a word beside a number says nothing of a lock there. */
export const recogniseProgram = (text: string): Found[] =>
  merge([...forms(text), ...net(text)]).filter((f) => {
    const value = text.slice(f.start, f.end);
    if (f.kind === 'card') return IS_GROUPED.test(value) && !/^0+$/.test(value);
    // A real key is long, and holds the letters of any of these words by chance.
    return value.length > 60 || !(EXAMPLE.test(value) || IS_VARIABLE.test(value));
  });

/** So long that no message of a chat is longer: what stands in one sentence is read in one go. */
const PIECE = 8_000;
/** A long text is read piece by piece, so that the time grows with its length and not with the square of it. */
function inPieces(text: string, said: string, isMarked: boolean): Found[] {
  const found: Found[] = [];
  let secrets = 0;
  for (let from = 0; from < text.length && secrets <= MOST_FINDS;) {
    const to = endOfPiece(text, from);
    for (const f of read(text.slice(from, to), said.slice(from, to), isMarked)) {
      found.push({ ...f, start: from + f.start, end: from + f.end });
      if (isSecretField(f.kind, f.field)) secrets++;
    }
    from = to;
  }
  // A key can be longer than a piece.
  const all = secrets > MOST_FINDS ? found : merge([...found, ...net(text)]);
  return limited([text], [all]).found[0] ?? [];
}
/** The end of a line, of a sentence or of a word, the best that the piece has. */
function endOfPiece(text: string, from: number): number {
  if (text.length - from <= PIECE) return text.length;
  const piece = text.slice(from, from + PIECE);
  const line = piece.lastIndexOf('\n');
  if (line > 0) return from + line + 1;
  const sentence = /^[\s\S]*[.!?;]\s/.exec(piece)?.[0].length ?? 0;
  if (sentence > 0) return from + sentence;
  const word = piece.search(/\s\S*$/);
  if (word > 0) return from + word + 1;
  const next = text.slice(from + PIECE).search(/\s/);
  return next < 0 ? text.length : from + PIECE + next + 1;
}

/** "This email and password: pat@example.org / Zz31!kkpp": the address before the sign is the name, not the password. */
const asUser = (text: string, f: Found): Found =>
  f.field === 'password' &&
  isAddress(text.slice(f.start, f.end)) &&
  /^\s{0,3}[/|]\s{0,3}\S/.test(text.slice(f.end, f.end + 8))
    ? { ...f, field: 'user' }
    : f;

function read(text: string, said: string, isMarked: boolean, before?: Before): Found[] {
  const list = tokens(said);
  const byForm = forms(text);
  const byNet = net(text).map((f) => asUser(text, f));
  const cards = [...byNet, ...byForm].filter((f) => f.kind === 'card').flatMap((c) => cardParts(text, c));
  const { more, exact } = clauses(said, list);
  const wide = [
    ...words(said, list),
    ...figures(said, list),
    ...phrases(said, list),
    ...more,
    ...nextSentence(said, list),
    ...given(said, list),
  ];
  const named = [
    ...exact,
    ...wide
      .filter((f) => !exact.some((e) => f.start <= e.start && e.end <= f.end))
      .filter((f) => f.field !== 'password' || !isRemark(text.slice(f.start, f.end)))
      .filter((f) => !isOtherTalk(text, f))
      .map((f) => undescribed(text, f))
      .filter((f, _, all) => !isToWhom(text, f, all)),
  ];
  const byWord = isMarked ? [...named.filter((f) => isTold(said, list, f)), ...cells(text)] : named;
  const signed = byWord
    .filter((f) => f.kind !== 'code' || !isPhone(said, list, f))
    .filter((f) => !isMoment(text.slice(f.start, f.end), text) && !isInDate(text, f))
    .filter((f) => f.kind !== 'bank' || !isDay(text.slice(f.start, f.end)))
    .filter((f) => f.kind !== 'code' || !isSeason(text.slice(f.start, f.end), text.slice(0, f.start)))
    .map((f) => withSigns(list, f))
    .map((f) => endOfWords(text, f));
  // The number of a parcel or of a line in a list is none.
  const isOwn = (f: Found): boolean =>
    !isNumberOfAParcel(said, f, list) && !isListed(text, f) && !opensNothing(text, f);
  const listed = isMarked ? [] : inList(list, signed);
  const byWords = [...signed, ...listed, ...pairs(list, isMarked)].filter(isOwn);
  // "No sorry, 55019977": the number of a member that is none must not stand before what the last message says of it.
  const first = withoutMembers(text, [...byForm, ...byWords, ...cards, ...byNet]);
  if (first.length === 0 && before !== undefined) first.push(...follows(said, before).filter(isOwn));
  let found = merge([...first, ...company(list, first, isMarked)]).map((f) => withoutMark(text, f));
  const codes = signInCodes(text);
  // A value that a code of a sign-in is only a part of is no code of a sign-in.
  found = found.filter((f) => !codes.some((c) => c.start <= f.start && f.end <= c.end));
  found = withoutMembers(text, merge(atEdges(text, merge(names(list, found)))));
  if (found.length === 0 && codes.length === 0) return found;
  // With one part out, what is left of the text can read as a secret again.
  for (let more = leftIn(text, [...found, ...codes]); more.length > 0;) {
    found = merge([...found, ...more]);
    more = leftIn(text, [...found, ...codes]);
  }
  return found;
}

/**
 * "Use the membership number …", "our company code is …": it is given for a bot to use, or gives a price to who has it. A
 * gift card is money, and a green card a paper of a person.
 */
const IS_FOR_USE =
  /(?<!\p{L})(?:(?:use|using|enter|type|gift ?cards?|vouchers?|green card|carta d['’]identit[àa])(?!\p{L})[^.!?\n]{0,60}|(?:company|corporate|corp|discount) (?:rate )?(?:code|id)(?!\p{L})[^.!?\n]{0,40})$/iu;
/**
 * The number of a member or of a programme is printed on letters and cards and opens nothing by itself. Beside the PIN or
 * the password that goes with it, it is the name in a login, and the two are kept together.
 */
function withoutMembers(text: string, found: readonly Found[]): Found[] {
  const isLogin = found.some((f) => f.kind !== 'membership' && isSecretField(f.kind, f.field));
  const isKept = (f: Found): boolean => f.kind !== 'membership' || IS_FOR_USE.test(text.slice(0, f.start));
  return isLogin ? [...found] : found.filter(isKept);
}

/** Something that looks like a value beside a word for a secret, or on its own like one. */
export function mayHold(text: string): boolean {
  const list = tokens(spoken(text));
  if (list.some((t) => isStrong(t.text))) return true;
  const named = list.some((t) => cueOf(bare(t.text)) !== undefined);
  return named && list.some((t) => isOdd(t.text) || isNumber(t.text) || NUMBER_WORDS.has(bare(t.text)));
}
