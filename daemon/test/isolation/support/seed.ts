import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { markedRows, tablesIn } from './database.ts';
import type { Installation } from './installation.ts';
import { type Mark, count, formOf, halves } from './marks.ts';
import { type Inventory, type Place, inventory, pathOf } from './places.ts';

const SYSTEM = { bot: 'primary', slug: 'seeded', digest: 'seeded' };
/**
 * What a row needs beside its marks, where the first value that the schema allows would set the daemon to work on it: a
 * seeded row is a thing of the past. A lane whose table the general rule below cannot fill adds its line here.
 */
const SETTLED: Record<string, Record<string, string | number | null>> = {
  // A talk that began by itself: the first one has no other to point to.
  threads: { forked_from: null },
  runs: { state: 'succeeded', mode: 'ask', step_limit: 50, inputs: '[]', recoveries: 0, budget_micro: 0 },
  cards: { state: 'open', kind: 'text' },
  steps: { leg: 1, status: 'done' },
  leases: { kind: 'tab', expires_at: 8e15 },
  drafts: { state: 'discarded' },
  actions: { state: 'confirmed', expires_at: 8e15 },
  grants: { state: 'revoked' },
  // What became of a post on X is known. One on its way would be put in doubt at the start.
  x_holds: { state: 'ended', ended: 'posted' },
  // One that is still due would be started, or be missed, as soon as the scheduler looks.
  occurrences: { state: 'done' },
  policy_items: { state: 'pending', kind: 'text_rule' },
  rule_changes: { kind: 'text_rule' },
  outward_text: { how: 'learned' },
  facts: { scope: 'owner' },
  // Text is kept of what was said, and a file of what was added: each has a row.
  wiki_sources: { kind: 'said', blob: null },
  tasks: { state: 'done' },
  taught: { state: 'left' },
  cache: { ttl: 8e14 },
  accounts: { kind: 'mail' },
  extracted_items: { kind: 'mail', extractor: 'booking', tries: 0 },
  // One that is still open would be looked up at the start, and be gone.
  kept_files: { state: 'undone', not_after: 8e15 },
  // One that is installed would be held against its files at the start.
  extensions: { state: 'previous' },
  model_changes: { state: 'undone' },
  doc_edits: { state: 'undone', not_after: 8e15 },
  // One that is still open would be ended at the start.
  file_jobs: { state: 'done', ended_at: 8e15 },
  // One that is still open would be taken for a Mac that listens now.
  meetings: { state: 'written', told: 0 },
  desk_jobs: { state: 'over', ended_at: 8e15 },
  // The confirmed template that it was made of goes with its name and its digest, and a file of the owner with its own.
  documents: { template: 'lease', template_digest: 'as-it-was', form_sha: 'f'.repeat(64) },
  doc_versions: { n: 1, finished: 0 },
  made_pictures: { op: 'make', shape: 'wide', state: 'made' },
  // A file that was handed over long ago.
  find_picks: { used_at: 1, is_no: 0 },
  // One that is over: an end that Xinu Host has not confirmed is sent to it at the start.
  text_orders: { state: 'ended' },
  // One that is over: a find that is open is told as soon as somebody looks.
  finds: { state: 'ended', kind: 'bill', over_at: 8e15 },
  // One that is over, and nothing of it is looked up at the start.
  calls: { action_id: 'act_00000000000000000000000CLL', state: 'done' },
  call_callbacks: { state: 'proved' },
  call_sheets: { kind: 'line', state: 'off' },
  call_talks: {
    call_id: 'act_00000000000000000000000CLL',
    way: 'out',
    ended_at: 1,
    needs: null,
    owner: null,
    waits: 0,
    is_kept: 1,
  },
  call_lines: { call_id: 'act_00000000000000000000000CLL', who: 'them', state: 'said' },
  // Whatever stood there at the end of a process goes at the start.
  call_lines_now: { call_id: 'act_00000000000000000000000CLM', who: 'them', state: 'said' },
  call_ins: { call_id: 'act_00000000000000000000000CLN', state: 'done', is_cut: 0 },
  call_promises: { call_id: 'act_00000000000000000000000CLN', kind: 'message', state: 'open' },
  // One online: a link has a folder or an account with a file there, and never both.
  sheet_links: { account_id: 'acc_none' },
  // The ledger is made from them at the start, so they name something as every real one does.
  tombstones: { kind: 'item', mode: 'suppress', match: '{"refs":["none"]}' },
  // A leave already taken back, and a turn already given back: each a thing of the past the daemon acts on no more.
  plan_leaves: { ended_by: 'owner' },
  plan_turns: { state: 'released' },
  // Sessions that are over.
  unlock_devices: { proves: 0, last_wrong_at: null },
  owner_pin: { id: 1 },
  owner_attempts: { count: 1, at: 8e15 },
  // One row for an installation; a name belongs to a part or to a group; and without a home nothing is within reach.
  house: { id: 1 },
  house_names: { group_id: null },
  house_links: { reach: 'away' },
  house_devices: { reach: 'away' },
  // One that is still wanted would be taken for an alarm that no reminder asks for.
  alarms: { state: 'gone', is_wanted: 0, due_at: 8e15, command: 1, sent: 0, tries: 0 },
  // Its version is there: without it a system ends at the start. And neither it nor its run is so old that it goes.
  systems: { ...SYSTEM, state: 'removed', removed_at: 8e15 },
  system_versions: { ...SYSTEM, version: 1 },
  system_runs: { created_at: 8e15 },
  system_pages: { ...SYSTEM },
  system_marks: { per: 1 },
};
/** Marked as content, and no mark fits in: 16 random bytes that `audit_log` itself makes, and numbers of the house, a book or a day. */
const UNMARKED = [
  ...['audit_log.salt', 'house.lat_tenths', 'house.lon_tenths', 'house_days.meter_sum'],
  ...['quantity', 'limit_micro', 'fill_micro', 'cost_micro'].map((c) => `system_orders.${c}`),
  ...['system_marks.micro', 'health_days.value', 'task_offers.points'],
];
/** Filled by the daemon's own code: the log through its chain, the rest by what the owner does (`seedRoutes`). */
const BY_PRODUCT = ['audit_log', 'events', 'messages', 'client_ops', 'owner_state', 'collections'];

