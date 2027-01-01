import assert from 'node:assert/strict';
import { test } from 'node:test';
import store from '@xinu/proto/store.json' with { type: 'json' };

/**
 * Every table that holds something of the owner's, column by column, with who lets it go in a purge. What a purge does
 * not reach comes back with the next set, so a lane that adds such a table or column names it here, after its purge is
 * written. A column that names a file counts whatever its mark says: the bytes stay as long as a row names them.
 */
const GOES: Record<string, Record<string, string>> = {
  'the rows of memory (L12)': {
    ...{ facts: 'subject predicate value reason search_terms', chunks: 'path heading text' },
    ...{ entities: 'name handles card_names own_record', contacts_sent: 'handle', recall_log: 'query items' },
    ...{ memory_audit: 'target before after', tombstones: 'reason', imports: 'source_blob report' },
    ...{ wiki_pages: 'title aliases', wiki_sources: 'ref title blob text', wiki_lines: 'text' },
    ...{ import_parts: 'report', imported_chats: 'text' },
    // The automations (L19a) are the first to write it.
    ...{ occurrences: 'event_blob', watches: 'state' },
    proposals: 'target diff source diff_blob change',
  },
  'the conversation and what was done in it (L12, by the calls of the store)': {
    ...{
      threads: 'title',
      events: 'payload',
      messages: 'blocks',
      cards: 'body fallback',
      client_ops: 'response',
    },
    ...{ owner_state: 'value', sessions: 'prefix_blob observation_blob', steps: 'result_blob' },
    ...{ drafts: 'target text_blob claims lint', style_events: 'draft_blob final_blob diff lint recipients' },
    ...{ telegram_messages: 'sender chat_title text attachment', cache: 'blob', cursors: 'position' },
    ...{ tasks: 'title body', records: 'data', record_history: 'before after evidence', leases: 'resource' },
    ...{ home_paths: 'path', folders: 'label path body', accounts: 'label config' },
    // The names of the fields of a tracker, which are read again from its file when a purge is done (L24).
    collections: 'schema views',
  },
  'what was decided (L05 and L06, called by L12)': {
    ...{ actions: 'target payload_blob facts receipt', denials: 'subject reason' },
    ...{ rule_changes: 'before after', devices: 'continuity' },
    ...{ policy_items: 'value signature', outward_text: 'origin learned_from', audit_log: 'body salt' },
  },
  // A term or a text that names what is forgotten ends with it, and the mandate waits for a new signature.
  'the mandates and what they allow (L42c, `purgeRow`, `purgeTerm`, `purgeDraft`, called by L12)': {
    ...{
      mandates: 'purpose source reach body',
      mandate_drafts: 'draft source',
      grants: 'subject body errand',
    },
  },
  // Their words stand in the home, and L12 purges them there.
  'the automations, after every purge (L19a, `purged`)': { automations: 'addresses' },
  // "Don't keep that" empties an item and its versions in its own transaction, and a line of the ledger does it again.
  'the vault, by its own purge (L80, `forget`)': {
    ...{
      vault_items: 'title person places hint plain choice_body signed_scope held_names',
      vault_takes: 'said',
    },
    ...{ vault_versions: 'envelope host_wrap blob hint plain next_owner', vault_files: 'path stand_in kept' },
    vault_uses: 'place',
    purchases: 'shop cart service_ref',
  },
  // The tables came with other lanes, and the list of what L12 purges names them at its join.
  'the screens of a talk and the versions of files that were kept in it (L12, by its list of rows)': {
    ...{ views: 'title body name', view_revs: 'body change', view_state: 'state' },
    view_examples: 'wish',
    kept_files: 'path moved_to temporary old_blob made_folders put_aside',
  },
  'the documents (L45a and L45b, their own rows in the list of L12)': {
    ...{ doc_files: 'place name', doc_edits: 'path diff earlier online' },
    find_picks: 'request words candidates picked',
  },
  'what a tracker that follows a sheet knows of it (L94, its own rows in the list of L12)': {
    ...{ sheet_links: 'rel_path file_id place columns', sheet_base: 'key data was sent marks' },
  },
  'the aims of the owner (R-653, their own row in the list of L12)': { aims: 'what before' },
  'the forms on the web (L46a, their own rows in the list of L12)': {
    errands: 'address purpose for_id origin proposed_by plan record outcome reference proof',
    errand_lines: 'label value source',
  },
  'the calls to businesses (L97, their own rows in the list of L12)': {
    ...{ calls: 'request sheet authority looked note', call_callbacks: 'name number' },
    ...{ call_sheets: 'sheet authority', call_talks: 'agreed left_open', call_lines: 'text' },
    ...{ call_lines_now: 'text', call_ins: 'number caller note', call_promises: 'what event' },
  },
  'who was in touch when, and what was read for a tracker (L93, their own rows in the list of L12)': {
    ...{ contact_times: 'address', extracted_items: 'content pending_handles' },
  },
  'what the bot noticed by itself (L91b, its own rows in the list of L12)': {
    apple_lists: 'snapshot pending',
    finds: 'title why quote fields evidence prepared',
  },
  'the systems of a bot (L41a, their own rows in the list of L12)': {
    ...{ systems: 'authority', system_versions: 'manifest files given' },
    ...{
      system_runs: 'as_of because rows log',
      system_marks: 'book instrument micro',
      system_pages: 'view as_of',
    },
    system_orders: 'book intent instrument quantity limit_micro fill_micro cost_micro',
  },
  'the meetings (W8, their own rows in the list of L12)': {
    ...{ meetings: 'title notes', meeting_lines: 'text' },
  },
  'the jobs on files (L50a, their own rows in the list of L12)': { file_jobs: 'args checks outputs fault' },
  "work in the bot's own Mac (L60c, its own rows in the list of L12)": {
    ...{ desk_projects: 'name repository hosts', desk_jobs: 'command left_over' },
  },
  'the documents that a bot composes (L51a, their own rows in the list of L12)': {
    documents: 'title template_body form_body',
    doc_versions: 'tree fields findings',
  },
  'the house (L92a, its own rows in the list of L12)': {
    ...{ house: 'name place_label lat_tenths lon_tenths tz', house_rooms: 'name', house_links: 'name' },
    ...{ house_homes: 'name', house_waiting: 'value' },
    ...{ house_devices: 'maker model', house_parts: 'name runs choice_body', house_groups: 'name members' },
    ...{ house_names: 'alias', house_seen: 'key', house_state: 'value' },
    ...{ house_log: 'value_from value_to cause', house_days: 'counts meter_sum' },
  },
  'the numbers of Apple Health (L25e, their own row in the list of L12)': { health_days: 'value' },
  // The digest goes from the counts of the day too, which stay.
  'the pictures that were read (L48b, its own rows in the list of L12)': {
    ...{ picture_refs: 'blob name description', blob_notes: 'blob taken_at text', picture_reads: 'blob' },
  },
  'the pictures that a model has made (X57, its own row in the list of L12)': {
    made_pictures: 'prompt source_blob blob',
  },
  'what a sentence that teaches was about, and what a run made of a task (L89a, in the list of rows of L12)':
    {
      ...{ taught: 'wish', task_runs: 'plan' },
    },
  'what the places of a task offered (L89d, in the list of rows of L12)': {
    task_offers: 'kind fields total points cash link',
    site_pace: 'origin',
  },
  'what was asked for and is not built, with the talk or the message (L87, in the list of rows of L12)': {
    wishes: 'tool operation',
  },
  'who tried (R-704, in the list of rows of L12)': { owner_attempts: 'who address asked' },
  'with the people whom it is for, or its account (R-707, in the list of rows of L12)': {
    text_orders: 'body',
    standing_orders: 'people only_this',
  },
  'with the fact or the chunk that they were made of (L12)': { vectors: 'v' },
  'triggers of the store: with the talk or the message that it was chosen in (L40)': {
    model_changes: 'steps',
  },
  // `drafts_blanked`; `drafts.purge` looks into every column after the purger has run.
  'a trigger of the store: with the text of its draft (L13a)': { drafts: 'context' },
};

