import { randomBytes } from 'node:crypto';
import type { AuditEntry, Json, JsonObject } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { type Reader, meta } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { AuditLog } from '../policy/types.ts';
import type { Clock } from '../ports.ts';
import type { Row, Store, Tx } from '../store/index.ts';
import { threadOfRun } from '../store/talks.ts';
import { type Checked, GENESIS, type Head, bodyDigest, checkChain, rowHash } from './chain.ts';
import { purgeRows } from './purge.ts';

const HEAD = 'audit_head';
export const AUDIT_KINDS = new Set([
  ...[
    'decision',
    'approval',
    'grant',
    'revoke',
    'dispatch',
    'receipt',
    'resolve',
    'undo',
    'policy',
    'limit',
    'mandate',
  ],
  ...['pairing', 'sign_in', 'extension', 'pause', 'resume', 'update', 'purge', 'restore', 'send.reported'],
  'restore.seen',
  ...['search', 'redaction', 'price.set', 'access', 'backup', 'ledger', 'vault', 'secret'],
  // Of an installation of another person (L70): what its owner signed, and what the one who runs the computer did.
  ...['notice.signed', 'retire.signed', 'restore.opened', 'restore.signed', 'restore.closed'],
  ...['operator.stopped', 'operator.started', 'operator.limits', 'operator.placed', 'operator.removing'],
]);

function notedHead(r: Reader): Head | null {
  const text = meta(r, HEAD);
  return text === null ? null : (JSON.parse(text) as Head);
}

/** The record of what was decided, approved and done (R-014). Rows are added in the transaction of what they record. */
export class StoredAuditLog implements AuditLog {
  readonly #store: () => Store;
  readonly #clock: Clock;

  constructor(o: { store: () => Store; clock: Clock }) {
    this.#store = o.store;
    this.#clock = o.clock;
  }

  /** Throws when the row cannot be written, and with it goes everything that the row would have recorded. */
  append(t: Tx, e: { kind: string; body: JsonObject }): void {
    if (!AUDIT_KINDS.has(e.kind)) throw new XinuError('invalid_argument', `no audit row is a ${e.kind}`);
    const last = t.prepare('SELECT n, hash FROM audit_log ORDER BY n DESC LIMIT 1').get();
    const prev: Head = last === undefined ? { n: 0, hash: GENESIS } : headOf(last);
    const noted = notedHead(t);
    // A log whose end is gone is not carried on, so that the gap cannot be written over.
    if ((noted ?? { n: 0 }).n !== prev.n || (noted !== null && noted.hash !== prev.hash))
      throw new XinuError('tool_failed', 'the audit log is not whole');
    const at = this.#clock.now();
    const n = prev.n + 1;
    const body = canonicalJson(cleaned(t, e.body, talkOf(t, e.body)));
    const salt = randomBytes(16).toString('hex');
    const digest = bodyDigest(salt, body);
    const hash = rowHash({ prevHash: prev.hash, n, kind: e.kind, at, bodyDigest: digest });
    t.prepare(
      `INSERT INTO audit_log (n, prev_hash, hash, kind, body, salt, body_digest, at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run([n, prev.hash, hash, e.kind, body, salt, digest, at, at]);
    t.prepare(
      `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).run([HEAD, JSON.stringify({ n, hash }), at]);
  }

  head(): Head {
    return this.#store().readTx((r) => this.headIn(r));
  }
  headIn(r: Reader): Head {
    const row = r.prepare('SELECT n, hash FROM audit_log ORDER BY n DESC LIMIT 1').get();
    return row === undefined ? { n: 0, hash: GENESIS } : headOf(row);
  }

  verify(fromN = 1): Checked {
    return this.#store().readTx((r) => checkChain(r, fromN, notedHead(r)));
  }

  /** The newest rows, for a start that must be quick. */
  verifyLast(rows: number): Checked {
    const head = this.#store().readTx((r) => notedHead(r));
    return this.verify(Math.max(1, (head?.n ?? 0) - rows + 1));
  }

  purge(t: Tx, rows: number[], tombstoneId: string): void {
    purgeRows(t, rows, tombstoneId);
  }

  /** One page, oldest first. `q` is looked for in the kind and the body. */
  page(
    r: Reader,
    o: { after: number; q: string | null; limit: number },
  ): { entries: AuditEntry[]; more: boolean } {
    const rows = r
      .prepare(
        `SELECT * FROM audit_log WHERE n > :after AND (:q IS NULL OR instr(kind || ' ' || body, :q) > 0)
         ORDER BY n LIMIT :limit`,
      )
      .all({ after: o.after, q: o.q, limit: o.limit + 1 });
    return { entries: rows.slice(0, o.limit).map(entryOf), more: rows.length > o.limit };
  }
}

/** A row is never written again, so what the vault takes out of a talk must not come into it. */
const talkOf = (t: Tx, { threadId, runId }: JsonObject): string | null =>
  typeof threadId === 'string' ? threadId : threadOfRun(t, typeof runId === 'string' ? runId : null);
/** Each text by itself, so that what is left is still JSON. */
const cleaned = (t: Tx, v: Json, thread: string | null): Json =>
  typeof v === 'string'
    ? t.clean(v, thread)
    : Array.isArray(v)
      ? v.map((x) => cleaned(t, x, thread))
      : typeof v === 'object' && v !== null
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cleaned(t, x, thread)]))
        : v;
const headOf = (row: Row): Head => ({ n: Number(row['n']), hash: String(row['hash']) });
const entryOf = (row: Row): AuditEntry => ({
  ...{ n: Number(row['n']), prevHash: String(row['prev_hash']), hash: String(row['hash']) },
  ...{ kind: String(row['kind']), body: JSON.parse(String(row['body'])) as JsonObject },
  ...{ bodyDigest: String(row['body_digest']), at: Number(row['at']) },
});
