import { allRows, findRow, signInOf, stateOf } from '../../connections/rows.ts';
import type { Connections } from '../../connections/service.ts';
import type { Account } from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import type { Store } from '../../store/index.ts';
import type { Lent } from './carrier.ts';

export interface LoanParts {
  store: () => Pick<Store, 'readTx'>;
  connections: () => Pick<Connections, 'use'> | null;
}
/** A key for as long as a call lasts. */
export interface Loan extends Lent {
  end(): void;
}

/** The accounts of one service that work now. */
export const working = (r: Reader, service: string): Account[] =>
  allRows(r).filter((a) => a.connection?.service === service && a.state === 'ok' && !a.paused);
/** Rises with each sign-in there. */
export const generationOf = (a: Account): number => stateOf(a).inForce;

/** Lends the key of a connection. A pause or a removal ends all that is done with it, a call that runs too. */
export class Loans {
  readonly #p: LoanParts;
  constructor(p: LoanParts) {
    this.#p = p;
  }

  lend<T>(accountId: string, work: (l: Lent) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const connections = this.#p.connections();
    const at = this.#p.store().readTx((r) => {
      const a = findRow(r, accountId);
      return a === null ? null : { space: a.space, whose: signInOf(r, a) };
    });
    if (connections === null || at === null) return Promise.reject(new Error('it is not connected'));
    return connections.use(accountId, at.space, (c, under) => work({ c, signal: under }), signal, at.whose);
  }
  /** For longer than one question. It ends with `end`, and by itself when the connection does. */
  open(accountId: string): Promise<Loan> {
    const { promise, resolve, reject } = Promise.withResolvers<Loan>();
    const over = new AbortController();
    this.lend(accountId, async (l) => {
      resolve({ ...l, end: () => over.abort() });
      await new Promise<void>((done) => {
        for (const s of [over.signal, l.signal]) s.addEventListener('abort', () => done(), { once: true });
        if (over.signal.aborted || l.signal.aborted) done();
      });
    }).catch(reject);
    return promise;
  }
}
