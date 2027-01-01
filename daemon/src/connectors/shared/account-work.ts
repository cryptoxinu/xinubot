import type { Reader } from '../../engine/rows.ts';
import { Ended } from '../../connections/calls.ts';
import { ConnectionError } from '../../connections/oauth.ts';
import { findRow, rootOf, stateOf } from '../../connections/rows.ts';
import type { Connections } from '../../connections/service.ts';
import { type Account, type ConnectionReason, type Credentials, mayPass } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';

/** Under whose signal a piece of work runs, and whose account it was when it was looked at, or under which very sign-in. */
export interface Under {
  signal?: AbortSignal;
  binding?: number;
  signIn?: string;
}
export interface WorkParts {
  clock: Clock;
  store: () => Store;
  connections: () => Pick<Connections, 'use' | 'reportFailure' | 'noteSync'>;
}
const AGAIN_MS = 2000;

/** The account was paused or taken away while something was read from it. Nothing of what came is kept. */
export class WasStopped extends XinuError {
  constructor() {
    super('paused', 'the owner has paused this account');
  }
}

/** The accounts of a space of one kind, as they are now. */
export function accountsOf(r: Reader, kind: string, space: string): Account[] {
  return r
    .prepare("SELECT id FROM accounts WHERE kind = ? AND space = ? AND state <> 'removing' ORDER BY id")
    .all([kind, space])
    .flatMap((x) => findRow(r, String(x['id'])) ?? []);
}
/** The account of this kind behind the one that a trigger names, which may be the whole connection that it is a part of. */
export function partBehind(r: Reader, id: string, kind: string): Account | null {
  const a = findRow(r, id);
  if (a === null || a.kind === kind) return a;
  const part = r
    .prepare(
      `SELECT id FROM accounts WHERE kind = ? AND state <> 'removing'
         AND json_extract(config, '$.connection.suite') = ?`,
    )
    .get([kind, id]);
  return part === undefined ? null : findRow(r, String(part['id']));
}
/** For whose account something is looked at: whoever signs in meanwhile gets nothing that was meant for it. */
export const bindingIn = (r: Reader, a: Account): number => rootOf(r, findRow(r, a.id) ?? a).binding;

/** The work with the credentials of one account, and how what fails is told. */
export class AccountWork {
  readonly #p: WorkParts;

  constructor(p: WorkParts) {
    this.#p = p;
  }

  /**
   * One piece of work with the credentials of one account. A token that was refused is renewed by Connections, and then the
   * same is asked once more; what else fails is told there too, so that the owner gets one card for it.
   */
  async at<T>(a: Account, work: (c: Credentials) => Promise<T>, o: Under = {}): Promise<T> {
    const once = async (): Promise<T> => {
      const under: { signal?: AbortSignal } = {};
      try {
        return await this.#p.connections().use(
          a.id,
          a.space,
          async (c, signal) => {
            under.signal = signal;
            const got = await work(c);
            // A pause that came with the last byte: what was read counts for nothing.
            if (signal.aborted) throw new WasStopped();
            return got;
          },
          o.signal,
          o.signIn ?? o.binding,
        );
      } catch (e) {
        // It can have been ended before the work began.
        const wasEnded = under.signal?.aborted === true || e instanceof Ended;
        if (wasEnded && o.signal?.aborted !== true) throw new WasStopped();
        throw e;
      }
    };
    const slot = this.#slotOf(a.id);
    try {
      const got = await once();
      this.#p.connections().noteSync(a.id);
      return got;
    } catch (e) {
      const reason = reasonIn(e);
      if (reason === null) throw e;
      this.#p.connections().reportFailure(a.id, reason, undefined, slot);
      if (reason !== 'expired' || o.signal?.aborted === true) throw e;
      await this.#pause(o.signal);
    }
    try {
      return await once();
    } catch (e) {
      const reason = reasonIn(e);
      if (reason !== null) this.#p.connections().reportFailure(a.id, reason, undefined, this.#slotOf(a.id));
      throw e;
    }
  }
  /** The number of the sign-in that the work begins with, so that a late "no" to an old one says nothing of a new one. */
  #slotOf(id: string): number | undefined {
    return this.#p.store().readTx((r) => {
      const a = findRow(r, id);
      return a === null ? undefined : stateOf(rootOf(r, a)).inForce;
    });
  }
  #pause(signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
      const end = (): void => {
        timer.cancel();
        reject(new XinuError('tool_failed', 'it was stopped'));
      };
      const timer = this.#p.clock.setTimer(AGAIN_MS, () => {
        signal?.removeEventListener('abort', end);
        resolve();
      });
      signal?.addEventListener('abort', end, { once: true });
    });
  }
}

/** Why the account does not work, when that is why something failed. A pause is no failure of the service. */
export const reasonIn = (e: unknown): ConnectionReason | null =>
  e instanceof ConnectionError ? e.reason : null;
/** The owner has to do something before this account can be read again. */
export function needsOwner(e: unknown): boolean {
  if (e instanceof XinuError && e.code === 'needs_sign_in') return true;
  const reason = reasonIn(e);
  return reason !== null && !mayPass(reason);
}
