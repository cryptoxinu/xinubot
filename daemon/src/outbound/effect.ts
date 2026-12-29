import type { SendTarget } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { findRow, mustBeSignIn, rootOf, rowOf, signInOf, stateOf } from '../connections/rows.ts';
import { type Account, mayPass } from '../connections/types.ts';
import type { Reader } from '../engine/rows.ts';
import { type Action, EffectNotApplied, type EffectSpec } from '../engine/types.ts';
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
  const kindOf = (a: Action): AccountKind => o.store().readTx((r) => accountRow(r, a.account ?? '').kind);
  return {
    ...SEND,
    ...{ timeoutMs: TIMEOUT_MS, by: 'engine', send: true },
    async precheck(a) {
      const { kind, why } = o.store().readTx((r) => {
        mustBeAsShown(r, o.drafts(), draftOfAction(r, o.drafts(), a.id), a);
        const row = preparedUnder(r, a);
        return { kind: row.kind, why: whyNotReady(r, row) };
      });
      if (why !== null) throw why;
      const ways = waysOf(kind);
      const target = a.target as unknown as SendTarget;
      const refusal = refusalOf(ways === null ? 'unsupported' : ((await ways.canSend?.(target)) ?? 'ok'));
      if (refusal !== null) throw refusal;
      const live = (await ways?.liveTarget?.(target)) ?? target;
      if (!sameJson(live, a.target))
        throw new XinuError('approval_mismatch', 'who gets this has changed since it was approved');
    },
    still: (r, a) => senderOf(preparedUnder(r, a).kind)?.mayLeave?.(r, a),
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
      const found = await senderOf(kindOf(a))?.readBack?.(a);
      // That a service does not show it is no proof that it did not take it.
      if (found === undefined || found === null) return 'unknown';
      // By what the service calls it the owner can open it and take it back, as if the first answer had come.
      return { state: 'applied', ref: found.ref };
    },
  };
}
