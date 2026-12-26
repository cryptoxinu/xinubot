import type {
  JsonObject,
  PolicyClosed,
  PolicyKnown,
  PolicyRule,
  PolicyVerdict,
  RefusedForGood,
  ToldRule,
} from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { withDeadline } from '../clock.ts';
import { putNotice } from '../engine/health.ts';
import { type Reader, epochOf } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { ENDED_BEFORE } from '../gateway/devices.ts';
import type { DeviceService } from '../gateway/ports.ts';
import type { Logger } from '../log.ts';
import type { AuditSink, Clock } from '../ports.ts';
import { type Row, type Store, type Tx, openOf } from '../store/index.ts';
import type { PolicyChanges } from './changes.ts';
import { isTold, proposalIn } from './earlier.ts';
import { heardFrom, hostRule, isSilent, missingRules } from './host-view.ts';
import { findItem, itemsInForce } from './signed-items.ts';
import type { Grants } from './types.ts';
import { type Untold, goneSubject, refusedIn, settle, untold } from './untold.ts';

/** The reason in the details of what is kept, and waits for Xinu Host. */
const COUNTS_LATER = 'counts_later';
const AGAIN_MS = 30_000;
/** How long the owner waits for it after a signature. A request is answered within 10 seconds in any case. */
const WAIT_MS = 7000;
type Verdict = PolicyVerdict['verdict'];

/** Xinu Host, which keeps the newest signed rule of each kind and key where this process cannot reach it. */
export interface PolicyHost {
  known(): Promise<PolicyKnown>;
  /** Checks the signature with keys of its own, and remembers the rule when it is the newest. */
  seen(rule: PolicyRule): Promise<Verdict>;
  /** What was taken away without a signature. */
  closed(what: PolicyClosed): Promise<Verdict>;
  /** Many of either in one message, in their order. It keeps all of them in one step or nothing. */
  told(all: readonly ToldRule[]): Promise<Verdict[]>;
}

export interface HostRulesParts {
  host: () => PolicyHost | null;
  store: () => Store;
  clock: Clock;
  log: Logger;
  audit: AuditSink;
  changes: () => Pick<PolicyChanges, 'goOnFrom'>;
  grants: () => Pick<Grants, 'revoke'>;
  /** Ends in the database what Xinu Host knows to have ended. */
  devices: () => Pick<DeviceService, 'revoke' | 'dropApproval'> | null;
  /** Whoever has a folder that Xinu Host knows to be closed loses it. */
  foldersChanged: () => void;
  /** The limits count again, so what waited for one goes on. */
  answered: () => void;
}

/** Without an answer nobody knows what became of it. Everything else is an answer about that one row. */
const LOST: ReadonlySet<string> = new Set(['timeout', 'outcome_unknown', 'tool_failed', 'host_locked']);
const isLost = (e: unknown): boolean => !(e instanceof XinuError) || LOST.has(e.code);

/**
 * Asks Xinu Host, at each start and after each change, which signed rules are the newest and what has ended (SEC-293). The
 * database can be an old copy, or somebody can have put an old row back into it; Xinu Host has its memory elsewhere.
 * What it says lives only as long as this process. Until it has answered, nothing that lets more happen counts.
 */
export class HostRules {
  readonly #o: HostRulesParts;
  /** What the audit log has been told in this process, so that a rule that stays as it is is told once. */
  readonly #told = new Set<string>();
  #tail: Promise<void> = Promise.resolve();
  /** The one that has not begun yet: whoever asks meanwhile waits for it too. */
  #next: Promise<void> | null = null;
  #again: { cancel(): void } | null = null;
  #stopped = false;
  #hasFailed = false;
  /** That it had forgotten, once in this process. */
  #hasSaid = false;

  constructor(o: HostRulesParts) {
    this.#o = o;
  }

  /** One after another. A failure is logged and tried again soon; what it had confirmed before still holds. */
  ask(): Promise<void> {
    if (this.#next !== null) return this.#next;
    const next = this.#tail.then(async () => {
      this.#next = null;
      const host = this.#o.host();
      if (host === null || this.#stopped) return;
      this.#again?.cancel();
      this.#again = null;
      try {
        await this.#ask(host);
      } catch (e) {
        this.#failed(e);
      }
    });
    this.#next = next;
    this.#tail = next;
    return next;
  }

