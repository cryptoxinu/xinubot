import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { inflateSync } from 'node:zlib';
import type { Labels } from '@xinu/proto';
import type { SqlValue, Tx } from '../../src/store/index.ts';
import { openOf } from '../../src/store/index.ts';
import type { MemoryTest } from './memory-start.ts';
import { DEVICE, NO_LABELS } from './temp-store.ts';

/** Words that stand nowhere else. */
export const CANARY = 'the zanzibar quokkatown ledger';
const TRACE = /quokkatown/i;

/** The tables and paths that the inventory marks as content, each table with its columns. */
export function inventory(): { tables: Map<string, string[]>; paths: string[] } {
  const text = readFileSync(join(import.meta.dirname, '../../../proto/INVENTORY.md'), 'utf8');
  const part = (title: string): string => text.split(`## ${title}\n`)[1]?.split('\n## ')[0] ?? '';
  const tables = new Map<string, string[]>();
  for (const [, table = '', content = ''] of part('Tables').matchAll(/^\| `(\w+)` \| ([^|]*) \|/gm)) {
    const columns = [...content.matchAll(/`(\w+)\??`/g)].map((m) => m[1] ?? '');
    if (columns.length > 0) tables.set(table, columns);
  }
  const paths = [...part('Paths in the data folder').matchAll(/^\| `([^`]+)` \| content \|/gm)].map((m) =>
    (m[1] ?? '').replace(/<.*$/, ''),
  );
  return { tables, paths };
}

const ulid = (prefix: string, n: number): string => `${prefix}_01JZ${String(n).padStart(22, '0')}`;
const VIEW = ulid('vw', 1);
const ITEM = ulid('itm', 1);
const HOUSE_PART = ulid('prt', 1);
const ERRAND = ulid('ern', 1);
const DOCUMENT = ulid('doc', 1);
const HOUSE_DEVICE = ulid('dev', 1);
const MEETING = ulid('mtg', 1);
const VIEW_BODY = JSON.stringify({ title: CANARY, blocks: [] });
const TEXT_ORDER = JSON.stringify({ participants: [], purpose: CANARY });
/** The columns that say something themselves, where a made-up word will not do. */
const SPECIAL: Readonly<Record<string, Record<string, SqlValue>>> = {
  threads: { bot: 'primary', space: 'work', labels: JSON.stringify(NO_LABELS), taint_sources: '[]' },
  events: { seq: 0, type: 'health.changed', thread_id: null, tseq: null },
  messages: { role: 'peer', source: 'bot', client_op_id: null, run_id: null },
  cards: { kind: 'text', state: 'resolved', created_by: 'bot', action_id: null },
  owner_state: { key: `unsent:${ulid('thr', 77)}` },
  sessions: { reason: 'new' },
  steps: { kind: 'tool', status: 'done', session_id: null },
  leases: { kind: 'tab' },
  drafts: { channel: 'mail', state: 'open', action_id: null, card_id: ulid('crd', 9) },
  actions: { state: 'confirmed', receipt_level: 'submitted', decision: '{}' },
  grants: { scope: 'standing', state: 'in_force', signature: 'x' },
  mandates: { state: 'stopped', purpose_by: 'owner', report: 'each', away_days: 3, version: 1, revision: 1 },
  mandate_drafts: { why: 'new', state: 'open' },
  automations: { bot: 'primary', slug: 'planted', priority: 'normal', provenance: 'user' },
  owner_attempts: { id: 'try_1', way: 'siri', kind: 'while_closed', count: 1 },
  standing_orders: { bot: 'primary', automation: 'planted', people: JSON.stringify([CANARY]) },
  // One in force: one that has ended keeps no words.
  text_orders: { state: 'active', body: TEXT_ORDER },
  watches: { bot: 'primary', automation: 'planted' },
  policy_items: { kind: 'text_rule', state: 'in_force', key: 'k' },
  rule_changes: { kind: 'text_rule', key: 'k' },
  devices: { kind: 'phone', state: 'revoked' },
  outward_text: { how: 'learned', learned_from: 'fetch' },
  entities: { kind: 'person', merged_into: null },
  facts: { kind: 'fact', scope: 'space:work', space: 'work', known_to: null, known_by: 'rule', open: null },
  chunks: { kind: 'note', scope: 'space:work', space: 'work' },
  wiki_pages: { kind: 'person', state: 'live' },
  wiki_sources: { kind: 'said', state: 'present', blob: null },
  proposals: { kind: 'fact', state: 'open', contradicts: null },
  imports: { kind: 'samples', state: 'ready' },
  // Of another import, so that it is found by itself.
  import_parts: { import_id: ulid('imp', 900) },
  imported_chats: { speaker: 'owner', space: 'work' },
  tombstones: { kind: 'item', mode: 'suppress', match: '{"refs":["none"]}', git_objects: null },
  style_events: { channel: 'mail', kind: 'edited' },
  tasks: { state: 'open', mode: 'ask' },
  wishes: { kind: 'not_built', count: 1 },
  taught: { home: 'task', state: 'done', from_at: 0, to_at: 9 },
  task_runs: { rev: 1, end: null },
  task_offers: { points: 1, capture: null },
  occurrences: { state: 'done' },
  accounts: { kind: 'mail', state: 'ok' },
  collections: { space: 'work', slug: 'planted' },
  finds: { kind: 'bill', state: 'told', stage: 'found' },
  folders: { opened_by: 'daemon', access: 'read' },
  cache: { kind: 'fetch' },
  model_changes: { state: 'applied', scope_kind: 'bot', role: 'talk' },
  views: { id: VIEW, card_id: ulid('crd', 9), rev: 1, origin: 'trusted', body: VIEW_BODY },
  view_revs: { view_id: VIEW, rev: 1, by: 'bot', body: VIEW_BODY },
  view_state: { view_id: VIEW },
  view_examples: { view_id: VIEW },
  vault_items: {
    kind: 'note',
    title_by: 'code',
    version: 1,
    choice: 'ask',
    state: 'in_force',
    id: ITEM,
    origin: 'owner',
  },
  // Given in a talk that every device sees, as the card names nothing else.
  vault_versions: { item_id: ITEM, version: 1, source_thread: '' },
  vault_takes: { source: ulid('msg', 9), item_id: ITEM, version: 1, how: 'new' },
  vault_files: { source: ulid('crd', 9), item_id: ITEM },
  vault_uses: {
    id: ulid('act', 9),
    item_id: ITEM,
    version: 1,
    origin: 'owner',
    under: 'once',
    phase: 'asked',
    held: 'held',
  },
  purchases: { id: ulid('act', 9), item_id: ITEM, total: 1, currency: 'EUR', state: 'paid' },
  sheet_links: { state: 'on', next: 'step', collection: 'planted', account_id: ulid('acc', 500) },
  sheet_base: { collection: 'planted' },
  systems: { bot: 'primary', slug: 'planted', state: 'removed' },
  system_versions: { bot: 'primary', slug: 'planted' },
  system_runs: { bot: 'primary', slug: 'planted', result: 'report' },
  system_orders: {
    ...{ bot: 'primary', slug: 'planted', side: 'buy', state: 'open' },
    ...{ quantity: 1, limit_micro: 1, fill_micro: 1, cost_micro: 1 },
  },
  system_marks: { bot: 'primary', slug: 'planted', kind: 'mark', micro: 1, per: 1 },
  system_pages: { bot: 'primary', slug: 'planted', view: VIEW_BODY },
  contact_times: { kind: 'mail' },
  extracted_items: { kind: 'mail', state: 'done' },
  doc_files: { kind: 'xlsx' },
  errands: { id: ERRAND, state: 'accepted', step: 'accepted' },
  errand_lines: { errand_id: ERRAND, state: 'released' },
  calls: { action_id: ulid('act', 501), state: 'done', outcome: null },
  call_callbacks: { state: 'proved' },
  call_sheets: { kind: 'line', state: 'off' },
  call_talks: { call_id: ulid('act', 501), way: 'out', waits: 0, is_kept: 1, needs: null, owner: null },
  call_lines: { call_id: ulid('act', 501), who: 'them', state: 'said' },
  call_lines_now: { call_id: ulid('act', 501), who: 'them', state: 'said' },
  call_ins: { call_id: ulid('act', 501), state: 'done' },
  call_promises: { call_id: ulid('act', 501), kind: 'message', state: 'open' },
  picture_refs: { state: 'described', blob: 'a-picture' },
  blob_notes: { blob: 'a-picture', hides: '[]' },
  picture_reads: { kind: 'turn' },
  made_pictures: {
    ...{ op: 'make', shape: 'wide', state: 'made', card_id: ulid('crd', 9) },
    ...{ blob: 'a-picture', source_blob: 'a-picture' },
  },
  doc_edits: { kind: 'new', state: 'settled' },
  file_jobs: { kind: 'pdf.pages', route: 'library', state: 'done', draft: 0, is_giving: 0 },
  meetings: { id: MEETING, state: 'written', sound: 'both' },
  meeting_lines: { meeting_id: MEETING, n: 1, at: 1, who: 'room' },
  desk_jobs: { kind: 'command', state: 'over', can_retry: 0, stop_requested: null },
  documents: {
    ...{ id: DOCUMENT, kind: 'contract', state: 'draft', template: 'lease', template_digest: 'as-it-was' },
    form_sha: 'e'.repeat(64),
  },
  doc_versions: { doc_id: DOCUMENT, n: 1, made_by: 'owner', format: 'pdf', finished: 0 },
  kept_files: { state: 'undone', not_after: 8e15, card_id: ulid('crd', 9) },
  // A place on the map and the count of a meter are numbers.
  house: { id: 1, lat_tenths: 1, lon_tenths: 1 },
  house_links: { kind: 'hub', reach: 'ok' },
  house_devices: { id: HOUSE_DEVICE, kind: 'plug', reach: 'ok' },
  house_parts: { id: HOUSE_PART, device_id: HOUSE_DEVICE, name_by: 'device', kind: 'plug', choice: 'always' },
  house_groups: { kind: 'group' },
  house_names: { part_id: HOUSE_PART },
  house_doing: { kind: 'add' },
  house_homes: { id: DEVICE },
  house_whereabouts: { device_id: DEVICE, home: DEVICE, state: 'home' },
  house_waiting: { home: DEVICE, part_id: HOUSE_PART, ability: 'power', until: 8e15 },
  house_state: { part_id: HOUSE_PART, ability: 'media', source: 'told' },
  house_log: { part_id: HOUSE_PART, ability: 'media', result: 'told' },
  house_days: { part_id: HOUSE_PART, meter_sum: 1 },
  health_days: { kind: 'steps', unit: 'count', value: 1 },
};
const PREFIX: Readonly<Record<string, string>> = {
  ...{
    threads: 'thr',
    messages: 'msg',
    cards: 'crd',
    leases: 'lse',
    drafts: 'drf',
    actions: 'act',
    grants: 'grt',
    mandates: 'mnd',
    mandate_drafts: 'prp',
    devices: 'dev',
  },
  ...{
    entities: 'ent',
    facts: 'fct',
    chunks: 'chk',
    wiki_pages: 'wkp',
    wiki_sources: 'wks',
    wiki_lines: 'wkl',
  },
  ...{
    proposals: 'prp',
    tombstones: 'tmb',
    style_events: 'sty',
    tasks: 'tsk',
    records: 'rec',
    occurrences: 'occ',
    accounts: 'acc',
  },
  ...{
    folders: 'fld',
    steps: 'stp',
    imports: 'imp',
    imported_chats: 'och',
    memory_audit: 'mad',
    recall_log: 'rcl',
    doc_files: 'dfl',
    picture_refs: 'pic',
    made_pictures: 'mpc',
    task_runs: 'trn',
    task_offers: 'ofr',
    sessions: 'ses',
    house_rooms: 'rm',
    house_links: 'hl',
    house_groups: 'grp',
    doc_edits: 'dce',
    file_jobs: 'fjb',
    desk_projects: 'dpr',
    desk_jobs: 'djb',
    find_picks: 'fpk',
    finds: 'fnd',
    wishes: 'wsh',
  },
};
/** Columns that hold a stored file by name. */
const BLOB = /_blob$|^blob$|^earlier$/;

/** The columns by which a row says from which account it came. */
const ACCOUNT = ['account_id', 'account'];
/** What hangs on a device of an account, and names it by the device alone; and a room, by who gave it its name. */
const OF_DEVICES = ['house_rooms', 'house_parts', 'house_state', 'house_log', 'house_days'];
/** Every table with such a column, or with labels, which can name one, and what hangs on it. */
export const tablesOfAccounts = (x: MemoryTest): string[] => [
  ...OF_DEVICES,
  // Its versions say where it came from.
  'documents',
  ...x.store.readTx((r) =>
    r
      .prepare(
        `SELECT DISTINCT m.name FROM sqlite_schema m, pragma_table_info (m.name) c
         WHERE m.type = 'table' AND c.name IN ('labels', 'account_id', 'account') ORDER BY m.name`,
      )
      .all()
      .map((row) => String(row['name'])),
  ),
];

/**
 * A row of its own in every table with content, with the canary in every column that is marked. `from`: only in the tables
 * that can say so, as rows that came from this account.
 */
function plantRows(x: MemoryTest, t: Tx, from?: string): void {
  const only = from === undefined ? null : new Set(tablesOfAccounts(x));
  const { db } = openOf(t);
  // An order of a routine comes before the routine in the list of tables.
  db.prepare('PRAGMA defer_foreign_keys = ON').run();
  const run =
    x.count('SELECT count(*) FROM runs') > 0 ? String(db.prepare('SELECT id FROM runs').get()?.['id']) : '';
  const thread = String(db.prepare('SELECT thread_id FROM runs').get()?.['thread_id']);
  const labels = JSON.stringify(
    from === undefined ? NO_LABELS : { ...NO_LABELS, private: true, privateSources: [`${from}/a-thread`] },
  );
  let n = 100;
  for (const [table, content] of inventory().tables) {
    // Its rows are those of `home/`, and the change of a chain is not planted.
    if (table === 'home_paths' || table === 'audit_log' || table === 'vectors') continue;
    // A thread holds what was read, and is not read itself.
    if (only !== null && (!only.has(table) || table === 'threads' || table === 'sessions')) continue;
    n += 1;
    // Without those that the store works out itself.
    const columns = db
      .prepare(`PRAGMA table_xinfo (${table})`)
      .all()
      .filter((c) => Number(c['hidden']) < 2);
    // SQLite assigns n only when it is the whole INTEGER PRIMARY KEY. A line numbered within a call needs both keys.
    const primary = columns.filter((c) => c['pk'] !== 0);
    const autoNumber =
      primary.length === 1 && primary[0]?.['name'] === 'n' && primary[0]['type'] === 'INTEGER';
    const row: Record<string, SqlValue> = {};
    for (const c of columns) {
      const name = String(c['name']);
      const given = SPECIAL[table]?.[name];
      const needed = (c['notnull'] === 1 || c['pk'] !== 0) && c['dflt_value'] === null;
      const json = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?").get([table]);
      const isJson = new RegExp(`json_valid ?\\(${name}\\)`).test(String(json?.['sql']));
      if (from !== undefined && (ACCOUNT.includes(name) || (table === 'house_rooms' && name === 'name_by')))
        row[name] = from;
      else if (given !== undefined) row[name] = given;
      else if (content.includes(name) && BLOB.test(name))
        row[name] = blob(x, t, `{"v":1,"${table}.${name}":"It says ${CANARY}."}`, labels);
      else if (name === 'blocks') row[name] = JSON.stringify([{ type: 'text', text: `It says ${CANARY}.` }]);
      else if (content.includes(name)) row[name] = isJson ? JSON.stringify({ a: [CANARY] }) : CANARY;
      else if (name === 'id' && PREFIX[table] !== undefined) row[name] = ulid(PREFIX[table], n);
      else if (name === 'thread_id' && needed) row[name] = thread;
      else if (name === 'run_id' && needed) row[name] = run;
      else if (name === 'account_id' && table === 'telegram_messages') row[name] = ulid('acc', 500);
      else if (name === 'record_id') row[name] = ulid('rec', 500);
      else if (name === 'labels') row[name] = labels;
      else if (name === 'origin') row[name] = 'agent';
      else if (name === 'sensitivity') row[name] = 'normal';
      else if (name === 'device_id' && needed) row[name] = DEVICE;
      else if (needed && !(name === 'n' && autoNumber))
        row[name] =
          c['type'] === 'TEXT'
            ? isJson
              ? '[]'
              : `x${n}`
            : c['type'] === 'BLOB'
              ? new Uint8Array(384)
              : c['pk'] !== 0
                ? n
                : 0;
    }
    if (table === 'events')
      row['seq'] = Number(db.prepare('SELECT max(seq) + 1 AS n FROM events').get()?.['n']);
    if (table === 'owner_state') row['state_seq'] = 900;
    if (table === 'record_history') needRecord(db, ulid('rec', 500));
    const names = Object.keys(row);
    db.prepare(`INSERT INTO ${table} (${names.join()}) VALUES (${names.map(() => '?').join()})`).run(
      Object.values(row),
    );
    if (table === 'messages')
      db.prepare('INSERT INTO messages_fts (rowid, id, text) SELECT n, id, ? FROM messages WHERE id = ?').run(
        [`It says ${CANARY}.`, String(row['id'])],
      );
  }
  if (from === undefined) x.port('auditLog').append(t, { kind: 'send.reported', body: { a: CANARY } });
}
type Db = ReturnType<typeof openOf>['db'];
/** The row that its history refers to. */
function needRecord(db: Db, id: string): void {
  db.prepare(
    `INSERT INTO records (id, space, collection, data, rev, origin, labels, created_at)
     VALUES (?, 'work', 'c', '{}', 1, 'agent', '{}', 0)`,
  ).run([id]);
}
function blob(x: MemoryTest, t: Tx, text: string, labels: string): string {
  const { sha256 } = x.port('blobs').putIn(t, Buffer.from(text), {
    ...{ mediaType: 'application/json', origin: 'agent', labels: JSON.parse(labels) as Labels },
  });
  x.port('blobs').addRef(t, sha256);
  return sha256;
}

/** The canary in every table, stored file, folder and version of `home/`. The fact by which the owner names it. */
export function plant(x: MemoryTest): string {
  x.tx((t) => plantRows(x, t));
  const note = '---\nspace: work\n---\n';
  x.put({
    'bots/primary/notes/one.md': `${note}It says ${CANARY}.\n\nThe office opens at nine.\n`,
    'spaces/work/notes/the-zanzibar-quokkatown-ledger.md': 'Nothing of note.\n',
  });
  // It stands in the history alone from here on.
  x.put({ 'bots/primary/notes/one.md': `${note}The office opens at nine.\n` });
  for (const folder of [
    'workspaces/run_1',
    'quarantine',
    'tmp',
    'logs',
    'update/listener',
    'work/file-jobs/fjb_1',
    'run/mac-files',
    'run/mac-work',
  ]) {
    const path = join(x.dir.root, folder, folder.endsWith('listener') ? 'xinu.db' : 'a.txt');
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, `It says ${CANARY}.\n`, { mode: 0o600 });
  }
  // A stop came between the row and its file.
  writeFileSync(join(x.dir.blobs, 'a'.repeat(64)), CANARY, { mode: 0o600 });
  return String(x.rows(`value = '${CANARY}'`)[0]?.id);
}

/** The same of one account: rows in every table that can name it. */
export const plantFrom = (x: MemoryTest, account: string): void => x.tx((t) => plantRows(x, t, account));

/** The columns that still hold a trace, whatever the inventory says of them. */
export function columnsWith(x: Pick<MemoryTest, 'tx'>): string[] {
  return x.tx((t) => {
    const { db } = openOf(t);
    const tables = db
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND sql LIKE 'CREATE TABLE%'")
      .all();
    return tables.flatMap(({ name }) =>
      db
        .prepare(`SELECT * FROM "${String(name)}"`)
        .all()
        .flatMap((row) =>
          Object.entries(row)
            .filter(([, v]) => typeof v === 'string' && TRACE.test(v))
            .map(([column, v]) => `${String(name)}.${column}: ${String(v).slice(0, 200)}`),
        ),
    );
  });
}

/** Every file of the data folder that still holds a trace, the objects of git unpacked. */
export function traces(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name))
    .filter((path) => {
      if (!existsSync(path)) return false;
      const bytes = readFileSync(path);
      const text = /\/objects\/[0-9a-f]{2}\//.test(path) ? inflateSync(bytes) : bytes;
      return TRACE.test(text.toString('latin1')) || TRACE.test(path);
    })
    .map((path) => relative(root, path));
}
