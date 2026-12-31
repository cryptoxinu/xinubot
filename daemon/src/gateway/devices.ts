import type { ClientEntry, DeviceChanged, DeviceKind, DeviceRecord, ProofBody } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import { TAKES_BACK } from '../parts.ts';
import { wiringNow } from '../registry.ts';
import type { Row, SqlDriver, Tx } from '../store/index.ts';
import { hadKey, openers } from '../vault/setup.ts';
import { signProof } from './identity.ts';
import type { DeviceService, Disowned, OnDisowned, OnRevoked } from './ports.ts';
import { forgetUploadsOf } from './files.ts';
import { ownerActed } from './owner-act.ts';
import type { HostCalls } from './host-calls.ts';
import type { Newcomers } from './newcomers.ts';
import type { PresenceBook } from './presence.ts';
import { forgetSuccessor, formerOf, noteSuccessor, successorOf } from './succession.ts';
import type { Deed } from './under-question.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/** Who ends a device or a key when a line of the ledger says so. */
export const LEDGER = 'ledger';
/** The same when Xinu Host remembers at a start that it has ended. */
export const ENDED_BEFORE = 'ended_before';

export interface Device {
  id: string;
  name: string;
  kind: DeviceKind;
  hostInstalled: boolean;
  revoked: boolean;
  revokedAt: number | null;
  /** The owner has said that it was never theirs. */
  disowned: boolean;
  signPub: string;
  signKeyId: string;
  hostTag: string | null;
  /** The device that let it in. Null: it was paired at Xinu Host. */
  letInBy: string | null;
  lastSeenAt: number;
  createdAt: number;
}

const toDevice = (r: Row): Device => ({
  id: String(r['id']),
  name: String(r['name']),
  kind: r['kind'] as DeviceKind,
  hostInstalled: r['host_installed'] === 1,
  revoked: r['state'] === 'revoked',
  revokedAt: r['revoked_at'] as number | null,
  disowned: r['disowned_at'] !== null,
  signPub: String(r['sign_pub']),
  signKeyId: String(r['sign_key_id']),
  hostTag: r['host_tag'] as string | null,
  letInBy: r['let_in_by'] as string | null,
  lastSeenAt: Number(r['last_seen_at']),
  createdAt: Number(r['created_at']),
});

/**
 * The runs that heard a word of these devices, with all below them. A message that only stopped a run gave it nothing to
 * do. Those are gathered once, in one pass over the events of the threads that these devices wrote in: the daemon stands
 * still for as long as this takes.
 */
export const RUNS_OF = `WITH RECURSIVE said (id, thread_id, run_id) AS MATERIALIZED (
    SELECT m.id, m.thread_id, m.run_id FROM messages m
    WHERE m.role = 'owner' AND m.run_id IS NOT NULL AND m.device_id IN (SELECT value FROM json_each(?1))),
  stops (id) AS MATERIALIZED (
    SELECT json_extract(e.payload, '$.message.id') FROM (SELECT DISTINCT thread_id FROM said) s
    CROSS JOIN events e ON e.thread_id = s.thread_id
    WHERE e.type = 'message.created' AND json_extract(e.payload, '$.message.runId') IS NOT NULL),
  theirs (id) AS (
    SELECT run_id FROM said WHERE id NOT IN (SELECT id FROM stops WHERE id IS NOT NULL)
    UNION SELECT c.run_id FROM cards c
    WHERE c.run_id IS NOT NULL AND c.kind IN ('question', 'secret_form', 'redact_review', 'file_handoff', 'draft')
      AND c.resolved_by IN (SELECT value FROM json_each(?1))
    UNION SELECT r.id FROM runs r JOIN theirs ON r.parent_id = theirs.id)
  SELECT id FROM theirs ORDER BY id`;

/** Those runs, by their ids. */
export const runsOf = (r: Reader, devices: readonly string[]): string[] =>
  r
    .prepare(RUNS_OF)
    .all([JSON.stringify(devices)])
    .map((x) => String(x['id']));

