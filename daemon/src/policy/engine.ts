import { randomUUID } from 'node:crypto';
import type { ErrorCode, JsonObject, SignedAuthority } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { withDeadline } from '../clock.ts';
import { destinationOf, keysFor } from '../engine/send-keys.ts';
import { readAction } from '../engine/rows.ts';
import type { DesktopCommit } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Approvals } from './approvals.ts';
import { type SendKeys, caseOf, findAccount, handleOf, sendTargetOf } from './case.ts';
import { noteLimit } from './flood.ts';
import { countOutward } from './composed.ts';
import { type Judged, blockedBy, judge } from './judge.ts';
import { repliedToRule } from './registries.ts';
import type {
  ApprovalOffer,
  ApprovalOutcome,
  Decision,
  LabelStore,
  Policy,
  ProposedAction,
} from './types.ts';
import { type Verify, authorityOf } from './verify.ts';

/** A judgement that takes longer is a block. Only the look-up of who wrote in a thread waits for anything. */
const EVALUATE_MS = 10_000;

export interface PolicyParts {
  store: () => Store;
  clock: Clock;
  log: Logger;
  audit: AuditSink;
  labels: () => LabelStore;
  /** The data folder, which no tool may touch. */
  dataRoot: string;
  approvals: Approvals;
  verify: Verify;
}

/** One function answers for every action of every bot (rule 1). What it cannot judge, it blocks. */
export class StoredPolicy implements Policy {
  readonly #o: PolicyParts;

  constructor(o: PolicyParts) {
    this.#o = o;
  }

  async evaluate(given: ProposedAction): Promise<Decision> {
    const { clock, log, store } = this.#o;
    try {
      // A copy, so that what is judged is what was given, whatever the caller does meanwhile.
      const p = copyOf(given);
      const late = (): Error => new XinuError('timeout', 'the action was not judged in time');
      const prepared = await withDeadline(clock, EVALUATE_MS, this.#prepare(p), late);
      return store().tx((t) => {
        const judged = this.#judge(t, prepared.p, prepared.keys);
        this.#record(t, prepared.p, judged);
        if (judged.limited !== null) noteLimit(t, p.runId, judged.limited);
        return judged.decision;
      });
    } catch (e) {
      log.error('policy.evaluate', e, { run: String(given.runId), tool: String(given.tool) });
      const blocked = blockedBy({ step: 1, ruleId: 'hard.error' });
      try {
        store().tx((t) => this.#record(t, given, blocked));
      } catch (failure) {
        log.error('policy.record', failure);
      }
      return blocked.decision;
    }
  }

  /** What must be read before the transaction. The send keys are those by which the engine will store the action. */
  async #prepare(p: ProposedAction): Promise<{ p: ProposedAction; keys: SendKeys | null }> {
    const store = this.#o.store();
    const send = sendTargetOf(p.target);
    if (send === null) {
      if (!p.risks.includes('desktop_commit') || (p.recipients ?? []).length === 0) return { p, keys: null };
      const commit = p.target as unknown as DesktopCommit;
      return { p, keys: keysFor(store, await destinationOf(store, commit), commit.text ?? '') };
    }
    const account = store.readTx((r) => findAccount(r, send.account));
    const wrote = account === null ? undefined : repliedToRule(account.kind);
    let repliedTo = p.repliedTo ?? [];
    if (wrote !== undefined && repliedTo.length > 0) {
      // Both must say so: the tool that stated it and the lane that can read the thread.
      const found = new Set((await wrote(structuredClone(send))).map(handleOf));
      repliedTo = repliedTo.filter((h) => found.has(handleOf(h)));
    }
    return { p: { ...p, repliedTo }, keys: keysFor(store, send, new TextDecoder().decode(p.payload)) };
  }

  #judge(t: Tx, p: ProposedAction, keys: SendKeys | null): Judged {
    const { clock, dataRoot, labels } = this.#o;
    const thread = t.prepare('SELECT thread_id FROM runs WHERE id = ?').get([p.runId])?.['thread_id'];
    if (typeof thread !== 'string') throw new XinuError('not_found', 'no such run');
    const c = caseOf(t, p, clock.now(), p.labels ?? labels().read(thread).labels, keys);
    const judged = judge(c, { dataRoot, grant: undefined });
    if (judged.decision.answer === 'allow') countOutward(c, judged.outward);
    return judged;
  }

  /** Which rules fired, and what came of it: ids, digests and sizes, never content (rule 1). */
  #record(t: Tx, p: ProposedAction, j: Judged): void {
    const now = this.#o.clock.now();
    const insert = t.prepare(
      `INSERT INTO policy_log (id, action_id, run_id, step, rule_id, answer, at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const { step, ruleId, answer } of j.log)
      insert.run([randomUUID(), p.actionId ?? null, String(p.runId), step, ruleId, answer, now, now]);
    this.#o.audit.append(t, {
      kind: 'decision',
      body: {
        ...{ runId: String(p.runId), tool: String(p.tool), operation: String(p.operation) },
        ...(p.actionId === undefined ? {} : { actionId: p.actionId }),
        ...(typeof p.account === 'string' ? { account: p.account } : {}),
        ...{ machine: String(p.machine), effect: String(p.effect), targetSha256: digestOf(p.target) },
        ...{
          payloadSha256: digestOf(p.payload),
          bytes: p.payload instanceof Uint8Array ? p.payload.length : 0,
        },
        ...{ answer: j.decision.answer, floor: j.decision.floor, rules: j.log.map((l) => l.ruleId) },
        ...(j.outward.length === 0 ? {} : { outward: j.outward.map((o) => ({ ...o })) }),
        ...(j.decision.earlier.length === 0 ? {} : { earlier: j.decision.earlier }),
      },
    });
  }

  requestApproval(p: ProposedAction): Promise<ApprovalOutcome> {
    return this.#o.approvals.request(p.actionId);
  }

  offer(t: Tx, actionId: string): ApprovalOffer {
    return this.#o.approvals.offer(t, actionId);
  }

  verifyAndConsume(t: Tx, actionId: string): void {
    this.#o.verify(t, actionId);
  }

  refusalCode(d: Decision): ErrorCode {
    const has = (id: string): boolean => d.rules.some((r) => r.ruleId === id);
    if (has('tight.use_search')) return 'use_search';
    if (has('dup.unresolved')) return 'duplicate_unresolved';
    return has('account.paused') ? 'paused' : 'policy_blocked';
  }

  authority(actionId: string): SignedAuthority | null {
    return this.#o.store().readTx((r) => authorityOf(r, readAction(r, actionId)));
  }

  askedMost(since: number): { ruleId: string; count: number } | null {
    const row = this.#o.store().readTx((r) =>
      r
        .prepare(
          `SELECT rule_id, count(*) AS n FROM policy_log WHERE answer = 'ask' AND at >= ?
           GROUP BY rule_id ORDER BY n DESC, rule_id LIMIT 1`,
        )
        .get([since]),
    );
    return row === undefined ? null : { ruleId: String(row['rule_id']), count: Number(row['n']) };
  }
}

/** What the caller says of the run is left out: it is read from the rows. */
function copyOf(p: ProposedAction): ProposedAction {
  const { payload, ...rest } = p;
  if (!(payload instanceof Uint8Array)) throw new XinuError('invalid_argument', 'an action has a payload');
  delete rest.run;
  return { ...structuredClone(rest), payload: Uint8Array.from(payload) };
}

function digestOf(v: Uint8Array | JsonObject): string {
  try {
    return sha256Hex(v instanceof Uint8Array ? v : canonicalJson(v));
  } catch {
    return 'unreadable';
  }
}
