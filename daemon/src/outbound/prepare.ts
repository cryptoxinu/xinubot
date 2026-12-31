import { randomUUID } from 'node:crypto';
import type {
  CanSend,
  ErrorCode,
  Json,
  JsonObject,
  PrepareAnswer,
  PrepareRequest,
  PreparedPart,
  SendTarget,
} from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { withDeadline } from '../clock.ts';
import { mustBeLooked } from '../connectors/x/looked.ts';
import { actionContent } from '../engine/freeze.ts';
import { type Reader, epochOf, isBlanked, meta, readAction } from '../engine/rows.ts';
import { keysFor, keysUnder } from '../engine/send-keys.ts';
import type { Effects, Frozen } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import { visibleCard } from '../gateway/routes/cards.ts';
import type { idMaker } from '../ids.ts';
import type { Logger } from '../log.ts';
import { offerOf } from '../policy/approvals.ts';
import { sameJson } from '../policy/case.ts';
import { putSeries, seriesOf } from '../policy/series.ts';
import { type Policy, type ProposedAction, storedFacts } from '../policy/types.ts';
import type { CallContext, Clock } from '../ports.ts';
import type { RouteHandler, RouteInput } from '../routes.ts';
import type { Store, Tx } from '../store/index.ts';
import { flagsOf, restoredWords, warned, wholeText } from '../voices/card.ts';
import { type Drafts, isReviewWarning } from '../voices/drafts.ts';
import { type VoicesPort, targetBuilder } from '../voices/ports.ts';
import { retarget } from '../voices/retarget.ts';
import { isAsStated } from '../voices/stated.ts';
import type { Draft } from '../voices/types.ts';
import { without } from '../voices/without.ts';
import { accountRow, bytesIn } from './effect.ts';
import { factsOf } from './facts.ts';
import { refusalOf, waysOf } from './senders.ts';
import { type Part, after, partsOf } from './series.ts';

/** From prepare on, however long the owner looks at it (contracts, section 11). */
const EXPIRES_MS = 60 * 60_000;
/** For each thing that is asked outside before the answer. */
const READ_MS = 10_000;

export interface PrepareParts {
  store: () => Store;
  clock: Clock;
  log: Logger;
  drafts: () => Drafts;
  voices: () => Pick<VoicesPort, 'edit' | 'look'>;
  policy: () => Pick<Policy, 'evaluate' | 'offer' | 'refusalCode' | 'refusalText'>;
  effects: () => Pick<Effects, 'freeze' | 'insert'>;
  newId: ReturnType<typeof idMaker>;
}

type Account = ReturnType<typeof accountRow>;
/** The draft as it was when the outside was first asked, and all that may not have moved since (R-128). */
interface Noted {
  d: Draft;
  account: Account;
  epoch: number;
}
interface Refusal {
  code: ErrorCode;
  message: string;
  details?: JsonObject;
}
/** What came of asking outside. Of a refusal and of a change there only the owner's words are kept. */
type Prepared = { noted: Noted; signature?: string } & (
  | { frozen: Frozen[]; waits?: CanSend }
  | { refused: Refusal; canSend?: CanSend }
  /** Who gets it, from whom it goes, or the signature block, is not what the card says any more. */
  | { live: SendTarget }
);
/** Kept for a repeat: no word of the message is in it. */
type Kept = { draftId: string; actionId: string } | { draftId: string; refused: Refusal };
const MOVED: Refusal = { code: 'conflict', message: 'the draft has changed since' };

/** As many as one yes can name (`SeriesApprovalBody.members`). */
const MOST_PARTS = 25;
const TOO_MANY: Refusal = {
  code: 'too_large',
  message: `one series is at most ${MOST_PARTS} posts, so make two of it`,
};
const TWICE: Refusal = {
  code: 'invalid_argument',
  message: 'two parts of this say exactly the same, so change one or take it out',
};
/** Of a series each has an intent of its own, so that none of them counts as a copy of another. */
const memberIntent = (d: Draft, n: number): string => (n === 0 ? d.intentId : `${d.intentId}:post:${n}`);
/** Throws while something like it is on its way or may stand there (`Sender.mayGo`). */
function mustBeFree(r: Reader, account: Account, d: Draft, parts: readonly Part[]): void {
  const ways = waysOf(account.kind);
  if (ways?.mayGo === undefined) return;
  for (const [n, { target, text }] of parts.entries()) {
    const { textDigest } = keysUnder(
      meta(r, 'digest_key') ?? '',
      target,
      new TextDecoder().decode(bytesIn(text, d)),
    );
    ways.mayGo(r, { account: account.id, target, intentId: memberIntent(d, n), textDigest, actionId: null });
  }
}