/** What ended, with what each part took back, in words. `owes`: the parts that are missing and have it still to do. */
export type Gone = Disowned & { lines: string[]; owes: string[] };

/** How long an approval key of an offer waits for its device's first signed request (rule 30). */
export const PENDING_KEY_MS = 5 * 60_000;
/** The time of the last contact goes to the disk at most this often; until then it is in memory. */
const SEEN_EVERY_MS = 60_000;
/** After a write that failed. */
const RETRY_LATE_MS = 30_000;

export interface NewDevice {
  id: string;
  name: string;
  kind: DeviceKind;
  signPub: string;
  signKeyId: string;
  hostInstalled: boolean;
  hostTag?: string;
  /** The device that signed for it; none for one that paired at Xinu Host. */
  letInBy?: string;
  /** The key with which it calls over the link. */
  linkPub?: string;
}

/** The rows of `devices` and `approval_keys`: who is paired, which keys are in force, and how trust ends. */
export class Devices implements DeviceService {
  readonly #h: () => Host;
  readonly #presence: PresenceBook;
  readonly #calls: HostCalls;
  readonly #newcomers: () => Newcomers;
  readonly #hooks: OnRevoked[] = [];
  readonly #takers: { part: string; take: OnDisowned }[] = [];
  readonly #vouched: ((t: Tx, deviceId: string) => void)[] = [];
  readonly #seen = new Map<string, number>();
  #late: { cancel(): void } | null = null;

  constructor(o: { host: () => Host; presence: PresenceBook; calls: HostCalls; newcomers: () => Newcomers }) {
    this.#h = o.host;
    this.#presence = o.presence;
    this.#calls = o.calls;
    this.#newcomers = o.newcomers;
  }

  onRevoked(fn: OnRevoked): void {
    this.#hooks.push(fn);
  }

  onDisowned(fn: OnDisowned): void {
    this.#takers.push({ part: wiringNow() ?? '', take: fn });
  }

