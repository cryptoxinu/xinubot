import type {
  ApprovalBody,
  ApprovalDecision,
  GrantBody,
  SeriesApprovalBody,
  SignedAuthority,
} from '@xinu/proto';
import { actionDigest, canonicalJson, parseSignedBody } from '@xinu/proto/signing';
import { actionContent } from '../engine/freeze.ts';
import { HEAD, epochOf, findRun, isActive, readAction } from '../engine/rows.ts';
import type { Action, ActionStates } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { idMaker } from '../ids.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { offerOf } from './approvals.ts';
import type { DecidedAction, DecisionPort } from '../gateway/ports.ts';
import { checkSigned } from './keys.ts';
import { bareSubject } from './readers.ts';
import { assertNewNonce, checkMinted, putGrant } from './minting.ts';
import type { StoredMandates } from './mandates/index.ts';
import { type Member, checkSeries, seriesOf } from './series.ts';
import { exactTarget } from './steps.ts';
import type { ApprovalOffer } from './types.ts';
import type { VaultUsePort } from '../vault/use/port.ts';
import { checkFields } from './verify.ts';

type Decide = Parameters<DecisionPort['decide']>[1];

export interface DecisionParts {
  clock: Clock;
  audit: AuditSink;
  states: () => ActionStates;
  newId: ReturnType<typeof idMaker>;
  mandates: Pick<StoredMandates, 'commit'>;
  vaultUse: () => VaultUsePort | null;
}

const mismatch = (why: string): never => {
  throw new XinuError('approval_mismatch', why);
};

/** Takes the owner's answer to one action (rules 14 and 15). Everything is checked before anything is written. */
export class Decisions implements DecisionPort {
  readonly #o: DecisionParts;

  constructor(o: DecisionParts) {
    this.#o = o;
  }

