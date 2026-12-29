import type { Labels, View } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { BlobStore, Row, SqlValue, Tx } from '../store/index.ts';
import { filesOf } from '../views/pictures.ts';
import type { SystemId } from './rows.ts';

/** A row of `system_pages`: a page as a step of this version wrote it last. */
export interface StoredPage extends SystemId {
  space: string;
  digest: string;
  page: string;
  view: View;
  labels: Labels;
  asOf?: string;
  /** Without it, it was written when the draft was tried. */
  occurrenceId?: string;
  createdAt: number;
}
/** A page of one run, checked and not kept yet. */
export interface MadePage {
  page: string;
  view: View;
  pictures: { sha256: string; bytes: Buffer }[];
}

const pageOf = (x: Row): StoredPage => ({
  ...{ bot: String(x['bot']), slug: String(x['slug']), space: String(x['space']) },
  ...{ digest: String(x['digest']), page: String(x['page']), createdAt: Number(x['created_at']) },
  view: JSON.parse(String(x['view'])) as View,
  labels: JSON.parse(String(x['labels'])) as Labels,
  ...(x['as_of'] === null ? {} : { asOf: String(x['as_of']) }),
  ...(x['occurrence_id'] === null ? {} : { occurrenceId: String(x['occurrence_id']) }),
});

export function findPage(
  r: Reader,
  { bot, slug }: SystemId,
  digest: string,
  page: string,
): StoredPage | null {
  const row = r
    .prepare('SELECT * FROM system_pages WHERE bot = ? AND slug = ? AND digest = ? AND page = ?')
    .get([bot, slug, digest, page]);
  return row === undefined ? null : pageOf(row);
}

/** Puts it in the place of what this version showed before, with its pictures, in the transaction of its run. */
export function putPage(
  t: Tx,
  blobs: BlobStore,
  { pictures, ...made }: MadePage,
  row: Omit<StoredPage, 'page' | 'view'>,
): void {
  const { labels } = row;
  for (const { bytes } of pictures)
    blobs.putIn(t, bytes, { mediaType: 'image/png', origin: 'agent', labels });
  // The new references first, so that a picture that stays is never without one.
  for (const sha of filesOf(made.view)) blobs.addRef(t, sha);
  dropPages(t, blobs, 'bot = ? AND slug = ? AND digest = ? AND page = ?', [
    ...[row.bot, row.slug, row.digest, made.page],
  ]);
  t.prepare(
    `INSERT INTO system_pages (bot, slug, space, digest, page, view, labels, as_of, occurrence_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run([
    ...[row.bot, row.slug, row.space, row.digest, made.page, JSON.stringify(made.view)],
    ...[JSON.stringify(labels), row.asOf ?? null, row.occurrenceId ?? null, row.createdAt],
  ]);
}

export function dropPages(t: Tx, blobs: BlobStore, where: string, p: readonly SqlValue[] = []): void {
  const gone = t.prepare(`SELECT view FROM system_pages WHERE ${where}`).all(p);
  for (const x of gone)
    for (const sha of filesOf(JSON.parse(String(x['view'])) as View)) blobs.dropRef(t, sha);
  t.prepare(`DELETE FROM system_pages WHERE ${where}`).run(p);
}
/** Those whose version is not there any more. */
export const dropLostPages = (t: Tx, blobs: BlobStore): void =>
  dropPages(
    ...([t, blobs] as const),
    `NOT EXISTS (SELECT 1 FROM system_versions v WHERE v.bot = system_pages.bot AND v.slug = system_pages.slug
       AND v.digest = system_pages.digest)`,
  );
