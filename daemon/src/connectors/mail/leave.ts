import { createHash } from 'node:crypto';
import { type HeaderLine, decodedWords, findingsIn, foundIn, lineOf, valuesOf } from './headers.ts';
import type { Leaving, ListFacts, Proof } from './types.ts';

// Whether a mail of a list has the one safe way to leave it: the request of RFC 8058, to the one address of its header, when
// the mail service found a signature to be right that covers both lines (R-632). Nothing here asks anybody anything.

const ONE_CLICK = 'List-Unsubscribe=One-Click';
const COVERED = ['list-unsubscribe', 'list-unsubscribe-post'] as const;
const MOST_ADDRESS = 4000;
/** A mail that was handed on a few times has some. More than this is no letter. */
const MOST_SIGNATURES = 20;

/** What is asked of the list, and nothing with it. */
export const LEAVE_BODY = ONE_CLICK;

/** Null: the mail is of no list. `says`: the line in which the mail service wrote what it found, where it has one. */
export function listOf(
  lines: readonly HeaderLine[],
  sender: Proof,
  says: (lines: readonly HeaderLine[]) => string | undefined,
): ListFacts | null {
  const [id] = valuesOf(lines, 'list-id');
  if (id === undefined && valuesOf(lines, 'list-unsubscribe').length === 0) return null;
  const way = wayIn(lines);
  const isVouched = way !== null && sender === 'pass' && isCovered(lines, says(lines));
  return { name: nameIn(id ?? ''), leave: isVouched ? way : null };
}

/** `News of the firm <news.firm.example>`: the words, or what stands in the brackets when there are none. */
function nameIn(id: string): string {
  const [, words = id, inside = ''] = /^([^<]*)<([^<>]*)>/.exec(id) ?? [];
  const name = lineOf(decodedWords(words).replaceAll('"', ''), 200);
  return name === '' ? lineOf(inside, 200) : name;
}

function wayIn(lines: readonly HeaderLine[]): Leaving | null {
  const [post, ...posts] = valuesOf(lines, 'list-unsubscribe-post');
  const [value, ...values] = valuesOf(lines, 'list-unsubscribe');
  // A second line of either could be one that somebody has added.
  if (post?.trim() !== ONE_CLICK || value === undefined || posts.length + values.length > 0) return null;
  // Between the brackets stand commas alone. Whatever else is there is not read as something that it may not be.
  if (!/^\s*<[^<>]*>(?:\s*,\s*<[^<>]*>)*\s*$/.test(value)) return null;
  // A long address may be folded, and the blanks of that do not belong to it (RFC 2369).
  const all = [...value.matchAll(/<([^<>]*)>/g)].map((m) => (m[1] ?? '').replaceAll(/\s+/g, ''));
  const [address, ...more] = all.filter((a) => /^https:/i.test(a));
  if (address === undefined || more.length > 0) return null;
  if (address.length > MOST_ADDRESS || !/^[!-~]+$/.test(address)) return null;
  const url = URL.parse(address);
  if (url?.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '')
    return null;
  url.hash = '';
  return { url: url.href, host: url.hostname, digest: createHash('sha256').update(url.href).digest('hex') };
}

/** The tags of a `DKIM-Signature`, or null when it is not one that everybody reads alike. */
function tagsOf(value: string): ReadonlyMap<string, string> | null {
  const tags = new Map<string, string>();
  for (const part of value.split(';')) {
    if (part.trim() === '') continue;
    const [, name, text] = /^\s*([a-z][a-z0-9_]*)\s*=([^]*)$/i.exec(part) ?? [];
    if (name === undefined || text === undefined || tags.has(name.toLowerCase())) return null;
    tags.set(name.toLowerCase(), text.replaceAll(/\s+/g, '').toLowerCase());
  }
  return ['d', 's', 'b', 'h'].every((k) => (tags.get(k) ?? '') !== '') ? tags : null;
}

/**
 * Whether a signature that the service found to be right covers both lines. We check none ourselves, so which one it means
 * must not be open: when several fit what it says, each of them has to cover both.
 */
function isCovered(lines: readonly HeaderLine[], said: string | undefined): boolean {
  if (said === undefined) return false;
  const signatures = valuesOf(lines, 'dkim-signature').map(tagsOf);
  // One that nobody can read could be the very one that was found to be right.
  if (signatures.length > MOST_SIGNATURES || signatures.includes(null)) return false;
  const all = signatures.filter((s) => s !== null);
  return findingsIn(said)
    .filter((part) => /^dkim=pass\b/.test(part))
    .some((part) => {
      const [d, i, s, b] = ['d', 'i', 's', 'b'].map((k) => foundIn(part, `header\\.${k}`));
      const domain = d ?? i?.split('@').at(-1);
      if (domain === undefined) return false;
      const fits = all.filter(
        (x) =>
          (d === undefined
            ? domain === (x.get('i') ?? `@${x.get('d') ?? ''}`).split('@').at(-1)
            : domain === x.get('d')) &&
          (s === undefined || s === x.get('s')) &&
          (b === undefined || x.get('b')?.startsWith(b) === true),
      );
      const isWhole = (x: ReadonlyMap<string, string>): boolean => {
        const covers = (x.get('h') ?? '').split(':');
        return COVERED.every((name) => covers.includes(name));
      };
      return fits.length > 0 && fits.every(isWhole);
    });
}
