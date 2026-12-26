import type { Json } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { readMeta, writeMeta } from '../../gateway/meta.ts';
import type { Tx } from '../../store/index.ts';
import { shownText } from '../model.ts';
import { type Description, type Request, checkDescription } from './check.ts';

// Descriptions that a bot has written from the documents of a maker (R-468). The owner signs a text that is made here from
// the file, and what is kept is what that text says: a file that is another now is another connector, and asks again.

const LONGEST_FILE = 32 * 1024;
/** Of a name that stands on a sheet, and of what the form asks for. */
const LONGEST_NAME = 40;
const MOST = 20;
const NUMBER = /^[\d.]+$/;
/** One of ours never begins like this, so no connector of a bot can stand in the place of one. */
const OWN = 'own_';
/** What a sheet would not show, or would show in another order. */
const HIDDEN = /[\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/;
/** Where the file itself begins in the text that is signed. */
const FILE = '\nThe whole file:\n';

const hostOf = (d: Description): string => new URL(d.origin).host;
/** The host stands beside a name that a bot gave, on the sheet and in Connections: the key goes there. */
export const calledOf = (d: Description): string => `${d.name} (${hostOf(d)})`;
const fail = (faults: readonly string[]): never => {
  throw new XinuError('invalid_argument', faults.slice(0, 12).join('; '), { field: 'description' });
};
const isPlainName = (v: unknown): boolean =>
  typeof v === 'string' && v !== '' && v.length <= LONGEST_NAME && shownText(v) === v;

/** The description that a bot has given, or everything that is wrong with it, so that it can write a better one. */
export function ownDescription(given: unknown): Description {
  const whole = JSON.stringify(given ?? null);
  if (whole.length > LONGEST_FILE) fail(['the description is larger than 32 KB']);
  if (HIDDEN.test(whole)) fail(['the description has characters in it that nobody sees']);
  const file = typeof given === 'object' && given !== null && !Array.isArray(given) ? given : {};
  const { name: called } = file as { name?: unknown };
  const name = typeof called === 'string' ? shownText(called) : '';
  // What it is for is said by code: a bot that read a page has only the word of the page.
  const can = { reads: [`your things at ${name} and how they are`], asks: [] };
  const checked = checkDescription({ ...file, can });
  if ('faults' in checked) return fail(checked.faults);
  const d = checked.description;
  const { hostname } = new URL(d.origin);
  const faults = [
    ...(d.slug.startsWith(OWN) ? [] : [`slug does not begin with ${OWN}`]),
    ...(isPlainName(d.name) ? [] : ['name is no plain name of 40 characters at most']),
    ...(isPlainName(d.key.label) ? [] : ['key.label is no plain name of 40 characters at most']),
    ...(shownText(d.key.removeBy) === d.key.removeBy
      ? []
      : ['key.removeBy is no plain text of 64 characters at most']),
    // The button beside the form would open it. The owner finds the page of the maker himself.
    ...(d.key.page === undefined ? [] : ['key.page is taken from no bot: tell the owner where the key is']),
    ...(NUMBER.test(hostname) || hostname.startsWith('[') || !hostname.includes('.')
      ? ['origin is no name of a public host']
      : []),
  ];
  return faults.length === 0 ? d : fail(faults);
}

const requestLine = (what: string, { method, path, body }: Request): string =>
  `- ${what}: ${method} ${path}${body === undefined ? '' : ` with ${JSON.stringify(body)}`}\n`;

/** What the owner reads and signs: the sentences are made from the file, and the file stands below them. */
export function textOfOwn(d: Description): string {
  const sets = Object.entries(d.abilities).flatMap(([ability, a]) =>
    a.set === undefined ? [] : [requestLine(`Sets ${ability}`, a.set)],
  );
  return [
    `A new connector for the house: ${calledOf(d)}\n`,
    `It speaks only with ${hostOf(d)}, with ${sets.length + 1} requests:\n`,
    requestLine('Reads your things and how they are', d.things.request),
    ...sets,
    `The key that you type goes to ${hostOf(d)} in the header "${d.key.header}", and nowhere else.\n`,
    FILE,
    `${JSON.stringify(d, null, 2)}\n`,
  ].join('');
}
/** What `textOfOwn` made. */
export function ownFrom(text: string): Description {
  const at = text.indexOf(FILE);
  const mismatch = (): never => {
    throw new XinuError('approval_mismatch', 'this is not a connector as it was shown');
  };
  if (at < 0) return mismatch();
  const d = ownDescription(JSON.parse(text.slice(at + FILE.length)));
  return textOfOwn(d) === text ? d : mismatch();
}
export const digestOf = (d: Description): string => sha256Hex(textOfOwn(d));

interface Kept {
  text: string;
  /** The action that the owner signed. */
  action: string;
  at: number;
}
const kept = (r: Reader, slug: string): Kept | null =>
  readMeta<{ text: string; action: string; at: number } | null>(r, `house_connector:${slug}`, null);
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
  const row = kept(r, slug);
  return row === null ? undefined : inForce(row);
}
export const ownOnes = (r: Reader): Description[] =>
  r
    .prepare("SELECT value FROM meta WHERE key GLOB 'house_connector:*' ORDER BY key")
    .all([])
    .flatMap((m) => inForce(JSON.parse(String(m['value'])) as Kept) ?? []);
export const isKept = (r: Reader, slug: string, digest: string): boolean => {
  const row = kept(r, slug);
  return row !== null && sha256Hex(row.text) === digest;
};

/** Throws for one that may not take the place of what is there, before anything is asked and again before it is kept. */
export function requireRoom(r: Reader, d: Description): void {
  const there = kept(r, d.slug);
  // A key that the owner has typed for one host is never sent to another.
  if (there !== null && inForce(there)?.origin !== d.origin)
    fail(['slug is that of a connector for another host: take another one']);
  if (there === null && ownOnes(r).length >= MOST) fail([`there are ${MOST} connectors already`]);
}
export function keepOwn(t: Tx, d: Description, o: { action: string; now: number }): void {
  requireRoom(t, d);
  const row: Json = { text: textOfOwn(d), action: o.action, at: o.now };
  writeMeta(t, `house_connector:${d.slug}`, row, o.now);
}
export const dropOwn = (t: Tx, slug: string): void =>
  void t.prepare('DELETE FROM meta WHERE key = ?').run([`house_connector:${slug}`]);
/** The slugs of those that were signed before `at`. */
export const ownBefore = (r: Reader, at: number): string[] =>
  r
    .prepare(
      `SELECT substr(key, length('house_connector:') + 1) AS slug FROM meta
       WHERE key GLOB 'house_connector:*' AND value ->> '$.at' < ? ORDER BY key`,
    )
    .all([at])
    .map((m) => String(m['slug']));
