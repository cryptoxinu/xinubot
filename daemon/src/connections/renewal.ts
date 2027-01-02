import type { JsonObject } from '@xinu/proto';
import { defineFaultPoints, fault } from '../engine/fault.ts';
import { isPaused } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { Ended } from './calls.ts';
import { claimsOf } from './identity.ts';
import { type Client, ConnectionError, discover, reasonOf } from './oauth.ts';
import type { Parts } from './parts.ts';
import { descriptorOf, suiteOf } from './registry.ts';
import { allRows, changeRow, findRow, gone, isRoot, rootOf, rowOf, stateOf } from './rows.ts';
import type {
  Account,
  ConnectionReason,
  LastCredentials,
  Credentials,
  OAuthRequest,
  SignInLasts,
  Slot,
  Tokens,
} from './types.ts';

/** So long before its end a token is renewed. */
export const LEAD_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
FAULT: defineFaultPoints('connections', ['token_renewed', 'token_stored']);

/** Tokens in the memory of this process. Their time runs on the clock that nobody can set (rule 18). */
interface Held {
  slot: number;
  slots: Slot;
  /** On `clock.elapsed()`; null: it does not end. */
  until: number | null;
}
/** What a renewal brought and the Keychain has not taken yet. */
interface Unsaved {
  slot: number;
  tokens: Tokens;
  lasts: SignInLasts | undefined;
  /** The refresh token is a new one, and the one in the Keychain may be spent. */
  isNew: boolean;
}
/** What a renewal has brought. `kept`: it is in the bundle, and not of a row that is going. */
export interface Renewed {
  tokens: Tokens;
  kept: boolean;
}

/** The row was paused, is going or has other access since its renewal was planned. The service has not failed. */
class CalledOff extends XinuError {}

/** Credentials that are being tried and are stored nowhere yet. */
export function draftOf(slot: Slot): LastCredentials {
  return {
    token: () =>
      slot.tokens === undefined
        ? Promise.reject(new ConnectionError('key_missing'))
        : Promise.resolve(slot.tokens.access),
    entry: (name) => slot.entries?.[name],
    refresh: () => slot.tokens?.refresh,
    claims: (): JsonObject | null => claimsOf(slot.tokens?.id),
  };
}

/** Which service a row stands for, whether as a suite or by itself: its consent, and how long a sign-in lasts there. */
export async function serviceOf(
  root: Account,
): Promise<{ q: OAuthRequest; guide?: string; lasts?: SignInLasts }> {
  const suite = suiteOf(stateOf(root).service);
  const d = suite === undefined ? await descriptorOf(root) : null;
  const guide = suite?.registration ?? d?.registration;
  const lasts = suite?.signInLasts ?? d?.signInLasts;
  const use = stateOf(root).use ?? 'read';
  return {
    q: suite?.oauth(root) ?? d?.oauth?.(root, use) ?? {},
    ...(guide === undefined ? {} : { guide }),
    ...(lasts === undefined ? {} : { lasts }),
  };
}

/** The access that is in force: reading it, and renewing it before it ends. */
export class Access {
  readonly #p: Parts;
  readonly #held = new Map<string, Held>();
  readonly #renewals = new Map<string, Promise<Renewed>>();
  readonly #unsaved = new Map<string, Unsaved>();
  readonly #addresses = new Map<string, { authorize: string; token: string; register?: string }>();
  /**
   * Ends with the daemon, and with nothing else: a request that a pause cut could have spent the refresh token, and the new
   * one would be lost.
   */
  readonly #end = new AbortController();
  /** Told of a renewal that failed, and of which slot it was, if it came so far. */
  onFailed: (rootId: string, reason: ConnectionReason, slot: number | undefined) => void = () => undefined;

  constructor(p: Parts) {
    this.#p = p;
  }

  /** At a stop of the daemon: no renewal begins any more, and the request of one that is under way is ended. */
  stop(): void {
    this.#end.abort();
  }