export const seedable = (i: Inventory): Inventory => ({
  ...i,
  tables: Object.fromEntries(
    Object.entries(i.tables).map(([t, columns]) => [
      t,
      Object.fromEntries(Object.entries(columns).filter(([c]) => !UNMARKED.includes(`${t}.${c}`))),
    ]),
  ),
});

/** Puts a mark into every column that holds content, straight into the file, while no daemon runs. */
export function seedRows(i: Installation, inv = inventory()): void {
  const db = new DatabaseSync(i.dir.database);
  try {
    fill(db, i.mark, inv);
  } finally {
    db.close();
  }
  // Some of it goes when a daemon starts, such as the leases of the one before. It was there for that start to read.
  i.seeded.push(...found(i, i.mark, inv).values());
}

type Cell = string | number | Uint8Array | null;
interface Reference {
  table: string;
  from: string;
  /** Null when the key names no column: then it is the place `seq` in the primary key. */
  to: string | null;
  seq: number;
}

export function fill(db: DatabaseSync, mark: Mark, inv: Inventory): void {
  const there = new Set(tablesIn(db));
  const first = new Map<string, Record<string, Cell>>();
  let n = 0;
  // File names and mail digests both take 64 hex digits. Keep the mark readable in hex.
  const markedDigest = (index: number): string =>
    Buffer.from(mark.text).toString('hex') + index.toString(16).padStart(16, '0');
  /** What a column holds that points to a row: the cell of the first row there, so a key of two columns fits too. */
  const pointedAt = ({ table, to, seq }: Reference): Cell => {
    const row = first.get(table) ?? add(table);
    const keys = db.prepare('SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk').all(table);
    return row[to ?? String(keys[seq]?.['name'])] ?? null;
  };
  /** One row, and before it the rows that it points to. Gives the row as the store keeps it. */
  const add = (table: string, more: Record<string, string | null> = {}): Record<string, Cell> => {
    const columns = inv.tables[table] ?? {};
    const sql = String(
      (db.prepare('SELECT sql FROM sqlite_schema WHERE name = ?').get(table) as { sql: string }).sql,
    );
    // What the store works out itself takes no value.
    const derived = db.prepare('SELECT name FROM pragma_table_xinfo(?) WHERE hidden > 1').all(table);
    const refs = db.prepare(`PRAGMA foreign_key_list("${table}")`).all() as unknown as Reference[];
    const row: Record<string, Cell> = Object.fromEntries(
      Object.entries(columns).flatMap(([name, c]) => {
        if (derived.some((d) => d['name'] === name)) return [];
        const set = more[name] ?? SETTLED[table]?.[name];
        if (set !== undefined || Object.hasOwn(more, name)) return [[name, set ?? null]];
        const ref = refs.find((r) => r.from === name);
        if (ref !== undefined) return [[name, pointedAt(ref)]];
        if (UNMARKED.includes(`${table}.${name}`) && c.type === 'integer') return [[name, n++]];
        const text = formOf(mark, n++);
        if (c.type === 'blob') {
          // A column that takes one size alone gets the mark, and nothing behind it.
          const size = new RegExp(`length ?\\(${name}\\) = (\\d+)`).exec(sql)?.[1];
          return [[name, Buffer.from(size === undefined ? text : text.padEnd(Number(size), '\0'))]];
        }
        if (c.mark === 'content' && c.type === 'text' && name.endsWith('_blob'))
          return [[name, markedDigest(n)]];
        if (c.mark === 'content')
          return [[name, c.type === 'json' ? JSON.stringify({ first: text, then: halves(mark) }) : text]];
        if (c.optional === true) return [];
        if (c.values !== undefined) return [[name, c.values[0] ?? null]];
        if (name === 'id' && c.type === 'text') {
          const kind = /id GLOB '(\w+)_\*'/.exec(sql)?.[1] ?? table;
          // Each owner has things of their own, so that one is never found under the name of the other's.
          return [[name, `${kind}_${String(n).padStart(25, '0')}${mark.id}`]];
        }
        if (name === 'labels')
          return [[name, '{"spaces":[],"private":false,"untrusted":false,"privateSources":[]}']];
        if (c.type === 'json') return [[name, '[]']];
        return [[name, c.type === 'text' ? `${table}-${n++}` : c.type === 'integer' ? n++ : 0]];
      }),
    );
    const names = Object.keys(row);
    const kept = db
      .prepare(
        `INSERT INTO "${table}" (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')}) RETURNING *`,
      )
      .get(...Object.values(row)) as Record<string, Cell>;
    if (!first.has(table)) first.set(table, kept);
    return kept;
  };
  const address = `${mark.text}@example.com`;
  for (const [table, columns] of Object.entries(inv.tables)) {
    const holds = Object.values(columns).some((c) => c.mark === 'content');
    if (!holds || !there.has(table) || BY_PRODUCT.includes(table) || first.has(table)) continue;
    if (table === 'contact_times') add(table, { address });
    else if (table === 'extracted_items') {
      // Only waiting mail has addresses. Once read, it has a digest instead.
      add(table, { state: 'open', content: '', pending_handles: JSON.stringify([address]) });
      add(table, { state: 'done', content: markedDigest(n), pending_handles: '[]' });
    } else add(table);
  }
  // Beside the row with a history, a booking and a figure in the fields of their shipped trackers.
  if (first.has('records')) {
    const trip = {
      ...{ trip: formOf(mark, 0), kind: 'flight', provider: 'Example Air' },
      ...{ reference: 'ABC123', service: 'EA1', status: 'booked' },
    };
    const figure = { metric: formOf(mark, 2), period: '2026', value: 42, unit: 'USD', status: 'draft' };
    add('records', { space: 'personal', collection: 'trips', data: JSON.stringify(trip) });
    add('records', { space: 'work', collection: 'company-metrics', data: JSON.stringify(figure) });
  }
  add('wiki_sources', { kind: 'added', text: null, blob: markedDigest(0) });
  // The mirror of the messages is written by code, one of several tables by their triggers. No code writes the rest yet.
  for (const [mirror, { source, columns }] of Object.entries(inv.mirrors)) {
    if (mirror === 'messages_fts' || typeof source !== 'string' || !there.has(mirror)) continue;
    db.exec(
      `INSERT INTO "${mirror}" (rowid, ${columns.join(', ')}) SELECT rowid, ${columns.join(', ')} FROM "${source}"`,
    );
  }
}

