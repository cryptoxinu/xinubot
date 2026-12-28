import type { Json, JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { readMeta, writeMeta } from '../../gateway/meta.ts';
import { holdsUnseen } from '../../policy/odd-characters.ts';
import type { Tx } from '../../store/index.ts';
import { SENT_AS } from '../../vault/file-text.ts';
import { refusedHost } from '../../web/egress/addresses.ts';
import { shownText } from '../model.ts';
import {
  type Code,
  type Description,
  type Doing,
  MOST_BODY,
  checkDescription,
  isObject,
  sizeOf,
} from './check.ts';
import { codeOf } from './code.ts';
import { faultsOfNear, nearOf } from './near.ts';
import { outsideName } from '../../policy/outside-name.ts';

// Descriptions that a bot has written from the documents of a maker (R-468). The owner signs a text that is made here from
// the file, and what is kept is what that text says: a file that is another now is another connector, and asks again.

/** In bytes, as it came and as it is kept. */
const LONGEST_FILE = 32 * 1024;
/** Of a name that stands on a sheet, and of what the form asks for. */
const LONGEST_NAME = 40;
const MOST = 20;
const NUMBER = /^[\d.]+$/;
const isPublicName = (host: string): boolean =>
  !NUMBER.test(host) && !host.startsWith('[') && /^[^.].*\..*[^.]$/.test(host) && refusedHost(host) === null;
/** One of ours never begins like this, so no connector of a bot can stand in the place of one. */
const OWN = 'own_';
/** Code sets the host in brackets behind the name. A name with one of its own would say another place for the key. */
const PLACE_IN_NAME = /[\p{Ps}\p{Pe}]|[.\u3002\uff0e\uff61\u2024]\p{L}{2}/u;
/** Where the file itself begins in the text that is signed. */
const FILE = '\nThe whole file:\n';

const AT_HOME = 'a thing in your home';
export const hostOf = (d: Description): string => (nearOf(d) === null ? new URL(d.origin).host : AT_HOME);
/** Where there is no key, nothing has to be taken back. */
const NO_KEY = 'nothing: no key was made for it.';
/** Over the field for the key of a thing at home. A bot could write there that it wants a password. */
const KEY_AT_HOME = 'Key of this one thing';
/** The host stands beside a name that a bot gave, on the sheet and in Connections: the key goes there. */
export const calledOf = (d: Description): string => `${d.name} (${hostOf(d)})`;
const fail = (faults: readonly string[]): never => {
  throw new XinuError('invalid_argument', faults.slice(0, 12).join('; '), { field: 'description' });
};
const isTooLong = (v: unknown): boolean => Buffer.byteLength(JSON.stringify(v ?? null)) > LONGEST_FILE;
const isPlainName = (v: unknown): boolean =>
  typeof v === 'string' && v !== '' && v.length <= LONGEST_NAME && shownText(v) === v;

/** What is sent along to a lamp that is off stands in the sentence too, so it is no more than the body has room for. */
function faultsOfWakes([ability, { set, wakes }]: [string, Doing]): string[] {
  if (wakes === undefined) return [];
  const at = `abilities.${ability}.wakes`;
  const { body } = set ?? {};
  if (body === undefined) return [`${at} is sent with no body`];
  const both = Object.keys(wakes).filter((k) => Object.hasOwn(body, k));
  if (both.length > 0) return [`${at} has what the body has: ${both.join(', ')}`];
  const isLarge = sizeOf({ ...body, ...wakes }) > MOST_BODY;
  return isLarge ? [`${at} is larger than 2 KB with the body`] : [];
}

/** The description that a bot has given, or everything that is wrong with it, so that it can write a better one. */
export function ownDescription(given: unknown): Description {
  if (isTooLong(given)) fail(['the description is larger than 32 KB']);
  if (holdsUnseen(JSON.stringify(given ?? null)))
    fail(['the description has characters in it that nobody sees']);
  const file = isObject(given) ? given : {};
  const { name: called } = file;
  const name = typeof called === 'string' ? shownText(called) : '';
  // What it is for is said by code: a bot that read a page has only the word of the page.
  const can = { reads: [`your things at ${name} and how they are`], asks: [] };
  const { code, ...more } = file;
  const coded = code === undefined ? null : withoutTables(more, code);
  const checked = checkDescription({ ...(coded?.file ?? file), can }, coded !== null);
  const all = [...(coded?.faults ?? []), ...('faults' in checked ? checked.faults : [])];
  if (all.length > 0 || 'faults' in checked) return fail(all);
  // One order, so that the words for the owner stand in the same place of every file.
  const isNear = nearOf(checked.description) !== null;
  const d: Description = {
    ...{ ...checked.description, ...inOrder(checked.description.key, isNear) },
    ...(coded === null ? {} : { code: coded.code }),
  };
  if (isTooLong(d)) fail(['the description is larger than 32 KB']);
  const faults = [
    ...(d.slug.startsWith(OWN) ? [] : [`slug does not begin with ${OWN}`]),
    ...(isPlainName(d.name) ? [] : ['name is no plain name of 40 characters at most']),
    ...(PLACE_IN_NAME.test(d.name) ? ['name has brackets or an address in it'] : []),
    ...(d.key === undefined ? [] : faultsOfKey(d.key)),
    ...(isNear || isPublicName(new URL(d.origin).hostname) ? [] : ['origin is no name of a public host']),
    ...(isNear ? faultsOfNear(d) : []),
    // It is sent by itself, whenever a screen opens.
    ...(d.things.request.method === 'GET' ? [] : ['things.request.method is not GET']),
    ...Object.entries(d.abilities).flatMap(faultsOfWakes),
  ];
  return faults.length === 0 ? d : fail(faults);
}

/** With a program there are no tables: of the things only their kind stands there, which is the word of the bot. */
function withoutTables(file: JsonObject, given: Json): { file: JsonObject; code: Code; faults: string[] } {
  const things = isObject(file['things']) ? file['things'] : {};
  const tables = [
    ...Object.keys(things).flatMap((k) => (k === 'kind' ? [] : [`things.${k}`])),
    ...(file['abilities'] === undefined ? [] : ['abilities']),
  ];
  const faults = tables.map((where) => `${where} is not known beside code`);
  const code = codeOf(given, things['kind'], faults);
  const nothing = { request: { method: 'GET', path: '/' }, each: '', id: '', name: '' };
  return { file: { ...file, things: { ...nothing, ...things }, abilities: {} }, code, faults };
}

type Key = NonNullable<Description['key']>;
function inOrder(key: Key | undefined, isNear: boolean): { key?: Key } {
  if (key === undefined) return {};
  const { label, removeBy, header, value, ...page } = key;
  return { key: { label: isNear ? KEY_AT_HOME : label, removeBy, header, value, ...page } };
}
const faultsOfKey = ({ label, removeBy, value, page }: Key): string[] => [
  ...(isPlainName(label) ? [] : ['key.label is no plain name of 40 characters at most']),
  ...(shownText(removeBy) === removeBy ? [] : ['key.removeBy is no plain text of 64 characters at most']),
  ...(SENT_AS.test(value) ? [] : ['key.value is not {key} alone, or one word and a space before it']),
  // The button beside the form would open it. The owner finds the page of the maker himself.
  ...(page === undefined ? [] : ['key.page is taken from no bot: tell the owner where the key is']),
];

/** Whose word it is what kind of thing this is. Nothing at the other end of a request says what hangs on it. */
const linesOfKind = ({ things: { kind } }: Description): string[] =>
  kind === 'sensor'
    ? []
    : [
        `The bot says that what it moves is a ${kind}. Do not sign for a door, a garage, a lock, an oven or a heater.\n`,
        'Nothing of it is moved before you have said in plain words what it moves.\n',
      ];

/** What the owner has to know of a thing at home: its requests cross his network as they are (R-631). */
function linesOfNear(d: Description, key: string, said: string, legacy: boolean): string[] {
  const open = 'over your home network unprotected, and another program there can pretend to be this thing';
  // Only for matching a saved signature. The old sheet changed straight quotes and printed the identifier as is.
  const quoted = legacy ? (s: string) => shownText(s).replaceAll('"', "'") : asSaid;
  const id = key.slice(key.indexOf(':') + 1);
  return [
    `${SAID}${quoted(said)}", of the type ${key.split(':')[0] ?? ''}, with the name or number "${legacy ? id : outsideName(id)}".\n`,
    `"${quoted(d.name)}" is what the bot calls it. Sign only when both are the same thing of yours.\n`,
    ...(d.key === undefined
      ? [`No key is asked for. All of this goes ${open}.\n`]
      : [
          `The key that you type goes to it in the header "${d.key.header}", and nowhere else. It goes ${open}.\n`,
          'Type only a key of this one thing, and never the password or a key of an account.\n',
        ]),
  ];
}
/** What a thing calls itself, as it stands between two quotes. */
const SAID = 'In your home it announces itself as "';
/** As it stands in the text, so that two of them can be compared. */
export const asSaid = (said: string): string => outsideName(shownText(said));
export const saidIn = (text: string): string => {
  const at = text.indexOf(`\n${SAID}`);
  const from = at + SAID.length + 1;
  return at < 0 || at > text.indexOf(FILE) ? '' : text.slice(from, text.indexOf('"', from));
};
const linesOfKey = (d: Description): string[] =>
  d.key === undefined
    ? []
    : [`The key that you type goes to ${hostOf(d)} in the header "${d.key.header}", and nowhere else.\n`];

const requestLine = (what: string, { set, wakes }: Pick<Doing, 'set' | 'wakes'>): string => {
  if (set === undefined) return '';
  const { method, path, body } = set;
  const sent = body === undefined ? '' : ` with ${JSON.stringify(body)}`;
  const also = wakes === undefined ? '' : ` and also ${JSON.stringify(wakes)}`;
  return `- ${what}: ${method} ${path}${sent}${also}\n`;
};

export const CONNECTORS = 'house/connectors';
export const connectorFile = (slug: string): string => `${CONNECTORS}/${slug}.json`;
/** The file of `home/`, which stands in the text that is signed too. */
export function fileOf(d: Description): string {
  const file = d.code === undefined ? d : { ...d, things: { kind: d.things.kind }, abilities: undefined };
  return `${JSON.stringify(file, null, 2)}\n`;
}
/** What a program may ask for, and what it is. */
const linesOfCode = ({ reads, asks, sets }: Code): string[] => [
  ...reads.map((path) => `- Reads your things and how they are: GET ${path}\n`),
  ...asks.map(({ method, path }) => `- Sets something: ${method} ${path}\n`),
  'It is a program that the bot wrote. It runs shut off from your files and from every network, and never has your key: ',
  'it says which of these requests it wants, and no other one is sent. ',
  'When you set one thing, {thing} is that one. What else a request holds stands in the lines below.\n',
  ...(sets.length === 0
    ? []
    : [`It sets ${sets.join(', ')}. Nothing that needs your signature goes through it.\n`]),
];

/**
 * What the owner reads and signs: the sentences are made from the file, and the file stands below them. `said`: what a
 * thing at home calls itself. The bot could give the name of one thing to another one, so both names stand there.
 * `isOlder`: as it was before the kind stood in it.
 */
export function textOfOwn(d: Description, said = '', isOlder = false): string {
  return render(d, said, isOlder, false);
}

function render(d: Description, said: string, isOlder: boolean, legacy: boolean): string {
  const sets = Object.entries(d.abilities).flatMap(([ability, a]) =>
    a.set === undefined ? [] : [requestLine(`Sets ${ability}`, a)],
  );
  const near = nearOf(d);
  const n = d.code === undefined ? sets.length + 1 : d.code.reads.length + d.code.asks.length;
  return [
    `A new connector for the house: ${calledOf(d)}\n`,
    `It speaks only with ${hostOf(d)}, with ${n} ${n === 1 && d.code !== undefined ? 'request' : 'requests'}:\n`,
    ...(d.code === undefined
      ? [requestLine('Reads your things and how they are', { set: d.things.request }), ...sets]
      : linesOfCode(d.code)),
    ...(isOlder ? [] : linesOfKind(d)),
    ...(near === null ? linesOfKey(d) : linesOfNear(d, near, said, legacy)),
    FILE,
    fileOf(d),
  ].join('');
}
/** What `textOfOwn` made. What the owner has signed counts for ever, so the older text does too. */
export function ownFrom(text: string): Description {
  const at = text.indexOf(FILE);
  const mismatch = (): never => {
    throw new XinuError('approval_mismatch', 'this is not a connector as it was shown');
  };
  if (at < 0) return mismatch();
  const d = ownDescription(JSON.parse(text.slice(at + FILE.length)));
  const said = saidIn(text);
  for (const older of [false, true]) {
    if (textOfOwn(d, said, older) === text) return d;
    if (nearOf(d) !== null && render(d, said, older, true) === text) return d;
  }
  return mismatch();
}
export const removeByOf = (d: Description): string => d.key?.removeBy ?? NO_KEY;
export const digestOf = (d: Description, said = ''): string => sha256Hex(textOfOwn(d, said));

/**
 * What is needed to take one away stands beside the text: a later version of the check may refuse the text, and the
 * connector has to go all the same.
 */
export interface Kept {
  text: string;
  /** The action that the owner signed. */
  action: string;
  at: number;
  called: string;
  origin: string;
  removeBy: string;
  /** When a first sign-in with it was given up: from then on it waits for another one. Null: nobody has given one up. */
  leftAt: number | null;
}
type KeptRow = { [K in keyof Kept]: Kept[K] };
export const keptAs = (r: Reader, slug: string): Kept | null =>
  readMeta<KeptRow | null>(r, `house_connector:${slug}`, null);
/** By the slug: the file of each that is kept, whether the check still takes it or not. */
export const filesKept = (r: Reader): Map<string, string> =>
  new Map(
    slugs(r, Number.MAX_SAFE_INTEGER).flatMap((slug) => {
      const text = keptAs(r, slug)?.text ?? '';
      const at = text.indexOf(FILE);
      return at < 0 ? [] : [[slug, text.slice(at + FILE.length)] as const];
    }),
  );
/** Undefined for one that a later version of the check takes no more. Its account then says that nothing here knows it. */
function inForce({ text }: Kept): Description | undefined {
  try {
    return ownFrom(text);
  } catch (e) {
    if (e instanceof XinuError) return undefined;
    throw e;
  }
}

export function ownNamed(r: Reader, slug: string): Description | undefined {
  const row = keptAs(r, slug);
  return row === null ? undefined : inForce(row);
}
export const ownOnes = (r: Reader): Description[] =>
  r
    .prepare("SELECT value FROM meta WHERE key GLOB 'house_connector:*' ORDER BY key")
    .all([])
    .flatMap((m) => inForce(JSON.parse(String(m['value'])) as Kept) ?? []);
export const isKept = (r: Reader, slug: string, digest: string): boolean => {
  const row = keptAs(r, slug);
  return row !== null && sha256Hex(row.text) === digest;
};

/** Throws for one that may not take the place of what is there, before anything is asked and again before it is kept. */
export function requireRoom(r: Reader, d: Description): void {
  const there = keptAs(r, d.slug);
  // A key that the owner has typed for one host is never sent to another.
  if (there !== null && there.origin !== d.origin)
    fail(['slug is that of a connector for another host: take another one']);
  // One thing at home has one, so that nothing of one connector goes with the other.
  const twin = nearOf(d) === null ? undefined : slugOfThing(r, d);
  if (twin !== undefined)
    fail([
      `slug is another one than that of the connector for this thing, which is there already: take ${twin}`,
    ]);
  if (there === null && slugs(r, Number.MAX_SAFE_INTEGER).length >= MOST)
    fail([`there are ${MOST} connectors already`]);
}
function slugOfThing(r: Reader, { slug, origin }: Description): string | undefined {
  const row = r
    .prepare(
      `SELECT substr(key, length('house_connector:') + 1) AS slug FROM meta
       WHERE key GLOB 'house_connector:*' AND key <> ?1 AND value ->> '$.origin' = ?2 LIMIT 1`,
    )
    .get([`house_connector:${slug}`, origin]);
  return row === undefined ? undefined : String(row['slug']);
}
export function keepOwn(t: Tx, d: Description, o: { action: string; now: number; said?: string }): void {
  requireRoom(t, d);
  const row: Json = {
    ...{ text: textOfOwn(d, o.said), action: o.action, at: o.now },
    ...{ called: calledOf(d), origin: d.origin, removeBy: removeByOf(d), leftAt: null },
  };
  writeMeta(t, `house_connector:${d.slug}`, row, o.now);
}
/** Somebody has begun to sign in with it and has given that up, so its time begins anew. */
export function noteLeft(t: Tx, slug: string, now: number): void {
  const row = keptAs(t, slug);
  if (row !== null) writeMeta(t, `house_connector:${slug}`, { ...row, leftAt: now }, now);
}
export const dropOwn = (t: Tx, slug: string): void =>
  void t.prepare('DELETE FROM meta WHERE key = ?').run([`house_connector:${slug}`]);
/** Of those that were signed before `at`, and that nobody has given up a sign-in with since. */
export const slugs = (r: Reader, at: number): string[] =>
  r
    .prepare(
      `SELECT substr(key, length('house_connector:') + 1) AS slug FROM meta
       WHERE key GLOB 'house_connector:*' AND COALESCE(value ->> '$.leftAt', value ->> '$.at') < ? ORDER BY key`,
    )
    .all([at])
    .map((m) => String(m['slug']));
