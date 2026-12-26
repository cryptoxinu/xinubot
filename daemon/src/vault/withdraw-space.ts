import type { Json } from '@xinu/proto';
import { purgeRows } from '../audit/purge.ts';
import { DROP_ENTRIES } from '../documents/purge.ts';
import { putNotice } from '../engine/health.ts';
import { idMaker } from '../ids.ts';
import { SHOWS_SECRET } from '../pictures/warning.ts';
import { purgeDraft } from '../policy/mandates/purge.ts';
import type { Clock, RedactKind } from '../ports.ts';
import { placeholder } from '../redact/patterns.ts';
import { type Swap, swapped } from '../redact/withheld.ts';
import type { BlobStore, Row, Tx } from '../store/index.ts';
import type { Reach } from './reach.ts';
import { endLink } from '../sheet-links/purge.ts';
import { changeRecord, changeRevision, forgetDigests } from './withdraw-records.ts';
import { type SignedKind, tellSigned } from './withdraw-signed.ts';
import { isSame, parsed } from './withdraw-values.ts';

/*
 * What a space knows beside its conversations (R-545): what was read in pictures and said of them, the pages about people
 * and matters, what an automation saw at the place that it watches, and what was asked and allowed. Each row is looked for
 * by itself (`space-scan.ts`) and written anew here, but for what the owner signed (`withdraw-signed.ts`).
 */

/** A row that says one of the words. */
export interface Found {
  table: keyof typeof OF_SPACE;
  /** Its number in the table. */
  n: number;
}
interface Parts {
  t: Tx;
  blobs: Pick<BlobStore, 'dropNow'>;
  clock: Clock;
  space: string;
  /** The conversation in which the value was given. */
  threadId: string;
  tombstone: string;
  /** The conversations in which the words stood. */
  threads: readonly string[];
}
/** `signed`: what the owner signed and what has the words, which stays. `least`: what goes whenever a thing was written. */
export type Changing = Parts & { signed: SignedKind[]; least: readonly Swap[] };
interface OfSpace {
  columns: readonly string[];
  /** The row is `x`, and the conversation that it came from `th`. */
  from: string;
  space: string;
  at: string;
  change: (p: Changing, x: Row, swaps: readonly Swap[]) => void;
}

/** For what can still be written anew. */
const LATEST = String(Number.MAX_SAFE_INTEGER);
const NO_TALK = 'LEFT JOIN threads th ON 0';
/** For what counts in every space: it is looked at with this one. */
const EACH_SPACE = 'JOIN (SELECT DISTINCT space FROM threads) k';
const signed = (kind: SignedKind) => ({
  at: 'x.created_at',
  change: (p: Changing): void => void p.signed.push(kind),
});
/** The space that a line of the audit names, itself or by its run or its conversation. */
const NAMED_SPACE = "ifnull(th.space, x.body ->> '$.space')";