/** A mark in every folder that holds content, written as the daemon writes: for its own account alone. */
export function seedFiles(i: Installation, inv = inventory()): void {
  for (const [path, mark] of Object.entries(inv.paths)) {
    if (mark !== 'content') continue;
    const folder = join(i.dir.root, pathOf(path));
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    // `blobs/` takes only names of its own; a message of the owner puts a file there.
    if (path !== 'blobs/')
      writeFileSync(join(folder, `${i.mark.text}.txt`), formOf(i.mark, 1), { mode: 0o600 });
  }
}

/** What the owner fills by using it: everything the product has a route for goes in through that route. */
export async function seedRoutes(i: Installation): Promise<void> {
  const { phone, mark } = i;
  const threadId = await i.thread(formOf(mark, 0));
  const file = new TextEncoder().encode(formOf(mark, 3));
  const { sha256 } = await phone.call('POST', '/blobs', file);
  assert.ok(sha256 === createHash('sha256').update(file).digest('hex'), 'upload returned the wrong file id');
  i.model.script.add({ events: [{ text: `I noted ${formOf(mark, 2)}` }, { stop: 'end' }] });
  const { runId } = await phone.send(threadId, formOf(mark, 1), {
    blocks: [
      { type: 'text', text: formOf(mark, 1), inputKind: 'typed' },
      {
        ...{ type: 'attachment', inputKind: 'attached', blob: sha256, name: `${mark.text}.txt` },
        ...{ mediaType: 'text/plain', size: file.length },
      },
    ],
  });
  await i.settled(runId as string);
  const unsent = { text: formOf(mark, 0), ranges: [], attachments: [] };
  await phone.putState(`unsent:${threadId}`, unsent);
  await phone.change('POST', '/secrets/provider.other', { value: `${mark.text}` });
  // A tracker is what its file says, and a row of one without a file goes at the next start.
  const said = JSON.stringify(formOf(mark, 1));
  await phone.change('POST', '/home/file', {
    ...{ path: 'spaces/personal/trackers/seeded.yaml', baseCommit: '' },
    text: [
      `fields: [{ name: topic, type: select, options: [${said}] }]`,
      'key: [topic]',
      `views: [{ name: all, columns: [topic], where: [{ field: topic, op: eq, value: ${said} }] }]`,
      'writers: [primary]\n',
    ].join('\n'),
  });
  i.ids = {
    threadId,
    sha: sha256,
    runId: runId as string,
    cardId: '',
    deviceId: phone.id,
    taskId: '',
  };
  const [card] = i.rows("SELECT id FROM cards WHERE state = 'open' LIMIT 1");
  i.ids.cardId = String(card?.['id']);
  i.ids.taskId = String(i.rows('SELECT id FROM tasks LIMIT 1')[0]?.['id']);
  i.seeded.push(...found(i, mark).values());
}

