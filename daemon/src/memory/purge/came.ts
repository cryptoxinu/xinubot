import type { Labels } from '@xinu/proto';
import { OLD_SOURCE, isSourceOf } from '../../connections/registry.ts';
import { UPLOADED } from '../../store/file-records.ts';
import type { Tx } from '../../store/index.ts';
import { holdsLabels } from '../../systems/book-labels.ts';
import { HEALTH } from '../../tools/labels.ts';
import type { Reader } from '../types.ts';
import { type Digest, type RowPlace, leavesNone, refsWhere } from './rows.ts';

/**
 * What came from a source of the owner's, by its name: an account, or the numbers of Apple Health. A purge of the source
 * takes it, and of those numbers no copy that leaves the database holds any (R-642).
 */

/** The labels name the account itself or something in it: `acc_…`, `acc_…/<conversation>`. */
const isNamed = (labels: string): string =>
  `EXISTS (SELECT 1 FROM json_each(${labels}, '$.privateSources') s, json_each(?1) a
  WHERE substr(s.value, 1, length(a.value)) = a.value
    OR substr(s.value, 1, length(a.value) + ${String(OLD_SOURCE.length)}) = '${OLD_SOURCE}' || a.value)`;
const NAMES = isNamed('x.labels');
/**
 * What the step of a system has saved has its labels in a row beside it, and they only ever grow: a step that saved later, and
 * was given this one's, names the source too. A book on paper has its own, of the runs that wrote in it. The state and the book
 * go with them (`goes`). Nothing else that stands in a position is read, as not all of it is JSON.
 */
const KEPT_FROM = isNamed(`iif(${holdsLabels('x')}, x.position -> '$.labels', '{}')`);
/** What the owner wrote down themselves stays theirs. */
const NOT_THEIRS = `${NAMES} AND x.origin <> 'owner'`;
/** Runs in which a model had something from there before it, also those whose steps a night has taken since. */
export const READ = `(SELECT x.run_id FROM steps x WHERE ${NAMES}
  UNION SELECT k.run_id FROM run_accounts k WHERE k.account_id IN (SELECT value FROM json_each(?1))
  UNION SELECT h.run_id FROM health_runs h WHERE '${HEALTH}' IN (SELECT value FROM json_each(?1)))`;
const of = (column: string): string => `x.${column} IN (SELECT value FROM json_each(?1))`;
/** The things of the house that the account of a maker brought, and their parts. */
const DEVICES = '(SELECT d.id FROM house_devices d WHERE d.account_id IN (SELECT value FROM json_each(?1)))';
const PARTS = `(SELECT p.id FROM house_parts p WHERE p.device_id IN ${DEVICES})`;