/** Writes these columns of a row without the words, and gives those that are others now. */
function rewrite(t: Tx, table: string, x: Row, columns: readonly string[], swaps: readonly Swap[]): string[] {
  return columns.filter((column) => {
    const old = x[column];
    if (typeof old !== 'string') return false;
    const isJson = JSONS.has(`${table}.${column}`);
    const next = isJson ? JSON.stringify(swapped(parsed(old), swaps, { whole: 'all' })) : swapped(old, swaps);
    if (isJson ? isSame(parsed(next), parsed(old)) : next === old) return false;
    t.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`).run([next, Number(x['n'])]);
    return true;
  });
}
const JSONS: ReadonlySet<string> = new Set(['wiki_pages.aliases', 'wiki_sources.ref']);
/** The next step would bring it back out of the sheet, so the whole link ends, and the owner is told. */
const endsLink = ({ t }: Parts, x: Row): void => endLink(t, x);

/** What the search has of a picture in its space. A changed entry is another one, so that its vector is made anew too. */
function rewriteEntries({ t, clock }: Parts, picture: string, swaps: readonly Swap[]): void {
  const newId = idMaker(clock);
  const old = t
    .prepare(
      "SELECT * FROM chunks WHERE path >= ?1 || '#' AND path < ?1 || '$' AND kind = 'document' ORDER BY n",
    )
    .all([picture]);
  t.prepare(DROP_ENTRIES).run([picture]);
  for (const c of old) {
    const values = {
      ...{ ...c, id: newId('chk') },
      ...{ heading: swapped(String(c['heading']), swaps), text: swapped(String(c['text']), swaps) },
    };
    // Its number is another one too.
    const all = Object.entries(values).filter(([name]) => name !== 'n');
    t.prepare(
      `INSERT INTO chunks (${all.map(([name]) => name).join(', ')}) VALUES (${all.map(() => '?').join(', ')})`,
    ).run(all.map(([, value]) => value));
  }
}

const KIND: RedactKind = 'password';
const SHOWS =
  'A picture you sent shows something that is in your vault now, so no model gets to see it any more. The picture itself stays in the conversation until you delete it.';
/** For another space that has the same picture: not a word about where the secret is known from. */
const SHOWS_THERE =
  'A picture you sent here shows a password or key; bots no longer look at it. The picture itself stays in the conversation until you delete it.';
/**
 * The words in a picture belong to its bytes, and every space that has the same ones reads them here. So nothing in their
 * place may tell the name of an item of one space.
 */
function changeNote(p: Parts, x: Row, swaps: readonly Swap[]): void {
  const { t, blobs, space } = p;
  const neutral = swaps.map((s) => ({ ...s, standIn: placeholder(KIND), item: '' }));
  const [words, blob] = [String(x['text']), String(x['blob'])];
  const next = swapped(words, neutral);
  if (next === words) return;
  const hides = [...new Set([...(parsed(x['hides']) as RedactKind[]), KIND])];
  // The copy is what a model would be shown. A note of the quick reader alone would be read again, with the words.
  t.prepare('UPDATE blob_notes SET text = ?, hides = ?, copy = NULL, careful = 1 WHERE rowid = ?').run([
    ...[next, JSON.stringify(hides), Number(x['n'])],
  ]);
  if (typeof x['copy'] === 'string') blobs.dropNow(t, x['copy']);
  for (const r of t.prepare('SELECT id, space FROM picture_refs WHERE blob = ?').all([blob]))
    rewriteEntries(p, String(r['id']), r['space'] === space ? swaps : neutral);
  // The picture is the owner's and stays, so they are told, wherever they sent it.
  for (const { id, space: there } of t
    .prepare(
      `SELECT DISTINCT th.id, th.space FROM messages m JOIN threads th ON th.id = m.thread_id, json_each(m.blocks) b
       WHERE m.role = 'owner' AND instr(m.blocks, ?1) > 0 AND b.value ->> 'blob' = ?1`,
    )
    .all([blob])) {
    const text = there === space ? SHOWS : SHOWS_THERE;
    const said = t
      .prepare(
        `SELECT 1 AS n FROM cards WHERE thread_id = ? AND kind = 'notice' AND state = 'open'
           AND json_extract(body, '$.text') = ? LIMIT 1`,
      )
      .get([String(id), text]);
    if (said === undefined) putNotice(t, { code: SHOWS_SECRET, text, threadId: String(id) });
  }
}

export const OF_SPACE = {
  picture_refs: {
    columns: ['name', 'description'],
    from: `picture_refs x LEFT JOIN runs r ON r.id = x.run_id
           LEFT JOIN threads th ON th.id = ifnull(r.thread_id, x.thread_id)`,
    space: 'x.space',
    // What was said of it came with that run. A picture that nobody has described has only its name.
    at: `iif(x.run_id IS NULL, x.created_at, ifnull(r.ended_at, ${LATEST}))`,
    change: (p, x, swaps) => {
      if (rewrite(p.t, 'picture_refs', x, ['name', 'description'], swaps).length > 0)
        rewriteEntries(p, String(x['id']), swaps);
    },
  },
  blob_notes: {
    columns: ['text'],
    from: `blob_notes x JOIN (SELECT DISTINCT blob, space FROM picture_refs) k ON k.blob = x.blob ${NO_TALK}`,
    ...{ space: 'k.space', at: 'x.created_at', change: changeNote },
  },
  wiki_pages: {
    ...{
      columns: ['title', 'aliases'],
      from: `wiki_pages x ${NO_TALK}`,
      space: 'x.space',
      at: 'x.created_at',
    },
    change: ({ t }, x, swaps) => {
      // Two pages may not have the same key, and after this two can have the same title.
      if (rewrite(t, 'wiki_pages', x, ['title', 'aliases'], swaps).includes('title'))
        t.prepare('UPDATE wiki_pages SET title_key = id WHERE rowid = ?').run([Number(x['n'])]);
    },
  },
  wiki_sources: {
    ...{ columns: ['ref', 'title', 'text'], from: `wiki_sources x ${NO_TALK}`, space: 'x.space', at: 'x.at' },
    change: ({ t }, x, swaps) => {
      // The digest of a text could be tried against guesses.
      if (rewrite(t, 'wiki_sources', x, ['ref', 'title', 'text'], swaps).includes('text'))
        t.prepare('UPDATE wiki_sources SET text_digest = NULL WHERE rowid = ?').run([Number(x['n'])]);
    },
  },
  wiki_lines: {
    ...{ columns: ['text'], from: `wiki_lines x JOIN wiki_pages k ON k.id = x.page_id ${NO_TALK}` },
    ...{ space: 'k.space', at: 'x.created_at' },
    change: ({ t }, x, swaps) => void rewrite(t, 'wiki_lines', x, ['text'], swaps),
  },
  watches: {
    ...{ columns: ['state'], space: 'k.space', at: 'x.created_at' },
    from: `watches x JOIN automations k ON k.bot = x.bot AND k.slug = x.automation ${NO_TALK}`,
    // It is for its source alone, with digests of the same words. Without it the source begins anew, as after a purge.
    change: ({ t }, x) =>
      void t.prepare('UPDATE watches SET state = NULL WHERE rowid = ?').run([Number(x['n'])]),
  },
  mandate_drafts: {
    columns: ['draft', 'source'],
    from: 'mandate_drafts x LEFT JOIN runs r ON r.id = x.run_id LEFT JOIN threads th ON th.id = r.thread_id',
    space: 'x.space',
    // On the card of an act it waits for the owner's word on something else, and stays as they saw it.
    at: 'iif(x.action_id IS NULL, x.created_at, 0)',
    // Nobody has signed it, and its card says what can be signed. A bot can offer it again.
    change: ({ t }, x) => purgeDraft(t, String(x['id'])),
  },
  audit_log: {
    columns: ['body'],
    from: `audit_log x ${EACH_SPACE} LEFT JOIN runs r ON r.id = x.body ->> '$.runId'
           LEFT JOIN threads th ON th.id = ifnull(r.thread_id, x.body ->> '$.threadId')`,
    space: `iif(${NAMED_SPACE} IS NULL OR ${NAMED_SPACE} = k.space, k.space, NULL)`,
    at: 'x.at',
    // The chain runs over the digests, so it still holds.
    change: ({ t, tombstone }, x) => purgeRows(t, [Number(x['n'])], tombstone),
  },
  // The word of a conversation goes by the change that gave it, and with that out of the row.
  records: {
    ...{ columns: ['data'], from: `records x ${NO_TALK}`, space: 'x.space', at: 'x.updated_at' },
    change: changeRecord,
  },
  record_history: {
    columns: ['before', 'after', 'evidence'],
    from: `record_history x JOIN records k ON k.id = x.record_id LEFT JOIN runs r ON r.id = x.run_id
           LEFT JOIN threads th ON th.id = r.thread_id`,
    ...{ space: 'k.space', at: 'x.at', change: changeRevision },
  },
  sheet_base: {
    ...{ columns: ['key', 'data', 'was'], from: `sheet_base x ${NO_TALK}`, space: 'x.space' },
    ...{ at: 'x.created_at', change: endsLink },
  },
  sheet_links: {
    ...{ columns: ['rel_path', 'place', 'columns'], from: `sheet_links x ${NO_TALK}`, space: 'x.space' },
    ...{ at: 'x.created_at', change: endsLink },
  },
  entities: {
    columns: ['name', 'handles'],
    ...{ from: `entities x ${NO_TALK}`, space: 'x.space', at: 'x.created_at' },
    change: ({ t }, x, swaps) => {
      rewrite(t, 'entities', x, ['name'], swaps);
      // Nobody is reached at a stand-in.
      const handles = (parsed(x['handles']) as Json[]).filter((h) =>
        isSame(swapped(h, swaps, { whole: 'all' }), h),
      );
      t.prepare('UPDATE entities SET handles = ? WHERE rowid = ?').run([
        ...[JSON.stringify(handles), Number(x['n'])],
      ]);
    },
  },
  contacts_sent: {
    ...{ columns: ['handle'], from: `contacts_sent x JOIN accounts k ON k.id = x.account_id ${NO_TALK}` },
    ...{ space: 'k.space', at: 'x.created_at' },
    // The next send to it is a first one again.
    change: ({ t }, x) => void t.prepare('DELETE FROM contacts_sent WHERE rowid = ?').run([Number(x['n'])]),
  },
  outward_text: {
    columns: ['origin', 'learned_from'],
    from: 'outward_text x JOIN runs r ON r.id = x.root_id JOIN threads th ON th.id = r.thread_id',
    ...{ space: 'th.space', at: 'x.created_at' },
    // The count of the task stays.
    change: ({ t }, x, swaps) => void rewrite(t, 'outward_text', x, ['origin', 'learned_from'], swaps),
  },
  grants: {
    ...{ columns: ['subject', 'body', 'errand'], from: `grants x ${NO_TALK}`, space: 'x.space' },
    ...signed('permission'),
  },
  mandates: {
    ...{ columns: ['purpose', 'source', 'reach', 'body'], from: `mandates x ${NO_TALK}`, space: 'x.space' },
    ...signed('sheet'),
  },
  folders: {
    ...{ columns: ['label', 'path', 'body'], from: `folders x ${NO_TALK}`, space: 'x.space' },
    ...signed('folder'),
  },
  policy_items: {
    ...{ columns: ['value', 'signature'], from: `policy_items x ${EACH_SPACE} ${NO_TALK}`, space: 'k.space' },
    ...signed('rule'),
  },
  rule_changes: {
    ...{ columns: ['before', 'after'], from: `rule_changes x ${EACH_SPACE} ${NO_TALK}`, space: 'k.space' },
    ...signed('rule'),
  },
} as const satisfies Record<string, OfSpace>;

/** The rows that were found, as they are now. */
export function rewriteSpace(parts: Parts, found: readonly Found[], reach: Reach): void {
  const p: Changing = { ...parts, signed: [], least: reach.least(null) };
  for (const { table, n } of found) {
    const of: OfSpace = OF_SPACE[table];
    const x = p.t
      .prepare(
        `SELECT x.*, x.rowid AS n, th.id AS of_thread, ${of.at} AS of_time FROM ${of.from}
         WHERE x.rowid = ? AND ${of.space} = ?`,
      )
      .get([n, p.space]);
    if (x === undefined) continue;
    const thread = typeof x['of_thread'] === 'string' ? x['of_thread'] : null;
    of.change(p, x, reach.at(thread, Number(x['of_time'])));
  }
  forgetDigests(p.t, p.threads);
  tellSigned(p.t, p.threadId, p.signed);
}