/** Every file below a folder, links and sockets included. */
export function filesIn(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((f) => !f.isDirectory())
    .map((f) => join(f.parentPath, f.name));
}

/** Null for what went between the list and the look: the daemon is at work meanwhile. Any other fault is one. */
export function ifThere<T>(look: () => T): T | null {
  try {
    return look();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

/**
 * Every file below a folder with what it holds; a link and a socket hold nothing. When one went meanwhile the folder is
 * listed again, for it may only have got another name, and a mark in it must not be missed.
 */
export function heldIn(folder: string): Map<string, Buffer> {
  const held = new Map<string, Buffer>();
  for (let isWhole = false; !isWhole;) {
    isWhole = true;
    for (const path of filesIn(folder).filter((p) => !held.has(p))) {
      const bytes = ifThere(() => (lstatSync(path).isFile() ? readFileSync(path) : Buffer.alloc(0)));
      if (bytes === null) isWhole = false;
      else held.set(path, bytes);
    }
  }
  return held;
}

/** Where a mark really is: read from the disk, so that no list of what was meant to be seeded can be wrong. */
export function found(
  i: Installation,
  mark: Mark,
  inv = inventory(),
): Map<string, Place & { marks: number }> {
  const places = new Map<string, Place & { marks: number }>();
  const add = (kind: string, name: string, marks: number): void => {
    const key = `${kind} ${name}`;
    places.set(key, { kind, name, marks: (places.get(key)?.marks ?? 0) + marks });
  };
  for (const row of i.read((db) => markedRows(db, mark))) {
    for (const [column, n] of Object.entries(row.in)) add('table', `${row.table}.${column}`, n);
    if (Object.hasOwn(inv.mirrors, row.table)) add('table', row.table, 1);
  }
  // A folder in another one has its own line, so the longest name that fits is the place.
  const paths = Object.keys(inv.paths).sort((one, other) => pathOf(other).length - pathOf(one).length);
  for (const [path, held] of heldIn(i.dir.root)) {
    const name = relative(i.dir.root, path);
    const place = paths.find((p) => name === pathOf(p) || name.startsWith(`${pathOf(p)}/`));
    const marks = count(held, mark) + count(name, mark);
    if (marks > 0) add('file', place ?? name, marks);
  }
  return places;
}