/** Whether the owner lets something leave there now. Null where they have no switch for it. */
function mayLeaveNow(r: Reader, { id, kind }: Account): boolean | null {
  const ways = waysOf(kind);
  if (ways?.mayLeave === undefined) return null;
  try {
    ways.mayLeave(r, { account: id });
    return true;
  } catch {
    return false;
  }
}

const refusal = ({ code, message, details }: XinuError): Refusal => ({
  ...{ code, message },
  ...(details === undefined ? {} : { details }),
});

/**
 * "Send", before the owner signs (rule 25): everything slow is asked with no transaction open, and one transaction then
 * keeps it all, or nothing when something has moved meanwhile.
 */
export function prepareRoute(o: PrepareParts): RouteHandler<RouteInput<PrepareRequest>, Kept> {
  const { clock } = o;
  const read = <T>(what: string, work: () => Promise<T>): Promise<T> =>
    withDeadline(
      ...([clock, READ_MS, Promise.try(work)] as const),
      () => new XinuError('timeout', `${what} did not answer in time`),
    );

  function note(r: Reader, id: string, rev: number, c?: CallContext): Noted {
    const d = o.drafts().read(r, id);
    // A draft of a chat that is private to another device is none here.
    if (c !== undefined) visibleCard(r, d.cardId, c.deviceId);
    // Check approval before the revision so even an older editor knows not to ask for another send.
    if (d.actionId !== null && readAction(r, d.actionId).state === 'approved')
      throw new XinuError('conflict', 'this send is already approved', {
        ...stored(r, d),
        why: 'already_approved',
      });
    o.drafts().mustBeAt(r, d, rev);
    return { d, account: accountRow(r, d.accountId), epoch: epochOf(r) };
  }
  function hasMoved(r: Reader, before: Draft, now: Draft): boolean {
    if (before.rev !== now.rev) return true;
    if (before.actionId === now.actionId && before.state === now.state) return false;
    // A new warning can withdraw the previous question during this Send. The new
    // question will show the warning, provided no other action has taken its place.
    if (
      before.state !== 'prepared' ||
      before.actionId === null ||
      now.state !== 'open' ||
      now.actionId !== null
    )
      return true;
    const previous = readAction(r, before.actionId);
    return previous.state !== 'superseded' || !isReviewWarning(previous.stateReason);
  }
  /**
   * The owner has tapped "Send" for whose the account was then, and every question outside was answered to that very sign-in.
   * The same person who signs in again can have another right and another address, so it is asked anew.
   */
  function mustBeSameAccount(then: Pick<Noted, 'account' | 'epoch'>, now: Noted): void {
    const isSame = now.account.binding === then.account.binding && now.account.signIn === then.account.signIn;
    if (!isSame || now.epoch !== then.epoch)
      throw new XinuError('superseded', 'the account or the data changed while this was prepared');
  }

  async function outside({ params, body }: RouteInput<PrepareRequest>, c: CallContext): Promise<Prepared> {
    const id = params['id'] ?? '';
    if (body.text.trim() === '') throw new XinuError('invalid_argument', 'there is nothing in it to send');
    const first = o.store().readTx((r) => note(r, id, body.rev, c));
    if (first.d.channel === 'x') {
      // Even an older client must not turn an X hand-off back into a paid send.
      if (first.d.context.canSend === 'copy_only') {
        const no = refusalOf('copy_only');
        if (no !== null) throw no;
      }
      // X charges even for refreshing the thread. Keep the owner's edit if review is still pending.
      try {
        o.store().readTx((r) => mustBeLooked(r, first.account.id));
      } catch (e) {
        if (e instanceof XinuError) return { noted: first, refused: refusal(e) };
        throw e;
      }
    }
    try {
      await read('the thread', () => o.voices().look(id));
    } catch (e) {
      // An answer on X may only be signed for a version that was just read.
      if (first.d.channel === 'x' && (first.d.target as JsonObject)['replyTo'] !== undefined) throw e;
      // What the card says of the thread stays as it was.
      o.log.error('outbound.look', e, { draft: id });
    }
    const noted = o.store().readTx((r) => stillThere(r, id, first, body.rev));
    const { d, account } = noted;
    const target = retarget(d.target as JsonObject, body.target as unknown as Json, body.subject?.trim());
    try {
      return { noted, ...(await judged(noted, target as unknown as SendTarget, body.text.trim())) };
    } catch (e) {
      o.log.error('outbound.prepare', e, { draft: id, account: account.id });
      const known = e instanceof XinuError ? e : new XinuError('tool_failed', 'this cannot be sent just now');
      return { noted, refused: refusal(known) };
    }
  }

  async function judged(
    { d, account, epoch }: Noted,
    target: SendTarget,
    text: string,
  ): Promise<
    | { frozen: Frozen[]; waits?: CanSend }
    | { refused: Refusal; canSend?: CanSend }
    | { live: SendTarget; signature?: string }
  > {
    if (account.why !== null) return { refused: refusal(account.why) };
    const ways = waysOf(account.kind);
    const parts = partsOf(account.kind, target, text);
    if (parts.length > MOST_PARTS) return { refused: TOO_MANY };
    if (new Set(parts.map((p) => p.text)).size < parts.length) return { refused: TWICE };
    const by = { runId: d.runId, stepId: o.store().readTx((r) => stepOf(r, d)) };
    // What our own record forbids is known before a service is asked, which can cost money.
    o.store().readTx((r) => mustBeFree(r, account, d, parts));
    const [first] = parts;
    if (first !== undefined) {
      const { textDigest } = keysFor(
        o.store(),
        first.target,
        new TextDecoder().decode(bytesIn(first.text, d)),
      );
      const one = { account: account.id, target: first.target, intentId: d.intentId, textDigest };
      const written = { ...one, writtenAt: d.editedAt };
      await read('the service', async () => ways?.lookFirst?.(written, by));
    }
    for (const part of parts) {
      const can: CanSend =
        ways === null
          ? 'unsupported'
          : await read(
              'the service',
              async () => (await ways.canSend?.(part.target, bytesIn(part.text, d), by)) ?? 'ok',
            );
      const no = refusalOf(can);
      if (no !== null) return { refused: refusal(no), canSend: can };
    }
    const live = await read('the service', async () => (await ways?.liveTarget?.(target, by)) ?? target);
    const waits = await read('the service', async () => (await ways?.waitsFor?.(target)) ?? null);
    const builder = targetBuilder(account.kind);
    const block = d.withSignature
      ? await read('the service', async () => (await builder?.signature?.(account)) ?? null)
      : null;
    const signature = block === null || block.trim() === '' ? undefined : block;
    const isOther = d.withSignature && signature !== d.context.signature;
    if (isOther || !sameJson(live, target))
      return { live, ...(signature === undefined ? {} : { signature }) };

    const frozen: Frozen[] = [];
    let before: string | null = null;
    for (const [n, part] of parts.entries()) {
      const id = parts.length === 1 ? undefined : o.newId('act');
      const one = { ...part, target: before === null ? part.target : after(part.target, before) };
      const done = await judgedOne({ d, account, epoch }, one, memberIntent(d, n), by, id);
      if ('refused' in done) return done;
      frozen.push(done.frozen);
      before = id ?? null;
    }
    return { frozen, ...(waits === null ? {} : { waits }) };
  }

  async function judgedOne(
    { d, account, epoch }: Noted,
    { target, text }: Part,
    intentId: string,
    by: { runId: string; stepId: string },
    id: string | undefined,
  ): Promise<{ frozen: Frozen } | { refused: Refusal }> {
    const payload = bytesIn(text, d);
    const facts = await read('the service', () => factsOf(d, account, target, payload));
    const labels = o.store().readTx((r) => o.drafts().labelsOf(r, d));
    const p: ProposedAction = {
      ...{ ...facts, bare: keysFor(o.store(), target, text).textDigest },
      ...{ ...by, intentId, payload, labels },
    };
    const decision = await o.policy().evaluate(p);
    if (decision.answer === 'block') {
      const code = o.policy().refusalCode(decision);
      const message = o.policy().refusalText(decision) ?? 'your rules do not allow this';
      return { refused: { code, message, details: { rule: decision.rules[0]?.ruleId ?? '' } } };
    }
    const frozen = await o.effects().freeze({
      ...{ runId: p.runId, stepId: p.stepId, tool: p.tool, operation: p.operation, machine: p.machine },
      ...{ target: p.target, payload, facts: storedFacts(p), labels, decision },
      ...{ intentId, expiresAt: clock.now() + EXPIRES_MS, binding: account.binding, epoch },
      ...(id === undefined ? {} : { id }),
    });
    return { frozen };
  }

  /** All that was noted against what stands now. It throws what the owner has to hear, and then nothing is kept. */
  function stillThere(t: Reader, id: string, { d, account, epoch }: Noted, rev: number): Noted {
    const row = t.prepare('SELECT text_blob FROM drafts WHERE id = ?').get([id]);
    if (row === undefined || String(row['text_blob']).startsWith('purged:'))
      throw new XinuError('conflict', 'the draft was deleted meanwhile', { state: 'discarded' });
    const now = note(t, id, rev);
    mustBeSameAccount({ account, epoch }, now);
    if (hasMoved(t, d, now.d)) throw new XinuError('conflict', MOVED.message, stored(t, now.d));
    return now;
  }
  const stored = (r: Reader, d: Draft): JsonObject => o.drafts().stored(r, d);
  const moved = (id: string): XinuError =>
    new XinuError(
      ...(['conflict', MOVED.message] as const),
      o.store().readTx((r) => stored(r, o.drafts().read(r, id))),
    );

  function keep(t: Tx, { params, body }: RouteInput<PrepareRequest>, p: Prepared): Kept {
    const draftId = params['id'] ?? '';
    const { d: there } = stillThere(t, draftId, p.noted, body.rev);
    const { rev, text, subject } = body;
    // As an edit by rule 13. It takes back an earlier proposal that still awaits approval.
    const mine = {
      ...{ rev, text, target: body.target as unknown as Json },
      ...(subject === undefined ? {} : { subject }),
    };
    const d = o.voices().edit(t, there, mine, 'send');
    const refuse = (refused: Refusal): Kept => ({ draftId, refused });
    const cannot = (canSend: CanSend): void =>
      void o.drafts().save(t, { ...d, context: { ...d.context, canSend } });
    if ('refused' in p) {
      // The owner can have switched it on while the service was asked, and then nothing else would take the word back.
      if (p.canSend === 'switched_off' && mayLeaveNow(t, p.noted.account) === true) return refuse(MOVED);
      if (p.canSend !== undefined) cannot(p.canSend);
      // Keep the address on the draft so the owner can read the post that completed the order.
      if (p.refused.details?.['stands'] !== undefined)
        o.drafts().save(t, {
          ...d,
          context: { ...d.context, notSent: `It was not sent. ${p.refused.message}` },
        });
      return refuse(p.refused);
    }
    if ('live' in p) {
      // Whoever has switched the block off was not asked for it, so what is known of it stays for when they want it.
      const context = {
        ...(d.withSignature ? without(d.context, 'signature') : d.context),
        accountName: p.noted.account.label,
        ...(p.signature === undefined ? {} : { signature: p.signature }),
      };
      const withSignature = d.withSignature && p.signature !== undefined;
      const target = p.live as unknown as Json;
      o.drafts().save(t, { ...d, context, withSignature, target, rev: d.rev + 1 });
      return refuse(MOVED);
    }
    // What the card cannot show whole, nobody can say yes to.
    if (!o.drafts().shows(t, d, text.trim()))
      return refuse({ code: 'policy_blocked', message: 'there is a password or a key in this message' });
    // They can have switched it off meanwhile, and nobody is asked for a yes to what would not go.
    const off = mayLeaveNow(t, p.noted.account) === false ? refusalOf('switched_off') : null;
    if (off !== null) {
      cannot('switched_off');
      return refuse(refusal(off));
    }
    const action = p.frozen[0]?.action;
    if (action === undefined || !sameJson(d.target, action.target)) return refuse(MOVED);
    // The sheet that the owner signs shows what was stated when it was judged.
    if (!isAsStated(t, d, wholeText(text.trim(), d), action.facts.shown)) return refuse(MOVED);
    // Another one can have begun to go out while this was looked at.
    const { account } = p.noted;
    try {
      const target = d.target as unknown as SendTarget;
      mustBeFree(t, account, d, partsOf(account.kind, target, text.trim()));
    } catch (e) {
      if (e instanceof XinuError) return refuse(refusal(e));
      throw e;
    }
    const ids = p.frozen.map((f) => o.effects().insert(t, f).id);
    const actionId = ids[0] ?? '';
    if (ids.length > 1) putSeries(t, { seriesId: randomUUID(), draftId, actionIds: ids, at: clock.now() });
    // Once all of them are there, for what each may be answered with goes by the series that it is in.
    for (const id of ids) o.policy().offer(t, id);
    const context = p.waits === undefined ? d.context : { ...d.context, canSend: p.waits };
    o.drafts().save(t, { ...d, context, state: 'prepared', actionId });
    return { draftId, actionId };
  }

  return {
    prepare: outside,
    handle: (t, q, _, prepared) => ({ status: 200, response: keep(t, q, prepared as Prepared) }),
    /** The owner's words are kept by now, so a refusal is told only here. */
    after(kept) {
      if (!('refused' in kept)) return;
      const { code, message, details } = kept.refused;
      if (kept.refused.code === 'conflict') throw moved(kept.draftId);
      throw new XinuError(code, message, details);
    },
    present: (t, kept) => {
      if ('refused' in kept) throw new XinuError(kept.refused.code, kept.refused.message);
      const d = o.drafts().read(t, kept.draftId);
      return answerOf(t, d, o.drafts().textOf(t, d), kept.actionId) as unknown as Json;
    },
  };
}