  /** The parts of this start that take something back. One that was left out after it had said so is none of them. */
  takers(): string[] {
    const out = this.#h().without();
    return [...new Set(this.#takers.map((x) => x.part))].filter((part) => !out.includes(part));
  }

  /** What this part takes back of a tap that was made while it was missing. */
  takeBackBy(t: Tx, part: string, d: Disowned): string[] {
    return this.#takers.flatMap((x) => (x.part === part ? x.take(t, d) : []));
  }

  /** Writes the cards about devices that ended again, line by line. Gives the ids of those that have changed. */
  retell(t: Tx, line: (was: string) => string): string[] {
    return this.#newcomers().retell(t, line);
  }

  onVouched(fn: (t: Tx, deviceId: string) => void): void {
    this.#vouched.push(fn);
  }

  /** The device itself hears it too: from now on what it signs counts. */
  vouchedIn(t: Tx, deviceId: string, by: string): void {
    for (const fn of this.#vouched) fn(t, deviceId);
    this.tell(t, deviceId, 'vouched', { kind: 'pairing', by });
  }

  find(r: Reader, id: string): Device | null {
    const row = r.prepare('SELECT * FROM devices WHERE id = ?').get([id]);
    return row === undefined ? null : toDevice(row);
  }

  /** The enrolled device with this signing key; else a revoked one; else null. */
  bySignKey(r: Reader, keyId: string): Device | null {
    const row = r
      .prepare(
        "SELECT * FROM devices WHERE sign_key_id = ? ORDER BY state = 'enrolled' DESC, created_at DESC, id DESC LIMIT 1",
      )
      .get([keyId]);
    return row === undefined ? null : toDevice(row);
  }

  linkKey(r: Reader, id: string): string | null {
    const row = r.prepare('SELECT link_pub FROM devices WHERE id = ?').get([id]);
    return row?.['link_pub'] == null ? null : String(row['link_pub']);
  }

  /** The approval key in force that this device may use, or null. */
  approvalKey(r: Reader, d: Device): string | null {
    if (d.revoked || (d.hostInstalled && this.#h().optional('hostApproval')?.allowed() !== true)) return null;
    const row = r
      .prepare("SELECT key_id FROM approval_keys WHERE device_id = ? AND state = 'active'")
      .get([d.id]);
    return row === undefined ? null : String(row['key_id']);
  }

  spokeTo(r: Reader, runId: string): DeviceKind[] {
    return r
      .prepare(
        `SELECT DISTINCT d.kind FROM messages m JOIN devices d ON d.id = m.device_id
         WHERE m.role = 'owner' AND m.run_id IN
           (SELECT id FROM runs WHERE root_id = (SELECT root_id FROM runs WHERE id = ?)) ORDER BY d.kind`,
      )
      .all([runId])
      .map((row) => row['kind'] as DeviceKind);
  }

  /** One that the owner is still asked about lets nobody in for them. */
  someoneCanApprove(r: Reader): boolean {
    return this.approvers(r) > 0;
  }

  /** How many devices can approve. One that the owner is still asked about is none of them. */
  approvers(r: Reader): number {
    const rows = r.prepare("SELECT * FROM devices WHERE state = 'enrolled' AND is_owners = 1").all();
    return rows.filter((row) => this.approvalKey(r, toDevice(row)) !== null).length;
  }

  /** Every other device that is let in now. */
  enrolledBeside(r: Reader, deviceId: string): string[] {
    const rows = r.prepare("SELECT id FROM devices WHERE state = 'enrolled' AND id <> ?").all([deviceId]);
    return rows.map((row) => String(row['id']));
  }

  /** Whether an approval key id is in the table or in the ledger. Such an id never comes back (R-111). */
  keyIsSpent(r: Reader, deviceId: string, keyId: string): boolean {
    const row = r.prepare('SELECT 1 FROM approval_keys WHERE key_id = ?').get([keyId]);
    return row !== undefined || this.#h().optional('ledgerPort')?.revoked(deviceId, keyId) === true;
  }

  record(r: Reader, d: Device): DeviceRecord {
    const key = this.approvalKey(r, d);
    return {
      ...{ id: d.id, name: d.name, kind: d.kind, state: d.revoked ? 'revoked' : 'enrolled' },
      ...(d.revokedAt === null ? {} : { revokedAt: d.revokedAt }),
      lastSeenAt: Math.max(d.lastSeenAt, this.#seen.get(d.id) ?? 0),
      canApprove: key !== null,
      ...(key === null ? {} : { approvalKeyId: key }),
      ...(openers(r).includes(d.id) ? { opensVault: true } : {}),
      ...(d.revoked && hadKey(r, d.id) ? { openedVault: true } : {}),
      hostInstalled: d.hostInstalled,
      presence: d.revoked ? 'offline' : this.#presence.of(d.id),
    };
  }

  list(): DeviceRecord[] {
    return this.#h().store.readTx((r) => this.listIn(r));
  }

  listIn(r: Reader): DeviceRecord[] {
    return r
      .prepare('SELECT * FROM devices ORDER BY created_at, id')
      .all()
      .map((row) => this.record(r, toDevice(row)));
  }

  /**
   * One link key belongs to one device: whoever loses the trust loses the way with it. That of a device that was revoked
   * never comes back, unless a restore alone revoked it.
   */
  refuseLinkKey(r: Reader, key: string, own?: string): void {
    const ledger = this.#h().optional('ledgerPort');
    const others = r
      .prepare('SELECT * FROM devices WHERE link_pub = ? AND id IS NOT ?')
      .all([key, own ?? null]);
    for (const d of others.map(toDevice)) {
      if (!d.revoked) throw new XinuError('conflict', 'this link key belongs to another device');
      if (ledger === null || ledger.revoked(d.id, d.signKeyId))
        throw new XinuError('device_revoked', 'this device was revoked. It pairs again with new keys');
    }
  }

  /**
   * Writes a device that both answers have enrolled, or gives an enrolled one the name and tag of its new offer. `now` is
   * the same for its approval key: a key as old as its device came with it.
   */
  enrol(t: Tx, d: NewDevice, now: number): void {
    t.prepare(
      `INSERT INTO devices (id, name, kind, host_installed, host_tag, state, sign_pub, sign_key_id, namespaces,
         capabilities, last_seen_at, let_in_by, created_at, link_pub)
       VALUES (?, ?, ?, ?, ?, 'enrolled', ?, ?, '[]', '[]', ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, host_tag = excluded.host_tag,
         link_pub = ifnull(excluded.link_pub, link_pub), host_installed = max(host_installed, excluded.host_installed),
         -- Somebody at Xinu Host has let it in now, so it is held up no more.
         let_in_by = iif(excluded.let_in_by IS NULL, NULL, let_in_by)`,
    ).run([
      ...[d.id, t.clean(d.name, null), d.kind, d.hostInstalled ? 1 : 0, d.hostTag ?? null],
      ...[d.signPub, d.signKeyId, now, d.letInBy ?? null, now, d.linkPub ?? null],
    ]);
  }

  /** Appends `device.changed`, with the line of the ledger when trust was taken away, and the audit entry. */
  tell(
    t: Tx,
    id: string,
    change: DeviceChanged['change'],
    audit: { kind: string; by: string; entry?: ClientEntry },
  ): void {
    const d = this.find(t, id);
    if (d === null) throw new XinuError('not_found', 'no such device');
    const { entry, by, kind } = audit;
    const payload: DeviceChanged = {
      device: this.record(t, d),
      change,
      ...(entry === undefined ? {} : { proof: entry.proof, entry }),
    };
    t.append({ type: 'device.changed', payload });
    this.#h()
      .port('audit')
      .append(t, { kind, body: { change, deviceId: id, by } });
  }

  /** Each enrolment, a new key of a known device included: every other device can say that it was not the owner. */
  tellEnrolled(
    t: Tx,
    id: string,
    { by, signedBy, isNew }: { by: string; signedBy?: string; isNew: boolean },
  ): void {
    this.tell(t, id, 'paired', { kind: 'pairing', by });
    const d = this.find(t, id);
    if (d === null) throw new XinuError('not_found', 'no such device');
    const payload = { device: this.record(t, d), ...(signedBy === undefined ? {} : { signedBy }) };
    t.append({ type: 'device.enrolled', payload });
    if (isNew) this.#noteNew(t, d);
    this.#newcomers().arrived(t, { id, by, isNew });
  }

  /** On the page "Who tried". The first device of an installation is no try. */
  #noteNew(t: Tx, d: Device): void {
    const others = t
      .prepare("SELECT 1 AS n FROM devices WHERE state = 'enrolled' AND id <> ? LIMIT 1")
      .get([d.id]);
    if (others === undefined) return;
    this.#h()
      .optional('ownerAttempts')
      ?.note(t, {
        ...{ kind: 'new_device', way: 'device', who: d.name, deviceId: d.id },
        done: 'It was added to your devices. If it is not yours, remove it.',
      });
  }

  revoke(deviceId: string, by: string): void {
    this.#h().store.tx((t) => this.revokeIn(t, deviceId, by));
  }

  /** Rule 14, in one transaction. The sockets are closed when it has committed. A repeat changes nothing. */
  revokeIn(t: Tx, deviceId: string, by: string, notMe?: readonly string[]): void {
    const d = this.find(t, deviceId);
    if (d === null) throw new XinuError('not_found', 'no such device');
    if (d.revoked) return this.#endForGood(t, d, by, notMe);
    const now = this.#h().clock.now();
    const rows = t
      .prepare('SELECT key_id, state FROM approval_keys WHERE device_id = ? ORDER BY created_at')
      .all([deviceId]);
    const keyIds = rows.filter((r) => r['state'] !== 'retired').map((r) => String(r['key_id']));
    t.prepare(
      "UPDATE devices SET state = 'revoked', revoked_at = ?, host_tag = NULL, continuity = NULL WHERE id = ?",
    ).run([now, deviceId]);
    t.prepare('DELETE FROM push_tokens WHERE device_id = ?').run([deviceId]);
    t.prepare(
      "UPDATE approval_keys SET state = 'retired', retired_at = ?, retired_why = 'revoked' WHERE device_id = ? AND state <> 'retired'",
    ).run([now, deviceId]);
    this.#h().optional('ledgerPort')?.deviceRevoked(t, deviceId, keyIds, notMe);
    for (const fn of this.#hooks)
      fn(t, deviceId, { approvalOnly: false, keyIds, isDisowned: notMe !== undefined });
    const entry = this.#entry({ kind: 'device', id: deviceId, refs: keyIds });
    this.tell(t, deviceId, 'revoked', { kind: 'revoke', by, entry });
    this.#calls.add(t, { op: 'forget', deviceId, keyIds });
    this.#newcomers().left(t, { id: deviceId, by });
  }

  /**
   * Ends devices that were never the owner's, with all that they began, in the caller's transaction.
   */
  disownIn(t: Tx, devices: readonly string[], by: string, deeds: readonly Deed[]): Gone {
    for (const id of devices) this.revokeIn(t, id, by, devices);
    const all = JSON.stringify(devices);
    // What begins after this is no more in question: that is asked by the numbers, as the clock can be put back.
    t.prepare(
      `UPDATE devices SET disowned_at = ?, out_run = (SELECT ifnull(max(rowid), 0) FROM runs),
         out_session = (SELECT ifnull(max(rowid), 0) FROM sessions)
       WHERE id IN (SELECT value FROM json_each(?))`,
    ).run([this.#h().clock.now(), all]);
    for (const id of devices) {
      forgetUploadsOf(t, id);
      const d = this.find(t, id);
      // Nobody goes on under the name of a device that was never the owner's.
      if (d !== null) this.#settleFormer(t, d);
    }
    const gone = { devices, runs: runsOf(t, devices), by, deeds };
    const there = this.takers();
    const out = this.#h().without();
    return {
      ...gone,
      lines: this.#takers.flatMap((x) => (there.includes(x.part) ? x.take(t, gone) : [])),
      owes: TAKES_BACK.filter((part) => out.includes(part)),
    };
  }

  /**
   * One that a restore alone has revoked may pair again. The owner says here that it will not: from now on the ledger
   * names it (L34, S2). One that was revoked before the backup was made is named there already, and came back all the
   * same. Whoever hangs on it hears of the end each time, as nobody told them after the restore (BR-24). A second line
   * is only for a tap that takes back what it did.
   */
  #endForGood(t: Tx, d: Device, by: string, notMe?: readonly string[]): void {
    const ledger = this.#h().optional('ledgerPort');
    if (ledger === null) return;
    const isNamed = ledger.revoked(d.id, '');
    if (!isNamed)
      t.prepare('UPDATE devices SET revoked_at = ? WHERE id = ?').run([this.#h().clock.now(), d.id]);
    const keyIds = t
      .prepare("SELECT key_id FROM approval_keys WHERE device_id = ? AND retired_why = 'revoked'")
      .all([d.id])
      .map((r) => String(r['key_id']));
    if (!isNamed || notMe !== undefined) ledger.deviceRevoked(t, d.id, keyIds, notMe);
    for (const fn of this.#hooks)
      fn(t, d.id, { approvalOnly: false, keyIds, isDisowned: notMe !== undefined });
    if (isNamed) return;
    if (ledger.proof(d.id) === null) throw new Error('the ledger has no line for the device it just noted');
    const entry = this.#entry({ kind: 'device', id: d.id, refs: keyIds });
    this.tell(t, d.id, 'revoked', { kind: 'revoke', by, entry });
  }

  dropApproval(deviceId: string, keyId: string, by: string, hostInstalled?: true): void {
    this.#h().store.tx((t) =>
      this.dropIn(t, { deviceId, keyId, by, ...(hostInstalled ? { hostInstalled } : {}) }),
    );
  }

  endAgain(
    t: Tx,
    o: {
      deviceId: string;
      at: number;
      notMe?: readonly string[];
      key?: { id: string; why: 'dropped' | 'replaced' };
    },
  ): void {
    const { deviceId, at, notMe, key } = o;
    if (notMe !== undefined) this.#newcomers().notMeAgain(t, notMe);
    else if (key === undefined && this.find(t, deviceId) !== null) this.revokeIn(t, deviceId, LEDGER);
    if (key === undefined) {
      // Since then, and not since the restore, which revoked every device: these were removed.
      t.prepare(
        `UPDATE devices SET revoked_at = min(revoked_at, ?) WHERE state = 'revoked'
           AND id IN (SELECT value FROM json_each(?))`,
      ).run([at, JSON.stringify([deviceId, ...(notMe ?? [])])]);
      return;
    }
    const known = t
      .prepare('SELECT 1 FROM approval_keys WHERE key_id = ? AND device_id = ?')
      .get([key.id, deviceId]);
    if (known !== undefined) this.dropIn(t, { deviceId, keyId: key.id, by: LEDGER, why: key.why });
  }

  /** Rule 31: ends an approval key for good and keeps the device. */
  dropIn(
    t: Tx,
    o: { deviceId: string; keyId: string; by: string; hostInstalled?: true; why?: 'dropped' | 'replaced' },
  ): void {
    const { deviceId, keyId, by } = o;
    const row = t
      .prepare('SELECT state FROM approval_keys WHERE key_id = ? AND device_id = ?')
      .get([keyId, deviceId]);
    if (row === undefined) throw new XinuError('not_found', 'no such approval key on this device');
    if (o.hostInstalled === true) {
      if (by !== deviceId)
        throw new XinuError('policy_blocked', 'only the Mac itself says that Xinu Host is on it');
      t.prepare('UPDATE devices SET host_installed = 1 WHERE id = ?').run([deviceId]);
    }
    if (row['state'] === 'retired') return;
    this.#retire(t, deviceId, keyId, o.why ?? 'dropped');
    this.tell(t, deviceId, 'approval_key_dropped', {
      kind: 'revoke',
      by,
      entry: this.#keyEntry(deviceId, keyId),
    });
    this.#calls.add(t, { op: 'retire', keyId });
  }

  #retire(t: Tx, deviceId: string, keyId: string, why: 'dropped' | 'replaced'): void {
    t.prepare(
      "UPDATE approval_keys SET state = 'retired', retired_at = ?, retired_why = ? WHERE key_id = ?",
    ).run([...[this.#h().clock.now(), why, keyId]]);
    this.#h().optional('ledgerPort')?.keyRetired(t, deviceId, keyId, why);
    for (const fn of this.#hooks) fn(t, deviceId, { approvalOnly: true, keyIds: [keyId] });
  }

  /** The line names the key as `id` and its device as `refs`. */
  #keyEntry(deviceId: string, keyId: string): ClientEntry {
    return this.#entry({ kind: 'key', id: keyId, refs: [deviceId] });
  }

  /** A line with the proof that the ledger holds, or one signed now while there is no ledger. */
  #entry(line: Omit<ProofBody, 'v'>): ClientEntry {
    const proof = this.#h().optional('ledgerPort')?.proof(line.id);
    return { ...line, proof: proof ?? signProof(this.#h().port('identity'), { v: 1, ...line }) };
  }

  /**
   * Called for every verified request, before it is served. The first one after an enrolment clears the tag and makes
   * the waiting approval key active, and only then retires the one it replaces (rule 30).
   */
  contact(d: Device): void {
    const { clock, store } = this.#h();
    const now = clock.now();
    const waits = store.readTx(
      (r) =>
        r.prepare("SELECT 1 FROM approval_keys WHERE device_id = ? AND state = 'pending'").get([d.id]) !==
        undefined,
    );
    const seen = Math.max(d.lastSeenAt, this.#seen.get(d.id) ?? 0);
    this.#seen.set(d.id, Math.max(now, seen));
    if (d.hostTag === null && !waits && now - d.lastSeenAt < SEEN_EVERY_MS) return;
    store.tx((t) => {
      t.prepare('UPDATE devices SET last_seen_at = max(last_seen_at, ?), host_tag = NULL WHERE id = ?').run([
        now,
        d.id,
      ]);
      if (waits) this.#activate(t, d.id, now);
    });
  }

  #activate(t: Tx, deviceId: string, now: number): void {
    const key = t
      .prepare(
        "SELECT key_id, replaces, created_at FROM approval_keys WHERE device_id = ? AND state = 'pending'",
      )
      .get([deviceId]);
    if (key === undefined || now - Number(key['created_at']) > PENDING_KEY_MS) return;
    const keyId = String(key['key_id']);
    const old = t
      .prepare("SELECT key_id FROM approval_keys WHERE device_id = ? AND state = 'active'")
      .get([deviceId]);
    if (old !== undefined) this.#retire(t, deviceId, String(old['key_id']), 'replaced');
    t.prepare("UPDATE approval_keys SET state = 'active', activated_at = ? WHERE key_id = ?").run([
      now,
      keyId,
    ]);
    const replaced = key['replaces'] === null ? null : String(key['replaces']);
    // Sent also when the old key was dropped meanwhile: it alone makes the new one active at the helper (R-142).
    if (replaced !== null) this.#calls.add(t, { op: 'retire', keyId: replaced, activates: keyId });
    const wasUsed =
      t
        .prepare('SELECT 1 FROM approval_keys WHERE key_id = ? AND activated_at IS NOT NULL')
        .get([replaced]) !== undefined;
    if (replaced === null || !wasUsed)
      return this.tell(t, deviceId, 'paired', { kind: 'pairing', by: deviceId });
    const entry = this.#keyEntry(deviceId, replaced);
    this.tell(t, deviceId, 'approval_key_replaced', { kind: 'pairing', by: deviceId, entry });
  }

  addApprovalKey(
    t: Tx,
    k: {
      deviceId: string;
      keyId: string;
      pub: string;
      state: 'active' | 'pending';
      owner?: string;
      offer?: string;
    },
    now: number,
  ): void {
    const old = t
      .prepare("SELECT key_id FROM approval_keys WHERE device_id = ? AND state = 'active'")
      .get([k.deviceId]);
    // A second offer before the first one was used: only the newest key can still become active. A first key of a device
    // waits here alone, as Xinu Host counts it at once, so to Xinu Host the new one takes its place.
    const waiting = t
      .prepare("SELECT key_id FROM approval_keys WHERE device_id = ? AND state = 'pending'")
      .all([k.deviceId]);
    const before = old ?? waiting[0];
    for (const w of waiting) {
      this.#retire(t, k.deviceId, String(w['key_id']), 'dropped');
      this.#calls.add(t, { op: 'retire', keyId: String(w['key_id']) });
    }
    t.prepare(
      `INSERT INTO approval_keys (key_id, device_id, pub, state, owner, offer, replaces, activated_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run([
      ...[k.keyId, k.deviceId, k.pub, k.state, k.owner ?? null, k.offer ?? null],
      ...[before === undefined ? null : String(before['key_id']), k.state === 'active' ? now : null, now],
    ]);
  }

  /** A key that waited too long is dropped; a device that came with it, and never called, goes with it (rule 30). */
  dropLate(): number | null {
    const { clock, store } = this.#h();
    const oldest = clock.now() - PENDING_KEY_MS;
    return store.tx((t) => {
      const rows = t
        .prepare(
          "SELECT key_id, device_id, created_at FROM approval_keys WHERE state = 'pending' ORDER BY created_at",
        )
        .all();
      let next: number | null = null;
      for (const r of rows) {
        const [keyId, deviceId, at] = [String(r['key_id']), String(r['device_id']), Number(r['created_at'])];
        if (at > oldest) {
          next ??= at - oldest;
          continue;
        }
        // Written with the same time as its device, where it came with one.
        const isNew = this.find(t, deviceId)?.createdAt === at;
        if (isNew) this.revokeIn(t, deviceId, 'host');
        else this.dropIn(t, { deviceId, keyId, by: 'host' });
      }
      return next;
    });
  }

  /** Drops what is late, and comes back when the next key will be. */
  watchLate(): void {
    this.#late?.cancel();
    this.#late = null;
    let next: number | null = RETRY_LATE_MS;
    try {
      next = this.dropLate();
    } catch (e) {
      this.#h().log.error('gateway.late_keys', e);
    }
    if (next !== null) this.#late = this.#h().clock.setTimer(next + 1, () => this.watchLate());
  }

  close(): void {
    this.#late?.cancel();
  }

  /**
   * Whether a claim with this signing key may be made at all, and of which device it takes the place: one that came after
   * the same restore for the same former device, and has never called. Null: of none.
   */
  placeOf(r: Reader, claim: { signKeyId: string; former?: string | undefined }): string | null {
    const there = this.bySignKey(r, claim.signKeyId);
    if (there === null) return null;
    const isSilent = claim.former !== undefined && successorOf(r, claim.former) === there.id;
    if (!there.revoked) {
      if (isSilent) return there.id;
      throw new XinuError('conflict', 'this device is paired already');
    }
    const isEnded = this.#h().optional('ledgerPort')?.revoked(there.id, claim.signKeyId) === true;
    if (isEnded && !isSilent)
      throw new XinuError('device_revoked', 'this device was revoked. It pairs again with new keys');
    return null;
  }

  /** In the transaction that enrols a device by a claim: what becomes of its row from before. */
  succeeds(t: Tx, d: { id: string; signKeyId: string; former?: string | undefined }): void {
    if (d.former === undefined) return this.#endSecret(t, d.signKeyId);
    // Whoever names the device of another takes nothing from it.
    const former = this.find(t, d.former);
    if (former !== null && former.signKeyId !== d.signKeyId) return;
    noteSuccessor(t, { former: d.former, device: d.id }, this.#h().clock.now());
  }

  /**
   * Called for every signed request, before anything else is looked at. With its first word a device shows that it knows
   * who it is now, and its secret from before the restore serves nobody any more.
   */
  called(d: Device): void {
    const { store } = this.#h();
    if (store.readTx((r) => formerOf(r, d.id)) !== null) store.tx((t) => this.#settleFormer(t, d));
  }

  #settleFormer(t: Tx, d: Device): void {
    if (formerOf(t, d.id) === null) return;
    this.#endSecret(t, d.signKeyId);
    forgetSuccessor(t, d.id, this.#h().clock.now());
  }

  /** With the secret of its former row a restored daemon would answer for the device once more. */
  #endSecret(t: Tx, signKeyId: string): void {
    t.prepare("UPDATE devices SET continuity = NULL WHERE state = 'revoked' AND sign_key_id = ?").run([
      signKeyId,
    ]);
  }

  /**
   * A failed replacement never touches the device or its old key; a device that was never enrolled is forgotten. Xinu Host
   * can have taken the enrolment as a question whose it is, so of one that is the owner's it hears that again.
   */
  undoAtHost(t: Tx, n: { deviceId: string; keyId: string | null; existed: boolean }): void {
    if (!n.existed)
      this.#calls.add(t, { op: 'forget', deviceId: n.deviceId, keyIds: n.keyId === null ? [] : [n.keyId] });
    else if (n.keyId !== null) this.#calls.add(t, { op: 'retire', keyId: n.keyId });
    if (n.existed)
      t.prepare('UPDATE devices SET vouched_at = ? WHERE id = ? AND is_owners = 1').run([
        this.#h().clock.now(),
        n.deviceId,
      ]);
  }

  sendHostCalls(): void {
    void this.#calls.send();
  }

  ownerActed(t: Tx, deviceId: string): void {
    ownerActed(t, deviceId, this.#h().clock.now());
  }

  setTimeZone(deviceId: string, zone: string): void {
    this.#h().store.tx((t) => {
      t.prepare('UPDATE devices SET time_zone = ? WHERE id = ? AND time_zone IS NOT ?').run([
        zone,
        deviceId,
        zone,
      ]);
    });
  }
}