/** Which rows of a table came from an account, or were made with what came from it. */
export const CAME: Readonly<Record<string, string>> = {
  ...{ facts: NAMES, chunks: NAMES, recall_log: NAMES, views: NAMES, style_events: NAMES, cache: NAMES },
  ...{
    entities: `${NAMES} AND ifnull(x.join_state ->> '$.origin', x.origin) <> 'owner'`,
    tasks: NOT_THEIRS,
    wiki_pages: NAMES,
  },
  // A row goes with its last value. What the owner took from a proposal had come from there all the same.
  record_history: NAMES,
  records: `(${NAMES} AND NOT EXISTS (SELECT 1 FROM record_history h WHERE h.record_id = x.id
    AND NOT ${isNamed('h.labels')}))`,
  // What was said there of somebody's try.
  owner_attempts: `x.id IN (SELECT attempt_id FROM noted_tries WHERE account_id IN (SELECT value FROM json_each(?1)))`,
  ...{ telegram_messages: of('account_id'), contacts_sent: of('account_id') },
  cursors: `(${of('account_id')} OR ${KEPT_FROM})`,
  ...{ contact_times: of('account_id'), extracted_items: of('account_id') },
  ...{ drafts: of('account_id'), watches: of('account_id'), sheet_links: of('account_id') },
  // A sheet that waits, the addresses that an automation was given, and what set one off.
  ...{ mandate_drafts: NAMES, automations: NAMES, occurrences: NAMES },
  // What was noticed there, with whatever was made for it.
  finds: `(${NAMES} OR ${of('account_id')})`,
  // The address of a request can hold what the run had read there.
  vault_uses: `(${of('account_id')} OR x.run_id IN ${READ})`,
  purchases: `(${of('account_id')} OR x.run_id IN ${READ})`,
  // Its lines and what it proves go with the form.
  errands: NAMES,
  // A calendar promise and what the caller said go with the account.
  ...{ calls: NAMES, call_ins: NAMES, call_promises: of('account_id') },
  // The answer to the yes or no of the owner holds the whole suggestion.
  client_ops: `(${of('account_id')} OR x.response ->> '$.proposal.id' IN (
    SELECT p.id FROM proposals p WHERE p.source ->> 'runId' IN ${READ}))`,
  // What a bot had run in its own Mac.
  ...{ desk_projects: NAMES, desk_jobs: NAMES },
  ...{ doc_files: NAMES, doc_edits: NAMES, file_jobs: NAMES, find_picks: NAMES },
  // A document goes as a whole, with the version that says where it came from.
  ...{ doc_versions: NAMES, documents: `x.id IN (SELECT x.doc_id FROM doc_versions x WHERE ${NAMES})` },
  // The code of a system can hold what its bot had read, and so can what its steps kept.
  ...{ systems: NAMES, system_versions: NAMES, system_runs: NAMES, system_pages: NAMES },
  // An answer that described a picture can say what the same run has read there.
  picture_refs: `(${NAMES} OR x.run_id IN ${READ})`,
  // So can the words that a bot had a picture made with.
  made_pictures: `(${NAMES} OR x.run_id IN ${READ})`,
  wiki_sources: `(${of('account_id')} OR ${NAMES})`,
  actions: `(${of('account')} OR ${NAMES})`,
  // The order that a routine acts by. Without the account it can do nothing.
  text_orders: of('account'),
  standing_orders: of('account'),
  house_devices: of('account_id'),
  // As the maker calls it, also when a thing of another one stands in it by now.
  house_rooms: of('name_by'),
  // A name that the owner gave stays.
  house_parts: `x.name_by = 'device' AND x.device_id IN ${DEVICES}`,
  ...{ house_state: `x.part_id IN ${PARTS}`, house_log: `x.part_id IN ${PARTS}` },
  house_days: `x.part_id IN ${PARTS}`,
  // A question about the account itself says its name.
  cards: `(${NAMES} OR x.body ->> 'accountId' IN (SELECT value FROM json_each(?1)))`,
  messages: `x.run_id IN ${READ} AND NOT (x.role = 'owner' AND x.source = 'owner')`,
  // What a service says of itself stands on the sheets that ask for its tools, and no run made those.
  proposals: `(x.source ->> 'runId' IN ${READ} OR x.source ->> 'account' IN (SELECT value FROM json_each(?1)))`,
  events: `x.type = 'step.progress' AND x.payload ->> 'runId' IN ${READ}`,
  // What a task of the owner was given to work with there. What they taught in such a run is theirs, and stays.
  task_runs: `x.run_id IN ${READ}`,
  task_offers: `(${of('account')} OR x.run_id IN ${READ})`,
  // When the site of the account was looked at. Its address is written there without a "www.".
  site_pace: `x.origin IN (SELECT replace(origin_url, '://www.', '://') FROM accounts
    WHERE kind = 'site' AND id IN (SELECT value FROM json_each(?1)))`,
  // Who was joined to whom: the names and addresses of both stand in it, each with the card that it came from.
  memory_audit: `x.op IN ('people_join', 'people_split') AND EXISTS (SELECT 1 FROM json_each(?1) a
    WHERE instr(ifnull(x.before, '') || ifnull(x.after, ''), '"' || a.value || '/') > 0)`,
  audit_log: `x.kind = 'search' AND x.body ->> 'runId' IN ${READ}`,
};
/**
 * The files that somebody has from elsewhere: the owner sent it, or another conversation read it there. The row of a file
 * says only who brought its bytes first. What the account itself brought goes with the step or the card that has it.
 */
const FROM_ELSEWHERE = `SELECT sha256 FROM file_refs UNION ${UPLOADED}
  UNION SELECT x.sha256 FROM file_records x WHERE NOT ${NAMES}
  UNION SELECT json_extract(x.body, '$.blob') FROM cards x
    WHERE x.kind = 'file' AND json_extract(x.body, '$.blob') IS NOT NULL AND NOT ${NAMES}`;

/** Nothing in these chats came from there any more. The next session begins without it and says anew what it holds. */
export function letGoOfThreads(t: Tx, accounts: readonly string[]): void {
  if (accounts.length === 0) return;
  const mine = (source: string): boolean => accounts.some((id) => isSourceOf(source, id));
  const put = t.prepare('UPDATE threads SET labels = ?, taint_sources = ? WHERE id = ?');
  for (const row of t.prepare(`SELECT * FROM threads x WHERE ${NAMES}`).all([JSON.stringify(accounts)])) {
    const labels = JSON.parse(String(row['labels'])) as Labels;
    const from = JSON.parse(String(row['taint_sources'])) as { label: string }[];
    const privateSources = labels.privateSources.filter((s) => !mine(s));
    put.run([
      JSON.stringify({ ...labels, privateSources, private: labels.private && privateSources.length > 0 }),
      JSON.stringify(from.filter((s) => !mine(s.label.replace(/^source:/, '')))),
      String(row['id']),
    ]);
  }
}

/** The rows that came from these, by the refs of a purge. `isNew`: none of them is one that a purge has taken before. */
export const rowsFrom = (
  r: Reader,
  sources: readonly string[],
  o: { places: readonly RowPlace[]; digest: Digest },
): { table: string; refs: string[]; isNew: boolean }[] => {
  const ids = JSON.stringify(sources);
  return o.places.flatMap((p) => {
    const where = CAME[p.table];
    if (where === undefined) return [];
    return [{ table: p.table, refs: refsWhere(r, p, where, ids, o.digest), isNew: leavesNone(p) }];
  });
};
/** The files that came from these alone. */
export const blobsFrom = (r: Reader, sources: readonly string[]): string[] =>
  r
    .prepare(`SELECT x.sha256 FROM blobs x WHERE ${NOT_THEIRS} AND x.sha256 NOT IN (${FROM_ELSEWHERE})`)
    .all([JSON.stringify(sources)])
    .map((x) => String(x['sha256']));
