import { createHmac } from 'node:crypto';
import type { Labels, WikiPageKind } from '@xinu/proto';
import type { Row, Tx } from '../store/index.ts';
import type { Line, Page, PageState, Reader, Source, SourceRef, WikiKind } from './types.ts';

const parsed = <T>(v: unknown): T => JSON.parse(String(v)) as T;
const textIn = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** The HMAC by which a row that has lost its words can still say "never again". Its text is taken as it stands. */
export function digester(r: Reader): (text: string) => string {
  const key = String(r.prepare("SELECT value FROM meta WHERE key = 'digest_key'").get()?.['value']);
  return (text) => createHmac('sha256', key).update(text).digest('hex');
}
export const titleKey = (r: Reader, title: string): string => digester(r)(nameForm(title));
/** A name as two of them are compared. */
export const nameForm = (name: string): string =>
  name.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

export const pageOf = (x: Row): Page => ({
  ...{ id: String(x['id']), space: String(x['space']), kind: x['kind'] as WikiPageKind },
  ...{ anchor: textIn(x['anchor']), title: String(x['title']), aliases: parsed<string[]>(x['aliases']) },
  ...{ rev: Number(x['rev']), state: x['state'] as PageState },
  writtenAt: x['written_at'] === null ? null : Number(x['written_at']),
});
export function readPage(r: Reader, space: string, id: string): Page | null {
  const row = r.prepare('SELECT * FROM wiki_pages WHERE id = ? AND space = ?').get([id, space]);
  return row === undefined ? null : pageOf(row);
}
export const pagesIn = (r: Reader, space: string, state: PageState = 'live'): Page[] =>
  r
    .prepare("SELECT * FROM wiki_pages WHERE space = ? AND state = ? AND kind <> 'trip' ORDER BY id")
    .all([space, state])
    .map(pageOf);
export const labelsOfPage = (r: Reader, id: string): Labels =>
  parsed<Labels>(r.prepare('SELECT labels FROM wiki_pages WHERE id = ?').get([id])?.['labels']);

export const sourceOf = (x: Row): Source => ({
  ...{ id: String(x['id']), space: String(x['space']), kind: x['kind'] as WikiKind },
  ...{ account: textIn(x['account_id']), binding: textIn(x['binding']) },
  ref: x['ref'] === null ? null : parsed<SourceRef>(x['ref']),
  ...{ title: textIn(x['title']), blob: textIn(x['blob']), text: textIn(x['text']), at: Number(x['at']) },
  ...{ byOwner: x['by_owner'] === 1, by: textIn(x['by']), textDigest: textIn(x['text_digest']) },
  ...{ labels: parsed<Labels>(x['labels']), state: x['state'] as Source['state'] },
});
export function readSource(r: Reader, space: string, id: string): Source | null {
  const row = r.prepare('SELECT * FROM wiki_sources WHERE id = ? AND space = ?').get([id, space]);
  return row === undefined ? null : sourceOf(row);
}

export const lineOf = (x: Row): Line => ({
  ...{ id: String(x['id']), pageId: String(x['page_id']), section: String(x['section']), n: Number(x['n']) },
  ...{ text: String(x['text']), sources: parsed<string[]>(x['sources']) },
  ...{ writtenRev: Number(x['written_rev']), byOwner: x['by_owner'] === 1, against: textIn(x['against']) },
  at: Number(x['created_at']),
});
/**
 * In SQL, of a line `l`: nobody forgot it, and it was not written while a source stood on its page that is forgotten now.
 * A model saw the whole page at every writing, so any line from then may carry something of that source. What the owner
 * wrote themselves is their own statement, and stays (R-675).
 */
export const VISIBLE = `l.hidden_by IS NULL AND (l.by_owner = 1 OR NOT EXISTS (SELECT 1 FROM wiki_links b
  WHERE b.page_id = l.page_id AND b.blocked_rev IS NOT NULL AND l.written_rev BETWEEN b.done_rev AND b.blocked_rev))`;
/** The lines of a page that anybody may be shown: every reader and the job take them from here. */
export const linesOf = (r: Reader, pageId: string): Line[] =>
  r
    .prepare(`SELECT l.* FROM wiki_lines l WHERE l.page_id = ? AND ${VISIBLE} ORDER BY l.n, l.id`)
    .all([pageId])
    .map(lineOf);

/** So many of the sources of each page are waiting, by the ids of the pages. */
export function waitingFor(r: Reader, space: string): ReadonlyMap<string, number> {
  return new Map(
    r
      .prepare(
        `SELECT k.page_id, count(*) AS n FROM wiki_links k JOIN wiki_pages p ON p.id = k.page_id
         JOIN wiki_sources s ON s.id = k.source_id
         WHERE p.space = ? AND p.state = 'live' AND s.state = 'present' AND k.state IN ('waiting', 'claimed')
         GROUP BY k.page_id`,
      )
      .all([space])
      .map((x) => [String(x['page_id']), Number(x['n'])]),
  );
}

/** Puts a source on a page. One that is there already stays as it is. */
export function link(t: Tx, pageId: string, sourceId: string, now: number): boolean {
  const { changes } = t
    .prepare(
      `INSERT INTO wiki_links (page_id, source_id, state, queued_at, failures, read_to, created_at)
       SELECT p.id, s.id, 'waiting', ?1, 0, 0, ?1 FROM wiki_pages p JOIN wiki_sources s ON s.space = p.space
       WHERE p.id = ?2 AND s.id = ?3 ON CONFLICT DO NOTHING`,
    )
    .run([now, pageId, sourceId]);
  return Number(changes) > 0;
}

export interface NewSource {
  kind: WikiKind;
  account?: string | null;
  binding?: string | null;
  /** What `item_digest` is the digest of. */
  item: string;
  ref: SourceRef;
  title?: string | null;
  text?: string | null;
  at: number;
  byOwner: boolean;
  by?: string | null;
  labels: Labels;
}
/** The row of this item, or null when it may not come in: it was taken out, or could not be believed. */
export function putSource(
  t: Tx,
  space: string,
  s: NewSource,
  { newId, now }: { newId: (p: 'wks') => string; now: number },
): string | null {
  const digest = digester(t)(s.item);
  const there = t
    .prepare('SELECT id, state FROM wiki_sources WHERE space = ? AND item_digest = ?')
    .get([space, digest]);
  if (there !== undefined)
    return there['state'] === 'blocked' || there['state'] === 'refused' ? null : String(there['id']);
  const id = newId('wks');
  t.prepare(
    `INSERT INTO wiki_sources (id, space, kind, account_id, binding, item_digest, ref, title, text, at, by_owner, by,
       labels, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'present', ?)`,
  ).run([
    ...[id, space, s.kind, s.account ?? null, s.binding ?? null, digest, JSON.stringify(s.ref)],
    ...[s.title ?? null, s.text ?? null, s.at, s.byOwner ? 1 : 0, s.by ?? null],
    ...[JSON.stringify(s.labels), now],
  ]);
  return id;
}
export const raise = (t: Tx, pageId: string): void =>
  void t.prepare('UPDATE wiki_pages SET rev = rev + 1 WHERE id = ?').run([pageId]);
