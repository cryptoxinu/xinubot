import type { View } from '@xinu/proto';
import type { RowPlace } from '../memory/purge/rows.ts';
import { IS_CHECKPOINT } from '../store/purge.ts';
import { filesOf } from '../views/pictures.ts';
import { withItsLabels } from './book-labels.ts';

const REFS = '(SELECT value FROM json_each(?1))';
const VERSION = "'svs:' || v.bot || '/' || v.slug || '/' || v.digest";
/** A version goes with the words that it was made of: its chat, or the message that its run had read or written. */
const GONE = `SELECT v.bot, v.slug, v.digest FROM system_versions v
  WHERE 'title:' || v.thread_id IN ${REFS} OR ${VERSION} IN ${REFS}
    OR v.run_id IN (SELECT run_id FROM messages WHERE id IN ${REFS} AND NOT ${IS_CHECKPOINT})`;
/** What it kept goes with it. The rows of `systems` and the files follow in the same moment (`Systems.settle`). */
const withVersion = (table: string, ref: string): string =>
  `SELECT ${ref} AS ref FROM ${table} x JOIN (${GONE}) g ON g.bot = x.bot AND g.slug = x.slug AND g.digest = x.digest`;
/** The revisions of views that show a page of such a version, in whatever talk they stand. */
export const PAGES_SHOWN = `SELECT 'vwr:' || w.view_id || ':' || w.rev AS ref
  FROM view_revs w JOIN views o ON o.id = w.view_id, json_each(w.body, '$.sources') s
  WHERE json_extract(w.body, '$.ready') = 'system'
    AND (o.bot, s.value ->> '$.query.system', s.value ->> '$.query.digest') IN (${GONE})`;

/**
 * Of a book on paper all of it goes when a version is gone that had a part in it: what is left would be a sum with a hole,
 * and it would still say what was bought before. So it is when the labels go that say whose it is.
 */
const wholeBook = (table: string, ref: string): string =>
  `SELECT ${ref} AS ref FROM ${table} x WHERE EXISTS (
     SELECT 1 FROM (${GONE}) g JOIN (
       SELECT bot, slug, book, digest FROM system_orders UNION SELECT bot, slug, book, digest FROM system_marks) b
     ON b.bot = g.bot AND b.slug = g.slug AND b.digest = g.digest
     WHERE b.bot = x.bot AND b.slug = x.slug AND b.book = x.book)
   UNION ${withItsLabels(table, ref)}`;

/** What a purge takes out of the systems, also while their module is off. */
export const systemRows: RowPlace[] = [
  {
    ...{
      name: 'system_versions.manifest system_versions.files system_versions.given',
      table: 'system_versions',
    },
    ...{ kind: 'record', ids: 'svs:', key: "x.bot || '/' || x.slug || '/' || x.digest", at: 'x.created_at' },
    title: "'The code of a system'",
    goes: `SELECT 'svs:' || bot || '/' || slug || '/' || digest AS ref FROM (${GONE})`,
    remove: "DELETE FROM system_versions WHERE bot || '/' || slug || '/' || digest = :key",
  },
  {
    ...{ name: 'systems.authority', table: 'systems', kind: 'record', ids: 'sys:' },
    ...{ key: "x.bot || '/' || x.slug", at: 'x.created_at', title: "'The addresses that a system reads'" },
    goes: withVersion('systems', "'sys:' || x.bot || '/' || x.slug"),
    remove: "DELETE FROM systems WHERE bot || '/' || slug = :key",
  },
  {
    ...{
      name: 'system_runs.as_of system_runs.because system_runs.rows system_runs.log',
      table: 'system_runs',
    },
    ...{ kind: 'record', ids: 'srn:', key: 'x.occurrence_id', at: 'x.created_at' },
    title: "'What a step of a system kept'",
    goes: withVersion('system_runs', "'srn:' || x.occurrence_id"),
    remove: 'DELETE FROM system_runs WHERE occurrence_id = :key',
  },
  {
    ...{ name: 'system_pages.view system_pages.as_of', table: 'system_pages', kind: 'record', ids: 'spg:' },
    key: "x.bot || '/' || x.slug || '/' || x.digest || '/' || x.page",
    ...{ at: 'x.created_at', title: "'A page of a system'" },
    goes: withVersion('system_pages', "'spg:' || x.bot || '/' || x.slug || '/' || x.digest || '/' || x.page"),
    within: (row) => filesOf(JSON.parse(String(row['view'])) as View),
    remove: "DELETE FROM system_pages WHERE bot || '/' || slug || '/' || digest || '/' || page = :key",
  },
  {
    name: 'system_orders.book system_orders.intent system_orders.instrument system_orders.quantity system_orders.limit_micro system_orders.fill_micro system_orders.cost_micro',
    ...{ table: 'system_orders', kind: 'record', ids: 'sor:', at: 'x.created_at' },
    ...{ key: 'x.rowid', title: "'An order with play money'" },
    goes: wholeBook('system_orders', "'sor:' || x.rowid"),
    remove: 'DELETE FROM system_orders WHERE rowid = :key',
  },
  {
    ...{
      name: 'system_marks.book system_marks.instrument system_marks.micro',
      table: 'system_marks',
      kind: 'record',
    },
    ...{ ids: 'smk:', key: 'x.rowid', at: 'x.created_at', title: "'A price that a system kept'" },
    goes: wholeBook('system_marks', "'smk:' || x.rowid"),
    remove: 'DELETE FROM system_marks WHERE rowid = :key',
  },
];