/** Tables that lanes under way bring along. Such a table is red until its columns stand above with who drops them. */
const COMING: Record<string, string> = {
  view_bundles: 'L90a: all of it is content, purged by bot, space and source',
};

interface Column {
  mark: string;
}
type Tables = Record<string, { columns: Record<string, Column> }>;

const NAMES_A_FILE = /(^|_)(blob|path)$/;
const contentOf = (tables: Tables): string[] =>
  Object.entries(tables).flatMap(([table, { columns }]) =>
    Object.entries(columns)
      .filter(([name, { mark }]) => mark === 'content' || NAMES_A_FILE.test(name))
      .map(([name]) => `${table}.${name}`),
  );
const NAMED = Object.values(GOES).flatMap((tables) =>
  Object.entries(tables).flatMap(([table, columns]) => columns.split(' ').map((c) => `${table}.${c}`)),
);

/** The columns that nobody named, with what is known of the table; and the names that stand for nothing any more. */
function compare(tables: Tables, named = NAMED): { unnamed: string[]; gone: string[] } {
  const there = contentOf(tables);
  return {
    unnamed: there
      .filter((c) => !named.includes(c))
      .map((c) => `${c}: ${COMING[c.split('.')[0] ?? ''] ?? 'who lets it go in a purge?'}`),
    gone: named.filter((c) => !there.includes(c)),
  };
}

test('purge.content_tables: somebody is named for every column that holds something of the owner', () => {
  assert.deepEqual(compare(store.tables), { unnamed: [], gone: [] });
  assert.equal(new Set(NAMED).size, NAMED.length, 'each stands once');
});

test('purge.content_tables: a new table, a new column and a file under another mark are found', () => {
  const view_bundles = {
    columns: { id: { mark: 'metadata' }, body: { mark: 'content' }, page_blob: { mark: 'metadata' } },
  };
  const tasks = { columns: { ...store.tables.tasks.columns, note: { mark: 'content' } } };
  const { unnamed, gone } = compare({ ...store.tables, view_bundles, tasks });
  assert.deepEqual(
    unnamed.map((l) => l.split(':')[0]),
    ['tasks.note', 'view_bundles.body', 'view_bundles.page_blob'],
  );
  assert.ok(unnamed[2]?.includes('L90a'));
  assert.deepEqual(gone, []);
  const less = Object.fromEntries(Object.entries(store.tables).filter(([table]) => table !== 'threads'));
  assert.deepEqual(compare(less).gone, ['threads.title']);
});
