import type { CanSend, SendTarget } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { findRow, rootOf, signInOf, stateOf } from '../connections/rows.ts';
import { type Account, mayPass } from '../connections/types.ts';
import { type Reader, readAction } from '../engine/rows.ts';
import { type Action, EffectNotApplied, type EffectSpec, NotNow } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import { sameJson } from '../policy/case.ts';
import type { AccountKind, Policy } from '../policy/types.ts';
import type { Store } from '../store/index.ts';
import { wholeText } from '../voices/card.ts';
import type { Drafts } from '../voices/drafts.ts';
import { isAsStated } from '../voices/stated.ts';
import type { Draft } from '../voices/types.ts';
import { SEND } from './facts.ts';
import { holdBytes, refusalOf, senderOf, waysOf } from './senders.ts';

const TIMEOUT_MS = 60_000;

/** The bytes of a draft: its text and, a blank line below, its signature block. */
export const bytesIn = (text: string, d: Pick<Draft, 'withSignature' | 'context'>): Uint8Array =>
  new TextEncoder().encode(wholeText(text, d));

/** What goes out is what the card shows, to the place that it shows (R-105), and all that it stated is so. Throws otherwise. */
export function mustBeAsShown(r: Reader, drafts: Drafts, d: Draft, a: Action): void {
  const text = drafts.textOf(r, d);
  const isSame = sha256Hex(bytesIn(text, d)) === a.payloadBlob && sameJson(d.target, a.target);
  if (!isSame) throw new XinuError('approval_mismatch', 'the card shows another message than was approved');
  if (!isAsStated(r, d, wholeText(text, d), a.facts.shown))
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
        return accountRow(r, a.account ?? '');
      });
      if (why !== null) throw why;
      const ways = waysOf(kind);
      const target = a.target as unknown as SendTarget;
      const refusal = refusalOf(ways === null ? 'unsupported' : ((await ways.canSend?.(target)) ?? 'ok'));
      if (refusal !== null) throw refusal;
      const live = (await ways?.liveTarget?.(target)) ?? target;
      if (!sameJson(live, a.target))
        throw new XinuError('approval_mismatch', 'who gets this has changed since it was approved');
      const waits = (await ways?.waitsFor?.(target)) ?? null;
      if (waits === null) return;
      sayWaits(a, waits);
      throw new NotNow(waits, 'this goes once the Mac can send it');
    },
    still: (r, a) => senderOf(accountRow(r, a.account ?? '').kind)?.mayLeave?.(r, a),
    async run(a, key, signal, payload) {
      const sender = senderOf(kindOf(a));
      if (sender === null) throw new EffectNotApplied('nobody can send there');
      holdBytes(a, payload);
      return sender.send(a, key, o.policy().authority(a.id), signal);
    },
    async lookup(a) {
      const found = await senderOf(kindOf(a))?.readBack?.(a);
      // That a service does not show it is no proof that it did not take it.
      if (found === undefined || found === null) return 'unknown';
      if (found === 'not_delivered') return 'not_applied';
      if ('state' in found) return found;
      // By what the service calls it the owner can open it and take it back, as if the first answer had come.
      return { state: 'applied', ref: found.ref };
    },
  };
}
