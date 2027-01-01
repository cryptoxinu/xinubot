import type { ApprovalBody, SignedAuthority } from '@xinu/proto';
import { actionDigest, parseSignedBody } from '@xinu/proto/signing';
import { actionContent } from '../engine/freeze.ts';
import { type Reader, epochOf, readAction } from '../engine/rows.ts';
import type { Action } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { copiesOfAction, sendIdOf } from './approvals.ts';
import { isEnoughSaid, mustBeTyped } from './typed-answer.ts';
import { type Case, caseOf, findAccount, sameJson } from './case.ts';
import type { Copy } from './duplicates.ts';
import { tellGrant } from './grants.ts';
import { type Judged, blockedBy, judge } from './judge.ts';
import { joinLabels, labelsAround } from './labels.ts';
import { checkSigned } from './keys.ts';
import { isOver } from './mandates/rows.ts';
import { readPayload } from './payload.ts';
import { readsStore } from './free-list.ts';
import { serverToolsRule } from './registries.ts';
import { checkSeries, useMember } from './series.ts';
import { blockOf, onSheet } from './steps.ts';
import { UNKNOWN_STORE, isWider } from './store-access.ts';
import { record, traceOf } from './trace.ts';
import {
  type Decision,
  type LabelStore,
  type ProposedAction,
  RefusedNow,
  type StoreAccess,
  StricterAnswer,
} from './types.ts';

export type Verify = (t: Tx, actionId: string, fresh?: StoreAccess) => void;

export interface VerifyParts {
  clock: Clock;
  audit: AuditSink;
  log: Logger;
  labels: () => LabelStore;
  dataRoot: string;
  blobs: string;
}

/** What the engine ends or asks again. Any other failure would leave the action approved, to be tried without end. */
const KNOWN: ReadonlySet<string> = new Set([
  ...['stale_policy', 'superseded', 'approval_mismatch', 'bad_signature', 'stale_epoch', 'device_revoked'],
  ...['approval_expired', 'duplicate_unresolved'],
]);

/**
 * The last word before an effect (rule 17), inside the transaction that dispatches it. It works from the stored row,
 * payload and facts and from the rules of this moment, waits for nothing, and uses the authority up. Whatever fails
 * throws, and the whole dispatch is taken back.
 */
export const verifier =
  (o: VerifyParts): Verify =>
  (t, actionId, fresh) => {
    try {
      verify(t, readAction(t, actionId), o, fresh);
    } catch (e) {
      if (e instanceof StricterAnswer || (e instanceof XinuError && KNOWN.has(e.code))) throw e;
      // Not to know is not to allow, and the action does not stay as if nothing had happened.
      o.log.error('policy.verify', e, { action: actionId });
      throw new XinuError('stale_policy', 'the action could not be judged again');
    }
  };

function verify(t: Tx, a: Action, o: VerifyParts, fresh: StoreAccess | undefined): void {
  const now = o.clock.now();
  if (a.epoch !== epochOf(t)) throw new XinuError('stale_epoch', 'the data was restored since');
  const account = a.account === undefined ? null : findAccount(t, a.account);
  if ((a.account === undefined ? 0 : account?.binding) !== a.binding)
    throw new XinuError('superseded', 'the account is another one since');
  if (actionDigest(actionContent(a)) !== a.digest)
    throw new XinuError('approval_mismatch', 'the action is not the one that was approved');
  // Also what the owner approved: work that they stopped, or whose time is over, does nothing more (R-160).
  if (isOver(t, a, now)) throw new XinuError('superseded', 'the mandate of this work is not in force');
  const payload = readPayload(o.blobs, a.payloadBlob);

  const copies = copiesOfAction(t, a, now);
  const [by, id = ''] = (a.authorisedBy ?? '').split(':', 2);
  // What was read before the first judgement says nothing of now.
  const effect = a.facts.effect ?? 'external_effect';
  const store = readsStore({ ...a.facts, tool: a.tool, operation: a.operation, effect })
    ? (fresh ?? UNKNOWN_STORE)
    : undefined;
  const nowFacts = store === undefined ? a.facts : { ...a.facts, store };
  const c = judgedAgain(t, { ...a, facts: nowFacts }, payload, o, now);
  // Somebody else gets it than those it was judged for, or that the owner saw (R-163).
  const isForOthers = !sameJson(a.facts.audience ?? null, c.a.audience ?? null);
  if (by === 'approval') return byApproval(t, a, id, { ...o, c, copies, now, isForOthers });
  if (by === 'answer') return byAnswer(t, a, id, { ...o, c, copies, now, isForOthers });
  const grant = by === 'grant' && id !== '' ? id : null;
  if (grant === null && (a.authorisedBy !== 'policy' || a.decision.answer !== 'allow'))
    throw new XinuError('stale_policy', 'nothing allows this action');

  // Under the policy no grant may help now, and under a grant only that one.
  const sheet = onSheet(a.decision);
  const judged = judge(c, { dataRoot: o.dataRoot, grant, ...(sheet.length === 0 ? {} : { sheet }) });
  const { decision } = judged;
  if (copies.some((x) => x.rule === 'dup.unresolved')) throw duplicate(o, c, judged);
  if (decision.answer !== 'allow') throw new StricterAnswer(decision, traceOf(o, c, judged));
  if (isForOthers) throw new StricterAnswer(askedStill(decision), traceOf(o, c, judged));
  record(t, o, c.a, judged);
  if (grant === null) return;
  if (decision.grantId !== grant) throw new XinuError('superseded', 'the grant is not what allows this now');
  use(t, 'UPDATE grants SET uses = uses + 1 WHERE id = ? AND (max_uses IS NULL OR uses < max_uses)', [grant]);
  tellGrant(t, grant);
}

