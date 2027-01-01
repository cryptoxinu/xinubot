import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Reach } from '../../src/vault/reach.ts';
import { whereItStands } from '../../src/vault/space-scan.ts';
import { rewriteSpace } from '../../src/vault/withdraw-space.ts';
import { inventory } from '../support/canary.ts';
import { fake, tempStore } from '../support/temp-store.ts';

/*
 * R-545: a value that is noticed late goes out of what was made of it. Every column that the inventory marks as content
 * stands in one of these two lists, so a new table cannot be forgotten: whoever adds one says here what becomes of it.
 */

/** Looked through and written anew by `vault/withdraw*.ts` and `space-scan.ts`, or purged with its row. */
const TAKEN_OUT: Readonly<Record<string, readonly string[]>> = {
  threads: ['title'],
  events: ['payload'],
  messages: ['blocks'],
  cards: ['body', 'fallback'],
  owner_state: ['value'],
  steps: ['result_blob'],
  sessions: ['prefix_blob', 'observation_blob'],
  actions: ['target', 'payload_blob', 'facts', 'receipt'],
  denials: ['subject'],
  tasks: ['title', 'body'],
  task_runs: ['plan'],
  task_offers: ['kind', 'fields', 'total', 'cash', 'link'],
  taught: ['wish'],
  views: ['title', 'body', 'name'],
  view_revs: ['body', 'change'],
  view_state: ['state'],
  view_examples: ['wish'],
  doc_edits: ['path', 'diff', 'online'],
  doc_files: ['place', 'name'],
  facts: ['subject', 'predicate', 'value', 'reason', 'search_terms'],
  proposals: ['target', 'diff', 'diff_blob', 'source', 'change'],
  memory_audit: ['target', 'before', 'after'],
  recall_log: ['query', 'items'],
  drafts: ['target', 'text_blob', 'claims', 'lint', 'context'],
  style_events: ['draft_blob', 'final_blob', 'diff', 'recipients', 'lint'],
  blob_notes: ['text'],
  picture_refs: ['name', 'description'],
  made_pictures: ['prompt'],
  wiki_pages: ['title', 'aliases'],
  wiki_sources: ['ref', 'title', 'text'],
  wiki_lines: ['text'],
  watches: ['state'],
  // A place in what a service sends, and beside a notice how an event was before.
  cursors: ['position'],
  mandate_drafts: ['draft', 'source'],
  file_jobs: ['args', 'checks', 'outputs', 'fault'],
  desk_projects: ['name', 'repository', 'hosts'],
  desk_jobs: ['command', 'left_over'],
  documents: ['title'],
  doc_versions: ['tree', 'fields', 'findings'],
  apple_lists: ['snapshot', 'pending'],
  finds: ['title', 'why', 'quote', 'fields', 'evidence', 'prepared'],
  find_picks: ['request', 'words', 'candidates', 'picked'],
  audit_log: ['body', 'salt'],
  // Trip bookings and company metrics share these tracker rows and their history.
  records: ['data'],
  record_history: ['before', 'after', 'evidence'],
  aims: ['what', 'before'],
  sheet_links: ['rel_path', 'place', 'columns'],
  sheet_base: ['key', 'data', 'was', 'sent', 'marks'],
  system_versions: ['manifest', 'files', 'given'],
  system_runs: ['as_of', 'because', 'rows', 'log'],
  system_pages: ['view', 'as_of'],
  entities: ['name', 'handles', 'card_names', 'own_record'],
  contacts_sent: ['handle'],
  contact_times: ['address'],
  extracted_items: ['pending_handles'],
  outward_text: ['origin', 'learned_from'],
  leases: ['resource'],
  imports: ['source_blob', 'report'],
  import_parts: ['report'],
  imported_chats: ['text'],
  occurrences: ['event_blob'],
  cache: ['blob'],
  accounts: ['label', 'config'],
  telegram_messages: ['sender', 'chat_title', 'text', 'attachment'],
  model_changes: ['steps'],
  house: ['name', 'place_label'],
  house_homes: ['name'],
  house_rooms: ['name'],
  house_links: ['name'],
  house_parts: ['name', 'runs', 'choice_body'],
  house_groups: ['name', 'members'],
  house_names: ['alias'],
  errands: [
    ...['address', 'purpose', 'for_id', 'origin', 'proposed_by', 'plan', 'record', 'outcome', 'reference'],
    'proof',
  ],
  errand_lines: ['label', 'value', 'source'],
  calls: ['request', 'sheet', 'authority', 'looked', 'note'],
  call_callbacks: ['name', 'number'],
  meetings: ['title', 'notes'],
  meeting_lines: ['text'],
  call_sheets: ['sheet', 'authority'],
  call_talks: ['agreed', 'left_open'],
  call_lines: ['text'],
  call_lines_now: ['text'],
  call_ins: ['number', 'caller', 'note'],
  call_promises: ['what', 'event'],
  owner_attempts: ['who', 'address', 'asked'],
  text_orders: ['body'],
  standing_orders: ['people', 'only_this'],
};

