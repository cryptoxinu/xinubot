import { LONG_WORK } from '../../engine/module.ts';
import type { PlaceItem } from '../../ports.ts';
import { CALLED_BY, IS_GUEST } from '../../store/guests.ts';
import { IS_CHECKPOINT, letGoIn, purgeOwn } from '../../store/purge.ts';
import type { OwnTable, Row, Tx } from '../../store/index.ts';
import type { View } from '@xinu/proto';
import { filesOf } from '../../views/pictures.ts';
import { composeRows } from '../../compose/purge.ts';
import { RUNS_OF_ROWS, documentRows } from '../../documents/purge.ts';
import { interviewRows } from '../../bots/designer/purge.ts';
import { callRows } from '../../calls/purge.ts';
import { errandRows } from '../../errands/purge.ts';
import { deskWorkRows } from '../../desk/work-purge.ts';
import { fileJobRows } from '../../file-jobs/purge.ts';
import { foundRows } from '../../find/purge.ts';
import { SAID_OF_MEETINGS, meetingRows } from '../../meetings/purge.ts';
import { findRows } from '../../finders/purge.ts';
import { MESSAGES_THAT_GO, purgeImports } from '../../bots/import/chats/purge.ts';
import { FACTS_ASKED_BY, GOES_WITH_IMPORT } from '../../bots/import/brought.ts';
import { houseRows } from '../../house/purge.ts';
import { pictureRows } from '../../pictures/purge.ts';
import { TELLS_OF_LINK, sheetLinkRows } from '../../sheet-links/purge.ts';
import { LABELS_OF_BOOKS, LABELS_OF_STATES, holdsLabels } from '../../systems/book-labels.ts';
import { PAGES_SHOWN, systemRows } from '../../systems/purge.ts';
import { SHOWS_AIMS, TELLS_OF_AIM, trackerRows } from '../../trackers/purge.ts';
import { triedRows } from '../../tries/purge.ts';
import { orderRows } from '../../policy/standing-purge.ts';
import { wikiRows } from '../../wiki/purge.ts';
import { removePeople } from '../people.ts';
import type { Reader } from '../types.ts';
import { draftTo } from './names.ts';
import type { RefStart } from './starts.ts';
import { type Finder, preview, saidIn } from './texts.ts';

export type Digest = (text: string) => string;

/** One table with content: how its rows are named, what goes with what, and how the content of a row goes. */
export interface RowPlace {
  /** The columns, as in `proto/INVENTORY.md`. */
  name: string;
  table: string;
  kind: string;
  /** How its refs begin. `shown.ts` says of each start which device may hear of it. */
  ids: RefStart;
  /** The rest of the ref: an expression, or for what is content itself a digest of it. */
  key: string | ((row: Row, digest: Digest) => string);
  at: string;
  /** Rows that go when others do: a statement that is given the refs as `?1` and answers with refs. */
  goes?: string;
  /** Columns that name a blob. The file goes with the row when nobody else has it. */
  blobs?: string[];
  /** The same of files that are named somewhere inside the content. */
  within?: (row: Row) => string[];
  /** What is said in a row, by which copies of it are found. */
  says?: string;
  /** What it says is a value of a few letters, and is looked for as it stands. */
  isValue?: true;
  /** Rows that no word finds: a condition on `x`. They go only with what they belong to. */
  unsought?: string;
  /** What a card shows of a row and calls it: expressions. Without them the first words in it, and its kind. */
  shows?: string;
  title?: string;
  remove: string | ((t: Tx, keys: string[], tombstoneId: string, rows: Row[]) => void);
  /** That call deletes the rows themselves. Of a statement that is read in it, see `leavesNone`. */
  deletes?: true;
}
/**
 * Whether nothing stays of a row that a purge takes. One that is there under a ref of an earlier purge is another one then, such
 * as what the same step has saved since. Of the other places an empty row stays, which is not taken again.
 */
export const leavesNone = (p: RowPlace): boolean =>
  p.deletes === true || (typeof p.remove === 'string' && /^\s*DELETE\b/.test(p.remove));

/** What the calls of other lanes do for their own rows. */
export interface Others {
  action(t: Tx, id: string, tombstoneId: string): void;
  audit(t: Tx, rows: number[], tombstoneId: string): void;
  contact(t: Tx, account: string, handle: string): void;
  grant(t: Tx, id: string, tombstoneId: string): void;
  denial(t: Tx, id: string): void;
  rule(t: Tx, id: string): void;
  vaultItem(t: Tx, id: string): void;
  mandate(t: Tx, what: 'mandate' | 'draft', id: string, tombstoneId: string): void;
  /** Only a live purge can restore what an import replaced. A backup copy only loses rows. */
  restoreFacts?(t: Tx, held: readonly string[], tombstoneId: string): void;
}

const REFS = '(SELECT value FROM json_each(?1))';
/** Whose copy an entry of `earlier` is. A draft can be several, and all but the first have a number behind its id. */
export const COPY_OF = (id: string): string => `substr(${id}, 1, instr(${id} || ':', ':') - 1)`;
/**
 * The runs that worked on a message: the one that read it, those that took its order up again, and guests called with it. A
 * checkpoint goes with what it was made of, and takes nothing of its run along.
 */
const READ_BY = `(SELECT run_id FROM messages WHERE id IN ${REFS} AND NOT ${IS_CHECKPOINT})`;
const ALSO = `SELECT id FROM runs WHERE parent_id IS NULL AND root_id IN ${READ_BY}
  UNION SELECT g.id FROM runs g WHERE g.parent_id IN ${READ_BY} AND ${IS_GUEST}
  UNION SELECT g.id FROM runs g WHERE ${IS_GUEST} AND ${CALLED_BY} IN ${REFS}`;
