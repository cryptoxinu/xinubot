import type { ErrorCode, Labels, SignedAuthority } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { withDeadline } from '../clock.ts';
import { destinationOf, keysFor } from '../engine/send-keys.ts';
import { sentByEngine } from '../engine/registry.ts';
import { readAction } from '../engine/rows.ts';
import { shownTo } from '../engine/usage.ts';
import { ownerZone } from '../engine/zone.ts';
import type { DesktopCommit } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Approvals } from './approvals.ts';
import { type Case, type SendKeys, caseOf, findAccount, handleOf, sendTargetOf } from './case.ts';
import { noteLimit } from './flood.ts';
import { ADDRESS_REFUSALS, countOutward } from './composed.ts';
import { takesPrivate } from './disclosure.ts';
import { ERRAND_REFUSAL } from './errand.ts';
import { effectWords } from './item-words.ts';
import { type Judged, blockedBy, isAtLinkLimit, judge, shownText } from './judge.ts';
import { joinLabels, labelsAround } from './labels.ts';
import type { OrderAsked, ReadOrder } from './order-reader.ts';
import { mayBeOrdered } from './ordered-share.ts';
import {
  type Asking,
  type Letter,
  type ReadSet,
  NOBODY,
  NOT,
  WHICH,
  answerOf,
  deletes,
  isAnswered,
  isByMandate,
  isOfSet,
  noteOf,
  peopleOf,
  provenSaid,
  wasAskedWhich,
  whichWords,
  WHICH_ASKER,
  placeOf,
  refusedSince,
} from './owner-order.ts';
import { MOST_SAID, type Said, botSaidBefore, ownerSaid, routineOf, saidWhileClosed } from './owner-said.ts';
import type { OwnerAsked, OwnerRead, ReadOwner } from './owner-reader.ts';
import { amountText } from '../trackers/values.ts';
import { Whom, groupOf } from './whom.ts';
import { WORK, isTooEarly, workRefusal } from './asks.ts';
import { repliedToRule, workRules } from './registries.ts';
import { type Fired, hardRefusal, hardRules, opensOnOrder } from './steps.ts';
import type {
  ApprovalOffer,
  ApprovalOutcome,
  Decision,
  LabelStore,
  OrderAnswer,
  OrderRead,
  OwnerOrder,
  OwnOrder,
  Policy,
  ProposedAction,
  StoreAccess,
} from './types.ts';
import { readGroups } from './mandates/groups.ts';
import { mcpServer } from './settings.ts';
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
  /** The same for what they said in their open app. */
  readOwner: () => ReadOwner | null;
}

const MOST_ORDERS = 200;
/** Acts that one order can be for: the same words, the same kind of act, the same account and the same site. */
const kindOf = (q: OwnerAsked, account: string | null): string => {
  const newest = q.said.findLast((m) => m.isHere)?.id ?? '';
  // A site has no others of its kind, so what was read for one says nothing about the next.
  const site = q.place?.others.length === 0 ? q.place.name : '';
  return [newest, q.tool, q.operation, account ?? '', site].join('\n');
};
const letterOf = ({ tool, target, payload }: ProposedAction, { notes = [] }: OwnOrder): Letter => {
  const text = shownText(payload);
  if (mcpServer(tool) !== null) return noteOf(target, text, notes);
  const { subject, attachments = [] } = target;
  return {
    text: text === null ? null : `${typeof subject === 'string' ? subject : ''}\n${text}`,
    rest: canonicalJson(attachments),
  };
};

/** One function answers for every action of every bot (rule 1). What it cannot judge, it blocks. */
export class StoredPolicy implements Policy, OwnerOrder {
  readonly #o: PolicyParts;
  /** What was read of the orders of late. After a start each is read again. */
  readonly #orders = new Map<string, NonNullable<OwnerRead>>();
  /** The same of orders that are for many acts. */
  readonly #sets = new Map<string, ReadSet>();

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
      const sheet = await this.#sheetOf(prepared.p, prepared.keys);
      const { p: asked, isOpen } =
        sheet === null
          ? await this.#asOrdered(prepared.p, prepared.keys)
          : { p: prepared.p, isOpen: undefined };
      return store().tx((t) => {
        const judged = this.#judge(t, asked, prepared.keys, { isOpen, sheet });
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

  /** With what a model has read of an order, where one could answer all that asks. One reader is asked, never both. */
  async #asOrdered(
    p: ProposedAction,
    keys: SendKeys | null,
  ): Promise<{ p: ProposedAction; isOpen?: boolean }> {
    const own = await this.#ownOf(p, keys, 'where it asks');
    if (own === 'which') return { p, isOpen: true };
    if (own !== 'not proved') return { p: own === null || own === 'not' ? p : { ...p, own } };
    const order = await this.#orderOf(p, keys);
    return { p: order === null ? p : { ...p, order } };
  }

  /**
   * The hard blocks that the owner is asked about in place of a refusal: they have ordered such an act, or nobody could say
   * (R-711). Their order brings the sheet and never the act. Null: there are none, or they block.
   */
  async #sheetOf(p: ProposedAction, keys: SendKeys | null): Promise<Fired[] | null> {
    const found = this.#o.store().tx((t) => {
      const c = this.#caseOf(t, p, keys);
      const rules = hardRules(c, this.#o.dataRoot);
      if (!opensOnOrder(c, rules) || c.isLeftBehind || c.run.mandate !== undefined) return null;
      const said = (ownerSaid(t, c.run, c.now) ?? []).slice(-MOST_SAID);
      return said.some((m) => m.isHere) ? { rules, question: this.#questionFor(t, c, said, []) } : null;
    });
    if (found === null) return null;
    const { rules, question } = found;
    const read = this.#o.readOwner();
    if (read === null) return rules;
    try {
      const own = await this.#readOnce(read, question, p, keys);
      if (own === null || own === 'which') return rules;
      const isOrdered = own !== 'not' && question.said.some((m) => m.isHere && m.id === own.message);
      return isOrdered ? rules : null;
    } catch (e) {
      this.#o.log.error('policy.read_owner', e, { run: p.runId, tool: p.tool });
      return rules;
    }
  }