  /** For the answer to the owner: asks, and waits no longer than that. What comes later still counts then. */
  async heard(): Promise<void> {
    const late = (): Error => new XinuError('timeout', 'Xinu Host takes too long');
    try {
      await withDeadline(this.#o.clock, WAIT_MS, this.ask(), late);
    } catch (e) {
      this.#isSilent(e);
    }
  }

  /** After a commit that Xinu Host has to hear of. While it is silent it is asked again in any case. */
  tell(): void {
    if (this.#again === null) void this.ask();
  }

  stop(): void {
    this.#stopped = true;
    this.#again?.cancel();
  }

  #isSilent(e: unknown): void {
    if (this.#stopped) return;
    this.#hasFailed = true;
    this.#o.log.error('policy.host_rules', e);
    this.#o.store().tx((t) => t.prepare("UPDATE host_heard SET silent = 1 WHERE by = 'host'").run());
  }
  /** Whatever happens here, it asks again: each question waits for the one before it, so none may end in an error. */
  #failed(e: unknown): void {
    if (this.#stopped) return;
    this.#again = this.#o.clock.setTimer(AGAIN_MS, () => void this.ask());
    try {
      this.#isSilent(e);
    } catch (more) {
      // A full disk. What waits for Xinu Host is refused by its rows until it has answered.
      this.#o.log.error('policy.host_rules', more);
    }
  }

  async #ask(host: PolicyHost): Promise<void> {
    const store = this.#o.store();
    const hasForgotten = store.readTx(heardFrom) === null && !(await host.known()).remembers;
    const waiting = store.readTx(untold);
    // Before the first word: from then on it remembers something, and a kill would leave nobody who says it.
    if (hasForgotten && waiting.length > 0) this.#hasForgotten();
    const answers = new Map<string, Verdict>();
    for (const some of messagesOf(waiting)) {
      const said = await this.#verdicts(host, some);
      store.tx((t) => {
        for (const { one, verdict } of said) settle(t, one, verdict);
      });
      for (const { one, verdict } of said) {
        answers.set(one.id, verdict);
        if (verdict === 'refused') this.#o.log.info('policy.rule_refused', { row: one.id });
      }
    }
    const known = await host.known();
    if (this.#stopped) return;
    this.#endDevices(known);
    const isTaken = store.tx((t) => {
      // A change that came meanwhile is newer than this answer, and asks for itself.
      if (untold(t).some(({ id }) => !answers.has(id))) return false;
      this.#take(t, known);
      this.#endFolders(t, known);
      openOf(t).afterCommit.push(() => this.#o.foldersChanged());
      this.#putDenials(t, known);
      this.#endGrants(t, known);
      this.#tell(t);
      return true;
    });
    if (!isTaken || !this.#hasFailed) return;
    this.#hasFailed = false;
    this.#o.answered();
  }

  async #verdicts(host: PolicyHost, some: readonly Untold[]): Promise<{ one: Untold; verdict: Verdict }[]> {
    const [first] = some;
    if (first === undefined) return [];
    try {
      const said =
        some.length === 1 ? [await verdictOf(host, first)] : await host.told(some.map((o) => o.say));
      if (said.length !== some.length)
        throw new XinuError('invalid_argument', 'not one answer for each rule');
      return some.map((one, i) => ({ one, verdict: said[i] ?? 'refused' }));
    } catch (e) {
      if (isLost(e)) throw e;
      if (some.length === 1) {
        this.#o.log.error('policy.rule_refused', e);
        return [{ one: first, verdict: 'refused' }];
      }
      // One that cannot be told holds up none of the others.
      const each = [];
      for (const one of some) each.push(...(await this.#verdicts(host, [one])));
      return each;
    }
  }

  #take(t: Tx, { rules, closed }: PolicyKnown): void {
    t.prepare('DELETE FROM host_rules').run();
    const put = t.prepare(
      `INSERT INTO host_rules (kind, key, epoch, revision, digest, removed, told, closed)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
    );
    for (const { kind, key, epoch, revision, digest, removed, closed = null } of rules)
      put.run([kind, key, epoch, revision, digest, removed ? 1 : 0, closed]);
    t.prepare('DELETE FROM host_closed').run();
    const close = t.prepare('INSERT INTO host_closed (kind, key, taken, value) VALUES (?, ?, ?, ?)');
    for (const { kind, key, value, path } of closed) {
      const said = value ?? (path === undefined ? null : { path });
      close.run([kind, key, 1, said === null ? null : canonicalJson({ ...said })]);
    }
    // What it would not keep, and what nobody can read, is not said again before something else has changed.
    const others = (kind: string, rows: string): string =>
      `INSERT INTO host_closed (kind, key, taken) SELECT '${kind}', id, 0 FROM ${rows}
         AND id NOT IN (SELECT key FROM host_closed WHERE kind = '${kind}')`;
    t.prepare(others('folder', 'folders WHERE revoked_at IS NOT NULL')).run();
    t.prepare(others('denial', 'denials WHERE true')).run();
    t.prepare(
      `INSERT INTO host_heard (id, by, silent) VALUES (1, 'host', 0)
       ON CONFLICT DO UPDATE SET by = excluded.by, silent = 0`,
    ).run();
    const epoch = epochOf(t);
    const versions = rules.filter((x) => x.kind !== 'limit' && x.epoch === epoch).map((x) => x.revision);
    this.#o.changes().goOnFrom(t, Math.max(0, ...versions));
  }

  /** What has ended stays ended, whatever the rows say. Each of these writes its own row into the audit log. */
  #endDevices(known: PolicyKnown): void {
    const devices = this.#o.devices();
    if (devices === null) return;
    const { enrolled, keys } = this.#o.store().readTx((r) => ({
      enrolled: idsOf(r, "SELECT id FROM devices WHERE state = 'enrolled'"),
      keys: r.prepare("SELECT key_id, device_id FROM approval_keys WHERE state <> 'retired'").all(),
    }));
    for (const id of known.devices) if (enrolled.has(id)) devices.revoke(id, ENDED_BEFORE);
    const [ended, gone] = [new Set(known.keys), new Set(known.devices)];
    for (const { key_id: keyId, device_id: deviceId } of keys)
      if (ended.has(String(keyId)) && !gone.has(String(deviceId)))
        devices.dropApproval(String(deviceId), String(keyId), ENDED_BEFORE);
  }
  #endGrants(t: Tx, known: PolicyKnown): void {
    const grants = idsOf(t, "SELECT id FROM grants WHERE state = 'in_force'");
    for (const id of known.grants) if (grants.has(id)) this.#o.grants().revoke(t, id, ENDED_BEFORE);
  }
  #endFolders(t: Tx, { closed }: PolicyKnown): void {
    const open = idsOf(t, 'SELECT id FROM folders WHERE revoked_at IS NULL');
    for (const { kind, key } of closed) {
      if (kind !== 'folder' || !open.has(key)) continue;
      t.prepare('UPDATE folders SET revoked_at = ? WHERE id = ?').run([this.#o.clock.now(), key]);
      this.#refuse(t, { refused: 'old', kind, key });
    }
  }
  /**
   * A "Never" whose row is gone, or says something else, is written again, so that it holds and the owner can take it
   * back. Whom it is about is gone.
   */
  #putDenials(t: Tx, { closed }: PolicyKnown): void {
    const find = t.prepare('SELECT * FROM denials WHERE id = ?');
    for (const { kind, key, value } of closed) {
      if (kind !== 'denial' || value === undefined) continue;
      const row = find.get([key]);
      if (row !== undefined && isRefusal(row, value)) continue;
      const { tool, operation, bot = null } = value;
      t.prepare(
        `INSERT INTO denials (id, tool, operation, subject, bot, reason, created_at) VALUES (?, ?, ?, ?, ?, 'never', ?)
         ON CONFLICT (id) DO UPDATE SET tool = excluded.tool, operation = excluded.operation,
           subject = excluded.subject, bot = excluded.bot`,
      ).run([key, tool, operation, goneSubject(value.subjectSha256), bot, this.#o.clock.now()]);
      this.#refuse(t, { refused: row === undefined ? 'missing' : 'changed', kind, key });
    }
  }

  /** It knows the owner's keys and no rule, as after an older version of it. What was taken back until now it cannot say. */
  #hasForgotten(): void {
    if (this.#hasSaid) return;
    this.#o.store().tx((t) => {
      this.#o.audit.append(t, { kind: 'policy', body: { hostForgot: true } });
      putNotice(t, {
        code: 'rules_told_anew',
        text:
          'Xinu Host remembered none of your rules, as after going back to an older version, and takes them as they ' +
          'are here. Look through "Rules and grants" once: what you took away before is not checked against its memory.',
      });
    });
    this.#hasSaid = true;
  }

  /** One row for each rule that is not in the database as the owner signed it last. */
  #tell(t: Tx): void {
    const missing = new Set(missingRules(t).map(({ kind, key }) => `${kind} ${key}`));
    for (const i of itemsInForce(t)) {
      if (i.trust !== 'old') continue;
      const { kind, key, revision } = i;
      const newest = hostRule(t, kind, key)?.revision ?? null;
      const refused = missing.has(`${kind} ${key}`) ? 'missing' : revision === null ? 'unsigned' : 'old';
      this.#refuse(t, { refused, kind, key, revision, newest });
    }
  }
  #refuse(t: Tx, body: JsonObject): void {
    const name = canonicalJson(body);
    if (this.#told.has(name)) return;
    this.#told.add(name);
    this.#o.audit.append(t, { kind: 'policy', body });
  }
}

/**
 * After the answer to a change: throws when one of its rules does not count as the owner signed it, so that no app says
 * that it was saved. The same request may come again, and is answered when it does count. What only takes away holds.
 */
export function requireCounts(r: Reader, rules: readonly string[]): void {
  if (heardFrom(r) === 'nobody') return;
  // Also when it has not answered at all since the start.
  const isLate = isSilent(r);
  const waits = r.prepare(
    `SELECT 1 AS n FROM policy_items WHERE kind = ? AND key = ? AND state = 'pending' AND signature IS NOT NULL
     UNION ALL SELECT 1 FROM denials WHERE ? = 'denial' AND id = ?`,
  );
  for (const name of rules) {
    const [kind, key] = [name.slice(0, name.indexOf(' ')), name.slice(name.indexOf(' ') + 1)];
    const item = kind === 'denial' ? null : findItem(r, kind, key);
    // Without a row to look at, what waits is a "Never" that still refuses.
    const isRefused = (!isLate || kind === 'denial') && waits.get([kind, key, kind, key]) !== undefined;
    if (!isRefused && item?.waits !== true && item?.trust !== 'unheard' && item?.trust !== 'old') continue;
    if (isLate)
      throw new XinuError('timeout', 'This counts as soon as Xinu Host answers.', { reason: COUNTS_LATER });
    throw new XinuError(
      'policy_blocked',
      'Xinu Host does not take a signature of this device yet, so this does not count. Try again in a minute.',
      { reason: 'not_confirmed' },
    );
  }
}

/**
 * Whether something that the owner signed with this proposal, such as the first rights of a bot, waits for Xinu Host. The
 * proposal itself is done, so the answer to it says so and is no error.
 */
export function countsLater(r: Reader, proposalId: string): boolean {
  if (heardFrom(r) === 'nobody') return false;
  return r
    .prepare(
      `SELECT kind, key, signature FROM policy_items WHERE state = 'in_force' AND instr(signature, ?) > 0`,
    )
    .all([proposalId])
    .some(
      ({ kind, key, signature }) =>
        proposalIn(signature) === proposalId && !isTold(r, String(kind), String(key), signature),
    );
}

/** Whether this row refuses what Xinu Host keeps under its id. One that nobody can read does not. */
function isRefusal(row: Row, value: RefusedForGood): boolean {
  try {
    return canonicalJson({ ...refusedIn(row) }) === canonicalJson({ ...value });
  } catch {
    return false;
  }
}

const verdictOf = async (host: PolicyHost, { say }: Untold): Promise<Verdict> =>
  'seen' in say ? host.seen(say.seen) : host.closed(say.closed);

/** At most so many rules in a message, and so many characters: with the largest text of a rule it still fits the channel. */
const [MOST_TOLD, MOST_TEXT] = [200, 1_000_000];
function* messagesOf(waiting: readonly Untold[]): Generator<Untold[]> {
  let [some, size]: [Untold[], number] = [[], 0];
  for (const one of waiting) {
    const its = JSON.stringify(one.say).length;
    if (some.length > 0 && (some.length === MOST_TOLD || size + its > MOST_TEXT)) {
      yield some;
      [some, size] = [[], 0];
    }
    some.push(one);
    size += its;
  }
  if (some.length > 0) yield some;
}

const idsOf = (r: Reader, sql: string): Set<string> =>
  new Set(
    r
      .prepare(sql)
      .all()
      .map(({ id }) => String(id)),
  );
