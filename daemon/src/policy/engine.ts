import type { ErrorCode, Labels, SignedAuthority } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { withDeadline } from '../clock.ts';
import { destinationOf, keysFor } from '../engine/send-keys.ts';
import { sentByEngine } from '../engine/registry.ts';
import { readAction, readRun } from '../engine/rows.ts';
import { shownTo } from '../engine/usage.ts';
import type { DesktopCommit } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Approvals } from './approvals.ts';
import { type SendKeys, caseOf, findAccount, handleOf, sendTargetOf } from './case.ts';
import { noteLimit } from './flood.ts';
import { ADDRESS_REFUSALS, countOutward } from './composed.ts';
import { takesPrivate } from './disclosure.ts';
import { ERRAND_REFUSAL } from './errand.ts';
import { effectWords } from './item-words.ts';
import { type Judged, blockedBy, judge, shownText } from './judge.ts';
import { joinLabels, labelsAround } from './labels.ts';
import type { OrderAsked, ReadOrder } from './order-reader.ts';
import { mayBeOrdered } from './ordered-share.ts';
import { deletes, peopleOf, provenSaid } from './session-order.ts';
import type { ReadSession, SessionAsked } from './session-reader.ts';
import { CLOSED, CLOSED_REFUSAL, holdClosed } from './closed-app.ts';
import { WORK, isTooEarly, workRefusal } from './asks.ts';
import { repliedToRule, workRules } from './registries.ts';
import type {
  ApprovalOffer,
  ApprovalOutcome,
  Decision,
  LabelStore,
  OrderRead,
  SessionOrder,
  Policy,
  ProposedAction,
  StoreAccess,
} from './types.ts';
import { readGroups } from './mandates/groups.ts';
import { readAccess } from './store-access.ts';
import { record } from './trace.ts';
import { type Verify, authorityOf } from './verify.ts';

/** What is read for a judgement and takes longer is a block. The question about an order has a time of its own. */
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
  /** Says which words of the owner order an act. Null: there is no model to ask. */
  readOrder: () => ReadOrder | null;
  readSession: () => ReadSession | null;
}

const MOST_ORDERS = 200;