const VAULT = 'the vault itself: sealed, or only what may be shown of an item';
const DEVICE = 'what a device tells of itself, and no words of anybody';
const HOME = 'read again out of its file in `home/`, in which the vault looks for secrets by itself';
const FILE = 'names a file of the owner, which is still called so, until its Undo has ended';
const SIGNED =
  'the owner signed it, so it stays word for word, and they are told where the value still stands';
const PAPER = 'a price or an order on paper, checked by code against a short list, and no words of anybody';
const TOOL = 'out of the table of the tool itself, and no words of anybody';
/** Nothing is taken out of these, and why that is right. */
const STAYS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  vault_items: {
    ...{ title: VAULT, person: VAULT, places: VAULT, hint: VAULT, plain: VAULT },
    ...{ choice_body: VAULT, signed_scope: VAULT },
    held_names: 'the title and person that a device in question gave an item, until the owner has answered',
  },
  vault_versions: {
    ...{ envelope: VAULT, host_wrap: VAULT, next_owner: VAULT, blob: VAULT, hint: VAULT, plain: VAULT },
  },
  vault_takes: { said: VAULT },
  vault_uses: { place: VAULT },
  purchases: { shop: VAULT, cart: VAULT, service_ref: VAULT },
  vault_files: { stand_in: VAULT, kept: VAULT },
  devices: { continuity: 'a number by chance, made by the device' },
  client_ops: { response: 'only names what was written, wherever that has content' },
  systems: { authority: SIGNED },
  system_orders: {
    ...{ book: PAPER, intent: PAPER, instrument: PAPER, quantity: PAPER, limit_micro: PAPER },
    ...{ fill_micro: PAPER, cost_micro: PAPER },
  },
  system_marks: { book: PAPER, instrument: PAPER, micro: PAPER },
  sheet_links: { file_id: 'the id by which a service knows a sheet, and no words of anybody' },
  doc_edits: { earlier: 'the bytes of a file of the owner, which stays as it is too' },
  documents: {
    template_body: 'the template as the owner had confirmed it, which stays word for word',
    form_body:
      'the names of the places in a file of the owner, by which they are found when it is filled in again',
  },
  blob_notes: { taken_at: 'the time at which a picture was taken' },
  chunks: {
    path: 'names a file of `home/`, a document or a picture',
    heading: 'follows the files, which stay; of a picture it goes with its words',
    text: 'follows the source, rebuilt with a changed picture or imported conversation',
  },
  wiki_sources: { blob: 'the bytes of a file that the owner added, which stays as it is' },
  vectors: { v: 'worked out from chunks and facts, and made anew with them' },
  denials: { reason: 'the word `never`, or the signature that ends the refusal' },
  grants: { subject: SIGNED, body: SIGNED, errand: SIGNED },
  mandates: { purpose: SIGNED, source: SIGNED, reach: SIGNED, body: SIGNED },
  policy_items: { value: SIGNED, signature: SIGNED },
  rule_changes: { before: 'the row of a signed rule as it was, with its signature', after: SIGNED },
  folders: { label: 'the name of what was signed, by which it is found', path: SIGNED, body: SIGNED },
  collections: { schema: HOME, views: HOME },
  automations: { addresses: HOME },
  home_paths: { path: 'names a file of `home/`, which is still called so' },
  kept_files: {
    ...{ path: FILE, moved_to: FILE, temporary: FILE, made_folders: FILE, put_aside: FILE },
    old_blob: 'the bytes of a file of the owner, for its Undo',
  },
  extracted_items: { content: 'a digest, by which the same mail is known again' },
  tombstones: { reason: 'one of a few words of ours, and never what somebody said' },
  wishes: { tool: TOOL, operation: TOOL },
  task_offers: { points: 'a number of points, and no words of anybody' },
  site_pace: { origin: 'the address of a site of a task, and gone after a week' },
  house: { lat_tenths: DEVICE, lon_tenths: DEVICE, tz: DEVICE },
  house_devices: { maker: DEVICE, model: DEVICE },
  house_seen: { key: DEVICE },
  house_state: { value: DEVICE },
  house_waiting: { value: DEVICE },
  house_log: { value_from: DEVICE, value_to: DEVICE, cause: 'the id of who did it' },
  house_days: { counts: DEVICE, meter_sum: DEVICE },
  health_days: { value: 'a number that the phone counted, where no text can be' },
};

