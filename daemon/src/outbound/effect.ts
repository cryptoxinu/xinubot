import type { CanSend, SendTarget } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { findRow, mustBeSignIn, rootOf, rowOf, signInOf, stateOf } from '../connections/rows.ts';
import { type Account, mayPass } from '../connections/types.ts';
import { type Reader, readAction } from '../engine/rows.ts';
import { type Action, EffectNotApplied, type EffectSpec, NotNow } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import { sameJson } from '../policy/case.ts';
import { seriesOf } from '../policy/series.ts';
import type { AccountKind, Policy } from '../policy/types.ts';
import type { Store } from '../store/index.ts';
import { wholeText } from '../voices/card.ts';
import type { Drafts } from '../voices/drafts.ts';
import { isAsStated } from '../voices/stated.ts';
import type { Draft } from '../voices/types.ts';
import { SEND } from './facts.ts';
import { holdBytes, refusalOf, senderOf, waysOf } from './senders.ts';
import { after, partsOf } from './series.ts';

const TIMEOUT_MS = 60_000;

/** The bytes of a draft: its text and, a blank line below, its signature block. */
export const bytesIn = (text: string, d: Pick<Draft, 'withSignature' | 'context'>): Uint8Array =>
  new TextEncoder().encode(wholeText(text, d));

/** What goes out is what the card shows, to the place that it shows (R-105), and all that it stated is so. Throws otherwise. */
export function mustBeAsShown(r: Reader, drafts: Drafts, d: Draft, a: Action): void {
  const members = seriesOf(r, a.id);
  const n = Math.max(
    0,
    members.findIndex((m) => m.actionId === a.id),
  );
  const parts = partsOf(
    accountRow(r, d.accountId).kind,
    d.target as unknown as SendTarget,
    drafts.textOf(r, d),
  );
  const part = parts[n];
  const before = members[n - 1];
  const isSame =
    part !== undefined &&
    parts.length === Math.max(1, members.length) &&
    sha256Hex(bytesIn(part.text, d)) === a.payloadBlob &&
    sameJson(before === undefined ? part.target : after(part.target, before.actionId), a.target);
  if (!isSame) throw new XinuError('approval_mismatch', 'the card shows another message than was approved');
  if (!isAsStated(r, d, wholeText(part.text, d), a.facts.shown))
    throw new XinuError('approval_mismatch', 'what the card said of this message is not so any more');
}

export function draftOfAction(r: Reader, drafts: Drafts, actionId: string): Draft {
  const row = r.prepare('SELECT id FROM drafts WHERE action_id = ?').get([actionId]);
  if (row === undefined) throw new XinuError('conflict', 'no draft stands behind this send');
  return drafts.read(r, String(row['id']));
}
interface SendingAccount {
  id: string;
  kind: AccountKind;
  label: string;
  binding: number;
  signIn: string;
  /** Why nothing can be sent through it now. Null: it can. */
  why: XinuError | null;
}
export function accountRow(r: Reader, id: string): SendingAccount {
  const row = findRow(r, id);
  if (row === null) throw new XinuError('needs_sign_in', 'this account is not connected any more');
  const { kind, label, binding } = row;
  return { ...{ id, kind, label, binding }, signIn: signInOf(r, row), why: whyNotReady(r, row) };
}
/**
 * Whoever is only silent has refused nobody, and a sign-in would change nothing. What a suite as a whole has met stands in its
 * own row, and those below it have only stopped.
 */
function whyNotReady(r: Reader, a: Account): XinuError | null {
  if (a.state === 'ok') return null;
  const root = rootOf(r, a);
  return mayPass(stateOf(root.state === 'ok' ? a : root).reason ?? null)
    ? new XinuError('timeout', 'this account does not answer now: Xinu Bot asks it again by itself')
    : new XinuError('needs_sign_in', 'this account needs you to sign in again');
}