/** One function answers for every action of every bot (rule 1). What it cannot judge, it blocks. */
export class StoredPolicy implements Policy {
  readonly #o: PolicyParts;
  /** What was read of the orders of late. After a start each is read again. */
  readonly #orders = new Map<string, SessionOrder>();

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
      const asked = await this.#asOrdered(prepared.p, prepared.keys);
      return store().tx((t) => {
        const judged = this.#kept(t, asked, prepared.keys);
        record(t, this.#o, asked, judged);
        if (judged.limited !== null) noteLimit(t, p.runId, judged.limited);
        return judged.decision;
      });
    } catch (e) {
      log.error('policy.evaluate', e, { run: String(given.runId), tool: String(given.tool) });
      const blocked = blockedBy({ step: 1, ruleId: 'hard.error' });
      try {
        store().tx((t) => record(t, this.#o, given, blocked));
      } catch (failure) {
        log.error('policy.record', failure);
      }
      return blocked.decision;
    }
  }

  /** What must be read before the transaction. The send keys are those by which the engine will store the action. */
  async #prepare(given: ProposedAction): Promise<{ p: ProposedAction; keys: SendKeys | null }> {
    const store = this.#o.store();
    const [access] = await Promise.all([
      readAccess(this.#o, given),
      readGroups({ ...this.#o, store }, given),
    ]);
    const p = access === undefined ? given : { ...given, store: access };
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

  /** What a closed app stops is kept for the owner. Where that fails they are asked on a card, so nothing is lost. */
  #kept(t: Tx, p: ProposedAction, keys: SendKeys | null): Judged {
    const judged = this.#judge(t, p, keys);
    if (!judged.decision.rules.some((r) => r.ruleId === CLOSED)) return judged;
    try {
      t.savepoint(() => {
        holdClosed(t, readRun(t, p.runId));
      });
      return judged;
    } catch (e) {
      this.#o.log.error('policy.keep_closed', e, { run: p.runId, tool: p.tool });
      return this.#judge(t, p, keys, { isUnkept: true });
    }
  }

  /** With what a model has read of an order, where one could answer all that asks. One reader is asked, never both. */
  async #asOrdered(p: ProposedAction, keys: SendKeys | null): Promise<ProposedAction> {
    const session = await this.#sessionOrderOf(p, keys);
    if (session !== null) return session.own === null ? p : { ...p, own: session.own };
    const order = await this.#orderOf(p, keys);
    return order === null ? p : { ...p, order };
  }

  /** What the owner has ordered in their open app (R-703). `own: null`: nobody could say, and then they are asked. */
  async #sessionOrderOf(
    p: ProposedAction,
    keys: SendKeys | null,
  ): Promise<{ own: SessionOrder | null } | null> {
    const read = this.#o.readSession();
    if (read === null) return null;
    try {
      const question = this.#o.store().tx((t) => this.#sessionQuestionOf(t, p, keys));
      return question === null ? null : { own: await this.#readOnce(read, question, p) };
    } catch (e) {
      this.#o.log.error('policy.read_session', e, { run: p.runId, tool: p.tool });
      return { own: null };
    }
  }

  /**
   * An order is read once for each kind of act in its work, however many such acts follow: the code holds each of them
   * against what was read. A deletion in work that holds words of others is read each time, since only its reader
   * sees whether it is the thing that the owner meant.
   */
  async #readOnce(read: ReadSession, q: SessionAsked, p: ProposedAction): Promise<SessionOrder | null> {
    const newest = q.said.findLast((m) => m.isHere)?.id ?? '';
    const isEach = q.deletes && q.labels.untrusted;
    const kind = [newest, p.tool, p.operation, ...(isEach ? [canonicalJson(p.target)] : [])].join('\n');
    const had = this.#orders.get(kind);
    if (had !== undefined) return had;
    const own = await read(q);
    if (this.#orders.size >= MOST_ORDERS) this.#orders.clear();
    if (own !== null) this.#orders.set(kind, own);
    return own;
  }
  #sessionQuestionOf(t: Tx, p: ProposedAction, keys: SendKeys | null): SessionAsked | null {
    const { clock, dataRoot } = this.#o;
    const c = caseOf(t, p, clock.now(), this.#labelsOf(t, p), keys);
    const said = provenSaid(c);
    if (said === null) return null;
    const { decision } = judge(c, { dataRoot, grant: undefined });
    if (decision.answer !== 'ask') return null;
    if (judge(c, { dataRoot, grant: undefined, asIfInSession: true }).decision.answer !== 'allow')
      return null;
    const { id: runId, bot, space, threadId } = c.run;
    return {
      ...{ of: { runId, bot, space, threadId }, stepId: p.stepId, labels: c.a.labels, said },
      ...{ tool: p.tool, operation: p.operation, people: peopleOf(c), target: p.target },
      ...{ deletes: deletes(decision.rules) },
      text: shownText(p.payload) ?? '',
    };
  }

  /**
   * Which words of the owner order this, as a model reads them. It is asked only where such an order is all that is missing
   * and its words can be there at all. No answer, in time or at all, leaves the question to the owner.
   */
  async #orderOf(p: ProposedAction, keys: SendKeys | null): Promise<OrderRead | null> {
    const read = this.#o.readOrder();
    if (read === null) return null;
    const question = this.#o.store().tx((t) => this.#questionOf(t, p, keys));
    if (question === null) return null;
    try {
      return await read(question);
    } catch (e) {
      this.#o.log.error('policy.read_order', e, { run: p.runId, tool: p.tool });
      return null;
    }
  }
  #questionOf(t: Tx, p: ProposedAction, keys: SendKeys | null): OrderAsked | null {
    const { clock, dataRoot } = this.#o;
    const c = caseOf(t, p, clock.now(), this.#labelsOf(t, p), keys);
    if (!takesPrivate(c)) return null;
    const found = mayBeOrdered(c);
    if (found === null || judge(c, { dataRoot, grant: undefined }).decision.answer !== 'ask') return null;
    if (judge(c, { dataRoot, grant: undefined, asIfOrdered: true }).decision.answer !== 'allow') return null;
    const { id: runId, bot, space, threadId } = c.run;
    return {
      ...{ of: { runId, bot, space, threadId }, stepId: p.stepId, labels: c.a.labels },
      ...{ ...found, tool: p.tool, operation: p.operation },
    };
  }

  #judge(t: Tx, p: ProposedAction, keys: SendKeys | null, o: { isUnkept?: true } = {}): Judged {
    const { clock, dataRoot } = this.#o;
    const c = caseOf(t, p, clock.now(), this.#labelsOf(t, p), keys);
    const judged = judge(c, { dataRoot, grant: undefined, ...o });
    if (judged.decision.answer === 'allow') countOutward(c, judged.outward);
    return judged;
  }

  /** A card of the owner sends what its draft holds, and nothing that the chat around it has read (L13b). */
  #labelsOf(t: Tx, p: ProposedAction): Labels {
    if (p.labels !== undefined && sentByEngine(p)) return joinLabels(p.labels);
    const around = labelsAround(t, this.#o.labels(), p.runId).labels;
    return p.labels === undefined ? around : joinLabels(p.labels, around);
  }

  requestApproval(p: ProposedAction): Promise<ApprovalOutcome> {
    return this.#o.approvals.request(p.actionId);
  }

  offer(t: Tx, actionId: string): ApprovalOffer {
    return this.#o.approvals.offer(t, actionId);
  }

  verifyAndConsume(t: Tx, actionId: string, fresh?: StoreAccess): void {
    this.#o.verify(t, actionId, fresh);
  }

  refusalCode(d: Decision): ErrorCode {
    const has = (id: string): boolean => d.rules.some((r) => r.ruleId === id);
    if (addressText(d) !== null) return 'use_search';
    if (has('setting.local_only')) return 'provider_not_allowed';
    if (d.rules.some((r) => isTooEarly(r.ruleId))) return 'conflict';
    if (has('dup.unresolved')) return 'duplicate_unresolved';
    return has('account.paused') ? 'paused' : 'policy_blocked';
  }

  refusalText(d: Decision): string | null {
    if (d.rules.some((r) => r.ruleId === CLOSED)) return CLOSED_REFUSAL;
    const work = d.rules.find((r) => r.ruleId.startsWith(WORK))?.ruleId;
    if (work === undefined || d.answer !== 'block')
      return d.rules.some((r) => r.ruleId === 'errand.refused') ? ERRAND_REFUSAL : addressText(d);
    const said = this.#o.store().readTx((r) => workRules()?.wordsOf(r, work)) ?? null;
    return workRefusal(said);
  }

  authority(actionId: string): SignedAuthority | null {
    return this.#o.store().readTx((r) => authorityOf(r, readAction(r, actionId)));
  }

  askedMost(since: number, deviceId: string): ReturnType<Policy['askedMost']> {
    const asked = "json_extract(a.offer, '$.asked.rule')";
    const seen = shownTo(deviceId);
    const from = `FROM actions a JOIN runs r ON r.id = a.run_id
      WHERE json_extract(a.offer, '$.asked.at') >= ? AND ${seen.where}`;
    return this.#o.store().readTx((r) => {
      const row = r
        .prepare(
          `SELECT ${asked} AS rule_id, count(*) AS n ${from} GROUP BY rule_id ORDER BY n DESC, rule_id LIMIT 1`,
        )
        .get([since, ...seen.params]);
      if (row === undefined) return null;
      const ruleId = String(row['rule_id']);
      const most = r
        .prepare(
          `SELECT a.bot, a.tool, a.operation ${from} AND ${asked} = ? GROUP BY a.bot, a.tool, a.operation
           ORDER BY count(*) DESC, a.bot, a.tool, a.operation LIMIT 1`,
        )
        .get([since, ...seen.params, ruleId]);
      const words = effectWords(`${String(most?.['tool'])}.${String(most?.['operation'])}`);
      return { ruleId, count: Number(row['n']), bot: String(most?.['bot']), words };
    });
  }
}

const addressText = (d: Decision): string | null =>
  d.rules.map((r) => ADDRESS_REFUSALS[r.ruleId]).find((x) => x !== undefined) ?? null;

/** What the caller says of the run, of who has access, of who gets it and of an order is left out: the policy reads each itself. */
function copyOf(p: ProposedAction): ProposedAction {
  const { payload, ...rest } = p;
  if (!(payload instanceof Uint8Array)) throw new XinuError('invalid_argument', 'an action has a payload');
  delete rest.run;
  delete rest.store;
  delete rest.audience;
  delete rest.order;
  delete rest.own;
  return { ...structuredClone(rest), payload: Uint8Array.from(payload) };
}
