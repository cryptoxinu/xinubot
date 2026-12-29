import { randomUUID } from 'node:crypto';
import type { JsonObject } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { sentByEngine } from '../engine/registry.ts';
import { readAction } from '../engine/rows.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import type { Case } from './case.ts';
import { noteLimit } from './flood.ts';
import type { Judged } from './judge.ts';
import type { Decision, ProposedAction, Trace } from './types.ts';

type Parts = { clock: Clock; audit: AuditSink };

/** Which rules fired, and what came of it: ids, digests and sizes, never content (rule 1). */
export function record(t: Tx, o: Parts, p: ProposedAction, j: Judged): void {
  const now = o.clock.now();
  const insert = t.prepare(
    `INSERT INTO policy_log (id, action_id, run_id, step, rule_id, answer, at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const { step, ruleId, answer } of j.log)
    insert.run([randomUUID(), p.actionId ?? null, String(p.runId), step, ruleId, answer, now, now]);
  o.audit.append(t, {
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
      ...(j.outward.length === 0 ? {} : { outward: j.outward.map((x) => ({ ...x })) }),
      ...(j.decision.earlier.length === 0 ? {} : { earlier: j.decision.earlier }),
    },
  });
}

/**
 * What a refused dispatch would have written. That transaction is taken back, so the engine calls `note` in the one that
 * ends the action, with the id of the action that takes its place, or its own when nothing does.
 */
export const traceOf = (o: Parts, c: Case, j: Judged): Trace => ({
  labels: c.a.labels,
  note(t, actionId) {
    record(t, o, { ...c.a, actionId }, j);
    if (j.limited !== null) noteLimit(t, c.a.runId, j.limited);
    const a = readAction(t, actionId);
    // Its draft is its card, and whoever draws that again reads here which rule asked (L13b).
    if (a.state === 'approved' && sentByEngine(a))
      t.prepare('UPDATE actions SET decision = ? WHERE id = ?').run([
        JSON.stringify(withoutStore(j.decision)),
        actionId,
      ]);
  },
});

/** The name of a place is content, as the words of the owner are, and the decision of an action is not (R-139): the facts keep them. */
export function withoutStore(d: Decision): Decision {
  const kept = { ...d };
  delete kept.store;
  delete kept.order;
  delete kept.own;
  delete kept.which;
  return kept;
}

function digestOf(v: Uint8Array | JsonObject): string {
  try {
    return sha256Hex(v instanceof Uint8Array ? v : canonicalJson(v));
  } catch {
    return 'unreadable';
  }
}
