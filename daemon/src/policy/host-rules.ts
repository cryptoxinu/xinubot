import type { Json, JsonObject, PolicyKnown, PolicyRule, PolicyVerdict } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { type Reader, epochOf } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { DeviceService } from '../gateway/ports.ts';
import type { Logger } from '../log.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import type { PolicyChanges } from './changes.ts';
import { hostRule, missingRules } from './host-view.ts';
import { type KeptSignature, itemsInForce } from './signed-items.ts';
import type { Grants } from './types.ts';

const AGAIN_MS = 30_000;

/** Xinu Host, which keeps the newest signed rule of each kind and key where this process cannot reach it. */
export interface PolicyHost {
  known(): Promise<PolicyKnown>;
  /** Checks the signature with keys of its own, and remembers the rule when it is the newest. */
  seen(rule: PolicyRule): Promise<PolicyVerdict['verdict']>;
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
}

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
  #again: { cancel(): void } | null = null;
  #stopped = false;

  constructor(o: HostRulesParts) {
    this.#o = o;
  }

  /** One after another. A failure is logged, closes what needs an answer, and is tried again soon. */
  ask(): Promise<void> {
    this.#tail = this.#tail.then(async () => {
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
    return this.#tail;
  }

  stop(): void {
    this.#stopped = true;
    this.#again?.cancel();
  }

  #failed(e: unknown): void {
    if (this.#stopped) return;
    this.#o.log.error('policy.host_rules', e);
    this.#o.store().tx((t) => t.prepare('DELETE FROM host_heard').run());
    this.#again = this.#o.clock.setTimer(AGAIN_MS, () => void this.ask());
  }

  async #ask(host: PolicyHost): Promise<void> {
    const store = this.#o.store();
    const answered = new Set<string>();
    for (const { id, rule } of store.readTx(untold)) {
      const verdict = await host.seen(rule).catch((e: unknown) => {
        // A row that is too long or of another form was never signed so, and holds up nothing else.
        if (e instanceof XinuError && e.code === 'invalid_argument') return 'refused' as const;
        throw e;
      });
      answered.add(id);
      // Whatever the answer is, a rule that was taken away has nothing more to wait for.
      if (rule.value === null)
        store.tx((t) => t.prepare("DELETE FROM policy_items WHERE id = ? AND state = 'pending'").run([id]));
      if (verdict === 'refused') this.#o.log.info('policy.rule_refused', { kind: rule.kind });
    }
    const known = await host.known();
    if (this.#stopped) return;
    this.#endDevices(known);
    store.tx((t) => {
      const fresh = untold(t).some(({ id }) => !answered.has(id));
      // A change that came meanwhile is newer than this answer, and asks for itself.
      if (fresh) return;
      this.#take(t, known);
      this.#endGrants(t, known);
      this.#tell(t);
    });
  }

  #take(t: Tx, { rules }: PolicyKnown): void {
    t.prepare('DELETE FROM host_rules').run();
    const put = t.prepare(
      'INSERT INTO host_rules (kind, key, epoch, revision, digest, removed, told) VALUES (?, ?, ?, ?, ?, ?, 1)',
    );
    for (const { kind, key, epoch, revision, digest, removed } of rules)
      put.run([kind, key, epoch, revision, digest, removed ? 1 : 0]);
    t.prepare(
      "INSERT INTO host_heard (id, by) VALUES (1, 'host') ON CONFLICT DO UPDATE SET by = excluded.by",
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
    for (const id of known.devices) if (enrolled.has(id)) devices.revoke(id, 'host');
    const [ended, gone] = [new Set(known.keys), new Set(known.devices)];
    for (const { key_id: keyId, device_id: deviceId } of keys)
      if (ended.has(String(keyId)) && !gone.has(String(deviceId)))
        devices.dropApproval(String(deviceId), String(keyId), 'host');
  }
  #endGrants(t: Tx, known: PolicyKnown): void {
    const grants = idsOf(t, "SELECT id FROM grants WHERE state = 'in_force'");
    for (const id of known.grants) if (grants.has(id)) this.#o.grants().revoke(t, id, 'ended_before');
  }

  /** One row for each rule that is not in the database as the owner signed it last. */
  #tell(t: Tx): void {
    const missing = new Set(missingRules(t).map(({ kind, key }) => `${kind} ${key}`));
    for (const i of itemsInForce(t)) {
      if (i.trust !== 'old') continue;
      const { kind, key, revision } = i;
      const newest = hostRule(t, kind, key)?.revision ?? null;
      const refused = missing.has(`${kind} ${key}`) ? 'missing' : revision === null ? 'unsigned' : 'old';
      const body: JsonObject = { refused, kind, key, revision, newest };
      const name = canonicalJson(body);
      if (this.#told.has(name)) continue;
      this.#told.add(name);
      this.#o.audit.append(t, { kind: 'policy', body });
    }
  }
}

const idsOf = (r: Reader, sql: string): Set<string> =>
  new Set(
    r
      .prepare(sql)
      .all()
      .map(({ id }) => String(id)),
  );

/** The signed rules of which Xinu Host has not said that they are the newest, those that were taken away among them. */
function untold(r: Reader): { id: string; rule: PolicyRule }[] {
  const rows = r
    .prepare(
      `SELECT id, kind, key, value, signature FROM policy_items WHERE signature IS NOT NULL
       ORDER BY created_at, rowid`,
    )
    .all();
  return rows.flatMap((x) => {
    const [kind, key] = [String(x['kind']), String(x['key'])];
    let kept: KeptSignature;
    let value: Json;
    try {
      kept = JSON.parse(String(x['signature'])) as KeptSignature;
      value = JSON.parse(String(x['value'])) as Json;
    } catch {
      return []; // nobody signed that
    }
    const { body, keyId, signature, diff, action } = kept;
    if (![body, keyId, signature].every((v) => typeof v === 'string')) return [];
    const newest = hostRule(r, kind, key);
    if (newest?.told === true && newest.digest === sha256Hex(body)) return [];
    const rule = {
      ...{ kind: kind as PolicyRule['kind'], key, value, signed: { body, keyId, signature } },
      ...(typeof diff === 'string' ? { diff } : {}),
      ...(action === undefined ? {} : { action }),
    };
    return [{ id: String(x['id']), rule }];
  });
}