/** An approval of this exact action: only a block, a pause or a copy that the owner did not see stops it. */
function byApproval(
  t: Tx,
  a: Action,
  id: string,
  o: VerifyParts & { c: Case; copies: readonly Copy[]; now: number; isForOthers: boolean },
): void {
  const row = t
    .prepare(
      `SELECT p.*, p.action_id = ?2 AS is_own FROM approvals p WHERE p.id = ?1
         AND (p.action_id = ?2 OR EXISTS (SELECT 1 FROM send_series s WHERE s.action_id = ?2 AND s.approval_id = p.id))`,
    )
    .get([id, a.id]);
  if (row === undefined || typeof row['body'] !== 'string')
    throw new XinuError('approval_mismatch', 'the action has no approval');
  const signed = {
    ...{ kind: 'approval', body: row['body'], keyId: String(row['key_id']) },
    signature: String(row['signature']),
  } as const;
  const body = parseSignedBody(signed.body, ['approval', 'approval_series']);
  const isSeries = body.kind === 'approval_series';
  // Of a series each member is used up by itself, and the first of them must not end it for the others.
  if (!isSeries && row['consumed_at'] !== null)
    throw new XinuError('approval_mismatch', 'the approval was used');
  checkSigned(t, signed, body);
  if (isSeries) checkSeries(t, a, body, o.now);
  else checkFields(a, body, o.now);
  if (body.decision === 'never') throw new XinuError('approval_mismatch', 'the owner refused this');
  const despite = new Set(body.despite ?? []);
  const { c, dataRoot } = o;
  if (!o.copies.every((x) => despite.has(x.id)))
    throw duplicate(o, c, judge(c, { dataRoot, grant: undefined, sheet: onSheet(a.decision) }));

  mustNotBeBlocked(o, c, onSheet(a.decision));
  // The owner signed for a place that others could not read, or not these others (R-269), and for these people.
  if (o.isForOthers || isWider(a.facts.store, c.a.store)) {
    const judged = judge(c, { dataRoot, grant: undefined, sheet: onSheet(a.decision) });
    throw new StricterAnswer(askedStill(judged.decision), traceOf(o, c, judged));
  }
  if (isSeries) useMember(t, a.id, o.now);
  else use(t, 'UPDATE approvals SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL', [o.now, id]);
}

/** What the owner has typed on a card for these people (R-547, point 6): it needs no signature, and is good for nothing else. */
function byAnswer(
  t: Tx,
  a: Action,
  card: string,
  o: VerifyParts & { c: Case; copies: readonly Copy[]; now: number; isForOthers: boolean },
): void {
  const { c, dataRoot } = o;
  mustBeTyped(t, a, card, c.a.payload);
  const judged = judge(c, { dataRoot, grant: undefined });
  if (o.copies.length > 0) throw duplicate(o, c, judged);
  mustNotBeBlocked(o, c);
  if (o.isForOthers || isWider(a.facts.store, c.a.store) || !isEnoughSaid(judged.decision, c.a))
    throw new StricterAnswer(askedStill(judged.decision), traceOf(o, c, judged));
}
function mustNotBeBlocked(o: VerifyParts, c: Case, sheet: ReturnType<typeof onSheet> = []): void {
  const block = blockOf(c, { dataRoot: o.dataRoot, signed: true, sheet });
  if (block === null) return;
  const blocked = blockedBy(block);
  throw new RefusedNow(
    'stale_policy',
    'the policy now refuses this',
    blocked.decision,
    traceOf(o, c, blocked),
  );
}

