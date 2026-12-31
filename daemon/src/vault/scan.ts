import type { Kind } from './kinds.ts';
import { KINDS } from './kinds.ts';
import type { Typed } from './left-out.ts';
import { machineLines } from './machine-lines.ts';
import { recognise } from './recognise.ts';

/** What a paper turned out to be. */
export interface Scanned extends Typed {
  /** The figures passed the check that the card or the paper itself carries. Else the owner is asked to look at them. */
  isChecked: boolean;
}

/** The groups of a card, in one line or under each other, as a reader of pictures finds them. */
const CARD = /(?<![\d-])(?:3[47]\d{2}\s{0,4}\d{6}\s{0,4}\d{5}|\d{4}(?:\s{0,4}\d{4}){3})(?!\d|\s{0,4}-\d)/g;
const DATE = /(?<![\d/])(0[1-9]|1[0-2]) ?\/ ?(?:20)?(\d{2})(?![\d/])/g;
/** Only where the card says what it is, or right behind the last four figures on the back of it. */
const CODE = /(?<!\p{L})(?:cvv2?|cvc2?|cid|security code)(?!\p{L})[^\d\n]{0,12}(\d{3,4})(?!\d)/iu;
const ON_THE_BACK = /(?<!\d)(\d{4}) (\d{3})(?!\d)/g;

/**
 * What is in the text that a device has read on a photo of one thing (R-522, R-705). Nothing is guessed: where code does
 * not know what it is, or knows several things, the whole text is one note, which the owner sees and can put right.
 */
export function sortScan(raw: string): Scanned {
  const text = raw
    .normalize('NFKC')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n[\s]*/g, '\n')
    .trim();
  return paperOf(text) ?? cardOf(text) ?? oneThing(text) ?? note(text);
}

const note = (text: string): Scanned => ({
  ...{ kind: 'note', title: '', fields: [{ name: 'text', value: text }], isChecked: false },
});

function paperOf(text: string): Scanned | null {
  const paper = machineLines(text);
  if (paper === null) return null;
  const { number, expiry, isPassport, isChecked } = paper;
  return {
    ...{ kind: 'identity', title: isPassport ? 'Passport' : 'Identity card', isChecked },
    fields: [
      { name: 'number', value: number },
      ...(expiry === null ? [] : [{ name: 'expiry', value: expiry }]),
    ],
  };
}

function cardOf(text: string): Scanned | null {
  const numbers = new Set(
    [...text.matchAll(CARD)].map((m) => m[0].replace(/\s+/g, ' ')).filter((n) => isCard(n)),
  );
  const [number, ...others] = [...new Set([...numbers].map((n) => n.replace(/ /g, '')))];
  if (number === undefined || others.length > 0) return null;
  // "Valid from" stands beside "valid thru": the later one is the end.
  const until = [...text.matchAll(DATE)]
    .map(([, month = '', year = '']) => ({ month, year }))
    .sort((a, b) => `${a.year}${a.month}`.localeCompare(`${b.year}${b.month}`))
    .at(-1);
  const behind = [...text.matchAll(ON_THE_BACK)].find((m) => number.endsWith(m[1] ?? ''))?.[2];
  const code = CODE.exec(text)?.[1] ?? behind;
  return {
    ...{ kind: 'card', title: '', isChecked: true },
    fields: [
      { name: 'number', value: number },
      ...(until === undefined ? [] : [{ name: 'expiry', value: `${until.month}/${until.year}` }]),
      ...(code === undefined ? [] : [{ name: 'code', value: code }]),
    ],
  };
}
/** The one recogniser says it: a number that passes the check of cards and is no other thing. */
const isCard = (number: string): boolean =>
  recognise(number).some(
    (f) => f.kind === 'card' && f.field === 'number' && f.end - f.start === number.length,
  );

/** The label of a router, a sheet with a code, the card of a club: what a message with these words would give. */
function oneThing(text: string): Scanned | null {
  const found = recognise(text);
  const kinds = new Set(found.map((f) => f.kind));
  const [kind, ...more] = kinds;
  if (kind === undefined || more.length > 0 || kind === 'note') return null;
  const fields = found.map((f) => ({ name: f.field, value: text.slice(f.start, f.end) }));
  const names = new Set(fields.map((f) => f.name));
  const hasSecret = KINDS[kind as Kind].secret.some((n) => names.has(n));
  if (names.size !== fields.length || !hasSecret || found.some((f) => f.isPart === true)) return null;
  return { kind, title: '', fields, isChecked: found.every((f) => f.by === 'form') };
}