const RUNS = `(SELECT run_id FROM ${READ_BY} UNION ${ALSO})`;
/** Those, and the ones of which a checkpoint goes: their lines and their card say the same as it does. */
const TOLD_BY = `(SELECT run_id FROM messages WHERE id IN ${REFS} UNION ${ALSO})`;
/** The rows of trackers of which something goes. */
const ROWS = `(SELECT value FROM json_each(?1) UNION
  SELECT record_id FROM record_history WHERE 'rch:' || id IN ${REFS})`;
const ABOUT = `EXISTS (SELECT 1 FROM json_tree(a.after) j WHERE j.atom IN ${REFS})`;
const own =
  (table: OwnTable) =>
  (t: Tx, keys: string[], tombstoneId: string): void =>
    purgeOwn(t, table, keys, tombstoneId);

/** Every table with content that no part has a place of its own for. A place with the same name takes its turn. */
export const rowPlaces = (o: Others): RowPlace[] => [
  // The rows of memory. Their words leave the index and the vectors with them, by triggers.
  {
    ...{ name: 'facts.subject facts.predicate facts.value facts.reason facts.search_terms' },
    ...{ table: 'facts', kind: 'fact', ids: 'fct_', key: 'x.id', at: 'x.created_at', says: 'x.value' },
    isValue: true,
    // What was kept from a message goes with it.
    goes: `SELECT id AS ref FROM facts WHERE source_msg IN ${REFS} AND source_msg GLOB 'msg_*'`,
    remove: (t, keys, tombstoneId, rows) => {
      const go = t.prepare('DELETE FROM facts WHERE id = ?');
      for (const key of keys) go.run([key]);
      const held = rows.flatMap((x) => (x['valid_to'] === null ? [String(x['id'])] : []));
      o.restoreFacts?.(t, held, tombstoneId);
    },
  },
  {
    ...{ name: 'chunks.path chunks.heading chunks.text', table: 'chunks', kind: 'note' },
    ...{ ids: 'chk_', key: 'x.id', at: 'x.created_at', says: 'x.text' },
    title: "iif(x.kind = 'round', 'Part of a chat', NULL)",
    goes: `SELECT id AS ref FROM chunks WHERE kind = 'round' AND (path IN ${REFS}
             OR file_sha IN ${RUNS})`,
    remove: 'DELETE FROM chunks WHERE id = :key',
  },
  {
    ...{ name: 'recall_log.query recall_log.items', table: 'recall_log', kind: 'search' },
    ...{ ids: 'rcl_', key: 'x.id', at: 'x.created_at' },
    goes: `SELECT id AS ref FROM recall_log WHERE run_id IN ${RUNS}`,
    remove: "UPDATE recall_log SET query = '', items = '[]' WHERE id = :key",
  },
  {
    ...{ name: 'memory_audit.target memory_audit.before memory_audit.after', table: 'memory_audit' },
    ...{ kind: 'log', ids: 'mad_', key: 'x.id', at: 'x.created_at' },
    // A question to the owner, and the line that says what was settled, keep what they are about.
    goes: `SELECT id AS ref FROM memory_audit a WHERE (op IN ('asked', 'settled') AND ${ABOUT})
             OR (op IN ('people_join', 'people_split') AND (target IN ${REFS}
               OR iif(json_valid(before), before ->> '$.from.id', NULL) IN ${REFS}
               OR iif(json_valid(after), after ->> '$.other', NULL) IN ${REFS}))`,
    remove: "UPDATE memory_audit SET target = '', before = NULL, after = NULL WHERE id = :key",
  },
  {
    ...{ name: 'tombstones.reason', table: 'tombstones', kind: 'log', ids: 'tmb_', key: 'x.id' },
    ...{ at: 'x.created_at', remove: "UPDATE tombstones SET reason = '' WHERE id = :key" },
  },
  {
    ...{ name: 'proposals.target proposals.diff proposals.diff_blob proposals.source proposals.change' },
    ...{ table: 'proposals', kind: 'proposal', ids: 'prp_', key: 'x.id', at: 'x.created_at' },
    blobs: ['diff_blob'],
    // What somebody else asks for in the place of what an import had brought is still asked for without it (`withoutKnown`).
    goes: `SELECT id AS ref FROM proposals p WHERE (contradicts IN ${REFS} AND contradicts NOT IN (${FACTS_ASKED_BY}))
             OR id IN (SELECT source_msg FROM facts WHERE id IN ${REFS})
             OR EXISTS (SELECT 1 FROM json_tree(p.source) j WHERE j.atom IN ${REFS}
               AND (j.atom GLOB 'msg_*' OR j.atom GLOB 'sty_*' OR j.atom GLOB 'ent_*' OR p.kind = 'tracker_field'))`,
    remove: `UPDATE proposals SET target = '', diff = '', diff_blob = NULL, source = '{}', change = NULL,
               state = iif(state = 'open', 'lapsed', state) WHERE id = :key`,
  },
  // What is taught lives in `home/`; here are what a question is about and the inputs of a run.
  {
    ...{ name: 'taught.wish', table: 'taught', kind: 'log', ids: 'tgt:', at: 'x.created_at' },
    key: "x.message_id || ':' || x.from_at",
    goes: `SELECT 'tgt:' || message_id || ':' || from_at AS ref FROM taught WHERE message_id IN ${REFS}`,
    remove: "UPDATE taught SET wish = NULL WHERE message_id || ':' || from_at = :key",
  },
  {
    ...{ name: 'task_runs.plan', table: 'task_runs', kind: 'run', ids: 'trn_', key: 'x.id' },
    ...{ at: 'x.created_at', remove: "UPDATE task_runs SET plan = '{}' WHERE id = :key" },
    goes: `SELECT id AS ref FROM task_runs WHERE run_id IN ${READ_BY}`,
  },
  // What the places of a task offered, each with the page that proves it.
  {
    name: 'task_offers.kind task_offers.fields task_offers.total task_offers.points task_offers.cash task_offers.link',
    ...{ table: 'task_offers', kind: 'run', ids: 'ofr_', key: 'x.id', at: 'x.seen_at' },
    blobs: ['capture'],
    goes: `SELECT id AS ref FROM task_offers WHERE run_id IN ${READ_BY}`,
    remove: 'DELETE FROM task_offers WHERE id = :key',
  },
  // Which sites a run looked at, and when.
  {
    ...{ name: 'site_pace.origin', table: 'site_pace', kind: 'log', ids: 'spc:', key: 'x.rowid' },
    ...{ at: 'x.last_at', shows: 'x.origin', title: "'A site that was looked at'" },
    goes: `SELECT 'spc:' || rowid AS ref FROM site_pace WHERE run_id IN ${RUNS}`,
    remove: 'DELETE FROM site_pace WHERE rowid = :key',
  },
  // What was asked for and is not built. No word of the owner is in it, and it goes with what was said there.
  {
    ...{ name: 'wishes.tool wishes.operation', table: 'wishes', kind: 'log', ids: 'wsh_', key: 'x.id' },
    ...{ at: 'x.created_at', remove: 'DELETE FROM wishes WHERE id = :key' },
    goes: `SELECT id AS ref FROM wishes WHERE 'title:' || thread_id IN ${REFS}
             OR thread_id IN (SELECT thread_id FROM messages WHERE id IN ${REFS})`,
  },
  // Conversations.
  {
    ...{ name: 'messages.blocks', table: 'messages', kind: 'message', ids: 'msg_', key: 'x.id' },
    ...{ at: 'x.created_at', goes: SAID_OF_MEETINGS, remove: own('messages') },
    // By a checkpoint nothing is looked for: it says much that has nothing to do with this.
    says: `iif(${IS_CHECKPOINT}, NULL, (SELECT group_concat(j.value ->> 'text', char(10)) FROM json_each(x.blocks) j))`,
    title: `CASE WHEN ${IS_CHECKPOINT} THEN 'What was noted in long work' WHEN x.role = 'owner' THEN 'Your message'
              WHEN x.role = 'bot' THEN 'What a bot said' END`,
  },
  {
    ...{
      name: 'cards.body cards.fallback',
      table: 'cards',
      kind: 'card',
      ids: 'crd_',
      key: 'x.id',
      at: 'x.created_at',
      shows: "iif(x.kind = 'draft', x.body ->> 'text', x.fallback)",
      title: `CASE x.kind WHEN 'draft' THEN ${draftTo('x.body')} WHEN 'question' THEN 'A question to you'
                WHEN 'notice' THEN 'A notice' WHEN 'text' THEN 'What a bot said' WHEN 'file' THEN 'A file' END`,
    },
    goes: `SELECT id AS ref FROM cards WHERE action_id IN ${REFS}
             OR (kind = 'proposal' AND json_extract(body, '$.proposalId') IN ${REFS})
             OR (kind = 'trip' AND EXISTS (
               SELECT 1 FROM json_each(body, '$.segments') s WHERE s.value ->> 'recordId' IN ${ROWS}))
             OR (kind = 'digest' AND EXISTS (
               SELECT 1 FROM json_each(body, '$.items') i WHERE i.value ->> '$.source.kind' = 'tracker'
                 AND i.value ->> '$.source.ref' IN (SELECT id FROM records WHERE id IN ${ROWS})))
             OR (kind = 'find' AND body ->> 'findId' IN ${REFS})
             OR (kind = 'digest' AND EXISTS (
               SELECT 1 FROM json_each(body, '$.items') i WHERE i.value ->> '$.source.kind' = 'find'
                 AND i.value ->> '$.source.ref' IN ${REFS}))
             OR (kind = 'question' AND id IN (
               SELECT substr(q.stream, 6) FROM cursors q, json_tree(iif(json_valid(q.position), q.position, '{}')) j
               WHERE q.account_id = 'question:trips.which' AND j.atom IN ${ROWS}))
             OR id IN (SELECT target FROM memory_audit a WHERE op IN ('asked', 'settled') AND ${ABOUT})
             OR id IN (SELECT card_id FROM views WHERE id IN ${REFS})
             OR (json_extract(body, '$.code') = '${LONG_WORK}'
               AND run_id IN ${TOLD_BY})
             OR id IN (SELECT q.key FROM meta m, json_each(m.value) q WHERE m.key = 'money_asked'
               AND (q.value ->> 'said' IN ${ROWS}
                 OR EXISTS (SELECT 1 FROM json_each(q.value, '$.lines') j WHERE j.value IN ${ROWS})))
             OR (kind = 'notice' AND run_id IS NULL AND body ->> 'code' IN ('tracker_filled', 'tracker_entry')
               AND id IN (SELECT change_id FROM record_history WHERE record_id IN ${ROWS}))
             OR ${TELLS_OF_LINK}
             OR ${TELLS_OF_AIM}
             OR (kind = 'notice' AND body ->> '$.opens.id' IN ${REFS})
             OR id IN (SELECT card_id FROM mandate_drafts WHERE 'mdr:' || id IN ${REFS} AND action_id IS NULL)
             OR (kind = 'draft' AND json_extract(body, '$.draftId') IN ${REFS})
             OR (kind = 'errand' AND body ->> 'errandId' IN ${REFS})
             OR id IN (SELECT i.report ->> '$.card' FROM imports i WHERE i.id IN ${REFS})
             OR (kind = 'notice' AND body ->> '$.opens.values.import' IN ${REFS})
             OR (kind = 'call' AND ('cll:' || (body ->> 'callId') IN ${REFS} OR 'cli:' || (body ->> 'callId') IN ${REFS}))
             OR (kind = 'notice' AND body ->> '$.opens.place' = 'call' AND ('cll:' || (body ->> '$.opens.id') IN ${REFS}
               OR 'cli:' || (body ->> '$.opens.id') IN ${REFS}))
             OR id IN (SELECT j.value FROM kept_files k, json_each(json_array(k.card_id, k.back_card)) j
               WHERE 'kpt:' || k.id IN ${REFS})`,
    remove: own('cards'),
  },
  // What stood in a file of the owner before a bot changed it. Its notice names the files, so they go together.
  {
    ...{
      name: 'kept_files.path kept_files.moved_to kept_files.temporary kept_files.old_blob kept_files.made_folders kept_files.put_aside',
      table: 'kept_files',
    },
    ...{ kind: 'file', ids: 'kpt:', key: 'x.id', at: 'x.created_at', blobs: ['old_blob'] },
    goes: `SELECT 'kpt:' || id AS ref FROM kept_files WHERE card_id IN ${REFS} OR back_card IN ${REFS}
             OR run_id IN ${RUNS} OR run_id IN ${RUNS_OF_ROWS}`,
    remove: 'DELETE FROM kept_files WHERE id = :key',
  },
  // The vault: an item goes by itself, with all of its versions, and never with the talk it was given in. What stands in
  // these rows of a value is sealed.
  {
    name: `vault_versions.envelope vault_versions.host_wrap vault_versions.next_owner vault_versions.blob
           vault_versions.hint vault_versions.plain`.replace(/\s+/g, ' '),
    ...{ table: 'vault_versions', kind: 'vault', ids: 'vlv:', key: "x.item_id || ':' || x.version" },
    ...{ at: 'x.created_at', blobs: ['blob'] },
    goes: `SELECT 'vlv:' || item_id || ':' || version AS ref FROM vault_versions WHERE item_id IN ${REFS}`,
    remove: "DELETE FROM vault_versions WHERE item_id || ':' || version = :key",
  },
  {
    name: `vault_items.title vault_items.person vault_items.places vault_items.hint vault_items.plain
           vault_items.choice_body vault_items.signed_scope vault_items.held_names`.replace(/\s+/g, ' '),
    ...{ table: 'vault_items', kind: 'vault', ids: 'itm_', key: 'x.id', at: 'x.created_at' },
    goes: `SELECT item_id AS ref FROM vault_versions WHERE 'vlv:' || item_id || ':' || version IN ${REFS}
             UNION SELECT item_id FROM vault_takes WHERE 'vlt:' || source || ':' || item_id IN ${REFS}
             UNION SELECT item_id FROM vault_files WHERE 'vlf:' || source || ':' || item_id IN ${REFS}`,
    remove: (t, keys) => keys.forEach((k) => o.vaultItem(t, k)),
  },
  {
    ...{ name: 'vault_takes.said', table: 'vault_takes', kind: 'vault', ids: 'vlt:' },
    ...{ key: "x.source || ':' || x.item_id", at: 'x.created_at' },
    goes: `SELECT 'vlt:' || source || ':' || item_id AS ref FROM vault_takes WHERE item_id IN ${REFS}`,
    remove: "DELETE FROM vault_takes WHERE source || ':' || item_id = :key",
  },
  {
    ...{ name: 'vault_files.stand_in vault_files.kept', table: 'vault_files', kind: 'vault', ids: 'vlf:' },
    ...{ key: "x.source || ':' || x.item_id", at: 'x.created_at' },
    goes: `SELECT 'vlf:' || source || ':' || item_id AS ref FROM vault_files WHERE item_id IN ${REFS}`,
    remove: "DELETE FROM vault_files WHERE source || ':' || item_id = :key",
  },
  // Where a kept item was used. The row itself stays without it: by it the value is looked for until that work is over,
  // and a login goes once to an account that is still here.
  {
    ...{ name: 'vault_uses.place', table: 'vault_uses', kind: 'vault', ids: 'vlu:', key: 'x.id' },
    at: 'x.created_at',
    goes: `SELECT 'vlu:' || id AS ref FROM vault_uses WHERE item_id IN ${REFS} OR run_id IN ${RUNS}`,
    remove: `UPDATE vault_uses SET place = '{}',
               account_id = (SELECT a.id FROM accounts a WHERE a.id = vault_uses.account_id) WHERE id = :key`,
  },
  // What was paid stays as a sum, by which the limit of the card counts and nothing is paid twice.
  {
    ...{ name: 'purchases.shop purchases.cart purchases.service_ref', table: 'purchases', kind: 'vault' },
    ...{ ids: 'pay:', key: 'x.id', at: 'x.created_at' },
    goes: `SELECT 'pay:' || id AS ref FROM purchases WHERE item_id IN ${REFS} OR run_id IN ${RUNS}`,
    remove:
      "UPDATE purchases SET shop = '', cart = '{}', service_ref = NULL, account_id = NULL WHERE id = :key",
  },
  // The screens that bots compose: a view goes with its card and with the revision that it shows.
  {
    ...{ name: 'views.title views.body views.name', table: 'views', kind: 'view', ids: 'vw_', key: 'x.id' },
    at: 'x.created_at',
    goes: `SELECT id AS ref FROM views v WHERE card_id IN ${REFS} OR 'vwr:' || id || ':' || rev IN ${REFS}
             OR ${SHOWS_AIMS}`,
    remove: `UPDATE views SET title = '', body = '{}', name = NULL, kept_at = NULL,
               removed_at = coalesce(removed_at, :now) WHERE id = :key`,
  },
  // What a bot has learnt from one that was kept: the words of the wish go with their message too.
  {
    ...{ name: 'view_examples.wish', table: 'view_examples', kind: 'view', ids: 'vwe:', key: 'x.view_id' },
    at: 'x.created_at',
    goes: `SELECT 'vwe:' || view_id AS ref FROM view_examples WHERE view_id IN ${REFS} OR message_id IN ${REFS}`,
    remove: 'DELETE FROM view_examples WHERE view_id = :key',
  },
  {
    ...{ name: 'view_revs.body view_revs.change', table: 'view_revs', kind: 'view', ids: 'vwr:' },
    ...{ key: "x.view_id || ':' || x.rev", at: 'x.created_at' },
    goes: `SELECT 'vwr:' || view_id || ':' || rev AS ref FROM view_revs WHERE view_id IN ${REFS}
             UNION ${PAGES_SHOWN}`,
    within: (row) => filesOf(JSON.parse(String(row['body'])) as View),
    remove: "DELETE FROM view_revs WHERE view_id || ':' || rev = :key",
  },
  {
    ...{ name: 'view_state.state', table: 'view_state', kind: 'view', ids: 'vws:', key: 'x.view_id' },
    at: 'x.created_at',
    goes: `SELECT 'vws:' || view_id AS ref FROM view_state WHERE view_id IN ${REFS}`,
    remove: 'DELETE FROM view_state WHERE view_id = :key',
  },
  {
    ...{ name: 'events.payload', table: 'events', kind: 'event', ids: 'evt:', key: 'x.seq', at: 'x.at' },
    // Each event that carries what goes, and each card that says where an action went that goes (S4).
    goes: `SELECT 'evt:' || seq AS ref FROM events e WHERE type <> 'purge.applied' AND EXISTS (
             SELECT 1 FROM json_each(e.payload) j WHERE
               (j.type = 'object' AND (json_extract(j.value, '$.id') IN ${REFS}
                 OR 'title:' || json_extract(j.value, '$.id') IN ${REFS}))
               OR (e.type = 'message.block' AND j.key = 'messageId' AND j.atom IN ${REFS})
               OR (e.type = 'run.leg' AND j.key = 'runId' AND j.atom IN ${TOLD_BY})
               OR (j.key = 'card' AND EXISTS (SELECT 1 FROM json_each(j.value, '$.body.earlier') b
                 WHERE ${COPY_OF("json_extract(b.value, '$.id')")} IN ${REFS})))`,
    remove: own('events'),
  },
  {
    ...{ name: 'threads.title', table: 'threads', kind: 'title', ids: 'title:', key: 'x.id' },
    ...{ at: 'x.created_at', remove: "UPDATE threads SET title = '' WHERE id = :key" },
  },
  {
    ...{ name: 'client_ops.response', table: 'client_ops', kind: 'answer', ids: 'op:' },
    ...{ key: "x.device_id || ':' || x.client_op_id", at: 'x.created_at', remove: own('client_ops') },
    // The answer to the yes or no of the owner holds the whole suggestion.
    goes: `SELECT 'op:' || device_id || ':' || client_op_id AS ref FROM client_ops
             WHERE response ->> '$.proposal.id' IN ${REFS}`,
  },
  {
    ...{ name: 'drafts.target drafts.text_blob drafts.claims drafts.lint', table: 'drafts' },
    ...{ kind: 'draft', ids: 'drf_', key: 'x.id', at: 'x.created_at', blobs: ['text_blob'] },
    shows: "(SELECT c.body ->> 'text' FROM cards c WHERE c.id = x.card_id)",
    title: draftTo('(SELECT c.body FROM cards c WHERE c.id = x.card_id)'),
    // A draft that was opened again has a card from before beside its own.
    goes: `SELECT id AS ref FROM drafts WHERE action_id IN ${REFS} OR card_id IN ${REFS}
             OR id IN (SELECT json_extract(body, '$.draftId') FROM cards WHERE kind = 'draft' AND id IN ${REFS})`,
    remove: `UPDATE drafts SET target = :marker, text_blob = :gone, claims = '[]', lint = '{}' WHERE id = :key`,
  },
  {
    ...{
      name: 'style_events.draft_blob style_events.final_blob style_events.diff style_events.lint style_events.recipients',
    },
    ...{ table: 'style_events', kind: 'draft', ids: 'sty_', key: 'x.id', at: 'x.created_at' },
    title: "'What you changed in a draft'",
    blobs: ['draft_blob', 'final_blob'],
    goes: `SELECT id AS ref FROM style_events WHERE draft_id IN ${REFS}`,
    remove: `UPDATE style_events SET draft_blob = :gone, final_blob = NULL, diff = NULL, lint = '{}',
               recipients = '[]' WHERE id = :key`,
  },
  // Work.
  {
    ...{ name: 'actions.target actions.payload_blob actions.facts actions.receipt', table: 'actions' },
    ...{ kind: 'action', ids: 'act_', key: 'x.id', at: 'x.created_at', blobs: ['payload_blob'] },
    // What was typed into a form stands in them, and digests of it.
    goes: `SELECT id AS ref FROM actions WHERE target ->> 'errandId' IN ${REFS}`,
    remove: (t, keys, id) => keys.forEach((k) => o.action(t, k, id)),
  },
  {
    ...{ name: 'leases.resource', table: 'leases', kind: 'lease', ids: 'lse_', key: 'x.id' },
    ...{ at: 'x.created_at', remove: "UPDATE leases SET resource = '' WHERE id = :key" },
  },
  {
    ...{ name: 'tasks.title tasks.body', table: 'tasks', kind: 'task', ids: 'tsk_', key: 'x.id' },
    at: 'x.created_at',
    remove: `UPDATE tasks SET title = '', body = '', state = iif(state = 'done', 'done', 'cancelled') WHERE id = :key`,
  },
  ...trackerRows,
  ...findRows,
  ...sheetLinkRows,
  ...triedRows,
  ...orderRows,
  // What the owner has allowed, and who is known.
  {
    ...{ name: 'grants.subject grants.body grants.errand', table: 'grants', kind: 'permission', ids: 'grt_' },
    ...{ key: 'x.id', at: 'x.created_at' },
    remove: (t, keys, id) => {
      const blank = t.prepare(
        "UPDATE grants SET subject = json_object('purged', ?1), body = json_object('purged', ?1), errand = NULL WHERE id = ?2",
      );
      for (const k of keys) {
        o.grant(t, k, id);
        blank.run([id, k]);
      }
    },
  },
  {
    // It ends with its text: the owner signed those words. Its numbers stay, as what was spent is counted by them.
    name: 'mandates.purpose mandates.source mandates.reach mandates.body',
    ...{ table: 'mandates', kind: 'permission', ids: 'mnd_', key: 'x.id', at: 'x.created_at' },
    remove: (t, keys, id) => keys.forEach((k) => o.mandate(t, 'mandate', k, id)),
  },
  {
    ...{ name: 'mandate_drafts.draft mandate_drafts.source', table: 'mandate_drafts' },
    ...{ kind: 'permission', ids: 'mdr:', key: 'x.id', at: 'x.created_at' },
    goes: `SELECT 'mdr:' || id AS ref FROM mandate_drafts WHERE mandate_id IN ${REFS} OR card_id IN ${REFS}`,
    remove: (t, keys, id) => keys.forEach((k) => o.mandate(t, 'draft', k, id)),
  },
  // Without the address that somebody gave, an automation that reads it asks again.
  {
    ...{ name: 'automations.addresses', table: 'automations', kind: 'automation', ids: 'aut:' },
    ...{ key: "x.bot || '/' || x.slug", at: 'x.created_at' },
    goes: `SELECT 'aut:' || bot || '/' || slug AS ref FROM automations a WHERE EXISTS (
             SELECT 1 FROM json_each(a.addresses) j WHERE j.value ->> 'from' IN ${REFS})`,
    remove: "UPDATE automations SET addresses = '[]' WHERE bot || '/' || slug = :key",
  },
  {
    ...{ name: 'denials.subject denials.reason', table: 'denials', kind: 'permission', ids: 'den:' },
    ...{ key: 'x.id', at: 'x.created_at' },
    // A refusal goes on without the words for whom it is about. Only the owner's signature ends one.
    remove: (t, keys) => {
      for (const k of keys) o.denial(t, k);
    },
  },
  {
    ...{ name: 'policy_items.value policy_items.signature', table: 'policy_items', kind: 'setting' },
    ...{ ids: 'pol:', key: 'x.id', at: 'x.created_at' },
    remove: (t, keys) => {
      for (const k of keys) o.rule(t, k);
    },
  },
  // How a rule stood before a change goes with the rule and with the row that it was.
  {
    ...{ name: 'rule_changes.before rule_changes.after', table: 'rule_changes', kind: 'setting' },
    ...{ ids: 'rul:', key: 'x.n', at: 'x.created_at' },
    goes: `SELECT 'rul:' || n AS ref FROM rule_changes c WHERE 'pol:' || (before ->> 'id') IN ${REFS}
             OR (kind = 'denial' AND 'den:' || key IN ${REFS})
             OR EXISTS (SELECT 1 FROM policy_items p WHERE p.kind = c.kind AND p.key = c.key AND 'pol:' || p.id IN ${REFS})`,
    remove: 'DELETE FROM rule_changes WHERE n = :key',
  },
  // Random bytes by which a restored daemon proves to a device that it is the same one. No word is ever found in them.
  {
    ...{ name: 'devices.continuity', table: 'devices', kind: 'device', ids: 'cty:', key: 'x.id' },
    ...{ at: 'x.created_at', remove: 'UPDATE devices SET continuity = NULL WHERE id = :key' },
  },
  {
    // What a change of a model would give back holds the part of a bot's file as it stood.
    ...{ name: 'model_changes.steps', table: 'model_changes', kind: 'setting', ids: 'mdl:', key: 'x.id' },
    ...{ at: 'x.created_at', remove: 'DELETE FROM model_changes WHERE id = :key' },
  },
  {
    ...{ name: 'outward_text.origin outward_text.learned_from', table: 'outward_text', kind: 'log' },
    ...{ ids: 'out:', key: 'x.id', at: 'x.created_at' },
    remove: `UPDATE outward_text SET origin = '', learned_from = iif(learned_from IS NULL, NULL, '') WHERE id = :key`,
  },
  {
    ...{ name: 'audit_log.body audit_log.salt', table: 'audit_log', kind: 'log', ids: 'aud:', key: 'x.n' },
    ...{ at: 'x.at', remove: (t, keys, id) => o.audit(t, keys.map(Number), id) },
  },
  {
    ...{ name: 'entities.name entities.handles entities.card_names entities.own_record' },
    ...{ table: 'entities', kind: 'person', ids: 'ent_' },
    ...{ key: 'x.id', at: 'x.created_at' },
    // The one at hand of several who are one shows all of them, so they go with it.
    goes: `SELECT id AS ref FROM entities WHERE merged_into IN ${REFS}`,
    remove: (t, keys) => removePeople(t, keys),
  },
  {
    ...{ name: 'contacts_sent.handle', table: 'contacts_sent', kind: 'person', ids: 'sent:' },
    key: (row, digest) => digest(`${String(row['account_id'])}\n${String(row['handle'])}`),
    at: 'x.first_confirmed_at',
    remove: (t, _, __, rows) =>
      rows.forEach((r) => o.contact(t, String(r['account_id']), String(r['handle']))),
  },
  ...houseRows,
  ...documentRows,
  ...errandRows,
  ...callRows,
  ...fileJobRows,
  ...meetingRows,
  ...deskWorkRows,
  ...composeRows,
  ...systemRows,
  ...interviewRows,
  ...foundRows,
  ...pictureRows,
  ...wikiRows,
  // What came in from outside.
  {
    ...{ name: 'imports.source_blob imports.report', table: 'imports', kind: 'import', ids: 'imp_' },
    ...{ key: 'x.id', at: 'x.created_at', blobs: ['source_blob'], goes: GOES_WITH_IMPORT },
    remove: purgeImports,
  },
  // What one says while it is read stands beside it, and goes with the whole of it.
  {
    ...{ name: 'import_parts.report', table: 'import_parts', kind: 'import', ids: 'imp_' },
    ...{ key: 'x.import_id', at: 'x.created_at', remove: purgeImports },
  },
  // What was said to an earlier assistant and by it (L15b). With its import all of it goes, and an empty row stays in the
  // place of a single message, so that no later import brings it back.
  {
    ...{ name: 'imported_chats.text', table: 'imported_chats', kind: 'message', ids: 'och_', key: 'x.id' },
    ...{ at: 'coalesce(x.said_at, x.created_at)', says: 'x.text' },
    ...{ goes: MESSAGES_THAT_GO, remove: "UPDATE imported_chats SET text = '' WHERE id = :key" },
  },
  // What set an automation off: an event from outside, with its words.
  {
    ...{ name: 'occurrences.event_blob', table: 'occurrences', kind: 'event', ids: 'occ_', key: 'x.id' },
    ...{ at: 'x.created_at', blobs: ['event_blob'] },
    goes: `SELECT id AS ref FROM occurrences
             WHERE run_id IN ${RUNS}`,
    remove: 'UPDATE occurrences SET event_blob = NULL WHERE id = :key',
  },
  // What a source has kept for its next look. Without it that one begins anew.
  {
    ...{ name: 'watches.state', table: 'watches', kind: 'log', ids: 'wat:', at: 'x.created_at' },
    key: "x.bot || '/' || x.automation || '/' || x.member",
    remove: "UPDATE watches SET state = NULL WHERE bot || '/' || automation || '/' || member = :key",
  },
  {
    ...{ name: 'accounts.label accounts.config', table: 'accounts', kind: 'account', ids: 'acc_' },
    ...{ key: 'x.id', at: 'x.created_at' },
    // What a removal needs stays: which service it is, and which of its keys count.
    remove: `UPDATE accounts SET label = '', config = iif(json_type(config, '$.connection') = 'object',
               json_object('connection', json_remove(config -> '$.connection',
                 '$.shown', '$.entries', '$.told', '$.use', '$.guide', '$.setupStep')), '{}') WHERE id = :key`,
  },
  {
    name: `telegram_messages.sender telegram_messages.chat_title telegram_messages.text
           telegram_messages.attachment`.replace(/\s+/g, ' '),
    ...{ table: 'telegram_messages', kind: 'message', ids: 'tgm:', key: 'x.seq', at: 'x.at' },
    says: 'x.text',
    remove: `UPDATE telegram_messages SET sender = '', chat_title = '', text = '', attachment = NULL,
               purged = 1 WHERE seq = :key`,
  },
  {
    ...{ name: 'folders.label folders.path folders.body', table: 'folders', kind: 'permission' },
    ...{ ids: 'fld_', key: 'x.id', at: 'x.created_at' },
    remove: `UPDATE folders SET label = '', path = '', body = :marker, file_no = NULL,
               revoked_at = ifnull(revoked_at, :now) WHERE id = :key`,
  },
  {
    ...{ name: 'cursors.position', table: 'cursors', kind: 'log', ids: 'cur:' },
    ...{ key: "x.account_id || ':' || x.stream", at: 'x.created_at' },
    // The labels of what a step of a system saved, and of its book on paper, say whose it is, by the names of its sources.
    // Without them it would pass for nobody's.
    unsought: holdsLabels('x'),
    // What the button of a card needs goes with the card. No labels go without their state, and they go with it unless a book
    // on paper has no others.
    goes: `SELECT 'cur:' || account_id || ':' || stream AS ref FROM cursors
             WHERE stream GLOB 'card:crd_*' AND substr(stream, 6) IN ${REFS}
           UNION SELECT 'cur:' || account_id || ':state' FROM cursors
             WHERE stream = 'state' AND 'cur:' || account_id || ':state_labels' IN ${REFS}
           UNION ${LABELS_OF_STATES} UNION ${LABELS_OF_BOOKS}`,
    remove: "DELETE FROM cursors WHERE account_id || ':' || stream = :key",
  },
  {
    ...{ name: 'cache.blob', table: 'cache', kind: 'copy', ids: 'cch:', at: 'x.fetched_at' },
    ...{ key: (row, digest) => digest(String(row['key'])), blobs: ['blob'], deletes: true },
    remove: (t, _, __, rows) =>
      rows.forEach((r) => t.prepare('DELETE FROM cache WHERE key = ?').run([String(r['key'])])),
  },
];