  decide(t: Tx, d: Decide): DecidedAction {
    const now = this.#o.clock.now();
    const a = waiting(t, d.actionId);
    const members = seriesOf(t, a.id);
    if (members.length > 0) return this.#series(t, a, members, d, now);
    const run = findRun(t, a.runId);
    if (d.decision === 'task' && (run === null || !isActive(run.state)))
      throw new XinuError('conflict', 'the task has ended, so nothing can be allowed for it');
    const offer = offerOf(t, a) ?? mismatch('nothing was offered for this action');
    const body = this.#check(t, a, offer, d, now);
    const grant = this.#grant(t, a, offer, d, now);
    if (body.decision !== 'never') this.#o.vaultUse()?.allowed(a, d.vaultWrap);
    if (body.decision === 'always') this.#fromNowOn(t, offer, d);
    else if (d.selection !== undefined) mismatch('this decision signs no sheet');

    const id = this.#o.newId('apr');
    t.prepare(
      `INSERT INTO approvals (id, action_id, decision, device_id, body, key_id, signature, expires_at, created_at, seq)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ${HEAD})`,
    ).run([
      ...[id, a.id, body.decision, d.deviceId, d.authority.body, d.authority.keyId, d.authority.signature],
      ...[body.expiresAt, now],
    ]);
    if (body.decision === 'never') {
      this.#remember(t, a, now);
      this.#o.states().refuse(t, a.id, 'never', null);
    } else {
      if (grant !== null) putGrant(t, this.#o.audit, grant.signed, grant.body, now);
      this.#o.states().approve(t, a.id, `approval:${id}`, null);
    }
    this.#settle(t, a, body.decision, d.deviceId, {
      ...{ approvalId: id, keyId: d.authority.keyId },
      ...(grant === null ? {} : { grantId: grant.body.grantId }),
      ...(offer.earlier.length === 0 ? {} : { despite: offer.earlier.map((e) => e.id) }),
    });
    const { undoUntil } = readAction(t, a.id);
    return { id: a.id, ...(undoUntil === undefined ? {} : { undoUntil }) };
  }

  /**
   * One yes to a list of sends (R-159). It is written down once and for each of them, and the first is let go. Each of the
   * others follows when the one before it stands, and is checked against this list again right before it goes.
   */
  #series(t: Tx, a: Action, members: readonly Member[], d: Decide, now: number): DecidedAction {
    if (members[0]?.actionId !== a.id) mismatch('a series begins with its first');
    if (d.decision !== 'once' || d.grant !== undefined || d.selection !== undefined)
      mismatch('a series is allowed once and as it is');
    let body: SeriesApprovalBody;
    try {
      body = parseSignedBody(d.authority.body, ['approval_series']);
    } catch {
      return mismatch('this is no approval of a series');
    }
    if (d.authority.kind !== 'approval') mismatch('this is no signed approval');
    checkSigned(t, d.authority, body, { onlyCloses: false });
    if (body.deviceId !== d.deviceId)
      throw new XinuError('bad_signature', 'another device signed this than the one that sent it');
    checkSeries(t, a, body, now);
    const shown = new Set<string>();
    for (const { actionId } of members) {
      const offer = offerOf(t, readAction(t, actionId)) ?? mismatch('nothing was offered for one of these');
      if (!offer.choices.includes('once')) mismatch('one of these cannot be allowed');
      for (const e of offer.earlier) shown.add(e.id);
    }
    const seen = [...new Set(body.despite ?? [])].sort();
    if (canonicalJson(seen) !== canonicalJson([...shown].sort()))
      mismatch('the earlier copies on the card have changed');
    assertNewNonce(t, 'approvals', d.authority.keyId, body.nonce);
    const id = this.#o.newId('apr');
    t.prepare(
      `INSERT INTO approvals (id, action_id, decision, device_id, body, key_id, signature, expires_at, created_at, seq)
       VALUES (?, ?, 'once', ?, ?, ?, ?, ?, ?, ${HEAD})`,
    ).run([
      ...[id, a.id, d.deviceId, d.authority.body, d.authority.keyId, d.authority.signature],
      ...[body.expiresAt, now],
    ]);
    t.prepare('UPDATE send_series SET approval_id = ? WHERE series_id = ?').run([id, body.seriesId]);
    this.#o.states().approve(t, a.id, `approval:${id}`, null);
    this.#settle(t, a, 'once', d.deviceId, {
      ...{ approvalId: id, keyId: d.authority.keyId, series: members.map((m) => m.actionId) },
      ...(seen.length === 0 ? {} : { despite: seen }),
    });
    const { undoUntil } = readAction(t, a.id);
    return { id: a.id, ...(undoUntil === undefined ? {} : { undoUntil }) };
  }

  deny(t: Tx, d: { deviceId: string; actionId: string }): DecidedAction {
    const now = this.#o.clock.now();
    const a = waiting(t, d.actionId);
    const id = this.#o.newId('apr');
    t.prepare(
      `INSERT INTO approvals (id, action_id, decision, device_id, expires_at, created_at, seq)
       VALUES (?, ?, 'deny', ?, ?, ?, ${HEAD})`,
    ).run([id, a.id, d.deviceId, a.expiresAt, now]);
    this.#o.states().refuse(t, a.id, 'denied', null);
    this.#settle(t, a, 'deny', d.deviceId, { approvalId: id });
    return { id: a.id };
  }

  #check(t: Tx, a: Action, offer: ApprovalOffer, d: Decide, now: number): ApprovalBody {
    let body: ApprovalBody;
    try {
      body = parseSignedBody(d.authority.body, ['approval']);
    } catch {
      return mismatch('this is no signed approval');
    }
    if (d.authority.kind !== 'approval') mismatch('this is no signed approval');
    checkSigned(t, d.authority, body, { onlyCloses: body.decision === 'never' });
    if (body.deviceId !== d.deviceId)
      throw new XinuError('bad_signature', 'another device signed this than the one that sent it');
    checkFields(a, body, now);
    if (a.epoch !== epochOf(t)) throw new XinuError('stale_epoch', 'the data was restored since');
    if (a.expiresAt <= now) throw new XinuError('approval_expired', 'the action has expired');
    if (actionDigest(actionContent(a)) !== a.digest) mismatch('the action was changed');
    if (body.decision !== d.decision) mismatch('another decision was signed');
    if (!offer.choices.includes(body.decision)) mismatch('this was not among the choices');
    const seen = [...new Set(body.despite ?? [])].sort();
    const shown = offer.earlier.map((e) => e.id).sort();
    if (canonicalJson(seen) !== canonicalJson(shown)) mismatch('the earlier copies on the card have changed');
    assertNewNonce(t, 'approvals', d.authority.keyId, body.nonce);
    return body;
  }

  /** `always` is one gesture for this act and for the sheet of its work with one term more (L42, rule 23). */
  #fromNowOn(t: Tx, offer: ApprovalOffer, d: Decide): void {
    const { selection, authority, deviceId } = d;
    if (selection === undefined) return mismatch('the sheet is missing');
    if (offer.selection?.pendingId !== selection.pendingId) mismatch('another sheet was shown');
    this.#o.mandates.commit(t, selection, deviceId, { keyId: authority.keyId });
  }

  /** For `task`, the grant that was signed with it (R-106). */
  #grant(
    t: Tx,
    a: Action,
    offer: ApprovalOffer,
    d: Decide,
    now: number,
  ): { signed: SignedAuthority; body: GrantBody } | null {
    const { decision, grant: signed } = d;
    if (decision !== 'task') return signed === undefined ? null : mismatch('this decision makes no grant');
    if (signed === undefined || offer.grant === undefined) return mismatch('the grant is missing');
    if (signed.keyId !== d.authority.keyId) return mismatch('the grant was signed with another key');
    const minted: GrantBody = { ...offer.grant, scope: 'task', runId: a.runId };
    const switches = {
      tainted: offer.covers.includes('tainted'),
      disclosure: offer.covers.includes('disclosure'),
    };
    return { signed, body: checkMinted(t, signed, { minted, switches, deviceId: d.deviceId, now }) };
  }

  /** "Never": this bot does not do this to this subject again, or to this exact target when it has no subject. */
  #remember(t: Tx, a: Action, now: number): void {
    const subject = a.facts.subject === null ? exactTarget(a.target) : bareSubject(a.facts.subject);
    t.prepare(
      `INSERT INTO denials (id, tool, operation, subject, bot, reason, created_at) VALUES (?, ?, ?, ?, ?, 'never', ?)`,
    ).run([a.id, a.tool, a.operation, canonicalJson({ ...subject }), a.bot, now]);
  }

  #settle(
    t: Tx,
    a: Action,
    decision: ApprovalDecision,
    deviceId: string,
    more: Record<string, string | string[]>,
  ): void {
    this.#o.audit.append(t, {
      kind: 'approval',
      body: { actionId: a.id, runId: a.runId, digest: a.digest, decision, deviceId, ...more },
    });
    const cards = t
      .prepare("SELECT id FROM cards WHERE action_id = ? AND kind = 'approval' AND state = 'open'")
      .all([a.id]);
    for (const c of cards) t.updateCard(String(c['id']), { state: 'resolved', resolvedBy: deviceId });
    const run = t.prepare('SELECT thread_id FROM runs WHERE id = ?').get([a.runId]);
    t.append({
      type: 'approval.resolved',
      ...(run === undefined ? {} : { threadId: String(run['thread_id']) }),
      payload: { actionId: a.id, decision, deviceId },
    });
  }
}

/** The action while it waits for an answer. The first decision stands, and a later one is told so. */
function waiting(t: Tx, actionId: string): Action {
  const a = readAction(t, actionId);
  if (a.state === 'proposed') return a;
  if (a.state === 'expired') throw new XinuError('approval_expired', 'the action has expired');
  if (a.state === 'superseded')
    throw new XinuError('superseded', 'the action was replaced', { reason: a.stateReason ?? '' });
  throw new XinuError('conflict', 'the action has its answer', { state: a.state });
}
