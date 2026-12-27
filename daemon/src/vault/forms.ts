import type { Found, Kind } from './kinds.ts';
import { wordLists } from './word-list.ts';

const DIGIT: Readonly<Record<string, string>> = {
  ...{ zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4', five: '5' },
  ...{ six: '6', seven: '7', eight: '8', nine: '9' },
};
/** Digits as they are spoken, as figures: "four one one one" is "4111". */
export const spokenDigits = (said: string): string =>
  said
    .toLowerCase()
    .split(/[ ,-]+/)
    .map((w) => DIGIT[w] ?? (/^\d+$/.test(w) ? w : ''))
    .join('');

function ibanOk(raw: string): boolean {
  const s = raw.replace(/\s/g, '').toUpperCase();
  // A reference for a payment has the same check and is no account.
  if (s.startsWith('RF') || s.length < 15 || s.length > 34) return false;
  const moved = s.slice(4) + s.slice(0, 4);
  let rest = 0;
  for (const c of moved) {
    const v = /\d/.test(c) ? c : String(c.charCodeAt(0) - 55);
    for (const digit of v) rest = (rest * 10 + Number(digit)) % 97;
  }
  return rest === 1;
}

/** Account numbers. The words after one can look like more groups of it: "BE68 5390 0754 7034 by Friday". */
function* ibans(text: string): Generator<{ start: number; end: number }> {
  const form = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/gi;
  for (let m = form.exec(text); m !== null; m = form.exec(text)) {
    let value = m[0];
    let isOne = ibanOk(value);
    while (!isOne && value.includes(' ')) {
      value = value.slice(0, value.lastIndexOf(' '));
      isOne = ibanOk(value) && value.replace(/\D/g, '').length >= FEWEST_DIGITS;
    }
    if (isOne) yield { start: m.index, end: m.index + value.length };
    form.lastIndex = m.index + value.length;
  }
}
/** Words after two letters and two digits pass the check now and then; the digits of an account they do not have. */
const FEWEST_DIGITS = 8;

function luhn(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  let sum = 0;
  for (const [i, c] of [...digits].reverse().entries()) {
    const d = Number(c) * (i % 2 === 1 ? 2 : 1);
    sum += d > 9 ? d - 9 : d;
  }
  return sum % 10 === 0;
}

/** Groups of one length, or groups that mix letters and digits. "SUPPLY-CHAIN-DEEP" and "ACME-TEST-0300" are names. */
const isKeyOfProduct = (groups: readonly string[]): boolean =>
  groups.filter((g) => /\d/.test(g) && /[A-Z]/.test(g)).length >= 2 ||
  (groups.every((g) => g.length === groups[0]!.length) && (groups.length > 3 || /\d/.test(groups.join(''))));

const MONEY =
  /(?<!\p{L})(?:bank\p{L}*|account|acct|transfer|wire|pay|paid|send|deposit|refund|rent|sort|routing|konto\p{L}*|\p{L}*konto|überweis\p{L}*|zahl\p{L}*|kaution|miete|blz|erstattung|cuenta|banco|transferencia|paga\p{L}*)(?!\p{L})/iu;
const BESIDE = String.raw`(?:[ \t]*[,;/|\n][ \t]*|[ \t]+(?:(?:and|und|y)[ \t]+)?)`;
/** An order or an invoice has a date and a number as well. */
const OF_AN_ORDER =
  /(?<!\p{L})(?:order|invoice|ticket|booking|rechnung|bestellung|auftrag|factura|pedido)(?!\p{L})/iu;
interface Two {
  bank: string;
  account: string;
  /** The two prove each other only where the message speaks of money. */
  isWeak: (bank: string) => boolean;
}
const isAba = (s: string): boolean =>
  [...s].reduce((sum, d, i) => sum + Number(d) * ([3, 7, 1][i % 3] ?? 0), 0) % 10 === 0 && !/^0+$/.test(s);
const isDate = (s: string): boolean => {
  const [a = 0, b = 0] = s.split('-').map(Number);
  return a <= 31 && b <= 12;
};
/** The two numbers of an account at a British, an American and a German bank, side by side and in either order. */
const ACCOUNTS: readonly (Two & { isOne?: (bank: string) => boolean })[] = [
  { bank: String.raw`\d{2}-\d{2}-\d{2}`, account: String.raw`\d{8}`, isWeak: isDate },
  { bank: String.raw`\d{9}`, account: String.raw`\d{6,12}`, isWeak: () => true, isOne: isAba },
  { bank: String.raw`[1-8]\d{7}`, account: String.raw`\d{10}`, isWeak: () => true },
];
/** "Fern Studio, 10-20-91, 44556671": nobody names the sort code, and beside the account it is one. */
function accounts(text: string): Found[] {
  const hasMoney = MONEY.test(text) && !OF_AN_ORDER.test(text);
  return ACCOUNTS.flatMap(({ bank, account, isWeak, isOne }) =>
    [
      `(?<bank>${bank})${BESIDE}(?<account>${account})`,
      `(?<account>${account})${BESIDE}(?<bank>${bank})`,
    ].flatMap((form) =>
      [...text.matchAll(new RegExp(String.raw`(?<![\w.-])${form}(?![\w-]|\.\d)`, 'dg'))].flatMap((m) => {
        const [b, a] = [m.indices?.groups?.['bank'], m.indices?.groups?.['account']];
        const said = m.groups?.['bank'] ?? '';
        if (b === undefined || a === undefined || isOne?.(said) === false) return [];
        if (!hasMoney && isWeak(said)) return [];
        const as = (p: readonly number[], field: string): Found => ({
          ...{ start: p[0] ?? 0, end: p[1] ?? 0, kind: 'bank', field },
          by: 'form',
        });
        return [as(b, 'routing'), as(a, 'number')];
      }),
    ),
  );
}
/** An account in Spain without the letters before it: two of its figures check the others. */
function isSpanish(said: string): boolean {
  const s = said.replace(/\D/g, '');
  const check = (digits: string): number => {
    const rest = 11 - ([...digits].reduce((sum, d, i) => sum + Number(d) * (2 ** i % 11), 0) % 11);
    return rest === 11 ? 0 : rest === 10 ? 1 : rest;
  };
  return (
    s.length === 20 &&
    !/^0+$/.test(s) &&
    `${check(`00${s.slice(0, 8)}`)}${check(s.slice(10))}` === s.slice(8, 10)
  );
}

/** Forms that prove themselves: a check digit, a prefix, a fixed layout (R-312, step 1). */
export function forms(text: string): Found[] {
  const found: Found[] = [];
  const add = (m: RegExpExecArray, kind: Kind, field: string, group = 0): void => {
    const value = m[group] ?? '';
    const start = m.index + m[0].lastIndexOf(value);
    found.push({ start, end: start + value.length, kind, field, by: 'form' });
  };
  for (const { start, end } of ibans(text))
    found.push({ start, end, kind: 'bank', field: 'number', by: 'form' });
  found.push(...accounts(text));
  for (const m of text.matchAll(/(?<![\w-])\d{4}[ -]?\d{4}[ -]?\d{2}[ -]?\d{10}(?![\w-])/g))
    if (isSpanish(m[0])) add(m, 'bank', 'number');
  for (const m of text.matchAll(/(?<![\w-])\d{3}-\d{2}-\d{4}(?![\w-])/g)) add(m, 'identity', 'number');
  // A card in the grouping of its scheme.
  for (const m of text.matchAll(
    /(?<![\w-])(?:3[47]\d{2}[ -]?\d{6}[ -]?\d{5}|\d{4}(?:[ -]?\d{4}){3})(?![\w-]|[ -]?\d{5})/g,
  )) {
    if (luhn(m[0])) add(m, 'card', 'number');
  }
  for (const m of text.matchAll(/(?<![\w-])[A-Z0-9]{4,6}(?:-[A-Z0-9]{4,6}){2,6}(?![\w-])/g)) {
    if (!/[A-Z]/.test(m[0]) || !isKeyOfProduct(m[0].split('-'))) continue;
    const restores = /(?:recovery|backup)[^\n.]{0,40}$/i.test(text.slice(Math.max(0, m.index - 60), m.index));
    if (restores) add(m, 'recovery', 'codes');
    else add(m, 'licence', 'key');
  }
  // The line of a passport that a machine reads.
  for (const m of text.matchAll(/(?<!\w)[A-Z0-9<]{30,44}(?!\w)/g))
    if (m[0].includes('<<')) add(m, 'identity', 'number');
  for (const m of text.matchAll(/\bWIFI:[^\n]{0,300}?;P:([^;\n]+);/g)) add(m, 'wifi', 'password', 1);
  for (const m of text.matchAll(/\bWIFI:[^\n]{0,300}?\bS:([^;\n]+);(?=[^\n]{0,300}\bP:)/g))
    add(m, 'wifi', 'network', 1);
  for (const m of text.matchAll(/\botpauth:\/\/[^\s]{0,500}?[?&]secret=([A-Z2-7]{16,})/gi))
    add(m, 'login', 'seed', 1);
  // A card as it is spoken: thirteen to nineteen digit words that pass the check.
  for (const m of text.matchAll(
    /\b(?:(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)\b[ ,-]*){13,19}/g,
  )) {
    const run = m[0].replace(/[ ,-]+$/, '');
    if (!luhn(spokenDigits(run))) continue;
    found.push({ start: m.index, end: m.index + run.length, kind: 'card', field: 'number', by: 'form' });
  }
  found.push(...wordLists(text));
  return found;
}

/** Beside a card number: the date it ends and the three or four digits on it. */
export function cardParts(text: string, card: Found): Found[] {
  const found: Found[] = [];
  const after = text.slice(card.end, card.end + 80);
  const date = /(?<![\d/])(?:0[1-9]|1[0-2]) ?\/ ?(?:\d{4}|\d{2})(?![\d/])/.exec(after);
  let from = 0;
  if (date !== null) {
    const start = card.end + date.index;
    found.push({ start, end: start + date[0].length, kind: 'card', field: 'expiry', by: 'form' });
    from = date.index + date[0].length;
  }
  const digits = /^[^\d\n]{0,24}?(?<!\d)(\d{3,4})(?![\d/-])/.exec(after.slice(from));
  if (digits !== null) {
    const start = card.end + from + digits[0].length - digits[1]!.length;
    found.push({ start, end: start + digits[1]!.length, kind: 'card', field: 'code', by: 'form' });
  }
  return found;
}