/** The stored files that a row names. */
export const filesNamed = (p: RowPlace, row: Row): string[] => [
  ...(p.blobs ?? []).flatMap((c) => (typeof row[c] === 'string' ? [row[c]] : [])),
  ...(p.within?.(row) ?? []),
];

const PAGE = 500;

/** The columns of a place that may hold words. */
const columnsOf = (p: RowPlace): string[] =>
  p.name
    .split(' ')
    .map((c) => c.slice(c.indexOf('.') + 1))
    .filter((c) => p.blobs?.includes(c) !== true);

/**
 * What is looked for in few rows and nowhere else: a title like "Travel" stands in every second talk, and only a receipt or
 * a question of that task speaks of it there.
 */
export interface Narrow {
  find: Finder;
  isOf: (table: string, row: Row) => boolean;
}
/** Every row whose words hold what is looked for, a few hundred at a time. */
export async function searchRows(
  read: <T>(fn: (r: Reader) => T) => T,
  p: RowPlace,
  find: Finder,
  digest: Digest,
  breath: () => Promise<unknown>,
  narrow?: Narrow,
): Promise<PlaceItem[]> {
  const columns = columnsOf(p);
  const found: PlaceItem[] = [];
  for (let after = 0; ;) {
    const rows = read((r) =>
      r
        .prepare(
          `SELECT ${selectOf(p)} FROM ${p.table} x WHERE x.rowid > ? AND NOT (${p.unsought ?? '0'})
           ORDER BY x.rowid LIMIT ${PAGE}`,
        )
        .all([after]),
    );
    for (const row of rows) {
      const finders = narrow?.isOf(p.table, row) === true ? [find, narrow.find] : [find];
      const hit = finders.flatMap((f) => columns.map((c) => f(row[c] ?? null))).find((x) => x !== null);
      if (hit != null) found.push(itemOf(p, row, hit, digest));
    }
    const last = rows.at(-1);
    if (last === undefined || rows.length < PAGE) return found;
    after = Number(last['row_no']);
    await breath();
  }
}
const selectOf = (p: RowPlace): string =>
  `x.*, x.rowid AS row_no, ${p.at} AS at_ms, ${typeof p.key === 'string' ? p.key : 'NULL'} AS key_text,
   ${p.says ?? 'NULL'} AS said, ${p.shows ?? 'NULL'} AS shown_text, ${p.title ?? 'NULL'} AS title_text`;
