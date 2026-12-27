import type { Json, JsonObject } from '@xinu/proto';
import { broken, tooLarge } from './limits.ts';
import type { Package } from './package.ts';

// A pass of the Wallet (`.pkpass`): a zip with one text about a journey or an event, some pictures and a signature. Its text
// alone is read. Nobody here checks the signature, so a pass proves no more than the mail that it came with. Its pictures and
// what a scanner reads stay closed, and the web service that it names is never asked and never named.

export const PASS = 'pass.json';
const MOST_BYTES = 1024 * 1024;
const MOST_LINES = 200;
/** The back of a pass can hold the terms of the whole airline. */
const MOST_VALUE = 600;
const STYLES = ['boardingPass', 'eventTicket', 'generic', 'storeCard', 'coupon'] as const;
/** The back comes last, as it says the least of a booking. */
const SIDES = ['headerFields', 'primaryFields', 'secondaryFields', 'auxiliaryFields', 'backFields'] as const;
const TRAVELS: Readonly<Record<string, string>> = {
  ...{ PKTransitTypeAir: 'flight', PKTransitTypeTrain: 'train', PKTransitTypeBus: 'bus' },
  ...{ PKTransitTypeBoat: 'ferry' },
};

/** What stands before a text, and the text. */
export type PassLine = [label: string, value: string];

const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const objectsIn = (v: Json | undefined): JsonObject[] => (Array.isArray(v) ? v.filter(isObject) : []);
const plain = (v: Json | undefined): string =>
  typeof v === 'string' || typeof v === 'number'
    ? String(v)
        .replaceAll(/[\s\p{Cc}]+/gu, ' ')
        .trim()
        .slice(0, MOST_VALUE)
    : '';
/** `departureAirportCode` is `departure airport code`. */
const asWords = (key: string): string => key.replaceAll(/(?<=[a-z0-9])(?=[A-Z])/g, ' ').toLowerCase();

async function textIn(p: Package, name: string): Promise<string> {
  const all: Buffer[] = [];
  let size = 0;
  for await (const chunk of p.stream(name)) {
    size += chunk.length;
    if (size > MOST_BYTES) throw tooLarge('the text of the pass is larger than 1 MB');
    all.push(chunk);
  }
  const bytes = Buffer.concat(all);
  const mark = bytes.subarray(0, 2).toString('hex');
  if (mark === 'fffe') return bytes.subarray(2).toString('utf16le');
  if (mark === 'feff')
    return Buffer.from(bytes.subarray(2, bytes.length - (bytes.length % 2)))
      .swap16()
      .toString('utf16le');
  return bytes.toString('utf8').replace(/^\uFEFF/, '');
}

/** The words of a pass that is written in several languages stand in a list beside it. English comes first, as in our own. */
async function wordsBeside(p: Package): Promise<ReadonlyMap<string, string>> {
  const lists = p.names.filter((n) => /^[\w-]+\.lproj\/pass\.strings$/i.test(n)).sort();
  const name = lists.find((n) => /^en[.-]/i.test(n)) ?? lists[0];
  if (name === undefined) return new Map();
  const unmarked = (s: string): string =>
    s.replaceAll(/\\(?:U([0-9a-fA-F]{4})|([^]))/g, (_, code: string | undefined, x: string | undefined) =>
      code === undefined ? (x === 'n' ? ' ' : (x ?? '')) : String.fromCharCode(parseInt(code, 16)),
    );
  const pairs = (await textIn(p, name)).matchAll(/"((?:[^"\\]|\\[^])*)"\s*=\s*"((?:[^"\\]|\\[^])*)"\s*;/g);
  return new Map([...pairs].map(([, key = '', value = '']) => [unmarked(key), unmarked(value)]));
}

/** What a pass says, line for line. Times stand there as the pass writes them. */
export async function passLines(p: Package): Promise<PassLine[]> {
  let pass: Json;
  try {
    pass = JSON.parse(await textIn(p, PASS)) as Json;
  } catch (e) {
    if (e instanceof SyntaxError) throw broken('its text is no pass');
    throw e;
  }
  if (!isObject(pass)) throw broken('its text is no pass');
  const beside = await wordsBeside(p);
  const said = (v: Json | undefined): string => {
    const text = typeof v === 'string' ? (beside.get(v) ?? v) : v;
    return plain(text);
  };
  const lines: PassLine[] = [
    ['Issued by', said(pass['organizationName'])],
    ['About', said(pass['description'])],
    ['Named', said(pass['logoText'])],
    ...(pass['voided'] === true ? [['State', 'not valid any more'] as PassLine] : []),
    ['Time', plain(pass['relevantDate'])],
    ...objectsIn(pass['relevantDates']).flatMap((d): PassLine[] => [
      ['Time', plain(d['date'])],
      ['From', plain(d['startDate'])],
      ['To', plain(d['endDate'])],
    ]),
  ];
  for (const style of STYLES) {
    const face = pass[style];
    if (!isObject(face)) continue;
    lines.push(['Kind', TRAVELS[plain(face['transitType'])] ?? '']);
    const fields = SIDES.flatMap((side) => objectsIn(face[side]));
    for (const f of fields) lines.push([said(f['label']) || asWords(plain(f['key'])), said(f['value'])]);
    // What the pass says for programs. A field has its own as well.
    for (const s of [face['semantics'], ...fields.map((f) => f['semantics'])]) lines.push(...meant(s));
  }
  lines.push(...meant(pass['semantics']));
  const seen = new Set<string>();
  return lines
    .filter(([label, value]) => {
      const key = `${label}\n${value}`;
      return value !== '' && !seen.has(key) && seen.add(key);
    })
    .slice(0, MOST_LINES);
}
const meant = (v: Json | undefined): PassLine[] =>
  isObject(v) ? Object.entries(v).map(([key, x]) => [asWords(key), plain(x)]) : [];