  async endpointsOf(q: OAuthRequest): Promise<{ authorize: string; token: string; register?: string }> {
    if (q.endpoints !== undefined) return q.endpoints;
    if (q.issuer === undefined) throw new ConnectionError('not_supported');
    const known = this.#addresses.get(q.issuer);
    if (known !== undefined) return known;
    const found = await discover((x) => this.#p.ask({ ...x, signal: this.#end.signal }), q.issuer);
    this.#addresses.set(q.issuer, found);
    return found;
  }

  async clientOf(q: OAuthRequest, registration: Record<string, string> | undefined): Promise<Client> {
    // Who was registered instead of the document is known there under that name alone.
    const id =
      registration?.['client_id'] ?? (q.client?.kind === 'metadata_document' ? q.client.url : undefined);
    if (id === undefined) throw new ConnectionError('setup_incomplete');
    const secret = registration?.['client_secret'];
    return {
      ...{ id, endpoints: await this.endpointsOf(q) },
      ...(secret === undefined || secret === '' ? {} : { secret }),
      ...(q.issuer === undefined ? {} : { issuer: q.issuer }),
    };
  }

  /** Forgets what this process holds, so that the next use reads the bundle. */
  forget(rootId: string): void {
    this.#held.delete(rootId);
    this.#unsaved.delete(rootId);
  }
  /** Tokens newer than those in the bundle. */
  unsaved(rootId: string): Tokens | undefined {
    return this.#unsaved.get(rootId)?.tokens;
  }

  /** The row must work now: one that is paused, going or signed out gives nothing. `look`: to find out how it is. */
  #open(id: string, look = false): { a: Account; root: Account } {
    return this.#p.store().readTx((r) => {
      const a = findRow(r, id) ?? gone();
      const root = rootOf(r, a);
      if (a.state === 'removing' || root.state === 'removing') return gone();
      if (a.paused || root.paused) throw new XinuError('paused', 'the owner has paused this account');
      const lost = look ? undefined : [a, root].find((x) => x.state !== 'ok');
      if (lost !== undefined)
        throw new XinuError('needs_sign_in', 'this account waits for the owner to sign in', {
          ...{ accountId: root.id, reason: stateOf(lost).reason ?? 'expired' },
        });
      return { a, root };
    });
  }

  async #read(root: Account): Promise<Held> {
    const { inForce } = stateOf(root);
    const known = this.#held.get(root.id);
    if (known?.slot === inForce) return known;
    const slots = (await this.#p.bundles.read(root.id)).slots[inForce];
    // An account that asks for nothing has no bundle.
    const held = { slot: inForce, slots: slots ?? {}, until: this.#endOf(slots?.tokens) };
    this.#held.set(root.id, held);
    return held;
  }
  /** The time of day may have been set since the token came, so one that cannot be right counts as over. */
  #endOf(t: Tokens | undefined): number | null {
    if (t?.lasts === undefined) return null;
    const age = this.#p.clock.now() - t.at;
    return this.#p.clock.elapsed() + (age < 0 || age > t.lasts ? 0 : t.lasts - age);
  }

  /** What a call goes with. Each token is asked for when it is used, so a pause in between is met. */
  async credentials(accountId: string, look = false): Promise<Credentials> {
    const { root } = this.#open(accountId, look);
    const held = await this.#read(root);
    return {
      token: () => this.token(accountId, look),
      entry: (name) => held.slots.entries?.[name],
      claims: () => claimsOf(held.slots.tokens?.id),
    };
  }

  async token(accountId: string, look = false): Promise<string> {
    const { root } = this.#open(accountId, look);
    const held = await this.#read(root);
    const { tokens } = held.slots;
    if (tokens === undefined) throw new ConnectionError('key_missing');
    if (held.until === null || held.until > this.#p.clock.elapsed()) return tokens.access;
    const { tokens: renewed } = await this.renew(root.id);
    // It may have been paused or removed meanwhile.
    this.#open(accountId, look);
    return renewed.access;
  }

  /** The renewal that is under way, for the one who removes the account. */
  underWay(rootId: string): Promise<Renewed> | undefined {
    return this.#renewals.get(rootId);
  }

  /** Whether a new token can be had without the owner. A key and an access that lasts are all there is. */
  async isRenewable(rootId: string): Promise<boolean> {
    const root = this.#p.store().readTx((r) => rowOf(r, rootId));
    const held = await this.#read(root).catch(() => null);
    // When the Keychain does not answer, the renewal says so.
    return held === null || held.slots.tokens?.refresh !== undefined;
  }

  /** One at a time for each bundle, whoever asks. */
  renew(rootId: string): Promise<Renewed> {
    if (this.#end.signal.aborted) return Promise.reject(new Ended());
    const known = this.#renewals.get(rootId);
    if (known !== undefined) return known;
    let slot: number | undefined;
    const run = this.#renew(rootId, (n) => (slot = n)).finally(() => this.#renewals.delete(rootId));
    this.#renewals.set(rootId, run);
    run.catch((e: unknown) => {
      // What the stop has cut says nothing of the service.
      if (e instanceof CalledOff || this.#end.signal.aborted) return;
      const reason = reasonOf(e);
      if (reason === null) this.#p.log().error('connections.renewal', e, { account: rootId });
      this.onFailed(rootId, reason ?? 'server_unreachable', slot);
    });
    return run;
  }

  async #renew(rootId: string, begins: (slot: number) => void): Promise<Renewed> {
    const p = this.#p;
    // Nothing is renewed from a token that only this process knows.
    await this.#save(rootId);
    const root = p.store().readTx((r) => rowOf(r, rootId));
    const { inForce } = stateOf(root);
    begins(inForce);
    const bundle = await p.bundles.read(rootId);
    const last = bundle.slots[inForce]?.tokens;
    if (last === undefined) throw new ConnectionError('expired');
    const { q, lasts } = await serviceOf(root);
    const client = await this.clientOf(q, bundle.registration);
    // Another service may have taken long before it was the turn of this one, and nothing goes out for it now (rule 18).
    this.#stillWanted(rootId, inForce);
    const began = p.clock.elapsed();
    const tokens = await p.tokens.renew(client, q, last, this.#end.signal);
    FAULT: fault('token_renewed');
    this.#unsaved.set(rootId, { slot: inForce, tokens, lasts, isNew: tokens.refresh !== last.refresh });
    let kept: boolean;
    try {
      kept = await this.#save(rootId);
    } catch (e) {
      // It holds all the same. The job of each minute stores it, for the one in the Keychain may be spent.
      p.log().error('connections.token_kept', e, { account: rootId });
      kept = true;
    }
    if (!kept) return { tokens, kept };
    const until = tokens.lasts === undefined ? null : began + tokens.lasts;
    this.#held.set(rootId, { slot: inForce, slots: { ...bundle.slots[inForce], tokens }, until });
    return { tokens, kept };
  }

  #stillWanted(rootId: string, slot: number): void {
    if (this.#end.signal.aborted) throw new Ended();
    const now = this.#p.store().readTx((r) => findRow(r, rootId));
    if (now === null || now.state === 'removing')
      throw new CalledOff('not_found', 'there is no such account');
    if (now.paused) throw new CalledOff('paused', 'the owner has paused this account');
    if (stateOf(now).inForce !== slot) throw new CalledOff('conflict', 'it was signed in again meanwhile');
  }

  /**
   * Into the slot it came from, and before anybody uses it when the Keychain answers: a service that gives a new refresh
   * token ends the old one. False: the row is going, or has another slot in force.
   */
  async #save(rootId: string): Promise<boolean> {
    const fresh = this.#unsaved.get(rootId);
    if (fresh === undefined) return true;
    const { slot, tokens, lasts, isNew } = fresh;
    let kept = false;
    await this.#p.bundles.change(rootId, (b) => {
      const now = this.#p.store().readTx((r) => findRow(r, rootId));
      if (now === null || now.state === 'removing' || stateOf(now).inForce !== slot) return null;
      kept = true;
      return { ...b, slots: { ...b.slots, [slot]: { ...b.slots[slot], tokens } } };
    });
    if (this.#unsaved.get(rootId) === fresh) this.#unsaved.delete(rootId);
    if (!kept) return false;
    FAULT: fault('token_stored');
    if (isNew) this.#moved(rootId, slot, tokens, lasts);
    return true;
  }

  /** A new refresh token begins its time anew (rule 21). */
  #moved(rootId: string, slot: number, tokens: Tokens, lasts: SignInLasts | undefined): void {
    const { clock } = this.#p;
    this.#p.store().tx((t) => {
      const now = findRow(t, rootId);
      if (now === null || stateOf(now).inForce !== slot) return;
      const grant = grantEnd(tokens, lasts);
      const others = stateOf(now).deadlines.filter((d) => d.kind !== 'grant');
      if (grant === null) return;
      changeRow(t, clock, rootId, {
        connection: { deadlines: [...others, { kind: 'grant', at: grant }] },
      });
    });
  }

  /** Every token that ends soon. A paused row is left alone (rule 25). */
  async renewDue(): Promise<void> {
    for (const id of [...this.#unsaved.keys()])
      await this.#save(id).catch((e: unknown) =>
        this.#p.log().error('connections.token_kept', e, { account: id }),
      );
    // While Xinu Bot as a whole is paused nothing goes out, and the first use after it renews.
    const rows = this.#p.store().readTx((r) => (isPaused(r) ? [] : allRows(r)));
    for (const a of rows) {
      if (this.#end.signal.aborted) return;
      if (!isRoot(a) || a.connection === null || a.state !== 'ok' || a.paused) continue;
      try {
        const { until, slots } = await this.#read(a);
        const due = until !== null && until - LEAD_MS <= this.#p.clock.elapsed();
        if (due && slots.tokens?.refresh !== undefined) await this.renew(a.id);
      } catch {
        // `onFailed` has heard why; the next account is not kept waiting.
      }
    }
  }
}

/** When the refresh token in force ends, or null when nobody says. */
export function grantEnd(t: Tokens, lasts: SignInLasts | undefined): number | null {
  if (t.ends !== undefined) return t.at + t.ends;
  return lasts?.counted === 'from_last_renewal' ? t.at + lasts.days * DAY_MS : null;
}
export function deadlinesOf(
  t: Tokens | undefined,
  lasts: SignInLasts | undefined,
  now: number,
): { kind: 'sign_in' | 'grant'; at: number }[] {
  const grant = t === undefined ? null : grantEnd(t, lasts);
  return [
    ...(lasts?.counted === 'from_sign_in'
      ? [{ kind: 'sign_in' as const, at: now + lasts.days * DAY_MS }]
      : []),
    ...(grant === null ? [] : [{ kind: 'grant' as const, at: grant }]),
  ];
}