const refOf = (p: RowPlace, row: Row, digest: Digest): string =>
  p.ids.includes('_')
    ? String(row['key_text'])
    : `${p.ids}${typeof p.key === 'string' ? String(row['key_text']) : p.key(row, digest)}`;
const itemOf = (p: RowPlace, row: Row, text: string, digest: Digest): PlaceItem => ({
  ...{ ref: refOf(p, row, digest), kind: p.kind, at: Number(row['at_ms']), preview: preview(text) },
  ...(typeof row['title_text'] === 'string' ? { title: row['title_text'] } : {}),
});

/** The refs of the rows for which a condition holds. It is given `ids` as `?1` and knows a row as `x`. */
export const refsWhere = (r: Reader, p: RowPlace, where: string, ids: string, digest: Digest): string[] =>
  r
    .prepare(`SELECT ${selectOf(p)} FROM ${p.table} x WHERE ${where}`)
    .all([ids])
    .map((row) => refOf(p, row, digest));

/** The rows that these refs name, with what is said in them. */
export function rowsOf(
  r: Reader,
  p: RowPlace,
  refs: readonly string[],
  digest: Digest,
): { key: string; row: Row; item: PlaceItem; said: string | null; isValue: boolean }[] {
  const mine = refs.filter((x) => x.startsWith(p.ids));
  if (mine.length === 0) return [];
  const keyOf = (ref: string): string => (p.ids.includes('_') ? ref : ref.slice(p.ids.length));
  const keys = new Set(mine.map(keyOf));
  const rows =
    typeof p.key === 'string'
      ? r
          .prepare(
            `SELECT ${selectOf(p)} FROM ${p.table} x WHERE CAST(${p.key} AS TEXT) IN (SELECT value FROM json_each(?))`,
          )
          .all([JSON.stringify([...keys])])
      : r
          .prepare(`SELECT ${selectOf(p)} FROM ${p.table} x`)
          .all()
          .filter((row) => keys.has(keyOf(refOf(p, row, digest))));
  return rows.map((row) => {
    const said = row['said'] ?? null;
    const words =
      said ??
      row['shown_text'] ??
      columnsOf(p)
        .map((c) => saidIn(row[c] ?? null))
        .find((x) => x !== '') ??
      '';
    return {
      ...{ key: keyOf(refOf(p, row, digest)), row, item: itemOf(p, row, String(words), digest) },
      ...{ said: said === null ? null : String(said), isValue: p.isValue === true },
    };
  });
}

export function removeRows(
  t: Tx,
  p: RowPlace,
  o: { refs: readonly string[]; tombstoneId: string; now: number; digest: Digest },
): void {
  const rows = rowsOf(t, p, o.refs, o.digest);
  if (rows.length === 0) return;
  const keys = rows.map((r) => r.key);
  // The purge of an action lets go of its file itself.
  if (p.table !== 'actions')
    for (const { row } of rows) for (const sha of filesNamed(p, row)) letGoIn(t, sha);
  if (typeof p.remove !== 'string')
    return p.remove(
      t,
      keys,
      o.tombstoneId,
      rows.map((r) => r.row),
    );
  const given: Readonly<Record<string, string | number>> = {
    ...{ marker: JSON.stringify({ purged: o.tombstoneId }), gone: `purged:${o.tombstoneId}`, now: o.now },
  };
  const used = Object.fromEntries(
    Object.entries(given).filter(([name]) => (p.remove as string).includes(`:${name}`)),
  );
  const statement = t.prepare(p.remove);
  for (const key of keys) statement.run({ ...used, key });
  if (p.table === 'telegram_messages')
    for (const key of keys) t.prepare('DELETE FROM telegram_messages_fts WHERE rowid = ?').run([Number(key)]);
}