  /** The port `ownerOrder` (R-708). */
  async of(given: ProposedAction): Promise<OrderAnswer> {
    const { clock, log, store } = this.#o;
    try {
      const late = (): Error => new XinuError('timeout', 'the order was not read in time');
      const { p, keys } = await withDeadline(clock, EVALUATE_MS, this.#prepare(copyOf(given)), late);
      const own = await this.#ownOf(p, keys, 'always');
      if (own === null || own === 'not proved') return NOBODY;
      return typeof own === 'string'
        ? NOT
        : store().tx((t) => answerOf(this.#caseOf(t, { ...p, own }, keys)));
    } catch (e) {
      log.error('policy.owner_order', e, { run: String(given.runId), tool: String(given.tool) });
      return NOBODY;
    }
  }

  /**
   * What the owner has ordered in their open app (R-703). `not proved`: these are no such words, so everything is as it was
   * without them. Null: nobody could say, and then they are asked.
   */
  async #ownOf(
    p: ProposedAction,
    keys: SendKeys | null,
    when: 'always' | 'where it asks',
  ): Promise<OwnerRead | 'not proved'> {
    const read = this.#o.readOwner();
    if (read === null) return 'not proved';
    try {
      const { question, own } = this.#o.store().tx((t) => {
        const asked = this.#ownQuestionOf(t, p, keys, when);
        return { question: asked, own: typeof asked === 'string' ? null : this.#ofSet(t, p, keys, asked) };
      });
      if (typeof question === 'string') return question;
      return own ?? (await this.#readOnce(read, question, p, keys));
    } catch (e) {
      this.#o.log.error('policy.read_owner', e, { run: p.runId, tool: p.tool });
      return null;
    }
  }

  /**
   * What was read for this very act is kept. An order that is itself for many ("write to each of them") is read once, and
   * code has held this act against it (`#ofSet`); every other act, be it only by another text, is read by itself.
   */
  async #readOnce(
    read: ReadOwner,
    q: OwnerAsked,
    p: ProposedAction,
    keys: SendKeys | null,
  ): Promise<OwnerRead> {
    const kind = kindOf(q, p.account);
    const thisOne = [kind, q.refusedId ?? '', canonicalJson(p.target), sha256Hex(p.payload)].join('\n');
    const had = this.#orders.get(thisOne);
    if (had !== undefined) return had;
    const own = await read(q);
    if (own === null) return null;
    if (this.#orders.size >= MOST_ORDERS) this.#orders.clear();
    this.#orders.set(thisOne, own);
    if (typeof own === 'string' || own.isSet !== true) return own;
    // What code turns away, as it goes to somebody else, is no letter of the order, and nothing in it counts for the next.
    const { answer } = this.#o.store().tx((t) => answerOf(this.#caseOf(t, { ...p, own }, keys)));
    if (answer !== 'ordered') return own;
    if (this.#sets.size >= MOST_ORDERS) this.#sets.clear();
    this.#sets.set(kind, { own, letters: [...(this.#sets.get(kind)?.letters ?? []), letterOf(p, own)] });
    return own;
  }
  /** The order for many such acts that has been read, where this act is one of them. */
  #ofSet(t: Tx, p: ProposedAction, keys: SendKeys | null, q: OwnerAsked): OwnOrder | null {
    const set = this.#sets.get(kindOf(q, p.account));
    if (set === undefined || q.refusedId !== undefined) return null;
    return isOfSet(this.#caseOf(t, { ...p, own: set.own }, keys), set, letterOf(p, set.own)) ? set.own : null;
  }

  #ownQuestionOf(
    t: Tx,
    p: ProposedAction,
    keys: SendKeys | null,
    when: 'always' | 'where it asks',
  ): OwnerAsked | 'not proved' | 'not' {
    const { dataRoot } = this.#o;
    const c = this.#caseOf(t, p, keys);
    const said = provenSaid(c);
    if (said === null) return 'not proved';
    const { decision, log } = judge(c, { dataRoot, grant: undefined });
    const asking = log.filter((l) => l.answer === 'ask');
    if (decision.answer === 'block' && !isAtLinkLimit(decision)) return 'not';
    if (!asking.every((x) => isAnswered(c, x))) return 'not';
    if (when === 'where it asks') {
      if (decision.answer === 'allow' && !isByMandate(c, decision)) return 'not';
      if (judge(c, { dataRoot, grant: undefined, asIfInSession: true }).decision.answer !== 'allow')
        return 'not';
    }
    return this.#questionFor(t, c, said, asking);
  }
  #questionFor(t: Tx, c: Case, said: readonly Said[], asking: readonly Asking[]): OwnerAsked {
    const { a: p } = c;
    const { id: runId, bot, space, threadId } = c.run;
    const { kept, pays, installs, tells, figures = [] } = p;
    const newest = said.findLast((m) => m.isHere)?.id ?? '';
    const people = peopleOf(c);
    const whom = people.length === 0 ? null : new Whom(c);
    const place = placeOf(c);
    const [refused, ...before] = refusedSince(c, newest);
    const isThere = new Set((p.threadPeople ?? []).map(handleOf));
    const group = groupOf(c)?.name ?? null;
    const routine = routineOf(t, c.run);
    return {
      ...{ of: { runId, bot, space, threadId }, stepId: p.stepId, labels: c.a.labels, said },
      ...{ whileClosed: saidWhileClosed(t, c.run, c.now), botSaid: botSaidBefore(t, newest)?.text ?? null },
      ...{ now: c.now, zone: ownerZone(t) },
      ...{ tool: p.tool, operation: p.operation, target: p.target, deletes: deletes(asking) },
      people: people.map((address) => ({
        ...{ address, name: whom?.nameOf(address) ?? null },
        ...(isThere.has(address) ? { isThere: true as const } : {}),
      })),
      ...(group === null ? {} : { group }),
      ...(routine === null ? {} : { routine }),
      ...(kept === undefined ? {} : { signsInAt: kept.at }),
      ...(installs === undefined ? {} : { installs }),
      ...(place === null ? {} : { place }),
      ...(mcpServer(p.tool) === null ? {} : { isOnServer: true as const }),
      ...(tells === undefined ? {} : { tells }),
      ...(figures.length === 0 ? {} : { figures }),
      ...(refused === undefined
        ? {}
        : { refusedId: refused.id, refused: [refused, ...before].map((x) => x.target) }),
      ...(pays === undefined
        ? {}
        : { pays: { names: pays.names, sum: amountText(BigInt(pays.minor), pays.currency) } }),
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
    const { dataRoot } = this.#o;
    const c = this.#caseOf(t, p, keys);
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

  /** `isOpen`: the owner said yes to something, and nobody can say whether they mean this. */
  #judge(
    t: Tx,
    p: ProposedAction,
    keys: SendKeys | null,
    { isOpen = false, sheet }: { isOpen: boolean | undefined; sheet: Fired[] | null },
  ): Judged {
    const { dataRoot } = this.#o;
    const c = this.#caseOf(t, p, keys);
    const judged = judge(c, { dataRoot, grant: undefined, ...(sheet === null ? {} : { sheet }) });
    if (judged.decision.answer === 'allow') countOutward(c, judged.outward);
    if (judged.decision.answer !== 'ask') return judged;
    if (isOpen && !wasAskedWhich(c)) {
      const asked = blockedBy({ step: 7, ruleId: WHICH }, judged.outward);
      return { ...asked, decision: { ...asked.decision, which: 'asker' } };
    }
    if (p.own === undefined) return judged;
    // Two people of that name: one question in the chat says which, and only then a card would.
    const order = answerOf(c);
    if (order.answer !== 'not' || order.which === undefined || wasAskedWhich(c)) return judged;
    const asked = blockedBy({ step: 7, ruleId: WHICH }, judged.outward);
    return { ...asked, decision: { ...asked.decision, which: order.which } };
  }
  #caseOf(t: Tx, p: ProposedAction, keys: SendKeys | null): Case {
    return caseOf(t, p, this.#o.clock.now(), this.#labelsOf(t, p), keys);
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
    if (d.which !== undefined) return d.which === 'asker' ? WHICH_ASKER : whichWords(d.which);
    const hard = d.answer === 'block' ? hardRefusal(d.rules) : null;
    if (hard !== null) return hard;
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
