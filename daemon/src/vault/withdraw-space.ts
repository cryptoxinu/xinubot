import type { Json, JsonObject } from '@xinu/proto';
import { purgeRows } from '../audit/purge.ts';
import { dropFromIndex, indexAgain, isIndexed } from '../bots/import/chats/index.ts';
import { DROP_ENTRIES } from '../documents/purge.ts';
import { putNotice } from '../engine/health.ts';
import { idMaker } from '../ids.ts';
import { SHOWS_SECRET } from '../pictures/warning.ts';
import { purgeDraft } from '../policy/mandates/purge.ts';
import type { RedactKind } from '../ports.ts';
import { type Swap, findsOf, isSaid, swapped } from '../redact/withheld.ts';
import type { Row } from '../store/index.ts';
import type { Reach } from './reach.ts';
import { endLink, forgetLink } from '../sheet-links/purge.ts';
import { cleanVersion } from '../systems/cleaned.ts';
import { changeRecord, changeRevision, forgetDigests } from './withdraw-records.ts';
import { type SignedKind, tellStays } from './withdraw-signed.ts';
import {
  EACH_SPACE,
  type Changing,
  LATEST,
  NO_TALK,
  type OfSpace,
  type Parts,
  KIND,
  neutral,
  rewrite,
} from './withdraw-entry.ts';
import { OF_CALLS } from './withdraw-calls.ts';
import { OF_ERRANDS } from './withdraw-errands.ts';
import { OF_HOUSE } from './withdraw-house.ts';
import { OF_MEETINGS } from './withdraw-meetings.ts';
import { OF_LOCK } from './withdraw-lock.ts';
import { isObject, isSame, parsed } from './withdraw-values.ts';

/*
 * What a space knows beside its conversations (R-545): what was read in pictures and said of them, the pages about people
 * and matters, what an automation saw at the place that it watches, how an event was before a bot changed it, and what was asked and allowed. Each row is looked for
 * by itself (`space-scan.ts`) and written anew here, but for what the owner signed (`withdraw-signed.ts`).
 */

/** A row that says one of the words. */
export interface Found {
  table: keyof typeof OF_SPACE;
  /** Its number in the table. */
  n: number;
}
const signed = (kind: SignedKind) => ({
  at: 'x.created_at',
  change: (p: Changing): void => void p.stays.push(kind),
});
/** The space that a line of the audit names, itself or by its run or its conversation. */
const NAMED_SPACE = "ifnull(th.space, x.body ->> '$.space')";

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
  const plain = neutral(swaps);
  const [words, blob] = [String(x['text']), String(x['blob'])];
  const next = swapped(words, plain);
  if (next === words) return;
  const hides = [...new Set([...(parsed(x['hides']) as RedactKind[]), KIND])];
  // The copy is what a model would be shown. A note of the quick reader alone would be read again, with the words.
  t.prepare('UPDATE blob_notes SET text = ?, hides = ?, copy = NULL, careful = 1 WHERE rowid = ?').run([
    ...[next, JSON.stringify(hides), Number(x['n'])],
  ]);
  if (typeof x['copy'] === 'string') blobs.dropNow(t, x['copy']);
  for (const r of t.prepare('SELECT id, space FROM picture_refs WHERE blob = ?').all([blob]))
    rewriteEntries(p, String(r['id']), r['space'] === space ? swaps : plain);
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

/**
 * What was saved goes on without the words. What it takes to put an event back as it was goes whole: a tap on Undo says
 * then that this cannot be taken back any more.
 */
function changeSaved({ t }: Changing, x: Row, swaps: readonly Swap[]): void {
  const n = Number(x['n']);
  const isOfConnection =
    t.prepare('SELECT 1 AS n FROM accounts WHERE id = ?').get([String(x['account_id'])]) !== undefined;
  if (isOfConnection) t.prepare('DELETE FROM cursors WHERE rowid = ?').run([n]);
  else
    t.prepare('UPDATE cursors SET position = ? WHERE rowid = ?').run([
      ...[inSaved(String(x['position']), swaps), n],
    ]);
}
function inSaved(saved: string, swaps: readonly Swap[]): string {
  let value: Json;
  try {
    value = parsed(saved);
  } catch {
    return swapped(saved, swaps);
  }
  return JSON.stringify(swapped(value, swaps, { whole: 'all', numbers: true }));
}

