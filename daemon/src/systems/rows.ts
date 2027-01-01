import type { Json, Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import type { Given } from '../scheduler/rows.ts';
import type { Row, SqlValue, Tx } from '../store/index.ts';
import { type Entry, type Ledger, ONE, type Order, bookOf } from './book.ts';
import { BOOK_STREAM } from './book-labels.ts';
import { type BookPlan, type Draft, PACKAGES, type System } from './manifest.ts';
import type { Reach } from './reach.ts';
import type { KeptRow, Reason } from './result.ts';

export interface SystemId {
  bot: string;
  slug: string;
}
export type State = 'on' | 'paused' | 'held' | 'stopped' | 'removed';
/**
 * By what right it runs. `access`: full access, as long as it is on. `inputs` and `reach`: the addresses, and what else
 * stood on the sheet that the owner signed.
 */
export type Right =
  { by: 'free' } | { by: 'access' } | { by: 'signed'; keyId?: string; inputs: string[]; reach?: Reach };
/** A row of `systems`. */
export interface Stored extends SystemId {
  space: string;
  version: number;
  digest: string;
  previousDigest: string | null;
  state: State;
  reason: string | null;
  authority: Right;
  labels: Labels;
  threadId: string | null;
  since: number;
  removedAt: number | null;
  createdAt: number;
}
/** A row of `system_versions`. */
export interface Version extends SystemId {
  space: string;
  digest: string;
  version: number | null;
  draft: Draft;
  given: Given[];
  labels: Labels;
  threadId: string;
  runId: string;
  /** A device that was never the owner's had a part in it. Only the hand of the owner puts it in force. */
  disowned?: true;
  createdAt: number;
}
/** A row of `system_runs`. */
export interface StepRun extends SystemId {
  occurrenceId: string;
  space: string;
  step: string;
  digest: string;
  inputSha?: string;
  resultSha?: string;
  result: 'nothing' | 'report' | 'failed';
  reason?: string;
  asOf?: string;
  because?: Reason[];
  rows?: KeptRow[];
  log?: string;
  labels: Labels;
  dueAt: number;
  createdAt: number;
}

const parsed = (v: SqlValue | undefined): Json => JSON.parse(String(v)) as Json;
const textOr = (v: SqlValue | undefined): string | null => (typeof v === 'string' ? v : null);
const storedOf = (x: Row): Stored => ({
  ...{ bot: String(x['bot']), slug: String(x['slug']), space: String(x['space']) },
  ...{ version: Number(x['version']), digest: String(x['digest']) },
  ...{
    previousDigest: textOr(x['previous_digest']),
    state: x['state'] as State,
    reason: textOr(x['reason']),
  },
  authority: parsed(x['authority']) as unknown as Right,
  labels: parsed(x['labels']) as unknown as Labels,
  ...{ threadId: textOr(x['thread_id']), since: Number(x['since']), createdAt: Number(x['created_at']) },
  removedAt: x['removed_at'] === null ? null : Number(x['removed_at']),
});
const versionOf = (x: Row): Version => ({
  ...{
    bot: String(x['bot']),
    slug: String(x['slug']),
    space: String(x['space']),
    digest: String(x['digest']),
  },
  version: x['version'] === null ? null : Number(x['version']),
  draft: {
    system: parsed(x['manifest']) as unknown as System,
    files: parsed(x['files']) as unknown as Draft['files'],
  },
  given: parsed(x['given']) as unknown as Given[],
  labels: parsed(x['labels']) as unknown as Labels,
  ...{ threadId: String(x['thread_id']), runId: String(x['run_id']), createdAt: Number(x['created_at']) },
  ...(x['disowned'] === 1 ? { disowned: true } : {}),
});
const maybe = <K extends string, V>(k: K, v: V | null): Partial<Record<K, V>> =>
  v === null ? {} : ({ [k]: v } as Partial<Record<K, V>>);
const jsonOr = <V>(v: SqlValue | undefined): V | null =>
  typeof v === 'string' ? (JSON.parse(v) as V) : null;
const runOf = (x: Row): StepRun => ({
  ...{ bot: String(x['bot']), slug: String(x['slug']), space: String(x['space']), step: String(x['step']) },
  ...{ occurrenceId: String(x['occurrence_id']), digest: String(x['digest']) },
  ...{ result: x['result'] as StepRun['result'], labels: parsed(x['labels']) as unknown as Labels },
  ...{ dueAt: Number(x['due_at']), createdAt: Number(x['created_at']) },
  ...maybe('inputSha', textOr(x['input_sha'])),
  ...maybe('resultSha', textOr(x['result_sha'])),
  ...maybe('reason', textOr(x['reason'])),
  ...maybe('asOf', textOr(x['as_of'])),
  ...maybe('because', jsonOr<Reason[]>(x['because'])),
  ...maybe('rows', jsonOr<KeptRow[]>(x['rows'])),
  ...maybe('log', textOr(x['log'])),
});

export function findSystem(r: Reader, { bot, slug }: SystemId): Stored | null {
  const row = r.prepare('SELECT * FROM systems WHERE bot = ? AND slug = ?').get([bot, slug]);
  return row === undefined ? null : storedOf(row);
}
export const systemsWhere = (r: Reader, where = '1', p: readonly SqlValue[] = []): Stored[] =>
  r.prepare(`SELECT * FROM systems WHERE ${where} ORDER BY bot, slug`).all(p).map(storedOf);
export function putSystem(t: Tx, s: Stored): void {
  t.prepare(
    `INSERT OR REPLACE INTO systems (bot, slug, space, version, digest, previous_digest, state, reason, authority, labels,
       thread_id, since, removed_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run([
    ...[s.bot, s.slug, s.space, s.version, s.digest, s.previousDigest, s.state, s.reason],
    ...[JSON.stringify(s.authority), JSON.stringify(s.labels), s.threadId, s.since, s.removedAt, s.createdAt],
  ]);
}

export function findVersion(r: Reader, { bot, slug }: SystemId, digest: string): Version | null {
  const row = r
    .prepare('SELECT * FROM system_versions WHERE bot = ? AND slug = ? AND digest = ?')
    .get([bot, slug, digest]);
  return row === undefined ? null : versionOf(row);
}
/** The newest draft that has passed its checks, kept or not. */
export function newestVersion(r: Reader, { bot, slug }: SystemId): Version | null {
  const row = r
    .prepare(
      'SELECT * FROM system_versions WHERE bot = ? AND slug = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
    )
    .get([bot, slug]);
  return row === undefined ? null : versionOf(row);
}
/** The digests of the packages that any version stands on. */
export const packagesNamed = (r: Reader): Set<string> =>
  new Set(
    r
      .prepare(`SELECT DISTINCT json_extract(files, '$."${PACKAGES}"') AS pinned FROM system_versions`)
      .all()
      .flatMap(({ pinned }) => (typeof pinned === 'string' ? [sha256Hex(pinned)] : [])),
  );
export const versionsOf = (r: Reader, { bot, slug }: SystemId): Version[] =>
  r.prepare('SELECT * FROM system_versions WHERE bot = ? AND slug = ?').all([bot, slug]).map(versionOf);
/**
 * A draft that is tried again is the same version, and stays that of the talk that made it: with that talk it goes, and
 * another one gives it nothing.
 */
export function putVersion(t: Tx, v: Version): void {
  t.prepare(
    `INSERT INTO system_versions (bot, slug, space, digest, version, manifest, files, given, labels, thread_id, run_id,
       created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (bot, slug, digest) DO NOTHING`,
  ).run([
    ...[
      v.bot,
      v.slug,
      v.space,
      v.digest,
      v.version,
      JSON.stringify(v.draft.system),
      JSON.stringify(v.draft.files),
    ],
    ...[JSON.stringify(v.given), JSON.stringify(v.labels), v.threadId, v.runId, v.createdAt],
  ]);
}

export function putRun(t: Tx, x: StepRun): void {
  const json = (v: unknown): string | null => (v === undefined ? null : JSON.stringify(v));
  t.prepare(
    `INSERT OR REPLACE INTO system_runs (occurrence_id, bot, slug, space, step, digest, input_sha, result_sha, result,
       reason, as_of, because, rows, log, labels, due_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run([
    ...[x.occurrenceId, x.bot, x.slug, x.space, x.step, x.digest, x.inputSha ?? null, x.resultSha ?? null],
    ...[x.result, x.reason ?? null, x.asOf ?? null, json(x.because), json(x.rows)],
    ...[x.log === undefined ? null : t.clean(x.log, null), JSON.stringify(x.labels), x.dueAt, x.createdAt],
  ]);
}
export const runsWhere = (r: Reader, where: string, p: readonly SqlValue[], most: number): StepRun[] =>
  r
    .prepare(`SELECT * FROM system_runs WHERE ${where} ORDER BY created_at DESC, rowid DESC LIMIT ${most}`)
    .all(p)
    .map(runOf);

/** What stands in any run of it that is kept. */
export const labelsOfRuns = (r: Reader, { bot, slug }: SystemId): Labels[] =>
  r
    .prepare('SELECT DISTINCT labels FROM system_runs WHERE bot = ? AND slug = ?')
    .all([bot, slug])
    .map((x) => parsed(x['labels']) as unknown as Labels);

const big = (v: SqlValue | undefined): bigint => BigInt(Number(v));
/** The plans of the versions of a system, by their digests. */
const plansOf = (r: Reader, { bot, slug }: SystemId): Map<string, BookPlan> =>
  new Map(
    r
      .prepare(
        `SELECT digest, json_extract(manifest, '$.book') AS plan FROM system_versions
         WHERE bot = ? AND slug = ? AND json_extract(manifest, '$.book') IS NOT NULL`,
      )
      .all([bot, slug])
      .map((x) => [String(x['digest']), parsed(x['plan']) as unknown as BookPlan]),
  );
/** The books of a system that there are rows of, the newest first, each with the plan and the version that wrote last. */
export function booksOf(r: Reader, id: SystemId): { plan: BookPlan; digest: string }[] {
  const plans = plansOf(r, id);
  const rows = r
    .prepare(
      `SELECT digest FROM (
         SELECT digest, created_at FROM system_orders WHERE bot = ?1 AND slug = ?2
         UNION ALL SELECT digest, created_at FROM system_marks WHERE bot = ?1 AND slug = ?2)
       GROUP BY digest ORDER BY max(created_at) DESC, digest`,
    )
    .all([id.bot, id.slug]);
  const books = new Map<string, { plan: BookPlan; digest: string }>();
  for (const x of rows) {
    const digest = String(x['digest']);
    const plan = plans.get(digest);
    if (plan !== undefined && !books.has(bookOf(plan))) books.set(bookOf(plan), { plan, digest });
  }
  return [...books.values()];
}
/** What was kept in the book that this plan goes on with. */
export function ledgerOf(r: Reader, id: SystemId, plan: Pick<BookPlan, 'currency' | 'startCash'>): Ledger {
  const { bot, slug } = id;
  const at = [bot, slug, bookOf(plan)];
  const orders = r
    .prepare('SELECT * FROM system_orders WHERE bot = ? AND slug = ? AND book = ? ORDER BY rowid')
    .all(at)
    .map((x): Order => ({
      ...{ id: String(x['intent']), digest: String(x['digest']), occurrenceId: String(x['occurrence_id']) },
      ...{ instrument: String(x['instrument']), side: x['side'] as Order['side'] },
      ...{ quantity: big(x['quantity']), limit: big(x['limit_micro']), state: x['state'] as Order['state'] },
      ...maybe('refusal', textOr(x['refusal'])),
      ...(x['fill_micro'] === null ? {} : { fill: big(x['fill_micro']), cost: big(x['cost_micro']) }),
      ...(x['filled_at'] === null ? {} : { filledAt: Number(x['filled_at']) }),
      createdAt: Number(x['created_at']),
    }));
  const entries = r
    .prepare('SELECT * FROM system_marks WHERE bot = ? AND slug = ? AND book = ? ORDER BY rowid')
    .all(at)
    .map((x): Entry => ({
      ...{ instrument: String(x['instrument']), kind: x['kind'] as Entry['kind'], at: Number(x['at']) },
      ...{
        micro: big(x['micro']),
        per: big(x['per']),
        digest: String(x['digest']),
        occurrenceId: String(x['occurrence_id']),
      },
      day: String(x['day']),
    }));
  return { orders, entries, plans: plansOf(r, id) };
}
/** Says whether something was posted since. */
export const markOf = ({ orders, entries }: Ledger): string =>
  [orders.length, orders.filter((o) => o.state === 'filled').length, entries.length].join('/');
export function putPosted(
  t: Tx,
  { bot, slug }: SystemId,
  plan: BookPlan,
  { orders, entries }: { orders: readonly Order[]; entries: readonly Entry[] },
  now: number,
): void {
  const book = bookOf(plan);
  const mark = t.prepare(
    `INSERT OR IGNORE INTO system_marks (bot, slug, book, instrument, kind, at, micro, per, digest, occurrence_id, day,
       created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const e of entries)
    mark.run([
      ...[bot, slug, book, e.instrument, e.kind, e.at, Number(e.micro), Number(e.per ?? ONE)],
      ...[e.digest, e.occurrenceId, e.day, now],
    ]);
  const order = t.prepare(
    `INSERT INTO system_orders (bot, slug, book, intent, digest, occurrence_id, instrument, side, quantity, limit_micro, state,
       refusal, fill_micro, cost_micro, filled_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (bot, slug, book, intent) DO UPDATE SET quantity = excluded.quantity, limit_micro = excluded.limit_micro,
       state = excluded.state, fill_micro = excluded.fill_micro, cost_micro = excluded.cost_micro,
       filled_at = excluded.filled_at`,
  );
  const n = (v: bigint | undefined): number | null => (v === undefined ? null : Number(v));
  for (const o of orders)
    order.run([
      ...[
        bot,
        slug,
        book,
        o.id,
        o.digest,
        o.occurrenceId,
        o.instrument,
        o.side,
        n(o.quantity),
        n(o.limit),
        o.state,
      ],
      ...[o.refusal ?? null, n(o.fill), n(o.cost), o.filledAt ?? null, o.createdAt],
    ]);
}
/** All that is known of it, but its drafts of other chats go too: nothing names them any more. */
export function dropRows(t: Tx, { bot, slug }: SystemId): void {
  for (const table of ['systems', 'system_versions', 'system_runs', 'system_orders', 'system_marks'])
    t.prepare(`DELETE FROM ${table} WHERE bot = ? AND slug = ?`).run([bot, slug]);
  // With the labels of its books. The names of its keys stay until the helper has let go of them.
  t.prepare(
    `DELETE FROM cursors WHERE (account_id = ? AND stream NOT GLOB 'key:*')
       OR (account_id GLOB ? AND stream IN ('state', 'state_labels'))
       OR (account_id = ? AND stream GLOB '${BOOK_STREAM}*')`,
  ).run([`sys:${bot}/${slug}`, `aut:${bot}/sys-${slug}-*`, `aut:${bot}/sys-${slug}-`]);
}
