import { createHash } from 'node:crypto';
import { domainOf } from '../shared/handles.ts';
import { type HeaderLine, decodedWords, findingsIn, foundIn, lineOf, signsFor, valuesOf } from './headers.ts';
import type { Head, Leaving, ListFacts } from './types.ts';

// RFC 8058 needs a single destination and a verified sender signature covering both headers (R-632).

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
  { from, authenticated }: Pick<Head, 'from' | 'authenticated'>,
  says: (lines: readonly HeaderLine[]) => string | undefined,
): ListFacts | null {
  const [id, ...others] = valuesOf(lines, 'list-id');
  if (id === undefined && valuesOf(lines, 'list-unsubscribe').length === 0) return null;
  const way = wayIn(lines);
  const list = { name: nameIn(id ?? ''), listIdDigest: others.length === 0 ? digestOf(id ?? '') : null };
  if (way === null || from === null || authenticated !== 'pass') return { ...list, leave: null };
  const signers = signersOf(lines, says(lines), domainOf(from.handle.value));
  if (signers.length === 0) return { ...list, leave: null };
  // When a provider's finding matches several signatures, all must agree before we omit the warning.
  const isSenders = signers.some((group) => group.every((by) => signsFor(by, way.host)));
  return { ...list, leave: { ...way, isSenders } };
}

/** Compare the full identifier without its display name, before any masking or shortening for the card. */
function digestOf(value: string): string | null {
  const id = /^[^<>]*<([^<>\s]+)>\s*$/.exec(value)?.[1];
  if (
    id === undefined ||
    !id.includes('.') ||
    !id.split('.').every((s) => /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+$/i.test(s))
  )
    return null;
  return createHash('sha256').update(id.toLowerCase()).digest('hex');
}

/** `News of the firm <news.firm.example>`: the words, or what stands in the brackets when there are none. */
function nameIn(id: string): string {
  const [, words = id, inside = ''] = /^([^<]*)<([^<>]*)>/.exec(id) ?? [];
  const name = lineOf(decodedWords(words).replaceAll('"', ''), 200);
  return name === '' ? lineOf(inside, 200) : name;
}

function wayIn(lines: readonly HeaderLine[]): Omit<Leaving, 'isSenders'> | null {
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
 * Each group holds the signing domains matching one pass reported by the provider.
 * A forwarder can add both headers and sign them. Every matching signature must therefore
 * speak for the sender and cover both headers.
 */
function signersOf(lines: readonly HeaderLine[], said: string | undefined, sender: string): string[][] {
  if (said === undefined) return [];
  const signatures = valuesOf(lines, 'dkim-signature').map(tagsOf);
  // One that nobody can read could be the very one that was found to be right.
  if (signatures.length > MOST_SIGNATURES || signatures.includes(null)) return [];
  const all = signatures.filter((s) => s !== null);
  return findingsIn(said)
    .filter((part) => /^dkim=pass\b/.test(part))
    .flatMap((part) => {
      const [d, i, s, b] = ['d', 'i', 's', 'b'].map((k) => foundIn(part, `header\\.${k}`));
      const domain = d ?? i?.split('@').at(-1);
      if (domain === undefined) return [];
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
        return signsFor(x.get('d') ?? '', sender) && COVERED.every((name) => covers.includes(name));
      };
      return fits.length > 0 && fits.every(isWhole) ? [fits.map((x) => x.get('d') ?? '')] : [];
    });
}