/** The step of the tool call that made the draft. */
function stepOf(r: Reader, d: Draft): string {
  const step = r.prepare('SELECT step_id FROM drafts WHERE id = ?').get([d.id])?.['step_id'];
  return typeof step === 'string' ? step : d.id;
}

function answerOf(r: Reader, d: Draft, text: string, actionId: string): PrepareAnswer {
  const a = readAction(r, actionId);
  // A lost response must not pair a superseded action with the new warning.
  if (a.state === 'superseded' && isReviewWarning(a.stateReason))
    throw new XinuError('superseded', 'the warnings on this send have changed');
  const offer = offerOf(r, a);
  if (isBlanked(a) || offer === null) throw new XinuError('not_found', 'this send is gone');
  const { choices, covers, grant } = offer;
  const parts = partsOf(accountRow(r, d.accountId).kind, d.target as unknown as SendTarget, text);
  const members = seriesOf(r, actionId);
  const one = (id: string, n: number): PreparedPart => {
    const its = readAction(r, id);
    const signed = bytesIn(parts[n]?.text ?? '', d);
    // A repeat of the question can come after the draft was changed.
    if (sha256Hex(signed) !== its.payloadBlob) throw new XinuError(MOVED.code, MOVED.message);
    const words = new TextDecoder().decode(signed);
    return { actionId: id, content: actionContent(its), text: words, digest: its.digest };
  };
  if (parts.length !== Math.max(1, members.length)) throw new XinuError(MOVED.code, MOVED.message);
  // One yes to a series names the copies of all of its posts.
  const copies = members.flatMap((m) => offerOf(r, readAction(r, m.actionId))?.earlier ?? []);
  const earlier = members.length === 0 ? offer.earlier : [...new Map(copies.map((e) => [e.id, e])).values()];
  const { seriesId } = members[0] ?? {};
  return {
    ...one(actionId, 0),
    ...(seriesId === undefined
      ? {}
      : { series: { seriesId, members: members.map((m, n) => one(m.actionId, n)) } }),
    ...{ expiresAt: a.expiresAt },
    ...{ epoch: a.epoch, policyVersion: a.policyVersion },
    ...{ floor: a.decision.floor || earlier.length > 0, rules: a.decision.rules },
    ...{ choices, covers, earlier, ...flagsOf(d) },
    ...restoredWords(d),
    ...warned(d, text, a.facts.shown ?? []),
    ...(grant === undefined ? {} : { grant }),
  };
}