/** What a connection is called loses it. What it is made with stays, as nothing would be reached without. */
function changeAccount({ t, stays }: Changing, x: Row, swaps: readonly Swap[]): void {
  const [label, config] = [String(x['label']), parsed(x['config']) as JsonObject];
  const its = isObject(config['connection']) ? config['connection'] : {};
  const { shown } = its;
  const next = {
    ...config,
    ...(typeof shown === 'string' ? { connection: { ...its, shown: swapped(shown, swaps) } } : {}),
  };
  if (!isSame(swapped(next, swaps, { whole: 'all' }), next)) stays.push('account');
  if (isSame(next, config) && swapped(label, swaps) === label) return;
  const [id, rev] = [String(x['id']), Number(x['rev']) + 1];
  t.prepare('UPDATE accounts SET label = ?, config = ?, rev = ? WHERE id = ?').run([
    ...[swapped(label, swaps), JSON.stringify(next), rev, id],
  ]);
  t.append({ type: 'connection.changed', payload: { accountId: id, rev } });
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
  cursors: {
    ...{ columns: ['position'], space: 'ifnull(k.space, ifnull(a.space, th.space))', at: LATEST },
    // What an automation or a step has saved for its next time, and what the button of a card needs. Where a connection
    // goes on from is neither.
    from: `cursors x LEFT JOIN accounts k ON k.id = x.account_id AND x.stream LIKE 'card:%'
           LEFT JOIN automations a ON x.account_id = 'aut:' || a.bot || '/' || a.slug
           LEFT JOIN cards c ON x.stream LIKE 'card:%' AND c.id = substr(x.stream, 6)
           LEFT JOIN threads th ON th.id = c.thread_id`,
    change: changeSaved,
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
  aims: {
    ...{ columns: ['what', 'before'], from: `aims x ${NO_TALK}`, space: 'x.space', at: 'x.created_at' },
    change: ({ t }, x, swaps) => void rewrite(t, 'aims', x, ['what', 'before'], swaps),
  },
  apple_lists: {
    columns: ['snapshot', 'pending'],
    ...{ from: `apple_lists x ${NO_TALK}`, space: "'personal'", at: 'x.created_at' },
    change({ t, threadId }, x, swaps) {
      rewrite(t, 'apple_lists', x, ['snapshot'], swaps);
      // Never send a stand-in to Apple in place of the edit the owner ordered.
      const finds = findsOf(swaps);
      const pending = parsed(x['pending']) as Json[];
      const keep = pending.filter((edit) => !isSaid(JSON.stringify(edit), finds));
      if (keep.length === pending.length) return;
      t.prepare('UPDATE apple_lists SET pending = ? WHERE rowid = ?').run([
        JSON.stringify(keep),
        Number(x['n']),
      ]);
      putNotice(t, {
        code: 'vault_apple_edit',
        threadId,
        text: 'I removed queued changes to Apple Reminders that contained a value now in your vault. Check the list on your Mac before asking again.',
      });
    },
  },
  // It is read out of a mail, which still has it, and is not made once more.
  finds: {
    columns: ['title', 'why', 'quote', 'fields', 'evidence', 'prepared'],
    ...{ from: `finds x ${NO_TALK}`, space: 'x.space', at: 'x.created_at' },
    change: ({ t }, x) => void t.prepare('DELETE FROM finds WHERE rowid = ?').run([Number(x['n'])]),
  },
  sheet_base: {
    ...{
      columns: ['key', 'data', 'was', 'sent', 'marks'],
      from: `sheet_base x ${NO_TALK}`,
      space: 'x.space',
    },
    ...{ at: 'x.created_at', change: endsLink },
  },
  sheet_links: {
    ...{ columns: ['rel_path', 'place', 'columns'], from: `sheet_links x ${NO_TALK}`, space: 'x.space' },
    ...{ at: 'x.created_at', change: ({ t }, x) => forgetLink(t, x) },
  },
  // Code with such a value in it does not run on: the system waits for the owner, who is told.
  system_versions: {
    ...{ columns: ['manifest', 'files', 'given'], from: `system_versions x ${NO_TALK}`, space: 'x.space' },
    at: 'x.created_at',
    change: ({ t }, x, swaps) => cleanVersion(t, x, (v) => swapped(v, swaps, { whole: 'all' })),
  },
  system_runs: {
    ...{ columns: ['as_of', 'because', 'rows', 'log'], from: `system_runs x ${NO_TALK}`, space: 'x.space' },
    at: 'x.created_at',
    change: ({ t }, x, swaps) =>
      void rewrite(t, 'system_runs', x, ['as_of', 'because', 'rows', 'log'], swaps),
  },
  system_pages: {
    ...{
      columns: ['view', 'as_of'],
      from: `system_pages x ${NO_TALK}`,
      space: 'x.space',
      at: 'x.created_at',
    },
    change: ({ t }, x, swaps) => void rewrite(t, 'system_pages', x, ['view', 'as_of'], swaps),
  },
  entities: {
    columns: ['name', 'handles', 'card_names', 'own_record'],
    ...{ from: `entities x ${NO_TALK}`, space: 'x.space', at: 'x.created_at' },
    change: ({ t }, x, swaps) => {
      rewrite(t, 'entities', x, ['name', 'card_names'], swaps);
      // Nobody is reached at a stand-in.
      const reached = (all: Json): Json[] =>
        (all as Json[]).filter((h) => isSame(swapped(h, swaps, { whole: 'all' }), h));
      const own = typeof x['own_record'] === 'string' ? (parsed(x['own_record']) as JsonObject) : null;
      const ownNow =
        own === null
          ? null
          : {
              ...swapped(own, swaps, { whole: 'all' }),
              ...{ name: swapped(own['name'] ?? '', swaps), handles: reached(own['handles'] ?? []) },
            };
      t.prepare('UPDATE entities SET handles = ?, own_record = ? WHERE rowid = ?').run([
        JSON.stringify(reached(parsed(x['handles']))),
        ownNow === null ? null : JSON.stringify(ownNow),
        Number(x['n']),
      ]);
    },
  },
  contacts_sent: {
    ...{ columns: ['handle'], from: `contacts_sent x JOIN accounts k ON k.id = x.account_id ${NO_TALK}` },
    ...{ space: 'k.space', at: 'x.created_at' },
    // The next send to it is a first one again.
    change: ({ t }, x) => void t.prepare('DELETE FROM contacts_sent WHERE rowid = ?').run([Number(x['n'])]),
  },
  extracted_items: {
    ...{
      columns: ['pending_handles'],
      from: `extracted_items x ${NO_TALK}`,
      space: 'x.space',
      at: 'x.created_at',
    },
    change: ({ t }, x) => void t.prepare('DELETE FROM extracted_items WHERE rowid = ?').run([Number(x['n'])]),
  },
  contact_times: {
    ...{ columns: ['address'], from: `contact_times x ${NO_TALK}`, space: 'x.space', at: 'x.created_at' },
    change: ({ t }, x) => void t.prepare('DELETE FROM contact_times WHERE rowid = ?').run([Number(x['n'])]),
  },
  outward_text: {
    columns: ['origin', 'learned_from'],
    from: 'outward_text x JOIN runs r ON r.id = x.root_id JOIN threads th ON th.id = r.thread_id',
    ...{ space: 'th.space', at: 'x.created_at' },
    // The count of the task stays.
    change: ({ t }, x, swaps) => void rewrite(t, 'outward_text', x, ['origin', 'learned_from'], swaps),
  },
  accounts: {
    ...{ columns: ['label', 'config'], from: `accounts x ${NO_TALK}`, space: 'x.space', at: 'x.created_at' },
    change: changeAccount,
  },
  telegram_messages: {
    columns: ['sender', 'chat_title', 'text', 'attachment'],
    // A message outlives the row of its account.
    from: `telegram_messages x LEFT JOIN accounts k ON k.id = x.account_id ${NO_TALK}`,
    ...{ space: "ifnull(k.space, x.labels ->> '$.spaces[0]')", at: 'x.at' },
    change: ({ t }, x, swaps) => {
      rewrite(t, 'telegram_messages', x, ['sender', 'chat_title', 'text', 'attachment'], swaps);
      // Its words are found by the search of Telegram, when it is in there.
      const n = Number(x['n']);
      if (t.prepare('SELECT 1 AS n FROM telegram_messages_fts WHERE rowid = ?').get([n]) === undefined)
        return;
      t.prepare('DELETE FROM telegram_messages_fts WHERE rowid = ?').run([n]);
      t.prepare(
        `INSERT INTO telegram_messages_fts (rowid, sender, chat_title, text)
         SELECT seq, sender, chat_title, text FROM telegram_messages WHERE seq = ?`,
      ).run([n]);
    },
  },
  leases: {
    columns: ['resource'],
    from: 'leases x JOIN runs r ON r.id = x.run_id JOIN threads th ON th.id = r.thread_id',
    ...{ space: 'th.space', at: 'x.created_at' },
    change: ({ t }, x, swaps) => void rewrite(t, 'leases', x, ['resource'], swaps),
  },
  model_changes: {
    ...{ columns: ['steps'], from: `model_changes x ${EACH_SPACE} ${NO_TALK}`, space: 'k.space' },
    at: 'x.created_at',
    // Its way back would write the part of a bot's file as it stood.
    change: ({ t }, x) => void t.prepare('DELETE FROM model_changes WHERE rowid = ?').run([Number(x['n'])]),
  },
  sessions: {
    ...{ columns: [], file: 'prefix_blob', space: 'th.space', at: '0' },
    from: 'sessions x JOIN threads th ON th.id = x.thread_id',
    // What a conversation began with is kept byte for byte, so without it the next run begins it anew, as after a purge.
    change: ({ t, blobs, tombstone }, x) => {
      t.prepare('UPDATE sessions SET prefix_blob = ? WHERE rowid = ?').run([
        ...[`purged:${tombstone}`, Number(x['n'])],
      ]);
      blobs.dropNow(t, String(x['prefix_blob']));
    },
  },
  occurrences: {
    ...{ columns: [], file: 'event_blob', space: 'k.space', at: 'x.created_at' },
    from: `occurrences x JOIN automations k ON k.bot = x.bot AND k.slug = x.automation ${NO_TALK}`,
    change: ({ t, blobs }, x) => {
      t.prepare('UPDATE occurrences SET event_blob = NULL WHERE rowid = ?').run([Number(x['n'])]);
      blobs.dropNow(t, String(x['event_blob']));
    },
  },
  imports: {
    ...{ columns: ['report'], file: 'source_blob', space: 'k.space', at: 'x.created_at' },
    from: `imports x ${EACH_SPACE} ${NO_TALK}`,
    // What was handed over is read once. One that waits for that has failed, and can be handed over again.
    change: ({ t, blobs }, x, swaps) => {
      rewrite(t, 'imports', x, ['report'], neutral(swaps));
      t.prepare(
        "UPDATE imports SET source_blob = NULL, state = iif(state = 'reading', 'failed', state) WHERE rowid = ?",
      ).run([Number(x['n'])]);
      if (typeof x['source_blob'] === 'string') blobs.dropNow(t, x['source_blob']);
    },
  },
  import_parts: {
    ...{ columns: ['report'], space: 'k.space', at: 'x.created_at' },
    from: `import_parts x ${EACH_SPACE} ${NO_TALK}`,
    // The import that said it ends, as one does whose report holds the value.
    change: ({ t, blobs }, x, swaps) => {
      if (rewrite(t, 'import_parts', x, ['report'], neutral(swaps)).length === 0) return;
      const id = String(x['import_id']);
      const of = t.prepare("SELECT source_blob FROM imports WHERE id = ? AND state = 'reading'").get([id]);
      if (of === undefined) return;
      t.prepare("UPDATE imports SET source_blob = NULL, state = 'failed' WHERE id = ?").run([id]);
      if (typeof of['source_blob'] === 'string') blobs.dropNow(t, of['source_blob']);
    },
  },
  imported_chats: {
    ...{ columns: ['text'], from: `imported_chats x ${NO_TALK}`, space: 'x.space', at: 'x.created_at' },
    change: ({ t, chats }, x, swaps) => {
      if (rewrite(t, 'imported_chats', x, ['text'], swaps).length > 0) chats.add(String(x['chat']));
    },
  },
  ...OF_HOUSE,
  ...OF_ERRANDS,
  ...OF_CALLS,
  ...OF_MEETINGS,
  ...OF_LOCK,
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

/** One row that was found, as it is now. */
export function changeFound(p: Changing, { table, n }: Found, reach: Reach): void {
  const of: OfSpace = OF_SPACE[table];
  const x = p.t
    .prepare(
      `SELECT x.*, x.rowid AS n, th.id AS of_thread, ${of.at} AS of_time FROM ${of.from}
       WHERE x.rowid = ? AND ${of.space} = ?`,
    )
    .get([n, p.space]);
  if (x === undefined) return;
  const thread = typeof x['of_thread'] === 'string' ? x['of_thread'] : null;
  of.change(p, x, reach.at(thread, Number(x['of_time'])));
}
/** The rows that were found, as they are now. */
export function rewriteSpace(parts: Parts, found: readonly Found[], reach: Reach): void {
  const p: Changing = { ...parts, stays: [], least: reach.least(null), chats: new Set() };
  for (const one of found) changeFound(p, one, reach);
  // An entry can join several messages or split one. Rebuild once from the visible rows after all edits.
  // With memory off, discard the old entries. Opening the conversation will index it again.
  for (const chat of p.chats) {
    if (p.indexer === null) dropFromIndex(p.t, [chat]);
    else if (isIndexed(p.t, chat)) indexAgain(p.t, p.indexer, chat);
  }
  endSpace(p);
}
/** What goes along once, whatever was found. */
export function endSpace(p: Parts & Pick<Changing, 'stays'>): void {
  // Pages and answers of a search are asked for again. To look through all of them would take longer.
  for (const { blob } of p.t.prepare('DELETE FROM cache WHERE space = ? RETURNING blob').all([p.space]))
    p.blobs.dropNow(p.t, String(blob));
  forgetDigests(p.t, p.threads);
  tellStays(p.t, p.threadId, p.stays);
}