const namesIn = (
  list: Readonly<Record<string, readonly string[] | Readonly<Record<string, string>>>>,
): string[] =>
  Object.entries(list).flatMap(([table, of]) =>
    (Array.isArray(of) ? (of as readonly string[]) : Object.keys(of)).map((column) => `${table}.${column}`),
  );
const listed = [TAKEN_OUT, STAYS].flatMap(namesIn);

test('late.places: every column with content is in one list of what becomes of a value that is noticed late', () => {
  const all = [...inventory().tables].flatMap(([table, columns]) => columns.map((c) => `${table}.${c}`));
  assert.ok(all.length > 100, `only ${all.length} columns were read from the inventory`);
  assert.deepEqual(
    all.filter((name) => !listed.includes(name)),
    [],
    'new, and in no list',
  );
  assert.deepEqual(
    listed.filter((name) => !all.includes(name)),
    [],
    'listed, and not there',
  );
  assert.deepEqual(
    listed.filter((name, i) => listed.indexOf(name) !== i),
    [],
    'in two lists',
  );
});

test('late.places: the code of the late catch names each table of the first list', () => {
  const code = [
    'withdraw.ts',
    'withdraw-files.ts',
    'withdraw-rows.ts',
    'withdraw-drafts.ts',
    'withdraw-space.ts',
    'withdraw-house.ts',
    'withdraw-errands.ts',
    'withdraw-calls.ts',
    'withdraw-meetings.ts',
    'withdraw-lock.ts',
    'space-scan.ts',
  ]
    .map((name) => readFileSync(join(import.meta.dirname, '../../src/vault', name), 'utf8'))
    .join('\n');
  // The unsent words of the owner have a door of their own in the store, and so have the tasks.
  const byDoor: Readonly<Record<string, string>> = { owner_state: 'ownerState', tasks: 'tasksWhere' };
  const missing = Object.keys(TAKEN_OUT).filter((t) => !new RegExp(`\\b${byDoor[t] ?? t}\\b`).test(code));
  assert.deepEqual(missing, []);
});

test('late.places: only Personal changes the Apple copy and only the affected edit leaves the queue', async (t) => {
  const s = tempStore(t);
  const threadId = s.thread({ space: 'personal' });
  const [seen, queued] = [fake('seen', 20), fake('queued', 20, 2)];
  const edit = (key: string, title: string) => ({ key, list: 'a', title });
  const first = edit('first', 'Milk');
  const last = edit('last', 'Bread');
  s.store.tx((tx) =>
    tx
      .prepare("INSERT INTO apple_lists(device_id, snapshot, pending, created_at) VALUES ('mac', ?, ?, 1)")
      .run([
        JSON.stringify({ lists: [{ id: 'a', title: seen }], items: [] }),
        JSON.stringify([first, edit('second', queued), last]),
      ]),
  );
  for (const words of [seen, queued]) {
    const reach = new Reach({ swaps: [{ words, standIn: '[hidden]', item: 'item' }], since: 0 }, [threadId]);
    assert.deepEqual((await whereItStands(s, 'work', reach)).rows, []);
    const { rows } = await whereItStands(s, 'personal', reach);
    assert.deepEqual(
      rows.map((x) => x.table),
      ['apple_lists'],
    );
    s.store.tx((tx) =>
      rewriteSpace(
        {
          t: tx,
          blobs: s.blobs,
          clock: s.clock,
          space: 'personal',
          indexer: null,
          threadId,
          threads: [threadId],
          tombstone: 'test',
          seqs: [],
          reworded: [],
        },
        rows,
        reach,
      ),
    );
  }
  s.store.readTx((r) => {
    const row = r.prepare('SELECT snapshot, pending FROM apple_lists').get();
    assert.deepEqual(JSON.parse(String(row?.['snapshot'])), {
      lists: [{ id: 'a', title: '[hidden]' }],
      items: [],
    });
    assert.deepEqual(JSON.parse(String(row?.['pending'])), [first, last]);
    assert.ok(
      r
        .prepare("SELECT id FROM cards WHERE thread_id = ? AND body ->> '$.code' = 'vault_apple_edit'")
        .get([threadId]),
    );
  });
});