// A binding survives signing in again. A send prepared before the revision was kept needs a new approval too.
function preparedUnder(r: Reader, a: Action): Account {
  const row = rowOf(r, a.account ?? '');
  mustBeSignIn(r, row, a.facts.sendSignIn ?? '');
  return row;
}

/** The one way in which a message leaves for somebody else, and the only call of a `Sender.send` (R-105). */
export function sendEffect(o: {
  store: () => Store;
  drafts: () => Drafts;
  policy: () => Pick<Policy, 'authority'>;
}): EffectSpec {
  /** The card says it once, and until the message goes. */
  const sayWaits = (a: Action, canSend: CanSend): void =>
    o.store().tx((t) => {
      const d = draftOfAction(t, o.drafts(), a.id);
      if (readAction(t, a.id).state !== 'approved' || d.context.canSend === canSend) return;
      o.drafts().save(t, { ...d, context: { ...d.context, canSend } });
    });
  const kindOf = (a: Action): AccountKind => o.store().readTx((r) => accountRow(r, a.account ?? '').kind);
  return {
    ...SEND,
    ...{ timeoutMs: TIMEOUT_MS, by: 'engine', send: true },
    // Messages keeps a text that it cannot send yet, for as long as the Mac has no network.
    comesLate: ({ target }) => target['channel'] === 'text',
    async precheck(a) {
      const { kind, why } = o.store().readTx((r) => {
        mustBeAsShown(r, o.drafts(), draftOfAction(r, o.drafts(), a.id), a);
        const row = preparedUnder(r, a);
        return { kind: row.kind, why: whyNotReady(r, row) };
      });
      if (why !== null) throw why;
      const ways = waysOf(kind);
      const target = a.target as unknown as SendTarget;
      const by = {
        runId: a.runId,
        stepId: a.stepId,
        typedAnswer: a.authorisedBy?.startsWith('answer:') === true,
      };
      const can = ways === null ? 'unsupported' : ((await ways.canSend?.(target, undefined, by)) ?? 'ok');
      const refusal = refusalOf(can);
      if (refusal !== null) throw refusal;
      const live = (await ways?.liveTarget?.(target, by)) ?? target;
      if (!sameJson(live, a.target))
        throw new XinuError('approval_mismatch', 'who gets this has changed since it was approved');
      const waits = (await ways?.waitsFor?.(target)) ?? null;
      if (waits === null) return;
      sayWaits(a, waits);
      throw new NotNow(waits, 'this goes once the Mac can send it');
    },
    still(r, a) {
      const sender = senderOf(preparedUnder(r, a).kind);
      sender?.mayLeave?.(r, a);
      sender?.mayGo?.(r, {
        ...{ account: a.account ?? '', target: a.target as unknown as SendTarget, actionId: a.id },
        ...{ intentId: a.intentId ?? '', textDigest: a.textDigest ?? '' },
      });
    },
    async run(a, key, signal, payload) {
      // A change after the dispatch transaction is still a known non-send until the connector takes over.
      let kind: AccountKind;
      try {
        kind = o.store().readTx((r) => preparedUnder(r, a).kind);
      } catch (e) {
        throw Object.assign(new EffectNotApplied('the sign-in could not be confirmed'), { cause: e });
      }
      const sender = senderOf(kind);
      if (sender === null) throw new EffectNotApplied('nobody can send there');
      holdBytes(a, payload);
      return sender.send(a, key, o.policy().authority(a.id), signal);
    },
    async lookup(a) {
      const sender = senderOf(kindOf(a));
      if ((await sender?.leftNothing?.(a)) === true) return 'not_applied';
      const found = await sender?.readBack?.(a);
      // That a service does not show it is no proof that it did not take it.
      if (found === undefined || found === null) return 'unknown';
      if (found === 'not_delivered') return 'not_applied';
      if ('state' in found) return found;
      // By what the service calls it the owner can open it and take it back, as if the first answer had come.
      return { state: 'applied', ref: found.ref };
    },
  };
}
