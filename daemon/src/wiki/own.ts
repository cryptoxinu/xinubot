import type { Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../errors.ts';
import type { IdPrefix } from '../ids.ts';
import type { People } from '../memory/people.ts';
import { HIDDEN, holds } from '../memory/tombstones.ts';
import type { Redactor } from '../ports.ts';
import type { BlobStore, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { unfit } from './checks.ts';
import { switchOf } from './guard.ts';
import { MOST_PIECE } from './night.ts';
import { type NewSource, digester, link, pagesIn, putSource, readPage, readSource } from './rows.ts';
import { MOST_TITLE, type Page, type Reader, type Source, type WikiKind } from './types.ts';

/** Of a stored text (rule 29), and of the owner's own words or an answer of a bot (rule 32). */
export const MOST_STORED = 48_000;
const MOST_SAID = 4_000;

export interface OwnParts {
  people: () => Pick<People, 'get'>;
  redactor: () => Pick<Redactor, 'redact'>;
  blobs: () => BlobStore;
  newId: (p: Extract<IdPrefix, 'wks'>) => string;
  now: () => number;
}

/** What nobody has forgotten, and what stands in no private talk: only that may come from a chat. */
export const isOpenMessage = (r: Reader, id: string, space: string): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM messages m JOIN threads h ON h.id = m.thread_id
       WHERE m.id = ? AND h.space = ? AND h.private_to IS NULL AND m.id NOT IN (${HIDDEN})`,
    )
    .get([id, space]) !== undefined;

/** The live pages that these words name: by a title, one more name, a whole name, or a first name that only one has. */
export function pagesNamed(p: Pick<OwnParts, 'people'>, r: Reader, space: string, words: string): Page[] {
  const said = words.toLowerCase();
  const pages = pagesIn(r, space).map((page) => {
    const name =
      page.anchor === null ? undefined : p.people().get(r, { space }, page.anchor)?.name.toLowerCase();
    return { page, name: name ?? page.title.toLowerCase() };
  });
  const firsts = pages.flatMap(({ page, name }) =>
    page.kind === 'person' ? [name.split(' ')[0] ?? ''] : [],
  );
  return pages
    .filter(({ page, name }) => {
      if (name !== '' && holds(said, name)) return true;
      if (page.kind !== 'person') return page.aliases.some((a) => holds(said, a.toLowerCase()));
      const [first = ''] = name.split(' ');
      return first.length > 1 && firsts.filter((x) => x === first).length === 1 && holds(said, first);
    })
    .map((x) => x.page);
}

/** Whether the owner has signed for this kind here. What is not read is not taken in either. */
export const reads = (r: Reader, space: string, kind: WikiKind): boolean =>
  switchOf(r, space)?.kinds.includes(kind) === true;
export const labelsOf = (space: string, more: Partial<Labels> = {}): Labels =>
  unionLabels({ ...NONE, spaces: [space], private: true, privateSources: ['wiki'] }, { ...NONE, ...more });

/** The pages that were named by their ids. Each is of this space and open, or nothing is added at all. */
export function requirePages(r: Reader, space: string, ids: readonly string[]): string[] {
  for (const id of ids)
    if (readPage(r, space, id)?.state !== 'live')
      throw new XinuError('not_found', 'there is no such page in this space', { pageId: id });
  return [...new Set(ids)];
}

export interface Told {
  title: string | null;
  text: string;
  labels: Labels;
  /** The addresses that the owner gave, and the messages in which they did. */
  urls?: string[];
  from?: string[];
}
const cleaned = (p: Pick<OwnParts, 'redactor'>, text: string, most: number): string =>
  p
    .redactor()
    .redact(text.normalize('NFC').trim(), 'store', { thread: null })
    .text.slice(0, most)
    // Between two characters, and not in the middle of one.
    .replace(/[\uD800-\uDBFF]$/, '');
export function titleOf(p: Pick<OwnParts, 'redactor'>, title: string | null): string | null {
  const one = (title ?? '').replace(/\s+/g, ' ').trim().slice(0, MOST_TITLE);
  return one !== '' && unfit(p.redactor(), one, MOST_TITLE) === null ? one : null;
}

/**
 * Keeps the text of a file or of a page as the one copy of the wiki (rule 29). The bytes say where they belong, so no
 * other file has the same ones: a purge deletes a file for everybody who has it.
 */
export function addText(p: OwnParts, t: Tx, space: string, x: Told, pages: readonly string[]): string {
  const text = cleaned(p, x.text, MOST_STORED);
  if (text === '') throw new XinuError('invalid_argument', 'there is no text in it');
  const item = `added:${sha256Hex(text)}`;
  const id = known(t, space, item, x) ?? made();
  for (const page of pages) link(t, page, id, p.now());
  return id;

  function made(): string {
    const source = put(p, t, space, { ...x, kind: 'added', item, title: titleOf(p, x.title) });
    const { sha256 } = p.blobs().putIn(t, Buffer.from(JSON.stringify({ v: 1, wiki: space, text })), {
      ...{ mediaType: 'application/json', origin: 'untrusted' as const, labels: x.labels },
    });
    p.blobs().addRef(t, sha256);
    t.prepare('UPDATE wiki_sources SET blob = ?, text_digest = ? WHERE id = ?').run([
      ...[sha256, digester(t)(text), source],
    ]);
    return source;
  }
}
/** The words of a message, as a source of the kind `said`, or of `found` when a bot wrote them (rules 32 and 46). */
export function addWords(
  p: OwnParts,
  t: Tx,
  space: string,
  x: Told & { message: string; bot?: string; at: number },
  pages: readonly string[],
): string | null {
  const text = cleaned(p, x.text, MOST_SAID);
  if (text === '') return null;
  const item = `msg:${x.message}`;
  const from = { ...x, from: [x.message] };
  const id =
    known(t, space, item, from) ??
    put(p, t, space, {
      ...{ ...from, item, text, at: x.at },
      ...(x.bot === undefined ? { kind: 'said' } : { kind: 'found', by: x.bot }),
    });
  for (const page of pages) link(t, page, id, p.now());
  return id;
}

type Put = Omit<Told, 'text'> & Pick<NewSource, 'kind' | 'item' | 'by'> & { text?: string; at?: number };
function put(p: OwnParts, t: Tx, space: string, x: Put): string {
  const { urls, from } = x;
  const id = putSource(
    t,
    space,
    {
      ...{ kind: x.kind, item: x.item, by: x.by ?? null, title: x.title, at: x.at ?? p.now() },
      ref: { ...(urls === undefined ? {} : { urls }), ...(from === undefined ? {} : { from }) },
      ...{ text: x.kind === 'added' ? null : (x.text ?? null), byOwner: x.kind === 'said', labels: x.labels },
    },
    { newId: p.newId, now: p.now() },
  );
  if (id === null) throw GONE();
  if (x.text !== undefined && x.kind !== 'added')
    t.prepare('UPDATE wiki_sources SET text_digest = ? WHERE id = ?').run([digester(t)(x.text), id]);
  return id;
}
const GONE = (): XinuError =>
  new XinuError('conflict', 'you have had this very text forgotten or removed. Take that back first');

/** The same text a second time is the source that it is already, which also came from here now. Null: it is new. */
function known(t: Tx, space: string, item: string, x: Pick<Told, 'urls' | 'from' | 'labels'>): string | null {
  const row = t
    .prepare('SELECT id FROM wiki_sources WHERE space = ? AND item_digest = ?')
    .get([space, digester(t)(item)]);
  const there = row === undefined ? null : readSource(t, space, String(row['id']));
  if (there === null) return null;
  if (there.state !== 'present') throw GONE();
  const both = (a: string[] | undefined, b: string[] | undefined): string[] => [
    ...new Set([...(a ?? []), ...(b ?? [])]),
  ];
  const ref = { ...there.ref, urls: both(there.ref?.urls, x.urls), from: both(there.ref?.from, x.from) };
  t.prepare('UPDATE wiki_sources SET ref = ?, labels = ? WHERE id = ?').run([
    ...[JSON.stringify(ref), JSON.stringify(unionLabels(there.labels, x.labels)), there.id],
  ]);
  return there.id;
}

/** The whole text that stands here of a source without an account. Null: its copy is gone. */
export function storedText(blobs: Pick<BlobStore, 'readNow'>, s: Source): string | null {
  if (s.kind !== 'added') return s.text;
  const bytes = s.blob === null ? null : blobs.readNow(s.blob);
  if (bytes === null) return null;
  return (JSON.parse(Buffer.from(bytes).toString('utf8')) as { text: string }).text;
}
/** The next part of a long one, cut at the end of a line where there is one (rule 31). */
export function pieceAt(text: string, from: number): { text: string; to?: number } {
  const rest = text.slice(from);
  if (rest.length <= MOST_PIECE) return { text: rest };
  const line = rest.lastIndexOf('\n', MOST_PIECE - 1) + 1;
  const cut = line > 0 ? line : MOST_PIECE;
  const isInside = /[\uD800-\uDBFF]/.test(rest[cut - 1] ?? '');
  const to = isInside ? cut - 1 : cut;
  return { text: rest.slice(0, to), to: from + to };
}