/** The owner is shown the change also where a grant or the mode would let the same thing go. */
function askedStill(d: Decision): Decision {
  if (d.answer === 'ask') return d;
  const asked: Decision = { ...d, answer: 'ask', covers: [], choices: ['once', 'deny'] };
  delete asked.grantId;
  return asked;
}

/** Whether the signed body speaks of this action, exactly as it is stored. */
export function checkFields(a: Action, body: ApprovalBody, now: number): void {
  const same =
    body.actionId === a.id &&
    body.digest === a.digest &&
    body.epoch === a.epoch &&
    body.policyVersion === a.policyVersion;
  if (!same) throw new XinuError('approval_mismatch', 'the approval is for another action');
  if (body.expiresAt > a.expiresAt)
    throw new XinuError('approval_mismatch', 'the approval outlives the action');
  if (body.expiresAt <= now) throw new XinuError('approval_expired', 'the approval has expired');
}

const duplicate = (o: VerifyParts, c: Case, judged: Judged): RefusedNow =>
  new RefusedNow(
    ...(['duplicate_unresolved', 'an earlier copy may have gone', judged.decision] as const),
    traceOf(o, c, judged),
  );

function use(t: Tx, sql: string, p: (string | number)[]): void {
  if (t.prepare(sql).run(p).changes !== 1)
    throw new XinuError('superseded', 'the authority was used up meanwhile');
}

/**
 * What is known now of a tool that may move money counts, and not what was written down before: an action can be older than
 * the list that names it (SEC-194). Without the sheet for a payment it is blocked then.
 */
function moneyNow(
  r: Reader,
  { tool, facts }: Pick<Action, 'tool' | 'facts'>,
): Partial<Pick<ProposedAction, 'effect' | 'reach' | 'risks'>> {
  if (serverToolsRule()?.movesMoney(r, tool) !== true) return {};
  return {
    ...{ effect: 'external_effect', reach: 'money' },
    risks: [...new Set([...facts.risks, 'purchase' as const])],
  };
}

/** The stored action as a case of this moment: its labels are those of then and those of its threads or draft now. */
export function judgedAgain(
  t: Tx,
  a: Action,
  payload: Uint8Array,
  o: Pick<VerifyParts, 'labels'>,
  now: number,
): Case {
  const labels = joinLabels(a.labels, presentLabels(t, a, o.labels()));
  const p: ProposedAction = {
    ...a.facts,
    ...{ runId: a.runId, stepId: a.stepId, actionId: a.id, tool: a.tool, operation: a.operation },
    ...{ effect: a.facts.effect ?? 'external_effect', target: a.target, account: a.account ?? null },
    ...{ machine: a.machine, payload },
    ...moneyNow(t, a),
    ...(a.intentId === undefined ? {} : { intentId: a.intentId }),
  };
  return caseOf(t, p, now, labels, sendIdOf(a));
}

function presentLabels(t: Tx, a: Action, labels: LabelStore): Action['labels'] {
  const draft = t
    .prepare('SELECT c.labels FROM drafts d JOIN cards c ON c.id = d.card_id WHERE d.action_id = ?')
    .get([a.id]);
  if (draft !== undefined) return JSON.parse(String(draft['labels'])) as Action['labels'];
  return labelsAround(t, labels, a.runId).labels;
}

/** What the owner signed for this action, for a helper that checks it again with its own keys (rule 25). */
export function authorityOf(r: Reader, a: Action): SignedAuthority | null {
  const [by, id = ''] = (a.authorisedBy ?? '').split(':', 2);
  if (by !== 'approval' && by !== 'grant') return null;
  const row = r
    .prepare(`SELECT body, key_id, signature FROM ${by === 'approval' ? 'approvals' : 'grants'} WHERE id = ?`)
    .get([id]);
  if (row === undefined || typeof row['body'] !== 'string') return null;
  return { kind: by, body: row['body'], keyId: String(row['key_id']), signature: String(row['signature']) };
}
